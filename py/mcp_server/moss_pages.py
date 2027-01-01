"""Manga pages with MOSS-Image for the MCP server: layout normalization, panel frames and lettering, text check by OCR,
redrawing one panel, and background jobs that draw several pages.

text_mode
  model    MOSS-Image draws the text. balloon / font settings become English hints in the caption of the item.
  overlay  MOSS-Image draws a picture without text; frames, balloons and text are drawn over it by lettering.py.
"""

import asyncio
import base64
import difflib
import hashlib
import io
import json
import logging
import re
import time
import unicodedata
import uuid
import zipfile
from pathlib import Path

from . import comic_logic as L
from . import fonts, job_store, lettering, placement

logger = logging.getLogger(__name__)

SUBFOLDER = "cc_moss"
EXPORT_SUBFOLDER = "cc_export"
PAGE_ARTWORK = "Wordless picture story, artwork only: every panel shows just the scene."
# The same for one panel. "manga" and "No text" both bring balloons and sound effects back, so neither is used
PANEL_ARTWORK = "Wordless picture, artwork only: it shows just the scene."
OVERLAY_NEGATIVE = "text, letters, speech bubble, caption box, watermark"
# Same phrases as BALLOON_PHRASE in static/js/moss.js
BALLOON_PHRASE = {
    "normal": "Speech bubble.", "thought": "Thought bubble.", "bomb": "Shouting burst-shaped bubble.",
    "caption": "Caption box.", "cloudpuffy": "Puffy cloud-shaped bubble.", "cloudwavy": "Wavy cloud-shaped bubble.",
    "textbox-oval": "Oval text box.", "none": "Lettering drawn directly on the picture, no bubble.",
}
FONT_PHRASE = {
    "manga": "manga lettering", "gothic": "sans-serif gothic lettering", "mincho": "serif mincho lettering",
    "rounded": "soft rounded lettering", "handwritten": "handwritten lettering", "pop": "playful pop lettering",
    "brush": "brush calligraphy lettering",
}
OCR_MODELS = (r"paddleocr.*manga", r"paddleocr", r"glm-ocr", r"lighton")     # pickRereadModel() in ocr-core.js
OCR_URL = "http://127.0.0.1:11434"
JOB_KEEP = 20
MAX_ORIGINAL_BYTES = 20 * 1024 * 1024


def _tools():
    from . import tools     # tools.py imports this module
    return tools


def _fail(msg):
    raise _tools().ToolError(msg)


# ── files ──────────────────────────────────────────────────────────────────

def output_root() -> Path:
    import folder_paths
    return Path(folder_paths.get_output_directory()).resolve()


def local_path(ref):
    """Absolute path of an image reference, or None when it is not inside its ComfyUI folder."""
    import folder_paths
    base = folder_paths.get_directory_by_type(ref.get("type") or "output")
    if not base:
        return None
    base = Path(base).resolve()
    p = (base / (ref.get("subfolder") or "") / Path(ref["filename"]).name).resolve()
    return p if p.is_relative_to(base) and p.is_file() else None


def safe_name(name, default="pages"):
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", str(name or "")).strip(" ._")[:80]
    return s or default


def _write(subfolder, name, data):
    """Save under the output folder without replacing an existing file. -> image reference"""
    root = output_root()
    folder = (root / subfolder).resolve()
    if not folder.is_relative_to(root):
        _fail("Invalid folder")
    folder.mkdir(parents=True, exist_ok=True)
    stem, ext = Path(name).stem, Path(name).suffix
    for i in range(1, 10000):
        p = folder / (name if i == 1 else f"{stem}_{i}{ext}")
        try:
            with open(p, "xb") as f:
                f.write(data)
        except FileExistsError:
            continue
        return {"filename": p.name, "subfolder": subfolder, "type": "output"}
    _fail("Could not find a free file name")


def with_location(api, ref):
    p = local_path(ref)
    return {**ref, "url": api.view_url(ref), **({"path": str(p)} if p else {})}


def _png(im, like=None):
    """PNG bytes; keeps the ComfyUI workflow stored in the original picture."""
    from PIL.PngImagePlugin import PngInfo
    info = PngInfo()
    for k, v in (getattr(like, "info", None) or {}).items():
        if k in ("prompt", "workflow") and isinstance(v, str):
            info.add_text(k, v)
    buf = io.BytesIO()
    im.save(buf, "PNG", pnginfo=info)
    return buf.getvalue()


def _open(data):
    from PIL import Image
    im = Image.open(io.BytesIO(data))
    im.load()
    return im


# ── layout ─────────────────────────────────────────────────────────────────

def _round16(v):
    return int(min(max(v, 256), 4096)) // 16 * 16


def _check_geometry(items, size):
    try:
        lettering.check_geometry(items, size)
    except ValueError as e:
        _fail(str(e))


def normalize(layout, width=None, height=None):
    """-> (layout in pixels of the real canvas, width, height). layout.width/height = the canvas its boxes are for."""
    lay = dict(layout or {})
    lw, lh = lay.get("width"), lay.get("height")
    if any(v is not None and not 1 <= v <= 1_000_000 for v in (lw, lh)):
        _fail("layout.width and layout.height must be between 1 and 1000000")
    w = _round16(width or lw or 1024)
    h = _round16(height or lh or 1024)
    sx, sy = (w / lw if lw else 1), (h / lh if lh else 1)
    items = []
    for n, it in enumerate(lay.get("items") or []):
        it = {**it, "type": it.get("type") or "object"}
        for k, s in (("x", sx), ("w", sx), ("y", sy), ("h", sy)):
            it[k] = it[k] * s
        if it["w"] < 0:
            it["x"], it["w"] = it["x"] + it["w"], -it["w"]
        if it["h"] < 0:
            it["y"], it["h"] = it["y"] + it["h"], -it["h"]
        if it.get("points"):
            pts = lettering.parse_points(it["points"])
            if not pts:
                _fail(f"layout.items[{n}].points needs at least 3 'x,y' pairs")
            it["points"] = " ".join(f"{x * sx:.1f},{y * sy:.1f}" for x, y in pts)
        if it.get("tail"):
            it["tail"] = {"x": it["tail"]["x"] * sx, "y": it["tail"]["y"] * sy}
        for k, top in (("font_size", lettering.MAX_FONT), ("outline_width", 100)):   # the limits hold after scaling too
            if it.get(k):
                it[k] = max(1, round(min(top, it[k] * sx)))
        items.append(it)
    _check_geometry(items, (w, h))
    if lay.get("avoid"):
        lay["avoid"] = [{"x": b["x"] * sx, "y": b["y"] * sy, "w": b["w"] * sx, "h": b["h"] * sy} for b in lay["avoid"]]
    frame = lay.get("frame")
    if frame is not None:
        if not any(it["type"] == "panel" for it in items):
            _fail("layout.frame needs at least one item of type panel")
        if "gap" in frame:
            try:
                items = lettering.apply_gap(items, frame["gap"])
            except ValueError as e:
                _fail(str(e))
    out = {**lay, "items": items}
    out.pop("width", None), out.pop("height", None)
    return out, w, h


