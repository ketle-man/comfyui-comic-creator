"""Tool, resource and prompt definitions for Comic Creator's built-in MCP server.

Tools that touch the server call Comic Creator's (or ComfyUI's) own HTTP API over loopback, so the same
validation (asset names, Gemini model names, localhost-only proxies ...) applies as for the web UI.
The offline helpers (script parsing, page layout, balloon fitting, OCR conversion) run comic_logic.py,
a port of the browser modules.

Groups:
  read  - never changes user data (always listed)
  run   - generates images/text, spends API credits or frees VRAM, but does not edit or delete user data
  write - adds, deletes or sends user data elsewhere (listed only when "Allow write tools" is on)
"""

import asyncio
import base64
import io
import json
import logging
import re
import time
from urllib.parse import quote, urlencode

import aiohttp

from . import comic_logic as L
from . import fonts, lettering, mask_edit, moss_pages

logger = logging.getLogger(__name__)

MAX_TEXT = 100_000  # characters per text block; larger results are cut with a note
MAX_PREVIEWS = 8
MOSS_TIMEOUT_PER_IMAGE = 900  # same as _MOSS_TIMEOUT_S in ccc.py
NB_SUBFOLDER = "cc_nanobanana"  # output/cc_nanobanana (OUTPUT_NANOBANANA_DIR)
IMAGE_TYPES = ["output", "input", "temp"]
GEMINI_THINKING = ["LOW", "MEDIUM", "HIGH", "XHIGH"]
NB_IMAGE_SIZES = ["1K", "2K", "4K"]
NB3_IMAGE_SIZES = ["1K", "2K", "4K", "8K"]   # 8K: gemini-nano-banana-3 only
NB3_MODEL = "gemini-nano-banana-3"
NB3_THINKING = ["MINIMAL", "MEDIUM", "HIGH"]


class ToolError(Exception):
    """Error shown to the model as a tool result with isError=true."""


class Blocks(list):
    """A tool result made of MCP content blocks (text and images) instead of one JSON text block."""


def text_block(text: str) -> dict:
    if len(text) > MAX_TEXT:
        text = text[:MAX_TEXT] + f"\n... [truncated: {len(text) - MAX_TEXT} more characters. Narrow the request.]"
    return {"type": "text", "text": text}


def to_text(result) -> str:
    return result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, indent=1)


def to_content(result) -> list:
    if isinstance(result, Blocks):
        return list(result)
    return [text_block(to_text(result))]


def _error_details(err: dict) -> str:
    """The cause of a CCCError response: error code, the parameters ComfyUI refused, and its own message."""
    p = err.get("error_params") or {}
    out = ""
    for f in p.get("fields") or []:
        out += f"\n- parameter '{f.get('param')}': {f.get('message')}"
        if f.get("received") is not None:
            out += f" (received: {str(f['received'])[:200]})"
    if p.get("hint"):
        out += f"\nHint: {p['hint']}"
    if err.get("error_code"):
        out += f"\n(code: {err['error_code']})"
    return out


# ── loopback client ────────────────────────────────────────────────────────

class Api:
    def __init__(self, base: str):
        self.base = base.rstrip("/")

    async def raw(self, method: str, path: str, *, query=None, body=None, timeout: float = 30):
        """-> (status, content_type, bytes). Raises ToolError on connection problems only."""
        url = self.base + path
        if query:
            q = {k: v for k, v in query.items() if v is not None and v != ""}
            if q:
                url += ("&" if "?" in url else "?") + urlencode(q)
        kw = {}
        if body is not None:
            kw["data"] = json.dumps(body, ensure_ascii=False).encode("utf-8")
            kw["headers"] = {"Content-Type": "application/json"}
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=timeout)) as s:
                async with s.request(method, url, **kw) as res:
                    return res.status, res.headers.get("Content-Type", ""), await res.read()
        except (TimeoutError, asyncio.TimeoutError):
            raise ToolError(f"Timed out after {timeout:.0f}s: {path}")
        except aiohttp.ClientError as e:
            raise ToolError(f"Request failed: {path}: {e}")

    async def request(self, method: str, path: str, *, query=None, body=None, timeout: float = 30):
        status, _, data = await self.raw(method, path, query=query, body=body, timeout=timeout)
        text = data.decode("utf-8", "replace")
        try:
            parsed = json.loads(text)
        except ValueError:
            parsed = None
        if status >= 400:
            msg = text[:800]
            if isinstance(parsed, dict):
                # Comic Creator's CCCError responses: {status, code, message, ...}
                msg = parsed.get("message") or parsed.get("error") or parsed.get("detail") or msg
                msg = str(msg) + _error_details(parsed)
            raise ToolError(f"HTTP {status} {path}: {msg}")
        return parsed if parsed is not None else {"text": text}

    def get(self, path, query=None, timeout=30):
        return self.request("GET", path, query=query, timeout=timeout)

    def post(self, path, body=None, timeout=30):
        return self.request("POST", path, body=body if body is not None else {}, timeout=timeout)

    async def view(self, ref: dict, timeout=60) -> bytes:
        if ref.get("asset"):
            return await self.asset(ref["asset"], timeout)
        if not ref.get("filename"):
            raise ToolError("An image reference needs filename (output folder) or asset (asset library)")
        status, ctype, data = await self.raw("GET", "/api/view", query={
            "filename": ref["filename"], "subfolder": ref.get("subfolder", ""), "type": ref.get("type", "output")},
            timeout=timeout)
        if status != 200:
            raise ToolError(f"Image not found: {ref.get('subfolder', '')}/{ref['filename']} ({ref.get('type', 'output')}), "
                            f"HTTP {status}")
        return data

    async def asset(self, name: str, timeout=60) -> bytes:
        """A picture of the asset library by 'folder/name' or just the name (extension and case do not matter)."""
        folders = (await self.get("/api/ccc/refresh-assets")).get("folders") or []
        want = name.replace("\\", "/").strip("/").lower()
        found, similar = [], []
        for f in folders:
            for x in f.get("assets") or []:
                full = f"{f.get('name')}/{x.get('name')}".lower()
                forms = {full, full.rsplit(".", 1)[0], full.split("/", 1)[1], full.split("/", 1)[1].rsplit(".", 1)[0]}
                if want in forms:
                    found.append(x)
                elif want.rsplit("/", 1)[-1] in full:
                    similar.append(f"{f.get('name')}/{x.get('name')}")
        pictures = [x for x in found if not str(x.get("path", "")).lower().endswith(".svg")]
        if not pictures:
            if found:
                raise ToolError(f"Asset '{name}' is an SVG; a PNG, JPEG or WebP picture is needed")
            raise ToolError(f"Asset '{name}' is not in the asset library (see list_assets)."
                            + (f" Similar names: {', '.join(similar[:5])}" if similar else ""))
        if len({x["path"] for x in pictures}) > 1:
            raise ToolError(f"Several assets are named '{name}': {', '.join(x['path'].replace('/ccc_assets/', '') for x in pictures)}. "
                            "Give folder/name.")
        status, _, data = await self.raw("GET", quote(pictures[0]["path"], safe="/%"), timeout=timeout)
        if status != 200:
            raise ToolError(f"Could not read asset '{name}': HTTP {status}")
        return data

    def view_url(self, ref: dict) -> str:
        return self.base + "/api/view?" + urlencode({"filename": ref["filename"], "subfolder": ref.get("subfolder", ""),
                                                 "type": ref.get("type", "output")})


# ── image helpers ──────────────────────────────────────────────────────────

def _shrink_image(data: bytes, max_size: int):
    """-> (base64, mime, (w, h) of the original). Keeps PNG for transparency, JPEG otherwise."""
    from PIL import Image  # bundled with ComfyUI
    im = Image.open(io.BytesIO(data))
    size = im.size
    im.thumbnail((max_size, max_size))
    out = io.BytesIO()
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        im.convert("RGBA").save(out, "PNG", optimize=True)
        mime = "image/png"
    else:
        im.convert("RGB").save(out, "JPEG", quality=85)
        mime = "image/jpeg"
    return base64.b64encode(out.getvalue()).decode("ascii"), mime, size


async def _image_block(data: bytes, max_size: int):
    b64, mime, size = await asyncio.to_thread(_shrink_image, data, max_size)
    return {"type": "image", "data": b64, "mimeType": mime}, size


def _sniff_mime(data: bytes) -> str:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


async def _refs_to_inline(api, refs):
    """[{filename, subfolder, type}] -> [{data, mime}] for the Nanobanana reference images."""
    out = []
    for ref in refs or []:
        data = await api.view(ref)
        out.append({"data": base64.b64encode(data).decode("ascii"), "mime": _sniff_mime(data)})
    return out


async def _with_previews(api, summary: dict, refs: list, preview: bool, max_size: int = 512):
    if not preview or not refs:
        return summary
    blocks = Blocks([text_block(to_text(summary))])
    for ref in refs[:MAX_PREVIEWS]:
        try:
            blk, _ = await _image_block(await api.view(ref), max_size)
            blocks.append(blk)
        except Exception as e:  # a missing preview must not hide the generation result
            blocks.append(text_block(f"(preview of {ref.get('filename')} unavailable: {e})"))
    return blocks


# ── schema helpers ─────────────────────────────────────────────────────────

def _s(desc, **kw):
    return {"type": "string", "description": desc, **kw}


def _b(desc):
    return {"type": "boolean", "description": desc}


def _i(desc, **kw):
    return {"type": "integer", "description": desc, **kw}


def _n(desc, **kw):
    return {"type": "number", "description": desc, **kw}


def _arr(desc, items=None, **kw):
    return {"type": "array", "items": items or {"type": "string"}, "description": desc, **kw}


def _obj(props=None, required=None, desc=None):
    o = {"type": "object", "properties": props or {}, "additionalProperties": False}
    if required:
        o["required"] = required
    if desc:
        o["description"] = desc
    return o


_IMAGE_REF = _obj({
    "filename": _s("File name, as returned by a generation tool"),
    "subfolder": _s("Subfolder under the ComfyUI folder (e.g. cc_moss)"),
    "type": _s("ComfyUI folder: output (default), input or temp", enum=IMAGE_TYPES),
}, ["filename"], "Image reference {filename, subfolder, type} as returned by the generation tools")

_PICTURE_REF = _obj({
    **_IMAGE_REF["properties"],
    "asset": _s("Instead of filename: a picture of the asset library, 'folder/name' or just the name (see list_assets), "
                "e.g. character/hana"),
}, None, "A picture: {filename, subfolder, type} as returned by the generation tools, or {asset} from the asset library")

