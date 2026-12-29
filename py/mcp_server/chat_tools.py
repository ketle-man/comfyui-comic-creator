"""Tools offered to the AI chat panel: an allow-list over the MCP tool registry.

The panel runs the same handlers as the MCP server (and works with the server switched off), but
local LLMs need fewer tools and much smaller results. Adding a tool to tools.py does not expose it
here; it has to be listed in CHAT_TOOL_NAMES. Only read tools are allowed: pictures and page edits
are made by the browser side of the panel, which can ask the user first (it uses call_app for finished manga pages).
"""

import asyncio
import json
import logging

from . import tools as T

logger = logging.getLogger(__name__)

CHAT_TOOL_NAMES = ("get_status", "get_queue_status", "list_assets", "list_moss_models")

MAX_CHAT_TEXT = 12_000  # characters per result
TIMEOUT = 60            # seconds per call
MAX_ASSETS = 40         # assets per result, over all folders


def _build():
    out = {}
    for name in CHAT_TOOL_NAMES:
        tool = T.TOOL_MAP[name]
        if tool["group"] != "read":
            raise ValueError(f"chat tool '{name}' must be a read tool")
        out[name] = tool
    return out


CHAT_TOOLS = _build()

# Tools the panel's own code calls after it asked the user (static/js/main/31d-ai-panel-manga.js). The model never sees
# these definitions and cannot call them by name; it gets small tools of its own instead.
APP_TOOL_NAMES = ("compose_page_layout", "moss_generate_pages", "get_moss_job", "cancel_moss_job", "letter_page", "moss_redraw_panel")


def descriptors():
    return [{k: t[k] for k in ("name", "title", "description", "inputSchema")} for t in CHAT_TOOLS.values()]


def _trim_assets(data):
    """Keep every folder name and count, but only the first MAX_ASSETS entries. -> (data, number found)"""
    folders = data.get("folders") or []
    total = sum(f.get("count") or 0 for f in folders)
    left, out = MAX_ASSETS, []
    for f in folders:
        items = f["assets"][:left]
        left -= len(items)
        if f.get("count") or len(folders) == 1:
            out.append({**f, "assets": items})
    res = {"total": total, "folders": out}
    if total > MAX_ASSETS:
        res["note"] = f"Only {MAX_ASSETS} of {total} assets are listed. Narrow with folder or search (file names)."
    return res, total


async def call(name, args, api):
    """Return {ok, text, count}. Failures are text for the model, not exceptions."""
    tool = CHAT_TOOLS.get(name)
    if tool is None:
        return {"ok": False, "text": f"Unknown tool: {name}", "count": None}
    if isinstance(args, dict):
        args = {k: v for k, v in args.items() if v is not None}  # LLMs send nulls for omitted options
    problem = T.validate(tool["inputSchema"], args)
    if problem:
        return {"ok": False, "text": f"Invalid arguments: {problem}", "count": None}
    count = None
    try:
        data = await asyncio.wait_for(tool["handler"](api, args), TIMEOUT)
        if name == "list_assets":
            data, count = _trim_assets(data)
        text = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
    except T.ToolError as e:
        return {"ok": False, "text": str(e), "count": None}
    except (TimeoutError, asyncio.TimeoutError):
        return {"ok": False, "text": f"Timed out after {TIMEOUT}s", "count": None}
    except Exception as e:  # unexpected bug: report it to the model instead of failing the chat
        logger.exception("[CCC Chat] %s crashed", name)
        return {"ok": False, "text": f"Internal error: {e}", "count": None}
    if len(text) > MAX_CHAT_TEXT:
        text = text[:MAX_CHAT_TEXT] + f"\n... [truncated: {len(text) - MAX_CHAT_TEXT} more characters]"
    return {"ok": True, "text": text, "count": count}


def _take_char_ref(d):
    """char_ref: the character reference of the MOSS-Image tab, already in the form of /api/ccc/moss/generate."""
    ref = d.pop("char_ref", None)
    if ref is not None and not isinstance(ref, dict):
        raise T.ToolError("char_ref must be an object")
    return ref


def _take_panel_art(page, refs):
    """panel_art: [{prompt, ref?}] = how to draw each panel of a page; ref is an index into the char_refs of the request."""
    art = page.pop("panel_art", None)
    if art is None:
        return None
    try:
        return [{"prompt": str(p["prompt"]), **({"char_ref": refs[p["ref"]]} if p.get("ref") is not None else {})} for p in art]
    except (KeyError, IndexError, TypeError, AttributeError):
        raise T.ToolError("panel_art must be a list of {prompt, ref}")


async def call_app(name, args, api):
    """Run one of APP_TOOL_NAMES for the panel itself. -> {ok, data} or {ok, text}"""
    if name not in APP_TOOL_NAMES:
        return {"ok": False, "text": f"Unknown tool: {name}"}
    tool = T.TOOL_MAP[name]
    try:
        args = dict(args or {})
        pages = args.get("pages")
        if isinstance(pages, list):
            args["pages"] = pages = [dict(p) if isinstance(p, dict) else p for p in pages]
        ref = _take_char_ref(args)
        refs = [_take_char_ref(p) if isinstance(p, dict) else None for p in pages or []]
        shared = args.pop("char_refs", None) or []
        arts = [_take_panel_art(p, shared) if isinstance(p, dict) else None for p in pages or []]
        if name != "compose_page_layout" and "preview" in tool["inputSchema"]["properties"]:
            args["preview"] = False
        problem = T.validate(tool["inputSchema"], args)
        if problem:
            return {"ok": False, "text": f"Invalid arguments: {problem}"}
        if ref:
            args["char_ref"] = ref
        for p, r in zip(pages or [], refs):
            if r:
                p["char_ref"] = r
        for p, art in zip(pages or [], arts):
            if art:
                p["panel_art"] = art
        return {"ok": True, "data": await tool["handler"](api, args)}
    except (T.ToolError, TypeError) as e:
        return {"ok": False, "text": str(e)}
    except Exception as e:
        logger.exception("[CCC Chat] %s crashed", name)
        return {"ok": False, "text": f"Internal error: {e}"}