def text_caption(it):
    """English caption sent to MOSS-Image for a text item: the caption, the balloon and the lettering style."""
    parts = [str(it.get("caption") or "").strip()]
    if it.get("balloon"):
        parts.append(BALLOON_PHRASE[it["balloon"]])
    style = []
    if it.get("bold"):
        style.append("bold")
    if it.get("font_family"):
        style.append(FONT_PHRASE.get(it["font_family"].lower(), f"{it['font_family']} font lettering"))
    elif style:
        style.append("lettering")
    if it.get("color"):
        style.append(f"in {it['color']}")
    if it.get("outline_width"):
        style.append(f"with a {it.get('outline_color') or 'white'} outline")
    if it.get("font_size"):
        style.append(f"with characters about {round(it['font_size'])} px tall")
    if style:
        s = " ".join(style)
        parts.append(s[0].upper() + s[1:] + ".")
    if it.get("tail"):
        dx, dy = it["tail"]["x"] - it["x"] - it["w"] / 2, it["tail"]["y"] - it["y"] - it["h"] / 2
        side = ("right" if dx > 0 else "left") if abs(dx) > abs(dy) else ("bottom" if dy > 0 else "top")
        parts.append(f"The tail points to the {side}.")
    return " ".join(p for p in parts if p)


def model_layout(lay, overlay):
    """The layout for /api/ccc/moss/generate (only the keys it knows)."""
    items = []
    for it in lay.get("items") or []:
        if it["type"] == "text":
            if overlay:
                continue
            it = {**it, "caption": text_caption(it)}
        items.append({k: it[k] for k in ("type", "x", "y", "w", "h", "caption", "text", "vertical", "palette") if k in it})
    return {**{k: lay[k] for k in ("meta", "canvas") if lay.get(k)}, "items": items}


def _texts(lay):
    return [it for it in lay.get("items") or [] if it["type"] == "text" and str(it.get("text") or "").strip()]


# ── drawing ────────────────────────────────────────────────────────────────

async def _render(art, lay, overlay):
    try:
        return await asyncio.to_thread(lettering.render, art, lay.get("items") or [], lay.get("frame"), overlay)
    except (fonts.FontError, ValueError) as e:
        _fail(f"Lettering failed: {e}")


def move_off(lay, size):
    """Move the balloons off layout.avoid. -> (layout, [{text, x, y, w, h}] of the moved ones)"""
    if not lay.get("avoid"):
        return lay, []
    items, panels, groups = list(lay["items"]), _panels(lay), {}
    for i, it in enumerate(items):
        if it["type"] == "text" and str(it.get("text") or "").strip():
            groups.setdefault(panel_of(it, panels), []).append(i)
    moved = []
    for k, idx in groups.items():
        area = panels[k] if k is not None else {"x": 0, "y": 0, "w": size[0], "h": size[1]}
        for n, box in placement.move_texts([items[i] for i in idx], area, lettering.panel_polygon(area), lay["avoid"]).items():
            it = items[idx[n]] = {**items[idx[n]], **box}
            moved.append({"text": it["text"], **{c: round(it[c]) for c in "xywh"}})
    return {**lay, "items": items}, moved


async def finish(art, lay, overlay, psd, stem, subfolder=SUBFOLDER, name=None):
    """Draw frame and lettering over a picture and save it. -> summary dict"""
    lay, moved = await asyncio.to_thread(move_off, lay, art.size) if overlay else (lay, [])
    res = await _render(art, lay, overlay)
    data = await asyncio.to_thread(_png, res.image, art)
    out = {"image": await asyncio.to_thread(_write, subfolder, name or f"{stem}_lettered.png", data)}
    if psd:
        try:
            raw = await asyncio.to_thread(lettering.to_psd, res)
        except RuntimeError as e:
            _fail(str(e))
        out["psd"] = await asyncio.to_thread(_write, subfolder, Path(name or f"{stem}_lettered.png").stem + ".psd", raw)
        out["psd_layers"] = [ly.name for ly in res.layers]
    if res.report:
        out["lettering"] = res.report
    if moved:
        out["moved_balloons"] = moved
    return out


# ── text check (OCR through Ollama) ────────────────────────────────────────

def _plain(s):
    """Letters only: OCR models disagree about punctuation, width and line breaks."""
    s = unicodedata.normalize("NFKC", str(s or "")).lower()
    return "".join(c for c in s if c == "ー" or unicodedata.category(c)[0] in "LN")


def similarity(expected, got):
    a, b = _plain(expected), _plain(got)
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() if a or b else 1.0


async def _proxy(api, url, path, payload=None, timeout=200):
    return await api.post("/api/ccc/auto/unsloth-proxy", {"baseUrl": url, "path": path,
                                                       "method": "POST" if payload else "GET", "payload": payload}, timeout=timeout)


async def pick_ocr_model(api, a):
    if a.get("ocr_model"):
        return a["ocr_model"]
    try:
        r = await _proxy(api, a.get("ocr_url", OCR_URL), "/v1/models", timeout=20)
    except _tools().ToolError as e:
        _fail(f"The text check needs Ollama with an OCR model: {e}")
    names = [m.get("id", "") for m in r.get("data") or []]
    for rx in OCR_MODELS:
        hit = next((n for n in names if re.search(rx, n, re.I)), None)
        if hit:
            return hit
    _fail("The text check found no OCR model in Ollama (PaddleOCR-VL, GLM-OCR or LightOnOCR). Install one or pass ocr_model.")


def _crop_b64(im, it, model):
    from PIL import Image
    pad = round(min(it["w"], it["h"]) * 0.06) + 4
    box = (max(0, int(it["x"] - pad)), max(0, int(it["y"] - pad)),
           min(im.width, int(it["x"] + it["w"] + pad)), min(im.height, int(it["y"] + it["h"] + pad)))
    if box[2] - box[0] < 8 or box[3] - box[1] < 8:
        return None
    c = im.convert("RGB").crop(box)
    if re.search("lighton", model, re.I) and min(c.size) < 96:      # rereadScale() in ocr-core.js
        c = c.resize((c.width * 2, c.height * 2), Image.LANCZOS)
    buf = io.BytesIO()
    c.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