_MOSS_ITEM = _obj({
    "type": _s("Element kind", enum=["panel", "character", "object", "text"]),
    "x": _n("Left edge in pixels (top-left origin)"), "y": _n("Top edge in pixels"),
    "w": _n("Width in pixels"), "h": _n("Height in pixels"),
    "caption": _s("Short English description of the element. For type=text it describes the balloon and the letters, not "
                  "the scene, e.g. 'Jagged shouting balloon' or 'Rough brush lettering without a balloon': MOSS-Image follows "
                  "it for the balloon shape and lettering style. Not used with text_mode=overlay"),
    "text": _s("Text to draw (type=text only; text items without text are dropped)"),
    "speaker": _s("type=text: who says it (used by draw_mode=panels to find the characters of a panel; not drawn)"),
    "vertical": _b("Vertical Japanese text (type=text)"),
    "palette": _arr("Up to 5 colors such as #ff0000", maxItems=5),
    "points": _s("type=panel: polygon 'x,y x,y ...' of a slanted panel, used for frame and redraw (MOSS-Image gets the box)"),
    "balloon": _s("type=text: balloon shape; none = letters directly on the picture (sound effects). text_mode=model: added to "
                  "the caption as a hint (none is not always followed); overlay: drawn exactly, default normal",
                  enum=lettering.SHAPES),
    "tail": _obj({"x": _n("x of the tip"), "y": _n("y of the tip")}, ["x", "y"],
                 "type=text: draw a balloon tail to this point (the speaker's mouth)"),
    "font_family": _s("type=text: " + " | ".join(fonts.PRESETS) + ", or with text_mode=overlay any installed font (list_fonts). "
                      "Default manga. text_mode=model hardly follows it"),
    "font_size": _n("type=text: letter height in px. text_mode=overlay: the largest size to use, it shrinks to fit the box "
                    "and to keep words in one line (default: as large as fits)", minimum=4, maximum=1000),
    "bold": _b("type=text: bold letters"),
    "color": _s("type=text: letter color #rrggbb (default black)"),
    "outline_width": _n("type=text: outline around the letters in px (default 0)", minimum=0, maximum=100),
    "outline_color": _s("type=text: outline color (default white)"),
    "balloon_color": _s("text_mode=overlay: balloon fill color (default white)"),
    "balloon_line_color": _s("text_mode=overlay: balloon line color (default black)"),
    "balloon_line_width": _n("text_mode=overlay: balloon line width in px", minimum=0.5, maximum=50),
}, ["x", "y", "w", "h"])

_FRAME = _obj({
    "border_width": _n("Panel border width in px (default 4, 0 = no border)", minimum=0, maximum=100),
    "border_color": _s("Panel border color (default #000000)"),
    "gap": _n("Distance between neighboring panels in px; moves the panel edges before drawing (default: as in items; "
              "slanted panels are kept)", minimum=0, maximum=400),
    "background": _s("Color of the page outside the panels, e.g. #ffffff, #000000 (default: what MOSS-Image drew)"),
}, None, "Draw the panel borders and the page background exactly, over the picture. Examples: newspaper strip "
         "{border_width:3, gap:12, background:'#ffffff'}; shojo {border_width:0, gap:0}; dark {gap:20, background:'#000000'}")

_CHARREF = _obj({
    "images": _arr("1-4 pictures of ONE character (face close-up + full body works best; transparent PNG is fine). "
                   "With separate_characters: one full body picture per character",
                   _obj({**_PICTURE_REF["properties"],
                         "weight": _n("Weight of this picture (default 1)", minimum=0, maximum=2)}),
                   minItems=1, maxItems=4),
    "separate_characters": _b("v4 weights only: every picture is a DIFFERENT character (2-4 people). Always describe each "
                              "person's looks and action in the prompt too, otherwise outfits and faces swap"),
    "style_image": _obj({**_PICTURE_REF["properties"],
                         "strength": _n("Style strength (default 1; high values also change faces)", minimum=0, maximum=2)},
                        None, "v4 weights only: borrow just the art style of this picture (anime-like art works best, and "
                                      "Base with 28+ steps shows it more than the 8-step DMD LoRA). Can be used without "
                                      "images; counts toward the limit of 4 pictures"),
    "adapter": _s("Weight file (default: the one list_moss_models shows)"),
    "strength": _n("Reference strength (default 1)", minimum=0, maximum=2),
    "fidelity": _n("How closely the outfit and details follow the pictures (default 1; about 0.75 lets the prompt "
                   "change the outfit)", minimum=0, maximum=1),
    "mono": _b("Black-and-white page: convert the pictures to line art + screentone first (grayscale if the nodes are "
               "missing). Also say monochrome in the prompt; color words in the prompt stay in color"),
    "mono_black_point": _n("Black point of that conversion (default 0.2; lower it when dark small items vanish)",
                           minimum=0, maximum=0.7),
}, None, "Character reference with the SnapRef Moss adapter (optional; list_moss_models tells whether it is installed and "
         "what the weights support). With PRE1 weights only one character per generation follows a reference: describe "
         "other people in the prompt. v4 weights add separate_characters and style_image.")

_LAYOUT = _obj({
    "items": _arr("Layout elements, background first", _MOSS_ITEM, maxItems=200),
    "meta": _arr("Optional style tags such as manga, monochrome", maxItems=12),
    "canvas": _s("Optional canvas label such as A4_portrait"),
    "width": _i("Canvas width the item boxes are for. The boxes are scaled when the picture gets another size", minimum=1),
    "height": _i("Canvas height the item boxes are for", minimum=1),
    "frame": _FRAME,
    "avoid": _arr("text_mode=overlay: boxes to keep free, e.g. faces you see in the finished artwork. Balloons on them are "
                  "moved within their panel (use it with letter_page)",
                  _obj({"x": _n("Left edge"), "y": _n("Top edge"), "w": _n("Width", minimum=1), "h": _n("Height", minimum=1)},
                       ["x", "y", "w", "h"]), maxItems=100),
}, None, "Box layout; when items are given the prompt becomes the layout summary. moss_layout from compose_page_layout or "
         "parse_ocr_layout can be passed as it is")



def _same_as(full, desc):
    """A nested schema that another tool already lists: clients get only the description (the tool list has to stay
    small, agents carry it in their context), the arguments are still checked against the full schema."""
    return {"type": "object", "description": desc, "_full": full}


_LAYOUT_REF = _same_as(_LAYOUT, "Same format as layout of moss_generate (items, width, height, frame); moss_layout of "
                                "compose_page_layout fits")
_CHARREF_REF = _same_as(_CHARREF, "Same format as character_reference of moss_generate")

_SCRIPT_DESC = ("Manga script: the object {pages:[{panels:[{importance, action, dialogues:[{character, text, bubbleType}]}]}]} "
                "or raw LLM text (JSON, fenced JSON, truncated JSON or line-based text)")


def _script_arg(v):
    """Accept a script object or raw text; -> normalized script or ToolError."""
    if isinstance(v, (dict, list)):
        script = L.normalize_script(v)
    else:
        parsed = L.parse_script_response(v)
        script = parsed and parsed["script"]
    if not script:
        raise ToolError("Could not read a manga script from the input (see the ccc://schema/script resource)")
    return script


# ── tool handlers: status / assets / models ────────────────────────────────

async def t_status(api, a):
    gemini, native, stats = await asyncio.gather(
        api.get("/api/ccc/nanobanana/key"), api.get("/api/ccc/nanobanana/native/status"), api.get("/system_stats"),
        return_exceptions=True)

    def key_state(r):
        return "error" if isinstance(r, Exception) else ("configured" if r.get("status") == "ok" else "not set")
    from .protocol import SERVER_INFO
    out = {
        "comic_creator_version": SERVER_INFO["version"],
        "gemini_api_key (Nanobanana, Auto tab Gemini)": key_state(gemini),
        "comfy_api_key (Nanobanana native partner node)": key_state(native),
        "ui": api.base + "/ccc",
    }
    if isinstance(stats, dict):
        sysinfo = stats.get("system") or {}
        out["comfyui"] = {"version": sysinfo.get("comfyui_version"), "python": sysinfo.get("python_version"),
                          "devices": [{"name": d.get("name"), "vram_total_mb": round((d.get("vram_total") or 0) / 2**20),
                                       "vram_free_mb": round((d.get("vram_free") or 0) / 2**20)}
                                      for d in stats.get("devices") or []]}
    return out


async def t_list_assets(api, a):
    data = await api.get("/api/ccc/refresh-assets")
    folders = data.get("folders") or []
    if a.get("folder"):
        # The app shows folder names capitalized ("Speech"), so ignore case
        folders = [f for f in folders if str(f.get("name", "")).lower() == a["folder"].lower()]
    out = []
    for f in folders:
        assets = f.get("assets") or []
        if a.get("search"):
            assets = [x for x in assets if a["search"].lower() in str(x.get("name", "")).lower()]
        out.append({"folder": f.get("name"), "count": len(assets),
                    "assets": [{"name": x.get("name"), "url": x.get("path"),
                                **({"project": x["projectPath"]} if x.get("projectPath") else {})} for x in assets]})
    return {"folders": out, "note": "URLs are relative to the ComfyUI server (e.g. /ccc_assets/speech/a.svg)."}


async def _combo(api, node, field):
    info = await api.get("/api/object_info/" + quote(node, safe=""), timeout=60)
    spec = ((info.get(node) or {}).get("input") or {})
    for group in ("required", "optional"):
        v = (spec.get(group) or {}).get(field)
        if isinstance(v, list) and v:
            if isinstance(v[0], list):
                return v[0]
            if v[0] == "COMBO" and len(v) > 1 and isinstance(v[1], dict):
                return v[1].get("options") or []
    return []


