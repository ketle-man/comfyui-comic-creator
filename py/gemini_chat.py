"""Conversion between the chat messages used by the browser and Gemini generateContent (no I/O).

Tool calls: Gemini rejects a function call of the current turn that comes back without its
thoughtSignature, so the parts of a reply are handed to the browser as they are (gemini_parts) and
returned unchanged. Calls of earlier turns are not validated and are rebuilt from tool_calls.
"""

import re

_IMAGE_RE = re.compile(r"data:(image/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})")
MAX_IMAGES = 16          # per request
_PART_KEYS = ("text", "functionCall", "thoughtSignature")


def _image_parts(images):
    """data URLs from the browser -> inlineData parts; anything else is dropped."""
    out = []
    for url in images if isinstance(images, list) else []:
        m = _IMAGE_RE.fullmatch(url) if isinstance(url, str) else None
        if m:
            out.append({"inlineData": {"mimeType": m[1], "data": m[2]}})
    return out[:MAX_IMAGES]


def _clean_parts(parts):
    """Only the keys of a model reply; the browser must not be able to add other kinds of parts."""
    out = []
    for p in parts if isinstance(parts, list) else []:
        if isinstance(p, dict) and not p.get("thought"):
            kept = {k: p[k] for k in _PART_KEYS if k in p}
            if kept:
                out.append(kept)
    return out


def _call_part(call):
    fn = call.get("function") or {}
    args = fn.get("arguments")
    return {"functionCall": {"name": str(fn.get("name", "")), "args": args if isinstance(args, dict) else {}}}


def to_contents(messages):
    """-> (system parts, contents). Results of one round go into one user content, as Gemini expects."""
    system, contents = [], []
    after_tool = False
    for m in messages or []:
        role, text = m.get("role"), str(m.get("content") or "")
        if role == "system":
            system.append({"text": text})
        elif role == "tool":
            res = {"name": str(m.get("tool_name", "")), "response": {"result": text}}
            if m.get("tool_call_id"):
                res["id"] = str(m["tool_call_id"])
            if not after_tool:
                contents.append({"role": "user", "parts": []})
            contents[-1]["parts"].append({"functionResponse": res})
        elif role == "assistant":
            parts = _clean_parts(m.get("gemini_parts"))
            if not parts:
                parts = ([{"text": text}] if text else []) + [_call_part(c) for c in m.get("tool_calls") or []]
            contents.append({"role": "model", "parts": parts or [{"text": ""}]})
        else:
            parts = [{"text": text}, *_image_parts(m.get("images"))]
            if after_tool and len(parts) > 1:  # pictures a tool shows belong to the tool results
                contents[-1]["parts"].extend(parts)
            else:
                contents.append({"role": "user", "parts": parts})
        after_tool = role == "tool"
    return system, contents


def tool_config(tools, allow_calls=True):
    """OpenAI-style tool definitions -> the tools part of the request."""
    decls = [{"name": f["name"], "description": f.get("description", ""), "parametersJsonSchema": f.get("parameters") or {"type": "object"}}
             for f in (t.get("function") or {} for t in tools or []) if f.get("name")]
    if not decls:
        return {}
    return {"tools": [{"functionDeclarations": decls}],
            "toolConfig": {"functionCallingConfig": {"mode": "AUTO" if allow_calls else "NONE"}}}


def parse_reply(data):
    """-> {text, tool_calls, parts}"""
    cands = data.get("candidates") or [{}]
    raw = (cands[0].get("content") or {}).get("parts") or []
    calls = []
    for p in raw:
        fc = p.get("functionCall")
        if fc:
            call = {"function": {"name": fc.get("name", ""), "arguments": fc.get("args") or {}}}
            if fc.get("id"):
                call["id"] = fc["id"]
            calls.append(call)
    return {"text": "".join(p["text"] for p in raw if p.get("text") and not p.get("thought")),
            "tool_calls": calls, "parts": _clean_parts(raw) if calls else []}
