"""Mask edit (Nano Banana 3) for the MCP server: mask drawing, API-ready images and result compositing.

A port of static/js/nb-mask-editor.js (maskLayout / buildMaskRequest / applyMaskResult); keep both in step.
The API wants a PNG mask of exactly the base image's size (white = edit), an opaque base image between 512x512
and about 2K, and answers only in fixed aspect ratios. So the base is padded with white to the nearest ratio,
and the padding is cut off the result.
"""

import base64
import io
import math
from dataclasses import dataclass

RATIOS = [(1, 1), (2, 3), (3, 2), (3, 4), (4, 3), (4, 5), (5, 4), (9, 16), (16, 9), (21, 9), (1, 4), (4, 1), (1, 8), (8, 1)]
MAX_AREA = 4_000_000
MIN_SIDE = 512
MAX_PNG_BYTES = 7_500_000  # larger base images are sent as JPEG


class MaskError(ValueError):
    pass


@dataclass
class MaskRequest:
    base: dict      # {data, mime}
    mask: dict      # {data, mime}
    width: int      # size sent to the API (with padding)
    height: int
    box: tuple      # (x, y, w, h) of the picture inside the padding
    source: object  # original picture (PIL, RGB or RGBA)
    paint: object   # mask at the original size (PIL, L)


def mask_layout(w: int, h: int):
    """-> (W, H, (x, y, w, h)): padded size and the place of the picture in it."""
    r = w / h
    a, b = min(RATIOS, key=lambda c: abs(math.log(c[0] / c[1] / r)))
    ratio = a / b

    def fit(s):
        iw, ih = max(1, round(w * s)), max(1, round(h * s))
        W, H = max(iw, round(ih * ratio)), max(ih, round(iw / ratio))
        return W, H, ((W - iw) // 2, (H - ih) // 2, iw, ih)

    W, H, box = fit(1)
    s = min(1.0, math.sqrt(MAX_AREA / (W * H)))
    short = min(W, H) * s
    if short < MIN_SIDE:
        s *= (MIN_SIDE + 1) / short
    return (W, H, box) if s == 1 else fit(s)


def _open(data: bytes):
    from PIL import Image, ImageOps  # bundled with ComfyUI
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
    has_alpha = im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info
    return im.convert("RGBA" if has_alpha else "RGB")


def _on(im, color):
    """Flatten transparency onto a plain color."""
    from PIL import Image
    if im.mode != "RGBA":
        return im
    out = Image.new("RGB", im.size, color)
    out.paste(im, mask=im.getchannel("A"))
    return out


def _draw_mask(size, areas, mask_data):
    from PIL import Image, ImageDraw
    w, h = size
    if mask_data:
        m = _on(_open(mask_data), "black").convert("L")
        if abs(math.log((m.width / m.height) / (w / h))) > 0.02:
            raise MaskError(f"The mask image ({m.width}x{m.height}) must have the same shape as the first reference image ({w}x{h}).")
        paint = m.resize(size, Image.LANCZOS) if m.size != size else m
        paint = paint.point(lambda v: 255 if v > 127 else 0)
    else:
        paint = Image.new("L", size, 0)
    draw = ImageDraw.Draw(paint)
    for a in areas or []:
        x1, y1 = max(0.0, a["x"]) * w, max(0.0, a["y"]) * h
        x2, y2 = min(1.0, a["x"] + a["w"]) * w - 1, min(1.0, a["y"] + a["h"]) * h - 1
        if x2 < x1 or y2 < y1:
            continue
        (draw.ellipse if a.get("shape") == "ellipse" else draw.rectangle)((x1, y1, x2, y2), fill=255)
    return paint


def _encode(im, fmt, **kw) -> bytes:
    out = io.BytesIO()
    im.save(out, fmt, **kw)
    return out.getvalue()


def build_request(image_data: bytes, areas=None, mask_data: bytes = None) -> MaskRequest:
    from PIL import Image
    source = _open(image_data)
    paint = _draw_mask(source.size, areas, mask_data)
    W, H, (x, y, w, h) = mask_layout(*source.size)
    base = Image.new("RGB", (W, H), "white")
    base.paste(_on(source, "white").resize((w, h), Image.LANCZOS), (x, y))
    mask = Image.new("L", (W, H), 0)
    mask.paste(paint.resize((w, h), Image.BILINEAR).point(lambda v: 255 if v > 127 else 0), (x, y))
    if not mask.getbbox():
        raise MaskError("The mask is empty: nothing in the picture is marked for editing.")
    mime, data = "image/png", _encode(base, "PNG")
    if len(data) > MAX_PNG_BYTES:
        mime, data = "image/jpeg", _encode(base, "JPEG", quality=95)

    def part(raw, mime_):
        return {"data": base64.b64encode(raw).decode("ascii"), "mime": mime_}
    return MaskRequest(part(data, mime), part(_encode(mask.convert("RGB"), "PNG"), "image/png"), W, H, (x, y, w, h), source, paint)


def apply_result(result_b64: str, req: MaskRequest, keep_outside: bool = True) -> str:
    """Cut the padding off; keep_outside: put only the masked area over the original picture. -> PNG (base64)"""
    from PIL import Image, ImageChops, ImageFilter
    res = _open(base64.b64decode(result_b64.split(",", 1)[-1])).convert("RGB")
    kx, ky = res.width / req.width, res.height / req.height
    x, y, w, h = req.box
    crop = (x * kx, y * ky, (x + w) * kx, (y + h) * ky)
    if not keep_outside:
        size = (max(1, round(w * kx)), max(1, round(h * ky)))
        return base64.b64encode(_encode(res.resize(size, Image.LANCZOS, box=crop), "PNG")).decode("ascii")
    size = req.source.size
    edit = res.resize(size, Image.LANCZOS, box=crop)
    # Blur the mask slightly outwards so that the border does not show as a line
    soft = ImageChops.lighter(req.paint.filter(ImageFilter.GaussianBlur(max(1, round(max(size) * 0.003)))), req.paint)
    if req.source.mode == "RGBA":
        top = edit.convert("RGBA")
        top.putalpha(soft)
        out = Image.alpha_composite(req.source, top)
    else:
        out = Image.composite(edit, req.source, soft)
    return base64.b64encode(_encode(out, "PNG")).decode("ascii")