async def _moss_models(api):
    unets, clips, vaes, loras, samplers, scheds, clip_types = await asyncio.gather(
        _combo(api, "UNETLoader", "unet_name"), _combo(api, "CLIPLoader", "clip_name"), _combo(api, "VAELoader", "vae_name"),
        _combo(api, "LoraLoaderModelOnly", "lora_name"), _combo(api, "KSampler", "sampler_name"),
        _combo(api, "KSampler", "scheduler"), _combo(api, "CLIPLoader", "type"))
    # Same choices as loadModelLists() in static/js/moss.js
    moss_unets = [n for n in unets if re.search(r"moss", n, re.I)]
    qwen_clips = [n for n in clips if re.search(r"qwen3\.5", n, re.I)]
    flux2_vaes = [n for n in vaes if re.search(r"flux2", n, re.I)]

    def pick(lst, rx, fallback=None):
        return next((n for n in lst if re.search(rx, n, re.I)), fallback)
    unet_list = moss_unets or unets
    clip_list = qwen_clips or clips
    vae_list = flux2_vaes or vaes
    return {
        "moss_supported": "moss_image" in clip_types,
        "defaults": {
            "unet": pick(unet_list, r"moss_image_sft", unet_list[0] if unet_list else None),
            "clip": pick(clip_list, r"w4a8_gptq|moss", pick(clip_list, r"^(?!.*(flux3|qwen_image)).*$", clip_list[0] if clip_list else None)),
            "vae": pick(vaes, r"^flux2-vae\.safetensors$", pick(vaes, r"flux2")),
            "sampler": "euler", "scheduler": "simple", "steps": 50, "cfg": 3.0,
        },
        "unet": unet_list, "clip": clip_list, "vae": vae_list,
        "lora": [n for n in loras if re.search(r"moss", n, re.I)],
        "samplers": samplers, "schedulers": scheds,
    }


async def _charref_status(api):
    try:
        st = await api.get("/api/ccc/moss/char-ref/status")
    except ToolError as e:
        return {"available": False, "reason": str(e)}
    out = {"available": bool(st.get("available") and st.get("adapter")), "adapter": st.get("adapter"),
           "mono_conversion": st.get("mono"), "max_images": st.get("max_images", 4),
           "adapters": [{"name": i["name"], "separate_characters": i["multi"], "style_image": i["style"]}
                        for i in st.get("adapter_info") or [] if i.get("usable")]}
    if not st.get("available"):
        out["reason"] = "The SnapRef Moss custom node (ComfyUI-SnapRef-Moss) is not installed."
    elif not st.get("adapter"):
        out["reason"] = "No SnapRef Moss weights in models/snapref_moss/."
    return out


async def t_list_moss_models(api, a):
    models, charref = await asyncio.gather(_moss_models(api), _charref_status(api))
    return {**models, "character_reference": charref}


async def t_list_gemini_models(api, a):
    data = await api.get("/api/ccc/nanobanana/models", timeout=30)
    text, image = [], []
    for m in data.get("models") or []:
        name = str(m.get("name") or "").replace("models/", "", 1)
        methods = m.get("supportedGenerationMethods") or []
        if not name.startswith("gemini-") and "imagen" not in name:
            continue
        if re.search(r"image|imagen", name, re.I):
            image.append(name)
        elif "generateContent" in methods and not re.search(
                r"tts|audio|live|embedding|robotics|computer-use|aqa", name, re.I):
            text.append(name)
    return {"text_models": sorted(text, reverse=True), "image_models": sorted(image, reverse=True),
            "native_node_models": ["Gemini Nano Banana 2.1", "Nano Banana 2 (Gemini 3.1 Flash Image)", "Nano Banana 2 Lite"]}


async def t_nb_history(api, a):
    data = await api.get("/api/ccc/nanobanana/history")
    entries = [e for e in (data.get("entries") or []) if "parse_error" not in e]
    if a.get("search"):
        q = a["search"].lower()
        entries = [e for e in entries if q in str(e.get("prompt", "")).lower() or q in str(e.get("model", "")).lower()]
    entries = list(reversed(entries))
    limit = a.get("limit", 20)
    for e in entries:
        e["images"] = [{"filename": f, "subfolder": NB_SUBFOLDER, "type": "output"} for f in e.pop("filenames", []) or []]
    return {"total": len(entries), "returned": min(limit, len(entries)), "entries": entries[:limit]}


async def t_queue(api, a):
    q = await api.get("/api/queue")

    def ids(lst):
        return [item[1] for item in lst or [] if isinstance(item, list) and len(item) > 1]
    return {"running": ids(q.get("queue_running")), "pending": ids(q.get("queue_pending"))}


async def t_get_image(api, a):
    ref = {k: a[k] for k in ("filename", "subfolder", "type") if k in a}
    data = await api.view(ref)
    info = moss_pages.with_location(api, ref)
    if a.get("original"):
        from PIL import Image
        with Image.open(io.BytesIO(data)) as im:
            size, mime = im.size, Image.MIME.get(im.format, "image/png")
        if len(data) > moss_pages.MAX_ORIGINAL_BYTES:
            raise ToolError(f"The file has {len(data) / 2**20:.0f} MB, too large to return. Use url or path instead: {to_text(info)}")
        blk = {"type": "image", "data": base64.b64encode(data).decode("ascii"), "mimeType": mime}
    else:
        blk, size = await _image_block(data, a.get("max_size", 1024))
    return Blocks([text_block(to_text({**info, "width": size[0], "height": size[1], "bytes": len(data)})), blk])


# ── offline helpers ────────────────────────────────────────────────────────

async def t_parse_script(api, a):
    parsed = L.parse_script_response(a["raw"])
    if not parsed:
        raise ToolError("Could not parse the input into a manga script")
    script = parsed["script"]
    out = {"method": parsed["method"],
           "stats": {"pages": len(script["pages"]), "panels": sum(len(p["panels"]) for p in script["pages"])},
           "script": script}
    if a.get("include_text", True):
        out["text"] = L.script_to_text(script)
    return out


def _balloon_out(text, shape, plan, vertical):
    """One planned balloon for the tool output, with the lines the editor will draw (after kinsoku)."""
    lines = L.balloon_text_lines(text, plan["rx"], plan["ry"], shape, plan["fontSizePt"], vertical)
    return {"text": text, "shape": shape, **{k: (round(v, 1) if isinstance(v, float) else v) for k, v in plan.items()},
            "lines": lines}


def _balloon_preview(svg, panels, vertical):
    """Draw the planned balloons (and their text) over the template SVG, for a visual check only."""
    extra = []
    for p in panels:
        for b in p["balloons"]:
            cx, cy, rx, ry = b["cx"], b["cy"], b["rx"], b["ry"]
            if b["shape"] == "caption":
                extra.append(f'  <rect x="{cx - rx:.0f}" y="{cy - ry:.0f}" width="{rx * 2:.0f}" height="{ry * 2:.0f}" '
                             f'fill="#fff" stroke="#000" stroke-width="20"/>')
            else:
                dash = ' stroke-dasharray="60,40"' if b["shape"] == "thought" else ""
                width = 40 if b["shape"] == "bomb" else 20
                extra.append(f'  <ellipse cx="{cx:.0f}" cy="{cy:.0f}" rx="{rx:.0f}" ry="{ry:.0f}" fill="#fff" '
                             f'stroke="#000" stroke-width="{width}"{dash}/>')
            fs = L.js_round(b["fontSizePt"] * L.PT_TO_SVG)
            lines = b["lines"]
            lh = fs * 1.4
            for i, ln in enumerate(lines):
                esc = ln.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                if vertical:
                    x = cx + (len(lines) - 1) * lh / 2 - i * lh
                    extra.append(f'  <text x="{x:.0f}" y="{cy:.0f}" font-size="{fs}" writing-mode="vertical-rl" '
                                 f'text-anchor="middle" dominant-baseline="central">{esc}</text>')
                else:
                    y = cy - (len(lines) - 1) * lh / 2 + i * lh
                    extra.append(f'  <text x="{cx:.0f}" y="{y:.0f}" font-size="{fs}" text-anchor="middle" '
                                 f'dominant-baseline="central">{esc}</text>')
    return svg.replace("</svg>", "\n".join(extra) + "\n</svg>")


def _compose_moss_layout(page, built, w, h, a):
    """The same page for moss_generate: panels and balloons in pixels. Balloons are planned again, because letters need
    more pixels than the print size gives them."""
    cw = moss_pages._round16(a.get("canvas_width", 1024))
    ch = moss_pages._round16(round(cw * h / w))
    sx, sy = cw / w, ch / h
    vertical = a.get("vertical", True)
    pt = (a.get("moss_font_size") or cw * 0.027) / sx / L.PT_TO_SVG
    panels, texts = [], []
    for panel, pts in zip(page["panels"], built["polygons"]):
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        bbox = {"x": min(xs), "y": min(ys), "width": max(xs) - min(xs), "height": max(ys) - min(ys)}
        it = {"type": "panel", "x": round(bbox["x"] * sx), "y": round(bbox["y"] * sy), "w": round(bbox["width"] * sx),
              "h": round(bbox["height"] * sy), "caption": panel["action"]}
        if any(min(abs(x - bbox["x"]), abs(x - bbox["x"] - bbox["width"])) > 1 or
               min(abs(y - bbox["y"]), abs(y - bbox["y"] - bbox["height"])) > 1 for x, y in pts):
            it["points"] = " ".join(f"{x * sx:.0f},{y * sy:.0f}" for x, y in pts)
        panels.append(it)
        dialogues = [d for d in panel["dialogues"] if d["text"]]
        shapes = [L.bubble_type_to_balloon_shape(d["bubbleType"]) for d in dialogues]
        plan = L.plan_panel_balloons(bbox, [{"text": d["text"], "shapeType": s} for d, s in zip(dialogues, shapes)], pt,
                                     vertical=vertical, reading_order=a.get("reading_order", "rtl"))
        for d, s, b in zip(dialogues, shapes, plan):
            texts.append({"type": "text", "x": round((b["cx"] - b["rx"]) * sx), "y": round((b["cy"] - b["ry"]) * sy),
                          "w": round(b["rx"] * 2 * sx), "h": round(b["ry"] * 2 * sy), "text": d["text"], "vertical": vertical,
                          "balloon": s, **({"speaker": d["character"]} if d.get("character") else {})})
    return {"width": cw, "height": ch, "items": panels + texts}