async def check_texts(api, im, texts, a, model=None):
    """Read every text box back. -> [{text, read, score, ok}]"""
    model = model or await pick_ocr_model(api, a)
    prompt = "OCR:" if re.search("paddle", model, re.I) else "Text Recognition:" if re.search("glm-ocr", model, re.I) \
        else "Extract all text from this image."
    need = a.get("min_score", 0.85)
    out = []
    for it in texts:
        row = {"text": it["text"]}
        if not _plain(it["text"]):
            out.append({**row, "ok": True, "note": "only punctuation, not checked"})
            continue
        b64 = await asyncio.to_thread(_crop_b64, im, it, model)
        if not b64:
            out.append({**row, "ok": False, "score": 0, "note": "the box is outside the picture"})
            continue
        r = await _proxy(api, a.get("ocr_url", OCR_URL), "/v1/chat/completions", {
            "model": model, "stream": False, "temperature": 0, "max_tokens": 512, "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64}}, {"type": "text", "text": prompt}]}]})
        try:
            read = (r["choices"][0]["message"]["content"] or "").strip()
        except (KeyError, IndexError, TypeError):
            _fail(f"Unexpected reply from the OCR model {model}")
        score = round(similarity(it["text"], read), 2)
        row = {**row, "read": read[:300], "score": score, "ok": score >= need}
        if score < 1:
            x, y = _plain(it["text"]), _plain(read)
            row["differs"] = [f"{x[i1:i2]} -> {y[j1:j2]}" for tag, i1, i2, j1, j2 in
                              difflib.SequenceMatcher(None, x, y, autojunk=False).get_opcodes() if tag != "equal"][:10]
        out.append(row)
    return out


# ── one panel ──────────────────────────────────────────────────────────────

def _panels(lay):
    return [it for it in lay.get("items") or [] if it["type"] == "panel"]


def _inside(it, p, tol=0.1):
    """The item lies in the panel (its center does, and at most tol of its size sticks out)."""
    cx, cy = it["x"] + it["w"] / 2, it["y"] + it["h"] / 2
    if not (p["x"] <= cx <= p["x"] + p["w"] and p["y"] <= cy <= p["y"] + p["h"]):
        return False
    return (it["x"] >= p["x"] - it["w"] * tol and it["y"] >= p["y"] - it["h"] * tol
            and it["x"] + it["w"] <= p["x"] + p["w"] + it["w"] * tol and it["y"] + it["h"] <= p["y"] + p["h"] + it["h"] * tol)


def panel_of(it, panels):
    """Index of the panel a text is in; the last one wins (inset panels come later)."""
    return next((i for i in range(len(panels) - 1, -1, -1) if _inside(it, panels[i])), None)


def _is_mono(im):
    """True for a black-and-white page, so that a panel drawn again does not come back in color."""
    from PIL import ImageChops, ImageStat
    r, g, b = im.convert("RGB").resize((96, 96)).split()
    return max(ImageStat.Stat(ImageChops.difference(x, y)).mean[0] for x, y in ((r, g), (g, b))) < 3


async def redraw_panel(api, art, lay, index, a, seed, mono=None, pixels=900_000):
    """Draw one panel again as a picture of its own and paste it into the page. -> new page picture
    mono: the panel must be black and white (None: like the rest of the page)."""
    from PIL import Image, ImageDraw
    p = _panels(lay)[index]
    x0, y0 = max(0, round(p["x"])), max(0, round(p["y"]))
    x1, y1 = min(art.width, round(p["x"] + p["w"])), min(art.height, round(p["y"] + p["h"]))
    w, h = x1 - x0, y1 - y0
    if w < 32 or h < 32:
        _fail(f"Panel {index + 1} is too small to redraw")
    s = min(4.0, max(1.0, (pixels / (w * h)) ** 0.5))
    if min(w, h) * s < 256:
        s = 256 / min(w, h)
    W, H = (min(4096, max(256, round(v * s / 16) * 16)) for v in (w, h))
    sx, sy = W / w, H / h
    # the panel itself as a full-size box: without a layout the model tends to invent balloons and lettering
    items = [{"type": "panel", "x": 0, "y": 0, "w": W, "h": H, "caption": str(p.get("caption") or "").strip()}]
    for it in lay["items"]:
        if it is p or it["type"] == "panel" or not _inside(it, p, 0.6 if it["type"] != "text" else 0.1):
            continue
        it = {**it, "x": (it["x"] - x0) * sx, "y": (it["y"] - y0) * sy, "w": it["w"] * sx, "h": it["h"] * sy}
        if it.get("tail"):
            it["tail"] = {"x": (it["tail"]["x"] - x0) * sx, "y": (it["tail"]["y"] - y0) * sy}
        if it.get("font_size"):
            it["font_size"] = it["font_size"] * sx
        items.append(it)
    overlay = a.get("text_mode") == "overlay"
    kind = "illustration" if overlay else "manga"
    texts = [it for it in _texts(lay) if _inside(it, p)] if overlay else []
    prompt = " ".join(t for t in ("One full-bleed scene." if overlay else "A single manga panel, full bleed, no border.",
                                  a.get("prompt", "").strip(), placement.space_hint(p, texts)) if t)
    if overlay:
        lay = {**lay, "meta": [kind, *(m for m in lay.get("meta") or [] if not re.search("manga|comic", str(m), re.I))][:12]}
    if mono is None:
        mono = _is_mono(art) and not re.search(r"(?<!no )\bcolou?r", prompt, re.I)
        if mono and not re.search(r"no colou?r", prompt, re.I):
            prompt += f" Black and white {kind} with screentone, no color."
    if mono:
        lay = {**lay, "meta": list(dict.fromkeys([*(lay.get("meta") or []), "monochrome"]))[-12:]}
    args = {**a, "prompt": prompt, "width": W, "height": H, "num_images": 1, "seed": seed}
    r = await _generate_raw(api, args, {**lay, "items": items}, W, H, overlay)
    ref = r["refs"][0]
    new = (await asyncio.to_thread(_open, await api.view(ref))).convert("RGB").resize((w, h), Image.LANCZOS)
    if mono:                            # the model likes to leave one thing (the earth, an eye) in color
        new = new.convert("L").convert("RGB")
    mask = Image.new("L", art.size, 0)
    ImageDraw.Draw(mask).polygon(lettering.panel_polygon(p), fill=255)
    out = art.convert("RGB")
    out.info.update({k: v for k, v in art.info.items() if k in ("prompt", "workflow")})
    out.paste(new, (x0, y0), mask.crop((x0, y0, x1, y1)))
    if lay.get("frame") is None:        # without a frame nothing else draws the border that was just painted over
        info = out.info
        width = max(2, round(art.width / 256))
        out = (await asyncio.to_thread(lettering.render, out, [p], {"border_width": width}, False)).image.convert("RGB")
        out.info.update(info)
    return out, r


# ── generation ─────────────────────────────────────────────────────────────

GEN_KEYS = ("negative_prompt", "unet", "clip", "vae", "steps", "cfg", "sampler", "scheduler", "lora", "lora_strength",
            "slg", "enhance_prompt")


async def _generate_raw(api, a, lay, w, h, overlay):
    """One call of the generation API. -> {refs, raw, models}"""
    T = _tools()
    body = {k: a[k] for k in GEN_KEYS if k in a}
    body.update({"prompt": a.get("prompt", ""), "width": w, "height": h, "num_images": a.get("num_images", 1)})
    if a.get("seed") is not None:
        body["seed"] = a["seed"]
    ml = model_layout(lay, overlay) if lay else None
    if ml and ml["items"]:
        body["layout"] = ml
    if overlay:
        body["negative_prompt"] = ", ".join(t for t in (a.get("negative_prompt", "").strip(), OVERLAY_NEGATIVE) if t)
        # On a page, naming balloons (even to forbid them) makes the model draw them: say what to draw instead
        tail = PAGE_ARTWORK if lay and len(_panels(lay)) > 1 else PANEL_ARTWORK
        body["prompt"] = (body["prompt"].strip() + " " + tail).strip()
    if not all(body.get(k) for k in ("unet", "clip", "vae")):
        d = (await T._moss_models(api))["defaults"]
        for k in ("unet", "clip", "vae"):
            body[k] = body.get(k) or d[k]
        if not all(body.get(k) for k in ("unet", "clip", "vae")):
            _fail("No MOSS-Image model found. Check list_moss_models.")
    if a.get("character_reference"):
        body["char_ref"] = await T._char_ref_body(api, a["character_reference"])
    elif a.get("char_ref"):             # from the AI chat panel (chat_tools.call_app), already in the final form
        body["char_ref"] = a["char_ref"]
    r = await api.post("/api/ccc/moss/generate", body, timeout=T.MOSS_TIMEOUT_PER_IMAGE * body["num_images"] + 60)
    refs = [{"filename": im["filename"], "subfolder": im.get("subfolder", ""), "type": im.get("type", "output")}
            for im in r.get("images") or []]
    return {"refs": refs, "raw": r, "models": {k: body[k] for k in ("unet", "clip", "vae")}}


def _names(ch):
    return [n.strip() for n in ch["name"].split("|") if n.strip()]


def _named(name, text):
    if name.isascii():
        return re.search(rf"(?<![A-Za-z0-9]){re.escape(name)}(?![A-Za-z0-9])", text, re.I)
    return name in text


def _cast(p, lay, characters):
    """The characters of one panel: named in its caption or description, or speaking in it."""
    own = [it for it in lay["items"] if it is not p and it["type"] != "panel" and _inside(it, p, 0.6)]
    text = " ".join([str(p.get("caption") or ""), *(str(it.get("caption") or "") for it in own if it["type"] != "text")])
    speakers = {str(it.get("speaker") or "").strip().lower() for it in own}
    return [c for c in characters if any(_named(n, text) or n.lower() in speakers for n in _names(c))]


async def panel_art(api, a, lay):
    """draw_mode=panels: how to draw each panel of a page. -> [{prompt, character_reference?}]"""
    style = re.sub(r"\b(?:manga|comic)(?: (?:page|panel|strip)s?)?\b", "illustration", a.get("prompt", ""), flags=re.I).strip()
    chars, out = a.get("characters") or [], []
    several = None
    for p in _panels(lay):
        cast = _cast(p, lay, chars)
        one = {"prompt": " ".join([style, *(f"{_names(c)[0]}: {c['look'].strip().rstrip('.')}." for c in cast if c.get("look"))]).strip()}
        refs = [c["image"] for c in cast if c.get("image")]
        if len(refs) > 1:
            if several is None:             # can the weights keep several people apart?
                st = await _tools()._charref_status(api)
                several = any(i["name"] == st.get("adapter") and i["separate_characters"] for i in st.get("adapters") or [])
            refs = refs[:4] if several else refs[:1]
        if refs:
            one["character_reference"] = {"images": refs, **({"separate_characters": True} if len(refs) > 1 else {}),
                                          **({"mono": True} if "monochrome" in (lay.get("meta") or []) else {})}
        elif chars:
            one["character_reference"] = None
        out.append(one)
    return out


async def _generate_by_panel(api, a, lay, w, h):
    """The page drawn one panel at a time, each with its own prompt and characters (a["panel_art"], from
    panel_art() or the AI chat panel).
    A page drawn in one go often gets extra panels, a character in the wrong panel and balloons with made-up letters.
    -> like _generate_raw"""
    from PIL import Image
    art = Image.new("RGB", (w, h), "white")
    seed = a["seed"] if a.get("seed") is not None else uuid.uuid4().int % 2 ** 32
    mono = "monochrome" in (lay.get("meta") or [])
    g = None
    for i, one in enumerate(a["panel_art"]):
        art, g = await redraw_panel(api, art, lay, i, {**a, **one, "text_mode": "overlay"}, seed + i, mono, 500_000)
    ref = await asyncio.to_thread(_write, SUBFOLDER, f"page_{uuid.uuid4().hex[:10]}.png", await asyncio.to_thread(_png, art, art))
    raw = {**g["raw"], "images": [{**ref, "seed": seed}], "seed": seed, "width": w, "height": h}
    return {"refs": [ref], "raw": raw, "models": g["models"]}


async def _verify(api, art, lay, a, seed, model):
    """Check the drawn text and redraw the panels where it is wrong. -> (picture, report, changed)"""
    texts, panels = _texts(lay), _panels(lay)
    checks = await check_texts(api, art, texts, a, model)
    report = {"model": model, "texts": checks}
    changed, log = False, []
    for attempt in range(1, a.get("text_retries", 1) + 1):
        bad = [i for i, c in enumerate(checks) if not c["ok"]]
        groups = {}
        for i in bad:
            k = panel_of(texts[i], panels)
            if k is not None:
                groups.setdefault(k, []).append(i)
        if not groups:
            break
        await free_ocr(api, a)
        for k in groups:
            mine = [i for i, t in enumerate(texts) if panel_of(t, panels) == k]
            new, _ = await redraw_panel(api, art, lay, k, a, (seed or 0) + 1000 * attempt + k)
            again = await check_texts(api, new, [texts[i] for i in mine], a, model)
            before = sum(checks[i].get("score", 1) for i in mine)
            better = sum(c.get("score", 1) for c in again) > before
            log.append({"panel": k + 1, "attempt": attempt, "kept": "new" if better else "old"})
            if better:
                art, changed = new, True
                for i, c in zip(mine, again):
                    checks[i] = c
    report["all_ok"] = all(c["ok"] for c in checks)
    if log:
        report["redrawn_panels"] = log
    if not report["all_ok"]:
        report["hint"] = ("Texts with ok=false are probably drawn wrong. Try moss_redraw_panel, a shorter text or a larger box, "
                          "or text_mode=overlay, which letters with a real font.")
    return art, report, changed


async def free_ocr(api, a):
    """Unload the OCR model so that ComfyUI has the VRAM (best effort)."""
    try:
        await api.post("/api/ccc/vram/prepare", {"mode": "auto", "target_gb": 8, "urls": [a.get("ocr_url", OCR_URL)]}, timeout=60)
    except _tools().ToolError as e:
        logger.info("[CCC MCP] prepare_vram skipped: %s", e)


def check_args(a, lay):
    """Problems that would only show after minutes of drawing."""
    overlay = a.get("text_mode") == "overlay"
    if (a.get("verify_text") or a.get("psd")) and not _texts(lay):
        _fail("verify_text and psd need layout.items with type text")
    if a.get("psd") and not overlay:
        _fail("psd needs text_mode=overlay (with text_mode=model the text is part of the picture and cannot be separated)")
    if a.get("verify_text") and overlay:
        _fail("verify_text is for text_mode=model; with text_mode=overlay the text is drawn exactly as given")
    if overlay:
        for n, it in enumerate(lay.get("items") or []):
            if it["type"] == "text":
                try:
                    fonts.resolve(it.get("font_family") or "", bool(it.get("bold")))
                    for k in ("color", "outline_color", "balloon_color", "balloon_line_color"):
                        lettering.color(it.get(k), "#000")
                except ValueError as e:
                    _fail(f"layout.items[{n}]: {e}")
    for k in ("background", "border_color"):
        try:
            lettering.color((lay.get("frame") or {}).get(k), "#000")
        except ValueError as e:
            _fail(f"layout.frame.{k}: {e}")


async def generate(api, a, subfolder=None, name=None):
    """moss_generate and one page of moss_generate_pages. -> (summary, refs for the previews)"""
    lay, w, h = normalize(a.get("layout"), a.get("width"), a.get("height"))
    if not a.get("prompt", "").strip() and not lay["items"]:
        _fail("prompt is empty. Give a prompt, or a layout with items.")
    overlay = a.get("text_mode") == "overlay"
    await asyncio.to_thread(check_args, a, lay)
    model = await pick_ocr_model(api, a) if a.get("verify_text") else None
    if a.get("draw_mode") == "panels" and not a.get("panel_art"):
        a = {**a, "panel_art": await panel_art(api, a, lay)}
    g = await (_generate_by_panel(api, a, lay, w, h) if a.get("panel_art") else _generate_raw(api, a, lay, w, h, overlay))
    r = g["raw"]
    images, previews = [], []
    for ref, im in zip(g["refs"], r.get("images") or []):
        entry = {**with_location(api, ref), "seed": im.get("seed")}
        show = ref
        finishing = (overlay and _texts(lay)) or lay.get("frame")
        if finishing or model or name:
            art = await asyncio.to_thread(_open, await api.view(ref))
            stem = Path(ref["filename"]).stem.rstrip("_")
            changed = False
            if model:
                art, entry["text_check"], changed = await _verify(api, art, lay, a, im.get("seed"), model)
            if finishing:
                fin = await finish(art, lay, overlay, a.get("psd"), stem, subfolder or SUBFOLDER, name)
                show = fin.pop("image")
                if fin.get("psd"):
                    fin["psd"] = with_location(api, fin["psd"])
                entry = {**entry, **with_location(api, show), "artwork": ref, **fin}
                if changed:
                    entry["artwork"] = await asyncio.to_thread(_write, SUBFOLDER, f"{stem}_fixed.png", await asyncio.to_thread(_png, art, art))
            elif changed or name:
                show = await asyncio.to_thread(_write, subfolder or SUBFOLDER, name or f"{stem}_fixed.png", await asyncio.to_thread(_png, art, art))
                entry = {**entry, **with_location(api, show), "artwork": ref}
        images.append(entry)
        previews.append(show)
    if model:
        await free_ocr(api, a)
    summary = {"images": images, "seed": r.get("seed"), "width": r.get("width"), "height": r.get("height"),
               "text_mode": "overlay" if overlay else "model", "models": g["models"], "prompt_sent": r.get("prompt"),
               "enhanced": r.get("enhanced")}
    if r.get("char_ref"):
        summary["character_reference"] = r["char_ref"]   # {images, adapter, separate, style, mono: 'tone' | 'gray' | None}
    return summary, previews


# ── tools: lettering, text check, one panel, bundle ────────────────────────

async def t_letter_page(api, a):
    art = await asyncio.to_thread(_open, await api.view(a["image"]))
    lay = layout_for(a["layout"], art)
    if not _texts(lay) and not lay.get("frame"):
        _fail("Nothing to draw: layout needs text items or a frame")
    await asyncio.to_thread(check_args, {"text_mode": "overlay"}, lay)
    out = await finish(art, lay, True, a.get("psd"), Path(a["image"]["filename"]).stem.rstrip("_"))
    ref = out.pop("image")
    if out.get("psd"):
        out["psd"] = with_location(api, out["psd"])
    return await _tools()._with_previews(
        api, {**with_location(api, ref), "artwork": a["image"], **out}, [ref], a.get("preview", True), 1024)


def layout_for(layout, art):
    """The layout in pixels of an existing picture (layout.width/height default to the picture's size)."""
    lay, w, h = normalize({**layout, "width": layout.get("width") or art.width, "height": layout.get("height") or art.height},
                          art.width, art.height)
    if (w, h) == art.size:
        return lay
    # normalize() rounds the canvas to 16 px; other sizes need the exact scale
    out, sx, sy = {**lay}, art.width / w, art.height / h
    items = []
    for it in lay["items"]:
        it = {**it, "x": it["x"] * sx, "w": it["w"] * sx, "y": it["y"] * sy, "h": it["h"] * sy}
        if it.get("tail"):
            it["tail"] = {"x": it["tail"]["x"] * sx, "y": it["tail"]["y"] * sy}
        if it.get("points"):
            it["points"] = [(x * sx, y * sy) for x, y in lettering.parse_points(it["points"])]
        items.append(it)
    out["items"] = items
    if lay.get("avoid"):
        out["avoid"] = [{"x": b["x"] * sx, "y": b["y"] * sy, "w": b["w"] * sx, "h": b["h"] * sy} for b in lay["avoid"]]
    return out


async def t_check_text(api, a):
    im = await asyncio.to_thread(_open, await api.view(a["image"]))
    lay = layout_for(a["layout"], im)
    texts, panels = _texts(lay), _panels(lay)
    if not texts:
        _fail("layout has no text items to check")
    model = await pick_ocr_model(api, a)
    rows = await check_texts(api, im, texts, a, model)
    for it, r in zip(texts, rows):
        k = panel_of(it, panels)
        if k is not None:
            r["panel"] = k + 1
    return {"model": model, "all_ok": all(r["ok"] for r in rows), "texts": rows,
            "panels_to_redraw": sorted({r["panel"] for r in rows if not r["ok"] and "panel" in r}),
            "note": "score = how similar the read text is to the expected one (letters only, 0-1). OCR itself makes mistakes, "
                    "so look at the picture before redrawing."}


async def t_redraw_panel(api, a):
    art = await asyncio.to_thread(_open, await api.view(a["image"]))
    lay = layout_for(a["layout"], art)
    n = len(_panels(lay))
    if a["panel"] > n:
        _fail(f"panel {a['panel']} does not exist: the layout has {n} panel item(s)")
    overlay = a.get("text_mode") == "overlay"
    await asyncio.to_thread(check_args, {k: v for k, v in a.items() if k != "verify_text"}, lay)
    seed = a["seed"] if a.get("seed") is not None else uuid.uuid4().int % 2 ** 32
    new, part = await redraw_panel(api, art, lay, a["panel"] - 1, a, seed)
    stem = Path(a["image"]["filename"]).stem.rstrip("_")
    part = part["refs"][0]
    ref = await asyncio.to_thread(_write, SUBFOLDER, f"{stem}_p{a['panel']}.png", await asyncio.to_thread(_png, new, new))
    out = {"artwork": with_location(api, ref), "panel_picture": part, "seed": seed}
    show = ref
    if overlay or lay.get("frame"):
        fin = await finish(new, lay, overlay, a.get("psd"), Path(ref["filename"]).stem)
        show = fin.pop("image")
        if fin.get("psd"):
            fin["psd"] = with_location(api, fin["psd"])
        out.update(with_location(api, show), **fin)
    else:
        out.update(with_location(api, ref))
    return await _tools()._with_previews(api, out, [show], a.get("preview", True), 1024)


def _zip(entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:     # PNG/JPEG do not get smaller
        for name, data in entries:
            z.writestr(name, data)
    return buf.getvalue()


async def t_bundle(api, a):
    entries, digits = [], max(2, len(str(len(a["images"]))))
    prefix = safe_name(a.get("name"), "pages")
    for i, ref in enumerate(a["images"], 1):
        data = await api.view(ref)
        entries.append((f"{prefix}_{i:0{digits}d}{Path(ref['filename']).suffix.lower() or '.png'}", data))
    ref = await asyncio.to_thread(_write, EXPORT_SUBFOLDER, f"{prefix}.zip", await asyncio.to_thread(_zip, entries))
    return {**with_location(api, ref), "files": [e[0] for e in entries],
            "size_mb": round(sum(len(e[1]) for e in entries) / 2 ** 20, 1)}


async def t_list_fonts(api, a):
    return await asyncio.to_thread(fonts.catalog, a.get("search", ""), a.get("japanese_only", True), a.get("limit", 100))


# ── jobs: several pages ────────────────────────────────────────────────────

JOBS = {}
_start = asyncio.Lock()         # one start at a time: two equal requests must not both find no earlier job
PICTURES = ("char_ref", "panel_art")    # from the AI chat panel: whole pictures, not written to pages.json


def _jobs_root():
    return (output_root() / SUBFOLDER).resolve()


def _job_view(job, api):
    out = {k: job[k] for k in ("job_id", "status", "folder", "total")}
    out["done"] = sum(p["status"] == "done" for p in job["pages"])
    out["failed"] = sum(p["status"] == "failed" for p in job["pages"])
    out["elapsed_seconds"] = round((job.get("finished") or time.time()) - job["started"])
    out["pages"] = job["pages"]
    for k in ("request_key", "error", "warning"):
        if job.get(k):
            out[k] = job[k]
    if job.get("zip"):
        out["zip"] = with_location(api, job["zip"])
    if job["status"] == "running":
        out["next"] = f"Call get_moss_job with job_id={job['job_id']} (wait_seconds up to 300) until status is not running."
    elif job["status"] != "done":
        out["next"] = (f"Call resume_moss_job with job_id={job['job_id']} to draw only the pages that are not done, in the same folder."
                       if job.get("specs") else "This job cannot be resumed. Call moss_generate_pages with the pages that are not done.")
    return out


async def _save_job(job):
    """Write pages.json (see job_store)."""
    strip = lambda d: {k: v for k, v in d.items() if k not in PICTURES}
    data = json.dumps({
        "version": job_store.VERSION, **{k: job.get(k) for k in ("job_id", "name", "status", "started", "finished", "want_zip", "request_key",
                                                                  "fingerprint", "zip", "error")},
        "owner": job_store.owner(), "needs_pictures": any(k in d for d in (job["common"], *job["specs"]) for k in PICTURES),
        "common": strip(job["common"]), "pages": [{**strip(s), "result": p} for s, p in zip(job["specs"], job["pages"])],
    }, ensure_ascii=False, indent=1).encode("utf-8", "replace")
    await asyncio.to_thread(job_store.save, output_root() / job["folder"], data, next(job_store.numbers))


async def _try_save(job):
    try:
        await _save_job(job)
        job.pop("warning", None)
    except OSError as e:        # the pictures matter more than the record
        logger.warning("[CCC MCP] job %s: pages.json not written: %s", job["job_id"], e)
        job["warning"] = f"The record of the job could not be written ({e}). It cannot be resumed after a restart of ComfyUI."


def _own_file(v, folder):
    """A file of the job as named in pages.json -> image reference, or None when it is not (any more) in the job's folder"""
    name = v.get("filename") if isinstance(v, dict) else None
    if not isinstance(name, str) or not name or Path(name).name != name:
        return None
    ref = {"filename": name, "subfolder": folder, "type": "output"}
    return ref if local_path(ref) else None


def _load_job(api, job_id):
    """A job of an earlier run of ComfyUI, from its pages.json. -> job or None"""
    path = job_store.find(_jobs_root(), job_id)
    d = job_store.load(path) if path else None
    if not d:
        return None
    folder, pages, specs = f"{SUBFOLDER}/{path.name}", [], []
    for i, entry in enumerate(d["pages"]):
        r = entry.get("result") if isinstance(entry.get("result"), dict) else {}
        specs.append({k: v for k, v in entry.items() if k not in ("result", *PICTURES)})
        page = {"page": i + 1, "status": "waiting"}
        image = _own_file(r.get("image"), folder)
        if r.get("status") == "done" and image:
            page = {**r, **page, "status": "done", "image": image, **{k: v for k, v in with_location(api, image).items() if k in ("url", "path")}}
            psd = _own_file(r.pop("psd", None), folder)
            page.pop("psd", None)
            if psd:
                page["psd"] = with_location(api, psd)
        elif r.get("status") in ("failed", "cancelled"):
            page.update({"status": r["status"], **({"error": str(r["error"])} if r.get("error") else {})})
        pages.append(page)
    status, elsewhere = d.get("status"), job_store.runs_elsewhere(d.get("owner"))
    if status == "running":
        status = "running" if elsewhere else "interrupted"
    elif status not in ("done", "partly_failed", "failed", "cancelled") or (
            status == "done" and any(p["status"] != "done" for p in pages)):    # a finished page was deleted
        status = "interrupted"
    num = lambda v: v if isinstance(v, (int, float)) else None
    started = num(d.get("started")) or path.stat().st_mtime
    job = {"job_id": job_id, "status": status, "name": safe_name(d.get("name")), "folder": folder, "total": len(pages), "pages": pages,
           "started": started, "finished": num(d.get("finished")) or (path / job_store.FILE).stat().st_mtime,
           "want_zip": bool(d.get("want_zip", True)), "request_key": d.get("request_key"), "fingerprint": d.get("fingerprint"),
           "zip": _own_file(d.get("zip"), folder), "error": str(d["error"]) if d.get("error") else None}
    if not d.get("needs_pictures"):
        job.update(specs=specs, common={k: v for k, v in d["common"].items() if k not in PICTURES})
    return job


async def _run_job(job, api, specs, common):
    try:
        digits = max(2, len(str(len(specs))))
        for i, spec in enumerate(specs):
            page = job["pages"][i]
            if page["status"] == "done":        # resumed job
                continue
            page["status"] = "running"
            try:
                name = f"page_{i + 1:0{digits}d}.png"
                s, shown = await generate(api, {**common, **spec, "num_images": 1}, job["folder"], name)
                im = s["images"][0]
                page.update({"status": "done", "image": shown[0], **{k: im[k] for k in ("url", "path", "seed", "artwork", "psd", "text_check")
                                                                    if k in im}})
                issues = [r for r in im.get("lettering", []) if "overflow" in r or "note" in r]
                if issues:
                    page["lettering_issues"] = issues
            except _tools().ToolError as e:
                page.update({"status": "failed", "error": str(e)})
            except Exception as e:      # one broken page must not stop the others
                logger.exception("[CCC MCP] job %s page %d crashed", job["job_id"], i + 1)
                page.update({"status": "failed", "error": f"Internal error: {e}"})
            await _try_save(job)
        done = [p for p in job["pages"] if p["status"] == "done"]
        if done and job["want_zip"]:
            entries = []
            for p in done:
                for ref in [p["image"]] + ([p["psd"]] if p.get("psd") else []):
                    # by page number: a page drawn again can be page_02_2.png in the folder
                    entries.append((f"page_{p['page']:0{digits}d}{Path(ref['filename']).suffix}", await api.view(ref)))
            job["zip"] = await asyncio.to_thread(_write, job["folder"], f"{job['name']}.zip", await asyncio.to_thread(_zip, entries))
        job["status"] = "done" if len(done) == len(specs) else "partly_failed" if done else "failed"
    except asyncio.CancelledError:
        for p in job["pages"]:
            if p["status"] in ("waiting", "running"):
                p["status"] = "cancelled"
        job["status"] = "cancelled"
    except Exception as e:
        logger.exception("[CCC MCP] job %s crashed", job["job_id"])
        job["status"], job["error"] = "failed", str(e)
    finally:
        job["finished"] = time.time()
        await _try_save(job)
        if job["status"] == "done":     # nothing left to resume; they can hold pictures
            job.pop("specs", None)
            job.pop("common", None)


def _check_running():
    if sum(j["status"] == "running" for j in JOBS.values()) >= 3:
        _fail("3 page jobs are already running. Wait for them or stop one with cancel_moss_job.")


async def _check_pages(specs, common):
    """Problems of any page, before the first one is drawn"""
    for i, s in enumerate(specs):
        merged = {**common, **s}
        try:
            lay, _, _ = normalize(merged.get("layout"), merged.get("width"), merged.get("height"))
            if not merged.get("prompt", "").strip() and not lay["items"]:
                _fail("prompt and layout are both empty")
            if merged.get("draw_mode") == "panels" and not _panels(lay):
                _fail("draw_mode=panels needs a layout with items of type panel (or a script)")
            if merged.get("panel_art") and len(merged["panel_art"]) != len(_panels(lay)):
                _fail("panel_art needs one entry per panel")
            await asyncio.to_thread(check_args, merged, lay)
        except _tools().ToolError as e:
            _fail(f"pages[{i}]: {e}")


async def _launch(api, job):
    """Write the first record and start drawing."""
    try:
        await _save_job(job)
    except OSError as e:
        _fail(f"Could not write to output/{job['folder']}: {e}")
    JOBS.pop(job["job_id"], None)       # a resumed job counts as the newest
    JOBS[job["job_id"]] = job
    for old in [k for k, j in JOBS.items() if j["status"] != "running"][:-JOB_KEEP]:
        del JOBS[old]
    job["task"] = asyncio.create_task(_run_job(job, api, job["specs"], job["common"]))


async def _earlier_job(api, key, fingerprint):
    """The job that was started with the same request_key, or None"""
    job = next((j for j in reversed(JOBS.values()) if j.get("request_key") == key), None)
    if not job:
        hit = await asyncio.to_thread(job_store.find_key, _jobs_root(), key)
        job = await asyncio.to_thread(_load_job, api, hit[0]) if hit else None
    if job and job.get("fingerprint") != fingerprint:
        _fail(f"request_key '{key}' already belongs to job {job['job_id']} with other arguments. Use a new request_key for a new request, "
              "or get_moss_job / resume_moss_job for the earlier one.")
    return job


async def t_generate_pages(api, a):
    async with _start:
        job, repeated = await _start_pages(api, a)
    return await _wait_job(api, job, a.get("wait_seconds", 0), a.get("preview", True), repeated)


async def _start_pages(api, a):
    """-> (job, was it already there?)"""
    T = _tools()
    if bool(a.get("pages")) == bool(a.get("script")):
        _fail("Give exactly one of pages or script")
    if a.get("draw_mode") == "panels":
        if a.get("text_mode") == "model":
            _fail("draw_mode=panels letters the pages itself: use text_mode=overlay or leave it out")
        if any(c.get("image") for c in a.get("characters") or []) and (
                a.get("character_reference") or any(p.get("character_reference") for p in a.get("pages") or [])):
            _fail("Give characters with an image or character_reference, not both")
        a = {**a, "text_mode": "overlay"}
    elif a.get("characters"):
        _fail("characters is for draw_mode=panels")
    key, fingerprint = a.get("request_key"), None
    if key is not None:
        key = key.strip()
        if not 0 < len(key) <= 200:
            _fail("request_key needs 1 to 200 characters")
        same = {k: v for k, v in a.items() if k not in ("request_key", "wait_seconds", "preview")}
        fingerprint = hashlib.sha256(json.dumps(same, sort_keys=True, ensure_ascii=False).encode("utf-8", "surrogatepass")).hexdigest()
        job = await _earlier_job(api, key, fingerprint)
        if job:
            return job, True
    _check_running()
    common = {k: v for k, v in a.items() if k not in ("pages", "script", "compose", "name", "zip", "wait_seconds", "seed", "request_key")}
    if a.get("pages"):
        specs = [dict(p) for p in a["pages"]]
        for p in specs:
            if a.get("prompt") and p.get("prompt"):
                p["prompt"] = f"{a['prompt'].strip()} {p['prompt'].strip()}"
    else:
        script = T._script_arg(a["script"])
        specs = []
        for n in range(1, len(script["pages"]) + 1):
            c = await T.t_compose_page(api, {**(a.get("compose") or {}), "script": script, "page": n,
                                             **({"canvas_width": a["width"]} if a.get("width") else {})})
            specs.append({"prompt": a.get("prompt") or "Manga page.", "layout": c["moss_layout"]})
        common.pop("height", None)      # follows the page shape
        for s in specs:                 # frame and the like for every page
            s["layout"] = {**s["layout"], **(a.get("layout") or {})}
        common.pop("layout", None)
    if a.get("draw_mode") == "panels" and re.search(r"monochrome|black[- ]and[- ]white|gr[ae]yscale", a.get("prompt", ""), re.I):
        for s in specs:
            if s.get("layout"):
                s["layout"] = {**s["layout"], "meta": list(dict.fromkeys([*(s["layout"].get("meta") or []), "monochrome"]))[-12:]}
    for i, s in enumerate(specs):
        if a.get("seed") is not None:
            s.setdefault("seed", a["seed"] + i)
    await _check_pages(specs, common)
    if a.get("verify_text"):
        common["ocr_model"] = await pick_ocr_model(api, a)
    job_id = time.strftime("%Y%m%d_%H%M%S_") + uuid.uuid4().hex[:4]
    name = safe_name(a.get("name"), "pages")
    job = {"job_id": job_id, "status": "running", "name": name, "folder": f"{SUBFOLDER}/{name}_{job_id}", "total": len(specs),
           "pages": [{"page": i + 1, "status": "waiting"} for i in range(len(specs))], "started": time.time(),
           "want_zip": a.get("zip", True), "request_key": key, "fingerprint": fingerprint, "specs": specs, "common": common}
    await _launch(api, job)
    return job, False


async def _resume(api, job_id):
    job = await _job(api, job_id)
    if job["status"] == "done" or (job["status"] == "running" and job.get("task")):
        return job
    if job["status"] == "running":
        _fail(f"Job {job_id} is running in another ComfyUI that uses the same output folder.")
    if not job.get("specs"):
        _fail("This job cannot be resumed: its reference pictures were not saved (it was started from the AI chat panel before ComfyUI "
              "was restarted). Call moss_generate_pages with the pages that are not done.")
    _check_running()
    if job.get("task"):
        await asyncio.wait({job["task"]})       # it may still be writing its last record
    T = _tools()
    if JOBS.get(job_id) is not job:     # from the file: check it like the arguments of a new call
        problem = T.validate(T.TOOL_MAP["moss_generate_pages"]["inputSchema"], {**job["common"], "pages": job["specs"]})
        if problem:
            _fail(f"pages.json of job {job_id} was changed and cannot be used: {problem}")
    await _check_pages(job["specs"], job["common"])
    job["pages"] = [p if p["status"] == "done" else {"page": p["page"], "status": "waiting"} for p in job["pages"]]
    job.update(status="running", started=time.time(), finished=None, zip=None, error=None)
    await _launch(api, job)
    return job


async def t_resume_job(api, a):
    async with _start:
        job = await _resume(api, a["job_id"])
    return await _wait_job(api, job, a.get("wait_seconds", 0), a.get("preview", True))


async def _wait_job(api, job, seconds, preview, repeated=False):
    if job["status"] == "running" and seconds and job.get("task"):
        await asyncio.wait({job["task"]}, timeout=seconds)
    refs = [p["image"] for p in job["pages"] if p.get("image")]
    view = _job_view(job, api)
    if repeated:
        view = {"note": "This request_key was used before: this is the earlier job, nothing new was started.", **view}
    return await _tools()._with_previews(api, view, refs, preview and job["status"] != "running")


async def _job(api, job_id):
    job = JOBS.get(job_id) or await asyncio.to_thread(_load_job, api, job_id)
    if not job:
        known = list(dict.fromkeys([*reversed(JOBS), *(i for i, _ in await asyncio.to_thread(job_store.folders, _jobs_root()))]))
        _fail(f"Job {job_id} not found (jobs are found by the pages.json in their folder under output/{SUBFOLDER}). "
              f"Newest jobs: {', '.join(known[:10]) or 'none'}")
    return job


async def t_get_job(api, a):
    return await _wait_job(api, await _job(api, a["job_id"]), a.get("wait_seconds", 0), a.get("preview", True))


async def t_cancel_job(api, a):
    job = await _job(api, a["job_id"])
    if job["status"] == "running":
        if not job.get("task"):
            _fail(f"Job {job['job_id']} is running in another ComfyUI that uses the same output folder. Stop it there.")
        job["task"].cancel()
        await asyncio.wait({job["task"]}, timeout=10)
    return {**_job_view(job, api), "note": "The page being drawn may still finish in ComfyUI's queue; its picture stays in "
                                           f"output/{SUBFOLDER}."}