async def t_compose_page(api, a):
    script = _script_arg(a["script"])
    n = a.get("page", 1)
    if n > len(script["pages"]):
        raise ToolError(f"The script has {len(script['pages'])} page(s); page {n} does not exist")
    page = script["pages"][n - 1]
    w, h = a.get("page_width", 18200), a.get("page_height", 25700)
    m = a.get("margin", 0)
    margins = tuple(a.get(k, m) for k in ("margin_top", "margin_bottom", "margin_left", "margin_right"))
    reading = a.get("reading_order", "rtl")
    built = L.build_page_layout(page, w, h, margins, a.get("gap", 200), a.get("stroke_width", 60),
                                a.get("style", "balanced"), reading, a.get("seed", "auto-layout"))
    vertical = a.get("vertical", True)
    panels = []
    for i, (panel, pts) in enumerate(zip(page["panels"], built["polygons"])):
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        bbox = {"x": min(xs), "y": min(ys), "width": max(xs) - min(xs), "height": max(ys) - min(ys)}
        dialogues = [d for d in panel["dialogues"] if d["text"]]
        items = [{"text": d["text"], "shapeType": L.bubble_type_to_balloon_shape(d["bubbleType"])} for d in dialogues]
        plan = L.plan_panel_balloons(bbox, items, a.get("font_size_pt", 80), vertical=vertical, reading_order=reading)
        panels.append({
            "id": f"panel_{i + 1}", "importance": panel["importance"], "action": panel["action"],
            "points": L.points_str(pts), "bbox": {k: round(v, 1) for k, v in bbox.items()},
            "balloons": [{"character": d["character"], **_balloon_out(d["text"], it["shapeType"], p, vertical)}
                         for d, it, p in zip(dialogues, items, plan)],
        })
    out = {"page": n, "pages_in_script": len(script["pages"]), "page_size": {"width": w, "height": h, "unit": "0.01 mm"},
           "template_svg": built["svg"], "panels": panels,
           "how_to_use": "Save template_svg as a .svg file and import it in Comic Creator: Page tab > Template > "
                         "'Create template from SVG'. Balloon positions use the same units (fontSizePt is in pt). To draw the page, "
                         "pass moss_layout as layout to moss_generate or moss_generate_pages (translate the panel captions to "
                         "English first; add character items if needed)."}
    out["moss_layout"] = _compose_moss_layout(page, built, w, h, a)
    if a.get("include_preview"):
        out["preview_svg"] = _balloon_preview(built["svg"], panels, vertical)
    return out


async def t_fit_balloons(api, a):
    items = [{"text": it["text"], "shapeType": it.get("shape", "normal")} for it in a["items"] if it.get("text")]
    plan = L.plan_panel_balloons(a["bbox"], items, a.get("max_font_pt", 80), a.get("min_font_pt"),
                                 a.get("vertical", True), a.get("reading_order", "rtl"), a.get("line_height_mult", 1.4))
    vertical = a.get("vertical", True)
    return {"balloons": [_balloon_out(it["text"], it["shapeType"], p, vertical) for it, p in zip(items, plan)],
            "note": "Coordinates are in the bbox's units. Sizes assume Comic Creator's page units (1 unit = 0.01 mm, "
                    "1 pt = 3.528 units); horizontal text width is estimated (full-width 1 em, half-width 0.55 em). "
                    "lines = how the editor wraps the text in that balloon (with Japanese line-breaking rules)."}


async def t_parse_ocr(api, a):
    iw, ih = a.get("image_width", 0), a.get("image_height", 0)
    ocr = L.parse_ocr_output(a.get("ocr_raw", ""))
    vlm = L.parse_layout_output(a.get("layout_raw", ""), iw, ih)
    if not ocr and not vlm:
        raise ToolError("No boxes found. ocr_raw expects LightOnOCR lines like ![text](x1,y1,x2,y2) ...; layout_raw a "
                        "JSON array of {label, box_2d:[ymin,xmin,ymax,xmax]} (0-1000)")
    boxes = L.merge_detections(ocr, vlm)
    aspect = iw / ih if iw > 0 and ih > 0 else 1
    items = L.to_moss_items(boxes, aspect, a.get("use_containers", True))
    cw = a.get("canvas_width") or iw or 1024
    ch = a.get("canvas_height") or ih or round(cw / aspect)
    moss = []
    for it in items:
        x, y = min(max(it["x1"] * cw, 0), cw - 8), min(max(it["y1"] * ch, 0), ch - 8)
        moss.append({"type": it["type"], "x": round(x), "y": round(y),
                     "w": round(min((it["x2"] - it["x1"]) * cw, cw - x)), "h": round(min((it["y2"] - it["y1"]) * ch, ch - y)),
                     "caption": it["caption"], **({"text": it["text"], "vertical": it["vertical"]} if it["type"] == "text" else {})})
    return {"boxes": [{k: (round(v, 4) if isinstance(v, float) else v) for k, v in b.items()} for b in boxes],
            "text": L.collect_text(boxes),
            "moss_layout": {"width": cw, "height": ch, "items": moss},
            "note": "Box coordinates are 0-1 (top-left origin). moss_layout can be passed to moss_generate as "
                    "layout."}


# ── generation ─────────────────────────────────────────────────────────────

async def t_moss_layout_prompt(api, a):
    lay, w, h = moss_pages.normalize(a.get("layout"), a.get("width"), a.get("height"))
    r = await api.post("/api/ccc/moss/layout-prompt", {
        "prompt": a.get("prompt", ""), "width": w, "height": h,
        "layout": moss_pages.model_layout(lay, a.get("text_mode") == "overlay")})
    return {"prompt": r.get("prompt"), "width": w, "height": h}


async def _char_ref_body(api, cr):
    """character_reference -> char_ref of /api/ccc/moss/generate"""
    imgs = cr.get("images") or []
    style = cr.get("style_image")
    if not imgs and not style:
        raise ToolError("character_reference needs images (1-4 pictures) or style_image.")
    if len(imgs) + (1 if style else 0) > 4:
        raise ToolError("character_reference takes at most 4 pictures in all (images + style_image).")
    inline = await _refs_to_inline(api, imgs + ([style] if style else []))
    body = {"images": [{**im, "weight": ref.get("weight", 1.0)} for im, ref in zip(inline, imgs)],
            "separate": bool(cr.get("separate_characters")),
            **{k: cr[k] for k in ("strength", "fidelity", "mono", "mono_black_point", "adapter") if k in cr}}
    if style:
        body["style"] = {**inline[-1], "strength": style.get("strength", 1.0)}
    return body


async def t_moss_generate(api, a):
    summary, previews = await moss_pages.generate(api, a)
    return await _with_previews(api, summary, previews, a.get("preview", True))


async def t_nb_generate(api, a):
    body = {k: a[k] for k in ("prompt", "negative_prompt", "model", "width", "height", "num_images", "image_size",
                              "thinking_level", "background", "task") if k in a}
    mask = a.get("mask")
    body.setdefault("model", NB3_MODEL if mask is not None else "gemini-3.1-flash-lite-image")
    body.setdefault("prompt", "")
    big = body.get("image_size") in ("4K", "8K") or body.get("thinking_level") == "HIGH" or body.get("task")
    if a.get("reference_images"):
        body["images"] = await _refs_to_inline(api, a["reference_images"])
    mask_req = None
    if mask is not None:
        if body["model"] != NB3_MODEL or body.get("task"):
            raise ToolError(f"mask works only with model {NB3_MODEL} and without task.")
        if not body.get("images"):
            raise ToolError("mask needs the picture to edit as the first item of reference_images.")
        if not body["prompt"].strip():
            raise ToolError("mask needs a prompt that says what to change in the masked area.")
        if not mask.get("areas") and not mask.get("image"):
            raise ToolError("mask needs areas or image.")
        mask_data = await api.view(mask["image"]) if mask.get("image") else None
        try:
            mask_req = await asyncio.to_thread(mask_edit.build_request, base64.b64decode(body["images"][0]["data"]),
                                               mask.get("areas"), mask_data)
        except (mask_edit.MaskError, OSError) as e:
            raise ToolError(f"Could not prepare the mask: {e}")
        body["images"][0], body["mask"] = mask_req.base, mask_req.mask
        body["width"], body["height"] = mask_req.width, mask_req.height
        big = True
    r = await api.post("/api/ccc/nanobanana/generate", body, timeout=(320 if big else 150) * a.get("num_images", 1) + 30)
    images = r.get("images") or []
    if mask_req:
        images = [await asyncio.to_thread(mask_edit.apply_result, b64, mask_req, mask.get("keep_outside", True))
                  for b64 in images]
    if not images:
        raise ToolError("Gemini returned no image (the prompt may have been refused). Try rephrasing it.")
    refs = []
    for b64 in images:
        saved = await api.post("/api/ccc/save-nanobanana-image", {"image": b64})
        refs.append({"filename": str(saved.get("url", "")).rsplit("/", 1)[-1], "subfolder": NB_SUBFOLDER, "type": "output"})
    svg_files = []
    for i, b64 in enumerate(r.get("svgs") or []):   # task=svg_layering: the layered SVG itself (one <g id="layer-*"> per layer)
        name = f"nanobanana_layers_{int(time.time() * 1000)}_{i}.svg"
        await api.post("/api/ccc/save-nanobanana-image", {"image": b64, "filename": name})
        svg_files.append(name)
    try:  # same record the Nanobanana tab writes (output/cc_nanobanana/history.jsonl)
        await api.post("/api/ccc/nanobanana/history/append", {
            "engine": "gemini", "model": body["model"], "width": body.get("width", 1024), "height": body.get("height", 1024),
            "image_size": body.get("image_size", ""), "thinking_level": body.get("thinking_level", ""),
            "background": body.get("background", ""), "task": body.get("task") or ("mask_edit" if mask_req else ""),
            "filenames": [r_["filename"] for r_ in refs] + svg_files,
            "prompt": body["prompt"], "negative_prompt": body.get("negative_prompt", "")})
    except ToolError as e:
        logger.warning("[CCC MCP] history append failed: %s", e)
    summary = {"images": refs, "model": body["model"]}
    if svg_files:
        summary["layered_svg"] = [{"filename": n, "subfolder": NB_SUBFOLDER, "type": "output"} for n in svg_files]
    return await _with_previews(api, summary, refs, a.get("preview", True))


async def t_nb_native_generate(api, a):
    body = {k: a[k] for k in ("prompt", "negative_prompt", "model", "width", "height", "num_images", "image_size", "seed")
            if k in a}
    if a.get("reference_images"):
        body["images"] = await _refs_to_inline(api, a["reference_images"])
    r = await api.post("/api/ccc/nanobanana/native/generate", body, timeout=320 * a.get("num_images", 1) + 30)
    refs = [{"filename": im["filename"], "subfolder": im.get("subfolder", ""), "type": im.get("type", "output")}
            for im in r.get("images") or []]
    summary = {"images": refs, **{k: r.get(k) for k in ("model", "seed", "resolution", "aspect_ratio", "prompt_ids")}}
    return await _with_previews(api, summary, refs, a.get("preview", True))


# Models the default pick must skip: Interactions-API-only (omni), image models without "image" in the name
# (nano-banana), and previews / lite / special-purpose variants.
_GEMINI_DEFAULT_SKIP = re.compile(r"omni|nano-banana|preview|lite|transcribe|customtools|exp", re.I)
_GEMINI_PREFERRED = ("gemini-flash-latest", "gemini-3.5-flash")


async def _default_gemini_text_models(api):
    """Ordered candidates for the default Gemini text model (first one that answers wins)."""
    models = (await t_list_gemini_models(api, {}))["text_models"]
    usable = [m for m in models if not _GEMINI_DEFAULT_SKIP.search(m)]
    picks = [m for m in _GEMINI_PREFERRED if m in usable]
    picks += [m for m in usable if re.search(r"flash", m) and m not in picks]
    picks += [m for m in usable if m not in picks]
    if not picks:
        raise ToolError("No Gemini text model available")
    return picks[:4]


async def _chat(api, a, messages, json_mode=False):
    backend = a.get("backend", "gemini")
    if backend == "gemini":
        body = {"messages": messages, "json": bool(a.get("json", json_mode))}
        for k in ("temperature", "max_tokens", "thinking_level"):
            if k in a:
                body[k] = a[k]
        if a.get("model"):
            r = await api.post("/api/ccc/auto/gemini-text", {**body, "model": a["model"]}, timeout=620)
            return r.get("text", ""), a["model"]
        candidates = await _default_gemini_text_models(api)
        for i, model in enumerate(candidates):
            try:
                r = await api.post("/api/ccc/auto/gemini-text", {**body, "model": model}, timeout=620)
                return r.get("text", ""), model
            except ToolError as e:
                # a model this endpoint cannot call (e.g. Interactions API only, retired): try the next one
                if i == len(candidates) - 1 or not re.search(
                        r"Interactions API|not found|not supported|NOT_FOUND|INVALID_ARGUMENT", str(e), re.I):
                    raise
                logger.warning("[CCC MCP] default Gemini model %s failed, trying the next one: %s", model, e)
    if not a.get("model"):
        raise ToolError("backend=local needs model (the model name your local server uses)")
    payload = {"model": a["model"], "messages": messages, "stream": False}
    if "temperature" in a:
        payload["temperature"] = a["temperature"]
    if "max_tokens" in a:
        payload["max_tokens"] = a["max_tokens"]
    r = await api.post("/api/ccc/auto/unsloth-proxy", {
        "baseUrl": a.get("base_url", "http://127.0.0.1:11434"), "path": "/v1/chat/completions", "method": "POST",
        "payload": payload}, timeout=200)
    try:
        return r["choices"][0]["message"]["content"] or "", a["model"]
    except (KeyError, IndexError, TypeError):
        raise ToolError(f"Unexpected reply from the local server: {to_text(r)[:300]}")


async def t_generate_text(api, a):
    messages = a.get("messages") or []
    if a.get("prompt"):
        messages = messages + [{"role": "user", "content": a["prompt"]}]
    if a.get("system"):
        messages = [{"role": "system", "content": a["system"]}] + messages
    if not any(m.get("role") != "system" for m in messages):
        raise ToolError("Give prompt or messages")
    text, model = await _chat(api, a, messages)
    return {"model": model, "text": text}


async def t_write_story(api, a):
    msgs = L.build_story_messages(a["theme"], a.get("page_count", 2), a.get("lang", "ja"))
    text, model = await _chat(api, a, msgs)
    return {"model": model, "story": text.strip(),
            "next": "Pass this story to write_manga_script to break it into pages and panels."}


async def t_write_script(api, a):
    msgs = L.build_script_messages(a["story"], a.get("theme", ""), a.get("page_count", 2), a.get("lang", "ja"))
    text, model = await _chat(api, a, msgs, json_mode=True)
    parsed = L.parse_script_response(text)
    if not parsed:
        raise ToolError(f"The model's reply could not be read as a script. Raw reply:\n{text[:3000]}")
    return {"model": model, "parse_method": parsed["method"], "script": parsed["script"],
            "text": L.script_to_text(parsed["script"]),
            "next": "compose_page_layout turns each page into a panel template; moss_generate draws panels."}


async def t_vram(api, a):
    body = {"mode": a.get("mode", "auto"), "target_gb": a.get("target_gb", 8)}
    if a.get("urls"):
        body["urls"] = a["urls"]
    return await api.post("/api/ccc/vram/prepare", body, timeout=120)


# ── write group ────────────────────────────────────────────────────────────

async def t_save_asset(api, a):
    if bool(a.get("svg")) == bool(a.get("image")):
        raise ToolError("Give exactly one of svg or image")
    body = {"group": a["group"]}
    if a.get("filename"):
        body["filename"] = a["filename"]
    if a.get("svg"):
        body["svg"] = a["svg"]
    else:
        data = await api.view(a["image"])
        body["image"] = f"data:{_sniff_mime(data)};base64," + base64.b64encode(data).decode("ascii")
    r = await api.post("/api/ccc/save-group-asset", body, timeout=60)
    return {"saved": "/" + str(r.get("path", "")).lstrip("/"),
            "note": "Reload the asset panel in Comic Creator to see it."}


async def t_delete_asset(api, a):
    await api.post("/api/ccc/delete-asset", {"folder": a["folder"], "name": a["name"]})
    return {"deleted": f"{a['folder']}/{a['name']}"}


async def t_eagle_add(api, a):
    body = {"url": api.view_url(a["image"]), "name": a.get("name") or a["image"]["filename"], "tags": a.get("tags", [])}
    if a.get("eagle_url"):
        body["eagleUrl"] = a["eagle_url"]
    return await api.post("/api/ccc/eagle/add", body, timeout=30)


# ── registry ───────────────────────────────────────────────────────────────

def _tool(name, title, group, description, schema, handler, **ann):
    annotations = {"title": title, "readOnlyHint": group == "read"}
    if group != "read":
        annotations["destructiveHint"] = bool(ann.pop("destructive", False))
    annotations.update(ann)
    return {"name": name, "title": title, "group": group, "description": description,
            "inputSchema": schema, "annotations": annotations, "handler": handler}


_LIMIT = lambda d: _i(f"Maximum results to return (default {d})", minimum=1, maximum=500)
_PREVIEW = _b("Attach small previews (512 px) of the generated images (default true)")
_WAIT = _i("Wait up to this many seconds for the job to finish before answering (0-300, default 0)", minimum=0, maximum=300)
_TEXT_MODE = _s("model (default): MOSS-Image draws the text. overlay: MOSS-Image draws the picture without text, then Comic Creator "
                "draws frames, balloons and text over it with real fonts: always exact, and it can be corrected later with "
                "letter_page", enum=["model", "overlay"])
_MOSS_COMMON = {
    "text_mode": _TEXT_MODE,
    "psd": _b("text_mode=overlay: also save a PSD with the artwork, borders, every balloon and every text on separate layers"),
    "verify_text": _b("text_mode=model: read the drawn text back with a local OCR model (Ollama) and redraw the panels where it "
                      "is wrong"),
    "text_retries": _i("verify_text: how often a wrong panel is redrawn (default 1, 0 = only check)", minimum=0, maximum=3),
    "min_score": _n("Similarity (0-1) from which a text counts as correct (default 0.85)", minimum=0.1, maximum=1),
    "ocr_model": _s("Ollama OCR model for the text check (default: chosen automatically)"),
    "negative_prompt": _s("Negative prompt (no effect at cfg 1)"),
    "unet": _s("Diffusion model (default: from list_moss_models)"), "clip": _s("Text encoder"), "vae": _s("VAE"),
    "steps": _i("Steps (default 50)", minimum=1, maximum=150), "cfg": _n("CFG (default 3)", minimum=0, maximum=30),
    "sampler": _s("Sampler (default euler)"), "scheduler": _s("Scheduler (default simple)"),
    "lora": _s("Optional MOSS LoRA"), "lora_strength": _n("LoRA strength (default 1)", minimum=-2, maximum=2),
    "slg": _b("Skip-layer guidance (only matters when cfg > 1)"),
    "enhance_prompt": _b("Let the text encoder expand a short prompt (ignored with a layout)"),
    "character_reference": _CHARREF, "preview": _PREVIEW,
}
_REFS = _arr("Reference images for image-to-image editing (e.g. a moss_generate result)", _PICTURE_REF, maxItems=4)
_MASK = _obj({
    "areas": _arr("Areas to change, as fractions (0-1) of the picture, top-left origin. Several areas are combined",
                  _obj({"x": _n("Left edge", minimum=0, maximum=1), "y": _n("Top edge", minimum=0, maximum=1),
                        "w": _n("Width", minimum=0, maximum=1), "h": _n("Height", minimum=0, maximum=1),
                        "shape": _s("rect (default) or ellipse", enum=["rect", "ellipse"])}, ["x", "y", "w", "h"]),
                  minItems=1, maxItems=50),
    "image": _obj(_PICTURE_REF["properties"], None, "Mask picture instead of (or in addition to) areas: white = "
                  "change, black = keep, same shape as the picture to edit"),
    "keep_outside": _b("Keep the original picture, at its original size, outside the masked area (default true)"),
}, None, "gemini-nano-banana-3 only: mask edit. Redraws only the masked area of the FIRST reference image as the prompt "
         "says; the other reference images are used as references. width/height are ignored. Mark the area a little larger "
         "than the thing to change.")
_LLM = {
    "backend": _s("gemini (Gemini API key on the server, default) or local (an OpenAI-compatible server on localhost: "
                  "Ollama, Unsloth, LM Studio)", enum=["gemini", "local"]),
    "model": _s("Model name. gemini: optional (default: gemini-flash-latest or another stable flash model). local: required"),
    "base_url": _s("local only: server URL on localhost (default http://127.0.0.1:11434 = Ollama)"),
    "temperature": _n("Sampling temperature", minimum=0, maximum=2),
    "max_tokens": _i("Maximum output tokens", minimum=1, maximum=65536),
    "thinking_level": _s("Gemini 4 only: thinking level", enum=GEMINI_THINKING),
}
_NB_COMMON = {
    "prompt": _s("What to draw"), "negative_prompt": _s("What to avoid"),
    "width": _i("Width; only the aspect ratio is used (default 1024)", minimum=64, maximum=8192),
    "height": _i("Height; only the aspect ratio is used (default 1024)", minimum=64, maximum=8192),
    "num_images": _i("Images to generate (1-4, default 1)", minimum=1, maximum=4),
    "image_size": _s("Output resolution 1K/2K/4K (default 1K)", enum=NB_IMAGE_SIZES),
    "reference_images": _REFS, "preview": _PREVIEW,
}

TOOLS = [
    _tool("get_status", "Comic Creator Status", "read",
          "Comic Creator version, whether the Gemini / Comfy API keys are set (never the keys), ComfyUI version and VRAM.",
          _obj(), t_status),
    _tool("list_assets", "List Assets", "read",
          "Asset library (assets/<folder>/: speech balloons, effects, characters, saved groups and images).",
          _obj({"folder": _s("Only this folder (e.g. speech, effect, group, image)"), "search": _s("Filter by file name")}),
          t_list_assets),
    _tool("list_moss_models", "List MOSS-Image Models", "read",
          "Diffusion models, text encoders, VAEs, LoRAs, samplers and schedulers usable by moss_generate, plus the "
          "defaults Comic Creator picks and whether this ComfyUI supports MOSS-Image.", _obj(), t_list_moss_models),
    _tool("list_gemini_models", "List Gemini Models", "read",
          "Gemini models available to the server's API key (text models for generate_text, image models for "
          "nanobanana_generate) and the model names of the native partner node.", _obj(), t_list_gemini_models,
          openWorldHint=True),
    _tool("get_nanobanana_history", "Nanobanana History", "read",
          "Nanobanana generation history (newest first): prompt, model, size and image references.",
          _obj({"search": _s("Filter by prompt or model"), "limit": _LIMIT(20)}), t_nb_history),
    _tool("get_queue_status", "ComfyUI Queue", "read", "Prompt IDs running and waiting in the ComfyUI queue.",
          _obj(), t_queue),
    _tool("get_output_image", "View Image", "read",
          "Return an image from the ComfyUI output/input/temp folder so you can look at it (scaled down to max_size, or the "
          "original file with original=true), with its URL and its path on the ComfyUI machine.",
          _obj({"filename": _s("File name"), "subfolder": _s("Subfolder (e.g. cc_moss, cc_nanobanana)"),
                "type": _s("Folder (default output)", enum=IMAGE_TYPES),
                "max_size": _i("Longest side in pixels (default 1024)", minimum=64, maximum=2048),
                "original": _b("Return the untouched file at full size (up to 20 MB) instead of a scaled copy")}, ["filename"]),
          t_get_image),
    _tool("list_fonts", "List Fonts", "read",
          "Fonts installed on the ComfyUI machine for text_mode=overlay and letter_page: which font each preset "
          "(manga, gothic, mincho, rounded, handwritten, pop, brush) uses, and the font families.",
          _obj({"search": _s("Filter by name"), "japanese_only": _b("Only fonts with Japanese characters (default true)"),
                "limit": _LIMIT(100)}), moss_pages.t_list_fonts),
    _tool("parse_manga_script", "Parse Manga Script", "read",
          "Normalize a manga script (JSON, fenced or truncated JSON, or line-based Japanese/English text) into "
          "Comic Creator's script format, the same way the Auto tab does. Runs offline. Line format: '1ページ' / "
          "'page 1' starts a page; 'コマ1: action' or 'panel 1: action' starts a panel (optionally 'コマ1（重要度: 高）'); "
          "dialogue as 名前「セリフ」, 「セリフ」 or 名前「セリフ」(叫び|心の声|ナレーション); also key lines such as "
          "'描写: …', 'セリフ: …', '話者: …', 'タイプ: …', '重要度: …'.",
          _obj({"raw": _s("Script text"), "include_text": _b("Also return a readable text version (default true)")}, ["raw"]),
          t_parse_script),
    _tool("compose_page_layout", "Compose Page Layout", "read",
          "Split one script page into panels the same way as the Auto tab's auto layout (reading order kept, area by "
          "importance), and plan speech balloons for each panel's dialogue. Returns a template SVG for Comic Creator "
          "(Page tab > Template > Create template from SVG), the balloon positions, and moss_layout: the same page in pixels, "
          "ready to pass as layout to moss_generate. Runs offline.",
          _obj({"script": {"type": ["object", "string"], "description": _SCRIPT_DESC},
                "page": _i("Page number, from 1 (default 1)", minimum=1),
                "page_width": _i("Page width in 0.01 mm (default 18200 = B5)", minimum=200, maximum=200000),
                "page_height": _i("Page height in 0.01 mm (default 25700 = B5)", minimum=200, maximum=200000),
                "margin": _n("Outer margin on all sides in 0.01 mm (default 0)", minimum=0),
                "margin_top": _n("Top margin (overrides margin)", minimum=0),
                "margin_bottom": _n("Bottom margin (overrides margin)", minimum=0),
                "margin_left": _n("Left margin (overrides margin)", minimum=0),
                "margin_right": _n("Right margin (overrides margin)", minimum=0),
                "gap": _n("Gap between panels in 0.01 mm (default 200)", minimum=0),
                "stroke_width": _n("Panel border width (default 60)", minimum=0),
                "style": _s("Split style (default balanced)", enum=L.LAYOUT_STYLES),
                "reading_order": _s("rtl = right to left, Japanese manga (default); ltr", enum=L.READING_ORDERS),
                "seed": _s("Seed for the asymmetric/diagonal styles (default 'auto-layout')"),
                "font_size_pt": _n("Base balloon font size in pt (default 80, as in the Auto tab)", minimum=4, maximum=400),
                "vertical": _b("Vertical text in balloons (default true)"),
                "canvas_width": _i("Picture width in px for moss_layout (default 1024)", minimum=256, maximum=4096),
                "moss_font_size": _n("Letter height in px in moss_layout (default 2.7% of the width; larger letters are drawn "
                                     "more reliably with text_mode=model)", minimum=8, maximum=300),
                "include_preview": _b("Also return preview_svg with the balloons and text drawn in")}, ["script"]),
          t_compose_page),
    _tool("fit_speech_balloons", "Fit Speech Balloons", "read",
          "Size and place speech balloons for one panel: center, radii and the largest font size that fits, trying a "
          "row and a zigzag column like Comic Creator's balloon auto-fit. Each balloon also lists the wrapped lines "
          "(Japanese line-breaking rules applied, as the editor draws them). Runs offline.",
          _obj({"bbox": _obj({"x": _n("Left"), "y": _n("Top"), "width": _n("Width", minimum=1), "height": _n("Height", minimum=1)},
                             ["x", "y", "width", "height"], "Panel bounding box (0.01 mm page units)"),
                "items": _arr("Dialogue lines in reading order", _obj({
                    "text": _s("Dialogue"), "shape": _s("Balloon shape (default normal)", enum=L.BALLOON_SHAPES)}, ["text"]),
                    maxItems=30),
                "max_font_pt": _n("Base font size in pt (default 80)", minimum=4, maximum=400),
                "min_font_pt": _n("Never shrink below this (default 45% of max, at least 12)", minimum=1, maximum=400),
                "vertical": _b("Vertical text (default true)"),
                "reading_order": _s("rtl (default) or ltr", enum=L.READING_ORDERS),
                "line_height_mult": _n("Line spacing (default 1.4)", minimum=1, maximum=3)}, ["bbox", "items"]),
          t_fit_balloons),
    _tool("parse_ocr_layout", "Parse OCR / Layout Detection", "read",
          "Turn LightOnOCR output (![text](x1,y1,x2,y2) ...) and/or a VLM layout detection (JSON of "
          "{label, box_2d}) into boxes in reading order, the extracted text, and MOSS-Image layout items, the same way "
          "as the OCR tab's 'Send to MOSS-Image'. Runs offline.",
          _obj({"ocr_raw": _s("LightOnOCR output"), "layout_raw": _s("VLM layout detection output (JSON array)"),
                "image_width": _i("Source image width in px (needed when the VLM returned pixel boxes)", minimum=0),
                "image_height": _i("Source image height in px", minimum=0),
                "use_containers": _b("Merge OCR text into the balloon/sfx/caption box it sits in (default true)"),
                "canvas_width": _i("MOSS canvas width for moss_layout (default: image width or 1024)", minimum=64, maximum=4096),
                "canvas_height": _i("MOSS canvas height (default: keeps the image aspect)", minimum=64, maximum=4096)}),
          t_parse_ocr),
    _tool("moss_layout_prompt", "MOSS-Image Layout Prompt", "read",
          "Compile a box layout into the MOSS-Image layout prompt (JSON, abs_centralized yxyx) without generating.",
          _obj({"prompt": _s("Overall description (layout summary)"),
                "width": _i("Canvas width (default: layout.width or 1024)", minimum=256, maximum=4096),
                "height": _i("Canvas height (default: layout.height or 1024)", minimum=256, maximum=4096), "layout": _LAYOUT_REF,
                "text_mode": _TEXT_MODE}, ["layout"]),
          t_moss_layout_prompt),
    _tool("get_moss_job", "MOSS-Image Page Job", "read",
          "Progress and results of a moss_generate_pages job: each page's picture, URL and path, errors of failed pages, and "
          "the zip.",
          _obj({"job_id": _s("Job ID from moss_generate_pages"), "wait_seconds": _WAIT, "preview": _PREVIEW}, ["job_id"]),
          moss_pages.t_get_job),
    # run
    _tool("moss_generate", "Generate with MOSS-Image", "run",
          "Generate images with MOSS-Image on this ComfyUI (local, free). Optional box layout places panels, characters, "
          "objects and text. text_mode=model lets MOSS-Image draw the text; text_mode=overlay letters the picture with real "
          "fonts (exact text, balloon shapes, font size, PSD layers). Waits until done (about 1-3 minutes per image) and "
          "saves to output/cc_moss. Models default to Comic Creator's picks. character_reference keeps a character's look "
          "from pictures (SnapRef Moss, about 1.1x the time); with v4 weights also 2-4 different characters at once, or just "
          "the art style of a picture. For several pages use moss_generate_pages.",
          _obj({"prompt": _s("Description (English works best; with a layout it is the summary)"),
                "width": _i("Width, rounded down to a multiple of 16 (default: layout.width or 1024)", minimum=256, maximum=4096),
                "height": _i("Height (default: layout.height or 1024)", minimum=256, maximum=4096),
                "layout": _LAYOUT, **_MOSS_COMMON,
                "seed": _i("Seed (default random); image n uses seed+n", minimum=0),
                "num_images": _i("Images (1-4, default 1)", minimum=1, maximum=4)}, ["prompt"]),
          t_moss_generate),
    _tool("moss_generate_pages", "Generate Several Pages with MOSS-Image", "run",
          "Draw several manga pages in the background: either pages (each with its own prompt and layout) or a manga script, "
          "which is split into panels and balloons like compose_page_layout does. Returns a job_id at once; follow it with "
          "get_moss_job. The pages are saved as page_01.png, page_02.png ... in a folder of their own under output/cc_moss, "
          "with a zip of all pages. A page that fails does not stop the others; resume_moss_job draws what is missing.",
          _obj({"pages": _arr("The pages, in order (give pages or script)", _obj({
                    "prompt": _s("Description of the page (added after the common prompt)"), "layout": _LAYOUT_REF,
                    "width": _i("Width (default: layout.width or 1024)", minimum=256, maximum=4096),
                    "height": _i("Height (default: layout.height or 1024)", minimum=256, maximum=4096),
                    "seed": _i("Seed of this page", minimum=0), "character_reference": _CHARREF_REF}), minItems=1, maxItems=64),
                "script": {"type": ["object", "string"], "description": _SCRIPT_DESC + ". Write the actions in English: they "
                           "become the panel captions for MOSS-Image. The dialogue can be Japanese"},
                "compose": _obj({"style": _s("Split style (default balanced)", enum=L.LAYOUT_STYLES),
                                 "reading_order": _s("rtl (default) or ltr", enum=L.READING_ORDERS),
                                 "margin": _n("Outer margin in 0.01 mm (default 0)", minimum=0),
                                 "gap": _n("Gap between panels in 0.01 mm (default 200)", minimum=0),
                                 "page_width": _i("Page width in 0.01 mm (default 18200 = B5)", minimum=200, maximum=200000),
                                 "page_height": _i("Page height in 0.01 mm (default 25700 = B5)", minimum=200, maximum=200000),
                                 "vertical": _b("Vertical text (default true)"),
                                 "moss_font_size": _n("Letter height in px (default 2.7% of the width)", minimum=8, maximum=300),
                                 "seed": _s("Seed for the asymmetric/diagonal styles")},
                                None, "script only: how to split the pages"),
                "prompt": _s("Common description for every page, e.g. the art style and the characters' looks"),
                "width": _i("Width of every page (default: from the layout, or 1024)", minimum=256, maximum=4096),
                "height": _i("Height of every page (ignored with script: follows the page shape)", minimum=256, maximum=4096),
                "layout": _obj({"frame": _same_as(_FRAME, "Same format as layout.frame of moss_generate"),
                                "meta": _LAYOUT["properties"]["meta"]}, None,
                               "script only: frame and style tags for every page"),
                "draw_mode": _s("page (default): every page in one go, fastest. panels: one panel at a time with only its own "
                                "caption and characters, then lettered with real fonts (implies text_mode=overlay). Slower "
                                "(one generation per panel), but nothing ends up in the wrong panel and there are hardly any "
                                "made-up balloons. Panels need English captions", enum=["page", "panels"]),
                "characters": _arr("draw_mode=panels: the people of the story. A panel gets the ones named in its caption or "
                                   "speaking in it", _obj({
                                       "name": _s("Name as in the captions and as speaker; other spellings after |, e.g. Mike|ミケ"),
                                       "look": _s("Looks in English, e.g. a calico cat in a navy uniform with a headset"),
                                       "image": _obj(_PICTURE_REF["properties"], None, "Reference picture (full body; needs the "
                                                     "SnapRef Moss adapter, see list_moss_models)")}, ["name"]), maxItems=12),
                "seed": _i("Seed of the first page; page n uses seed+n (default random)", minimum=0),
                **_MOSS_COMMON, "character_reference": _CHARREF_REF,
                "name": _s("Name of the folder and the zip (default pages)"),
                "zip": _b("Make a zip of all pages (default true)"),
                "request_key": _s("Your own name for this request, e.g. rain-01-v1. If the answer got lost, call again with the same key "
                                  "and arguments: you get the earlier job instead of a second one. Use a new key to draw again"),
                "wait_seconds": _WAIT}),
          moss_pages.t_generate_pages),
    _tool("resume_moss_job", "Resume a Page Job", "run",
          "Go on with a moss_generate_pages job that failed in part, was cancelled, or was interrupted because ComfyUI was closed. "
          "Finished pages are kept; the others are drawn into the same folder under their own page numbers, and a new zip of all "
          "pages is made. Does nothing when the job is still running or done.",
          _obj({"job_id": _s("Job ID"), "wait_seconds": _WAIT, "preview": _PREVIEW}, ["job_id"]), moss_pages.t_resume_job),
    _tool("cancel_moss_job", "Stop a Page Job", "run", "Stop a moss_generate_pages job. Finished pages are kept, and resume_moss_job goes on later.",
          _obj({"job_id": _s("Job ID")}, ["job_id"]), moss_pages.t_cancel_job),
    _tool("moss_redraw_panel", "Redraw One Panel", "run",
          "Draw one panel of a finished page again with MOSS-Image and paste it in place, keeping the rest of the page. Give "
          "the same layout as for the page (change the panel's caption or texts if needed). With text_mode=overlay pass the "
          "artwork without text (the 'artwork' of the earlier result); the page is lettered again. Without layout.frame the "
          "redrawn panel gets a black border; for a page without borders pass frame {border_width: 0}.",
          _obj({"image": _IMAGE_REF, "layout": _LAYOUT_REF, "panel": _i("Panel number: 1 = the first panel item", minimum=1),
                "prompt": _s("Overall description, as for the page"),
                "seed": _i("Seed (default random)", minimum=0),
                **{k: v for k, v in _MOSS_COMMON.items() if k not in ("verify_text", "text_retries", "min_score", "ocr_model",
                                                                     "enhance_prompt")},
                "character_reference": _CHARREF_REF},
               ["image", "layout", "panel"]),
          moss_pages.t_redraw_panel),
    _tool("letter_page", "Letter a Page", "run",
          "Draw panel frames, balloons and text over an existing picture with real fonts, without generating anything (a few "
          "seconds). Use it to correct dialogue: pass the 'artwork' of a text_mode=overlay result and the layout with the new "
          "text. To uncover faces, pass their boxes as layout.avoid. psd=true also saves a PSD with the artwork, borders, every balloon and every text on separate layers.",
          _obj({"image": _IMAGE_REF, "layout": _LAYOUT_REF, "psd": _MOSS_COMMON["psd"], "preview": _PREVIEW}, ["image", "layout"]),
          moss_pages.t_letter_page),
    _tool("check_image_text", "Check the Text in a Picture", "run",
          "Read the text boxes of a picture with a local OCR model (Ollama: PaddleOCR-VL, GLM-OCR or LightOnOCR) and compare "
          "them with the expected text. Lists the panels to redraw.",
          _obj({"image": _IMAGE_REF, "layout": _LAYOUT_REF, "min_score": _MOSS_COMMON["min_score"],
                "ocr_model": _MOSS_COMMON["ocr_model"]}, ["image", "layout"]),
          moss_pages.t_check_text),
    _tool("bundle_images", "Zip Images", "run",
          "Put original image files into one zip with numbered names (output/cc_export) and return its URL and path.",
          _obj({"images": _arr("Images in page order", _IMAGE_REF, minItems=1, maxItems=200),
                "name": _s("Name of the zip and prefix of the files (default pages)")}, ["images"]),
          moss_pages.t_bundle),
    _tool("nanobanana_generate", "Generate with Nanobanana (Gemini API)", "run",
          "Generate or edit images with Google Gemini image models using the server's Gemini API key (charged to that "
          "key). Images are saved to output/cc_nanobanana and recorded in the Nanobanana history.",
          _obj({**_NB_COMMON, "model": _s("Gemini image model (default gemini-3.1-flash-lite-image; "
                                          "gemini-nano-banana-3 is the newest, paid tier only, and the default with mask)"),
                "image_size": _s("Output resolution 1K/2K/4K/8K (default 1K; 8K only with gemini-nano-banana-3, "
                                 "about $0.34 per image)", enum=NB3_IMAGE_SIZES),
                "thinking_level": _s("gemini-nano-banana-3 only: thinking level (default MEDIUM)", enum=NB3_THINKING),
                "background": _s("gemini-nano-banana-3 only: 'transparent' returns a PNG with alpha (with a reference "
                                 "image and 'cut out only ...' it cuts out a subject)", enum=["transparent", "opaque", "auto"]),
                "task": _s("gemini-nano-banana-3 only: 'svg_layering' splits the image (reference image, or the prompt's "
                           "picture) into layers and also saves a layered SVG; 'upscale' enlarges the reference images to "
                           "image_size 2K/4K/8K (prompt is ignored, may be empty)", enum=["svg_layering", "upscale"]),
                "mask": _MASK},
               ["prompt"]),
          t_nb_generate, openWorldHint=True),
    _tool("nanobanana_native_generate", "Generate with Nanobanana (ComfyUI partner node)", "run",
          "Generate images through ComfyUI's Nano Banana partner node, paid with Comfy credits (COMFY_API_KEY in .env). "
          "Saved to output/cc_nanobanana_native.",
          _obj({**_NB_COMMON, "model": _s("Gemini Nano Banana 2.1 (default), Nano Banana 2 (Gemini 3.1 Flash Image), "
                                         "Nano Banana 2 Lite, or a Gemini model ID"),
                "seed": _i("Seed (cache key only; default random)", minimum=0)}, ["prompt"]),
          t_nb_native_generate, openWorldHint=True),
    _tool("generate_text", "Generate Text (LLM)", "run",
          "Chat completion through the Auto tab's text backends: Gemini (server API key) or a local OpenAI-compatible "
          "server on localhost.",
          _obj({"prompt": _s("User message (appended after messages)"), "system": _s("System prompt"),
                "messages": _arr("Conversation [{role: system|user|assistant, content}]", _obj({
                    "role": _s("Role", enum=["system", "user", "assistant"]), "content": _s("Text")}, ["role", "content"]),
                    maxItems=100),
                "json": _b("Gemini only: ask for a JSON reply"), **_LLM}),
          t_generate_text, openWorldHint=True),
    _tool("write_manga_story", "Write Manga Story", "run",
          "Write a manga story (title, characters, synopsis, page breakdown) from a theme with the Auto tab's prompt.",
          _obj({"theme": _s("Theme or premise"), "page_count": _i("Pages (default 2)", minimum=1, maximum=64),
                "lang": _s("Language of the story (default ja)", enum=["ja", "en", "zh"]), **_LLM}, ["theme"]),
          t_write_story, openWorldHint=True),
    _tool("write_manga_script", "Write Manga Script", "run",
          "Break a story into pages and panels (importance, action, dialogue with balloon type) with the Auto tab's "
          "prompt, and return the parsed script.",
          _obj({"story": _s("Story text (e.g. from write_manga_story)"), "theme": _s("Theme (optional)"),
                "page_count": _i("Pages (default 2)", minimum=1, maximum=64),
                "lang": _s("Language of actions and dialogue (default ja)", enum=["ja", "en", "zh"]), **_LLM}, ["story"]),
          t_write_script, openWorldHint=True),
    _tool("prepare_vram", "Prepare VRAM", "run",
          "Free GPU memory before heavy generation by unloading Ollama models that sit in VRAM (localhost only; "
          "CPU-resident models are kept).",
          _obj({"mode": _s("auto: unload only until target_gb is free (default). all: unload every model",
                           enum=["auto", "all"]),
                "target_gb": _n("Free VRAM to reach in GB (mode=auto, default 8)", minimum=0, maximum=64),
                "urls": _arr("Extra Ollama URLs on localhost; http://127.0.0.1:11434 is always included", maxItems=3)}),
          t_vram),
    # write
    _tool("save_asset", "Save Asset", "write",
          "Save an SVG or an image (from the output folder) into the asset library assets/<group>/.",
          _obj({"group": _s("Asset folder (created if missing), e.g. speech or my_balloons"),
                "filename": _s("File name (default: dated name)"), "svg": _s("SVG markup"),
                "image": _IMAGE_REF}, ["group"]),
          t_save_asset, destructive=True),
    _tool("delete_asset", "Delete Asset", "write", "Delete a file from the asset library. Cannot be undone.",
          _obj({"folder": _s("Asset folder"), "name": _s("File name")}, ["folder", "name"]),
          t_delete_asset, destructive=True),
    _tool("eagle_add", "Send to Eagle", "write",
          "Add an image from the output folder to the local Eagle library.",
          _obj({"image": _IMAGE_REF, "name": _s("Item name in Eagle"), "tags": _arr("Tags", maxItems=50),
                "eagle_url": _s("Eagle API URL on localhost (default http://localhost:41595)")}, ["image"]),
          t_eagle_add, openWorldHint=True),
]

TOOL_MAP = {t["name"]: t for t in TOOLS}


def visible_tools(allow_write: bool):
    return [t for t in TOOLS if allow_write or t["group"] != "write"]


def tool_descriptor(t):
    return {**{k: t[k] for k in ("name", "title", "description", "annotations")}, "inputSchema": _public(t["inputSchema"])}


def _public(schema):
    if isinstance(schema, dict):
        return {k: _public(v) for k, v in schema.items() if k != "_full"}
    return [_public(v) for v in schema] if isinstance(schema, list) else schema


# ── input validation (the subset of JSON Schema used above) ────────────────

_TYPES = {"string": str, "boolean": bool, "object": dict, "array": list}


def _check(schema, v, path):
    schema = schema.get("_full") or schema
    typ = schema.get("type")
    if isinstance(typ, list):
        if not any(_check({**schema, "type": t}, v, path) is None for t in typ):
            return f"'{path}' must be {' or '.join(typ)}"
        return None
    if typ in ("integer", "number"):
        if isinstance(v, bool) or not isinstance(v, (int, float)) or (typ == "integer" and int(v) != v):
            return f"'{path}' must be {'an integer' if typ == 'integer' else 'a number'}"
        if "minimum" in schema and v < schema["minimum"]:
            return f"'{path}' must be >= {schema['minimum']}"
        if "maximum" in schema and v > schema["maximum"]:
            return f"'{path}' must be <= {schema['maximum']}"
    elif typ in _TYPES and not isinstance(v, _TYPES[typ]):
        return f"'{path}' must be a{'n' if typ[0] in 'aeiou' else ''} {typ}"
    if "enum" in schema and v not in schema["enum"]:
        return f"'{path}' must be one of: {', '.join(map(str, schema['enum']))}"
    if typ == "array":
        if len(v) < schema.get("minItems", 0):
            return f"'{path}' needs at least {schema['minItems']} item(s)"
        if "maxItems" in schema and len(v) > schema["maxItems"]:
            return f"'{path}' allows at most {schema['maxItems']} items"
        for i, x in enumerate(v):
            p = _check(schema.get("items") or {}, x, f"{path}[{i}]")
            if p:
                return p
    if typ == "object" and "properties" in schema:
        return _check_object(schema, v, path)
    return None


def _check_object(schema, obj, path=""):
    props = schema.get("properties", {})
    for req in schema.get("required", []):
        if req not in obj or obj[req] is None:
            return f"missing required argument '{path + '.' if path else ''}{req}'"
    for k, v in obj.items():
        p = props.get(k)
        name = f"{path}.{k}" if path else k
        if p is None:
            if schema.get("additionalProperties") is False:
                return f"unknown argument '{name}' (known: {', '.join(props)})"
            continue
        problem = _check(p, v, name)
        if problem:
            return problem
    return None


def validate(schema, args):
    if not isinstance(args, dict):
        return "arguments must be an object"
    return _check_object(schema, args)


# ── resources ──────────────────────────────────────────────────────────────

async def _r_script_schema(api):
    return {"format": {"pages": [{"panels": [{"importance": "High | Medium | Low", "action": "scene / acting notes",
                                              "dialogues": [{"character": "speaker", "text": "line",
                                                             "bubbleType": "speech | thought | shout | narrator"}]}]}]},
            "balloon_shape_for_bubbleType": {"speech": "normal", "thought": "thought", "shout": "bomb", "narrator": "caption"},
            "sample": L.SAMPLE_SCRIPT}


async def _r_moss_schema(api):
    example = await t_moss_layout_prompt(api, {"prompt": "Monochrome manga panel of a detective at a rainy window.",
                                               "width": 1024, "height": 1440, "layout": {"items": [
                                                   {"type": "panel", "x": 32, "y": 32, "w": 960, "h": 640, "caption": "Main panel"},
                                                   {"type": "character", "x": 180, "y": 120, "w": 360, "h": 520,
                                                    "caption": "Detective in a trench coat"},
                                                   {"type": "text", "x": 680, "y": 90, "w": 180, "h": 260,
                                                    "caption": "Speech bubble.", "text": "雨か…", "vertical": True}]}})
    return {"input_items": "x, y, w, h in pixels with a top-left origin; type panel | character | object | text; "
                           "items are drawn background first; text items need text",
            "text_modes": "text_mode=model: caption, balloon, font_*, color and outline of a text item become an English hint for "
                          "MOSS-Image (balloon shape and color are followed well, the font hardly). text_mode=overlay: they are drawn exactly, caption is not used",
            "compiled_example": json.loads(example["prompt"])}


RESOURCES = [
    {"uri": "ccc://schema/script", "name": "script-schema", "title": "Manga Script Format",
     "description": "Script format used by the Auto tab, parse_manga_script and compose_page_layout, with a sample.",
     "read": _r_script_schema},
    {"uri": "ccc://schema/moss-layout", "name": "moss-layout-schema", "title": "MOSS-Image Layout Format",
     "description": "Box layout items for moss_generate and the compiled prompt they become.", "read": _r_moss_schema},
    {"uri": "ccc://assets", "name": "assets", "title": "Asset Library",
     "description": "Asset folders and files.", "read": lambda api: t_list_assets(api, {})},
    {"uri": "ccc://moss/models", "name": "moss-models", "title": "MOSS-Image Models",
     "description": "Models and defaults for moss_generate.", "read": _moss_models},
]
RESOURCE_MAP = {r["uri"]: r for r in RESOURCES}


# ── prompts ────────────────────────────────────────────────────────────────

PROMPTS = [
    {"name": "manga_from_theme", "title": "Manga from a Theme",
     "description": "Theme -> story -> script -> finished pages with lettering.",
     "arguments": [{"name": "theme", "description": "Theme or premise", "required": True},
                   {"name": "page_count", "description": "Number of pages (default 2)"},
                   {"name": "lang", "description": "ja, en or zh (default ja)"}],
     "template": ("Make a manga about: {theme}\nPages: {page_count}. Language: {lang}.\n"
                  "1. write_manga_story, then write_manga_script with the story.\n"
                  "2. Translate every panel action of the script to English (keep the dialogue as it is).\n"
                  "3. moss_generate_pages with the script, text_mode=overlay, and a prompt with the art style and each "
                  "character's looks. Follow the job with get_moss_job.\n"
                  "4. Look at every page. Redraw bad panels with moss_redraw_panel; fix dialogue with letter_page.\n"
                  "5. Report the zip and the files.")},
    {"name": "panel_layout_director", "title": "MOSS-Image Panel Director",
     "description": "Design a box layout for one manga page or panel and draw it with MOSS-Image.",
     "arguments": [{"name": "scene", "description": "Scene description", "required": True},
                   {"name": "dialogue", "description": "Optional dialogue to letter in a balloon"}],
     "template": ("Design a 1024x1440 MOSS-Image layout for: {scene}\nDialogue to draw (if any): {dialogue}\n"
                  "Use panel, character and text boxes (vertical=true for Japanese). Check it with moss_layout_prompt, "
                  "then moss_generate, look at the preview and adjust the boxes if needed.")},
    {"name": "ocr_to_moss", "title": "OCR Result to MOSS-Image",
     "description": "Rebuild a manga page from OCR / layout detection output with MOSS-Image.",
     "arguments": [{"name": "ocr_output", "description": "LightOnOCR output", "required": True},
                   {"name": "layout_output", "description": "Optional VLM layout detection JSON"}],
     "template": ("Call parse_ocr_layout with ocr_raw = the OCR output below and layout_raw = the layout output, then "
                  "pass moss_layout to moss_generate as layout with a short English summary.\n\n"
                  "OCR output:\n{ocr_output}\n\nLayout output:\n{layout_output}")},
]
PROMPT_MAP = {p["name"]: p for p in PROMPTS}


def render_prompt(p, args):
    vals = {a["name"]: (args or {}).get(a["name"]) or "(not specified)" for a in p["arguments"]}
    return p["template"].format(**vals)
