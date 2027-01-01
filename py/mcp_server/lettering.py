"""Panel borders, speech balloons and lettering drawn over a picture with real fonts (Pillow only).

Input is the MOSS-Image layout (items with x, y, w, h in pixels). Everything is kept as separate layers, so the same
result can be saved as a flat picture or as a PSD.
"""

import io
import math
import random
import re
from dataclasses import dataclass, field

from . import comic_logic as L
from . import fonts
from .psd_alpha import mark_merged_alpha

SS = 3                 # supersampling of balloons and borders
MARGIN = 0.5           # boxes may stick out of the picture by this part of its size
MAX_FONT = 1000
WORD_SHRINK = 0.7      # letters may get this much smaller to keep words in one line
MAX_LAYER_PIXELS = 120_000_000
MAX_TOTAL_PIXELS = 300_000_000   # all balloons and letters of one picture together
MAX_SS_PIXELS = 60_000_000   # above this a balloon is drawn with less supersampling
LINE_HEIGHT = 1.35
MIN_FONT = 8
SHAPES = L.BALLOON_SHAPES + ["none"]

# Characters turned by 90 degrees in vertical text
_ROTATE = set("ー－-‐–—―…‥〜～~「」『』（）()［］[]｛｝{}〈〉《》【】〔〕＜＞<>＝=：:；;→←|｜")
_MIRROR = set("ー〜～~")     # their vertical form is also mirrored
_CORNER = set("、。，．")     # moved to the upper right of the cell
_SMALL = set("ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ")
# side by side in one cell: !? pairs and 1-2 digit numbers. Longer Latin words are turned as a whole.
_TOKENS = re.compile(r"[!！?？]{2}(?![!！?？])|(?<![0-9A-Za-z])[0-9]{1,2}(?![0-9A-Za-z])|[A-Za-z0-9][A-Za-z0-9'’.,&%-]*[A-Za-z0-9%]|.", re.S)
_HALF = str.maketrans("！？", "!?")


@dataclass
class Layer:
    name: str
    image: object       # RGBA
    left: int = 0
    top: int = 0
    kind: str = "text"  # art | frame | balloon | text


@dataclass
class Result:
    image: object
    layers: list
    report: list = field(default_factory=list)


def check_geometry(items, size):
    """Reject boxes far outside the picture (wrong units, NaN): a layer is as large as its box, so they would eat the memory."""
    def bad(v, length):
        return not -length * MARGIN <= v <= length * (1 + MARGIN)       # also true for NaN
    W, H = size
    for n, it in enumerate(items):
        pts = [(it["x"], it["y"]), (it["x"] + it["w"], it["y"] + it["h"])]
        if it.get("tail"):
            pts.append((it["tail"]["x"], it["tail"]["y"]))
        pts += parse_points(it.get("points")) or []
        for x, y in pts:
            if bad(x, W) or bad(y, H):
                raise ValueError(f"layout.items[{n}] lies far outside the {W}x{H} picture (point {x:.0f},{y:.0f}). Boxes are in "
                                 "pixels of that picture; set layout.width/height when they were made for another size")


def _check_pixels(w, h, what):
    if w * h > MAX_LAYER_PIXELS:
        raise ValueError(f"{what} would be {w}x{h} px, which is too large. Use a smaller box, font_size or a shorter text")


def color(value, default):
    from PIL import ImageColor
    try:
        return ImageColor.getrgb(str(value or default))[:3]
    except ValueError:
        raise ValueError(f"'{value}' is not a color (use #rrggbb)")


# ── panels ─────────────────────────────────────────────────────────────────

def parse_points(points):
    """'x,y x,y ...' or [[x, y], ...] -> [(x, y)] or None."""
    if not points:
        return None
    if isinstance(points, str):
        n = [float(v) for v in re.findall(r"-?\d+(?:\.\d+)?", points)]
        points = list(zip(n[::2], n[1::2]))
    pts = [(float(p[0]), float(p[1])) for p in points]
    return pts if len(pts) >= 3 else None


def panel_polygon(it):
    x, y, w, h = it["x"], it["y"], it["w"], it["h"]
    return parse_points(it.get("points")) or [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]


def apply_gap(items, gap):
    """Set the distance between neighboring rectangular panels to gap px (slanted and inset panels are kept)."""
    panels = [i for i, it in enumerate(items) if it.get("type") == "panel" and not it.get("points")]
    box = {i: [items[i]["x"], items[i]["y"], items[i]["x"] + items[i]["w"], items[i]["y"] + items[i]["h"]] for i in panels}
    new = {i: list(b) for i, b in box.items()}
    for i in panels:
        for j in panels:
            if i == j:
                continue
            a, b = box[i], box[j]
            for lo, hi, o0, o1 in ((0, 2, 1, 3), (1, 3, 0, 2)):
                d = b[lo] - a[hi]
                overlap = min(a[o1], b[o1]) - max(a[o0], b[o0])
                # neighbors only: a small distance, facing each other
                if -3 <= d <= 0.25 * min(a[hi] - a[lo], b[hi] - b[lo]) and overlap > 3:
                    mid = (a[hi] + b[lo]) / 2
                    new[i][hi] = min(new[i][hi], mid - gap / 2) if new[i][hi] != a[hi] else mid - gap / 2
                    new[j][lo] = max(new[j][lo], mid + gap / 2) if new[j][lo] != b[lo] else mid + gap / 2
    out = []
    for i, it in enumerate(items):
        if i in new and new[i] != box[i]:
            x0, y0, x1, y1 = new[i]
            if x1 - x0 < 16 or y1 - y0 < 16:
                raise ValueError("frame.gap is too large for these panels")
            it = {**it, "x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}
        out.append(it)
    return out


def _frame_layers(size, items, frame, keep_boxes):
    from PIL import Image, ImageDraw
    polys = [panel_polygon(it) for it in items if it.get("type") == "panel"]
    if not frame or not polys:
        return []
    W, H = size
    up = lambda pts: [(x * SS, y * SS) for x, y in pts]
    down = lambda im: im.resize((W, H), Image.LANCZOS)
    keep = Image.new("L", (W, H), 255)      # text the model drew must not be covered
    for b in keep_boxes:
        ImageDraw.Draw(keep).rectangle([b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]], fill=0)

    def layer(name, mask, rgb):
        from PIL import ImageChops
        im = Image.new("RGBA", (W, H), (*rgb, 0))
        im.putalpha(ImageChops.multiply(down(mask), keep))
        return Layer(name, im, 0, 0, "frame")
    out = []
    if frame.get("background"):
        m = Image.new("L", (W * SS, H * SS), 255)
        for p in polys:
            ImageDraw.Draw(m).polygon(up(p), fill=0)
        out.append(layer("Page background", m, color(frame["background"], "#ffffff")))
    bw = frame.get("border_width", 4)
    if bw > 0:
        m = Image.new("L", (W * SS, H * SS), 0)
        d = ImageDraw.Draw(m)
        r = bw * SS / 2
        for p in polys:                     # a later panel lies over the earlier ones
            q = up(p)
            d.polygon(q, fill=0)
            d.line(q + [q[0]], fill=255, width=max(1, round(bw * SS)))
            for x, y in q:                  # square corners
                d.rectangle([x - r, y - r, x + r - 1, y + r - 1], fill=255)
        out.append(layer("Panel borders", m, color(frame.get("border_color"), "#000000")))
    return out


# ── balloons ───────────────────────────────────────────────────────────────

def _outline(shape, cx, cy, rx, ry, seed):
    n = 240
    ring = lambda f: [(cx + rx * f(t) * math.cos(t), cy + ry * f(t) * math.sin(t)) for t in (2 * math.pi * i / n for i in range(n))]
    if shape == "bomb":
        rnd = random.Random(seed)
        k = max(14, min(26, round((rx + ry) / 9)))
        pts = []
        for i in range(k * 2):
            t = math.pi * i / k + rnd.uniform(-0.25, 0.25) * math.pi / k
            r = rnd.uniform(0.92, 1.0) if i % 2 == 0 else rnd.uniform(0.76, 0.82)
            pts.append((cx + rx * r * math.cos(t), cy + ry * r * math.sin(t)))
        return pts
    if shape in ("thought", "cloudpuffy"):
        k = 11 if shape == "cloudpuffy" else 9
        return ring(lambda t: 0.86 + 0.14 * abs(math.sin(k * t / 2)))
    if shape == "cloudwavy":
        return ring(lambda t: 0.94 + 0.06 * math.sin(12 * t))
    if shape == "caption":
        return [(cx - rx, cy - ry), (cx + rx, cy - ry), (cx + rx, cy + ry), (cx - rx, cy + ry)]
    return ring(lambda t: 1.0)


def _balloon_layer(it, shape, index, size):
    from PIL import Image, ImageDraw
    x, y, w, h = it["x"], it["y"], it["w"], it["h"]
    line = it.get("balloon_line_width", max(2.0, size[0] / 400))
    if shape == "bomb":
        line *= 1.4
    tail = it.get("tail") if isinstance(it.get("tail"), dict) else None
    xs, ys = [x, x + w], [y, y + h]
    if tail:
        xs.append(tail["x"]), ys.append(tail["y"])
    pad = math.ceil(line * 2) + 2
    left, top = math.floor(min(xs)) - pad, math.floor(min(ys)) - pad
    W, H = math.ceil(max(xs)) + pad - left, math.ceil(max(ys)) + pad - top
    _check_pixels(W, H, f"Balloon {index}")
    ss = next((n for n in range(SS, 1, -1) if W * H * n * n <= MAX_SS_PIXELS), 1)
    mask = Image.new("L", (W * ss, H * ss), 0)
    d = ImageDraw.Draw(mask)
    P = lambda px, py: ((px - left) * ss, (py - top) * ss)
    cx, cy = x + w / 2, y + h / 2
    inset = line / 2
    pts = _outline(shape, cx, cy, max(1, w / 2 - inset), max(1, h / 2 - inset), f"{index}:{it.get('text')}")
    d.polygon([P(*p) for p in pts], fill=255)
    if tail:
        tx, ty = tail["x"], tail["y"]
        dx, dy = tx - cx, ty - cy
        dist = math.hypot(dx, dy) or 1
        if shape == "thought":              # a trail of bubbles toward the speaker
            edge = 1 / math.sqrt((dx / dist / (w / 2)) ** 2 + (dy / dist / (h / 2)) ** 2)
            for f, r in ((0.25, 0.085), (0.6, 0.06), (0.92, 0.04)):
                s = edge + (dist - edge) * f
                if dist > edge:
                    r = max(line * 1.5, min(w, h) * r)
                    qx, qy = P(cx + dx / dist * s, cy + dy / dist * s)
                    d.ellipse([qx - r * ss, qy - r * ss, qx + r * ss, qy + r * ss], fill=255)
        else:
            b = min(w, h) * 0.13
            nx, ny = -dy / dist * b, dx / dist * b
            s = 0.55 * min(w, h) / 2 / dist
            bx, by = cx + dx * s, cy + dy * s
            d.polygon([P(bx + nx, by + ny), P(tx, ty), P(bx - nx, by - ny)], fill=255)
    # outer line: the shape minus itself shrunk by the line width
    from PIL import ImageFilter
    k = max(1, round(line * ss / 2)) * 2 + 1
    inner = mask.filter(ImageFilter.MinFilter(k)) if k <= 9 else _erode(mask, k // 2)
    im = Image.new("RGBA", mask.size, (*color(it.get("balloon_line_color"), "#000000"), 255))
    im.paste((*color(it.get("balloon_color"), "#ffffff"), 255), (0, 0), inner)
    im.putalpha(mask)
    im = im.resize((W, H), Image.LANCZOS)
    return Layer(f"Balloon {index}", im, left, top, "balloon")


def _erode(mask, r):
    from PIL import ImageFilter
    while r > 0:
        step = min(r, 4)
        mask = mask.filter(ImageFilter.MinFilter(step * 2 + 1))
        r -= step
    return mask


# ── text ───────────────────────────────────────────────────────────────────

def _tokens(line):
    return [t for t in _TOKENS.findall(line) if t != "\n"]


def _is_pair(tok):
    return len(tok) == 2 and all(c in "!！?？" for c in tok) or (tok.isdigit() and len(tok) <= 2)


def _advance(tok, path, fs):
    if tok.isspace():
        return fs * 0.5
    if len(tok) > 1 and not _is_pair(tok):
        return fonts.load(path, fs).getlength(tok)
    return fs


def _extent(line, path, fs, vertical):
    return sum(_advance(t, path, fs) for t in _tokens(line)) if vertical else fonts.load(path, fs).getlength(line)


def _fits(lines, path, fs, vertical, rx, ry, oval, safety, stroke):
    along = max((_extent(ln, path, fs, vertical) for ln in lines), default=0)
    across = (len(lines) - 1) * fs * LINE_HEIGHT + fs
    w, h = (across, along) if vertical else (along, across)
    pad = fs * (0.22 if oval else 0.35) + stroke
    a, b = (w / 2 + pad) / (rx * safety), (h / 2 + pad) / (ry * safety)
    return math.hypot(a, b) if oval else max(a, b)


_PHRASE = re.compile(r"[^、。，．！？!?…‥]*[、。，．！？!?…‥]+[」』）]*|[^、。，．！？!?…‥]+")


def _script(c):
    if c.isspace():
        return "space"
    if "ぁ" <= c <= "ゟ":
        return "hira"
    if "ァ" <= c <= "ヺ" or c in "ー・ヽヾ" or "ｦ" <= c <= "ﾟ":
        return "kata"
    if "一" <= c <= "鿿" or "㐀" <= c <= "䶿" or c in "々〆ヶ":
        return "han"
    return "word" if c.isalnum() or c in "'’-_." else "mark"


def words(text):
    """Split one line where a break reads well. There is no dictionary: a change of script (三毛猫の|ローカル|動画日記),
    the particle を and punctuation decide, so a long run of kanji or hiragana stays in one piece."""
    kinds = [_script(c) for c in text]
    runs = [1] * len(text)                      # length of the run of the same script around each character
    i = 0
    while i < len(text):
        j = i
        while j < len(text) and kinds[j] == kinds[i]:
            j += 1
        runs[i:j] = [j - i] * (j - i)
        i = j

    def can_break(i):                           # between text[i - 1] and text[i]
        a, b, ka, kb = text[i - 1], text[i], kinds[i - 1], kinds[i]
        if L.starts_no_start(b, a) or a in L.NO_LINE_END or kb == "space":
            return False
        if ka in ("space", "mark") or kb == "mark":
            return not (ka == kb == "mark") or b in L.NO_LINE_END
        if ka == "hira":
            if kb == "hira":                    # を|つくる, 猫は|お茶
                return a == "を" or (b in "おご" and a in "はがでにともの" and kinds[i + 1:i + 2] == ["han"])
            return a not in "おご"               # お茶
        if ka == kb or kb == "hira" or a.isdigit():
            return False                        # 動画, 作り, 3時
        return not (ka == "han" and runs[i - 1] == 1 or kb == "han" and runs[i] == 1)      # 新アプリ, アプリ内

    out = [text[:1]]
    for i in range(1, len(text)):
        if can_break(i):
            out.append(text[i])
        else:
            out[-1] += text[i]
    return out


def _wrap_words(text, extent_of, max_extent):
    lines = []
    for para in text.split("\n"):
        line = ""
        for word in words(para):
            if line and extent_of((line + word).rstrip()) > max_extent:
                lines.append(line.rstrip())
                line = word
            else:
                line += word
        lines.append(line.rstrip())
    return lines


def _splits_words(text, lines):
    """True when a line ends inside a word."""
    def ends(parts):
        n, out = 0, set()
        for part in parts:
            n += len("".join(part.split()))
            out.add(n)
        return out
    return not ends(lines) <= ends(w for para in text.split("\n") for w in words(para))


def fit_text(text, w, h, shape, path, vertical, size=None, stroke=0):
    """-> (font px, lines, overflow). Breaks after punctuation or between words when that costs little size, else as large as fits."""
    best = _fit(text, w, h, shape, path, vertical, size, stroke)
    parts = _PHRASE.findall(text)
    if len(best[1]) > 1 and "\n" not in text and 2 <= len(parts) <= 5 and "".join(parts) == text and not re.search("[A-Za-z]", text):
        fs, lines, overflow = _fit("\n".join(parts), w, h, shape, path, vertical, size, stroke)
        if lines == parts and not overflow and fs >= best[0] * 0.8:
            return fs, lines, overflow
    if not best[2] and _splits_words(text, best[1]):
        whole = _fit(text, w, h, shape, path, vertical, best[0], stroke, _wrap_words)
        if not whole[2] and whole[0] >= best[0] * WORD_SHRINK:
            return whole
    return best


def _fit(text, w, h, shape, path, vertical, size=None, stroke=0, wrap=L.wrap_text_kinsoku):
    """size is the largest size to try; it shrinks until the text fits the box."""
    oval = shape in L._OVAL_SHAPES
    safety = {"bomb": 0.82, "thought": 0.9, "cloudpuffy": 0.9, "cloudwavy": 0.93}.get(shape, 1.0)
    if shape == "none":
        safety = 1.08                       # no balloon line to stay away from
    rx, ry = max(1, w / 2), max(1, h / 2)
    top = int(min(MAX_FONT, size or min(max(w, h), min(w, h) * 1.2)))
    smallest = min(MIN_FONT, top)
    best = orphan = None
    for fs in range(top, smallest - 1, -1):
        if orphan and fs < orphan[0] * 0.8:
            return (*orphan, False)
        whole = 2 * (ry if vertical else rx)
        seen = set()
        for frac in (1.0, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2):
            lines = wrap(text, lambda s: _extent(s, path, fs, vertical), max(fs, whole * frac))
            key = tuple(lines)
            if key in seen:
                continue
            seen.add(key)
            score = _fits(lines, path, fs, vertical, rx, ry, oval, safety, stroke)
            if score <= 1 and len(lines) > 1 and len(lines[-1]) == 1 and fs > smallest:
                orphan = orphan or (fs, lines)      # one character alone in the last line: prefer a slightly smaller size
                continue
            if fs == smallest and (best is None or score < best[0]):
                best = (score, lines)
            elif score <= 1 and (best is None or score < best[0]):
                best = (score, lines)
        if best and (best[0] <= 1 or fs == smallest):
            return fs, best[1], best[0] > 1
    return smallest, [text], True


def _glyph(ch, path, fs, stroke):
    """One em cell (with a margin for strokes) with the character in it, as an L mask pair (fill, stroke)."""
    from PIL import Image, ImageDraw
    m = stroke + math.ceil(fs * 0.25)
    n = fs + m * 2
    font = fonts.load(path, fs)
    out = []
    for sw in (0, stroke):
        im = Image.new("L", (n, n), 0)
        ImageDraw.Draw(im).text((n / 2, n / 2), ch, font=font, fill=255, anchor="mm", stroke_width=sw)
        out.append(im)
    return out, m


def _draw_vertical(fill, line_mask, lines, path, fs, stroke, bold):
    from PIL import Image, ImageChops, ImageDraw, ImageOps
    W, H = fill.size
    lh = fs * LINE_HEIGHT
    x0 = W / 2 + (len(lines) - 1) * lh / 2          # first column: right end
    asc, desc = fonts.load(path, fs).getmetrics()

    def put(dst, im, x, y):
        x, y = round(x), round(y)
        box = (x, y, x + im.width, y + im.height)
        dst.paste(ImageChops.lighter(dst.crop(box), im), box)

    longest = max((_extent(ln, path, fs, True) for ln in lines), default=0)
    for i, ln in enumerate(lines):
        cx = x0 - i * lh
        y = H / 2 - longest / 2                     # columns start at the same height
        for tok in _tokens(ln):
            adv = _advance(tok, path, fs)
            if tok.isspace():
                y += adv
                continue
            for dst, sw in ((fill, bold), (line_mask, stroke + bold)):
                if dst is None:
                    continue
                pad = sw + math.ceil(fs * 0.3)
                if _is_pair(tok):                   # side by side in one cell
                    t = tok.translate(_HALF)
                    f = fonts.load(path, fs)
                    tw = f.getlength(t)
                    im = Image.new("L", (math.ceil(max(tw, fs)) + pad * 2, fs + pad * 2), 0)
                    ImageDraw.Draw(im).text((im.width / 2, im.height / 2), t, font=f, fill=255, anchor="mm", stroke_width=sw)
                    if tw > fs * 1.05:
                        im = im.resize((round(im.width * fs * 1.05 / tw), im.height), Image.LANCZOS)
                    put(dst, im, cx - im.width / 2, y + fs / 2 - im.height / 2)
                    continue
                # baseline position of the em box, so that small kana and punctuation keep their place in the cell
                w = math.ceil(adv if len(tok) > 1 else fs)
                im = Image.new("L", (w + pad * 2, fs + pad * 2), 0)
                f = fonts.load(path, fs)
                dx = (w - f.getlength(tok)) / 2
                base = pad + fs * 0.88
                ImageDraw.Draw(im).text((pad + dx, base), tok, font=f, fill=255, anchor="ls", stroke_width=sw)
                if len(tok) > 1 or tok in _ROTATE:
                    im = im.rotate(-90, expand=True)
                    if tok in _MIRROR:
                        im = ImageOps.mirror(im)
                    put(dst, im, cx - im.width / 2, y - pad)
                    continue
                ox = oy = 0
                if tok in _CORNER:
                    ox, oy = fs * 0.6, -fs * 0.6
                elif tok in _SMALL:
                    ox, oy = fs * 0.1, -fs * 0.1
                put(dst, im, cx - im.width / 2 + ox, y - pad + oy)
            y += adv


def _text_layer(it, index, lines, fs, path, vertical, stroke, bold):
    from PIL import Image, ImageDraw
    x, y, w, h = it["x"], it["y"], it["w"], it["h"]
    ext = max((_extent(ln, path, fs, vertical) for ln in lines), default=fs)
    across = len(lines) * fs * LINE_HEIGHT
    m = stroke + bold + fs
    tw, th = (across, ext) if vertical else (ext, across)
    W, H = math.ceil(max(w, tw)) + m * 2, math.ceil(max(h, th)) + m * 2
    left, top = round(x + w / 2 - W / 2), round(y + h / 2 - H / 2)
    _check_pixels(W, H, f"Text {index}")
    fill = Image.new("L", (W, H), 0)
    line_mask = Image.new("L", (W, H), 0) if stroke else None
    if vertical:
        _draw_vertical(fill, line_mask, lines, path, fs, stroke, bold)
    else:
        f = fonts.load(path, fs)
        lh = fs * LINE_HEIGHT
        for i, ln in enumerate(lines):
            pos = (W / 2, H / 2 + (i - (len(lines) - 1) / 2) * lh)
            for dst, sw in ((fill, bold), (line_mask, stroke + bold)):
                if dst is not None:
                    ImageDraw.Draw(dst).text(pos, ln, font=f, fill=255, anchor="mm", stroke_width=sw)
    rgb = color(it.get("color"), "#000000")
    if stroke:
        im = Image.new("RGBA", (W, H), (*color(it.get("outline_color"), "#ffffff"), 0))
        im.putalpha(line_mask)
        top_im = Image.new("RGBA", (W, H), (*rgb, 0))
        top_im.putalpha(fill)
        im.alpha_composite(top_im)
    else:
        im = Image.new("RGBA", (W, H), (*rgb, 0))
        im.putalpha(fill)
    box = im.getbbox()
    if box:
        im, left, top = im.crop(box), left + box[0], top + box[1]
    return Layer(f"Text {index}: {it['text'][:24]}".replace("\n", " "), im, left, top, "text")


# ── page ───────────────────────────────────────────────────────────────────

def _font_key(it):
    return it.get("font_family") or "", bool(it.get("bold"))


def _page_fonts(texts):
    """Chinese or Korean pages: {font key: (path, synthetic bold)}, one font for all texts, so that balloons whose
    characters happen to be in the Japanese font too do not look different. Japanese pages are not in the result."""
    out = {}
    for key in {_font_key(it) for it in texts}:
        chars = "".join(sorted({c for it in texts if _font_key(it) == key for c in it["text"]}))
        letters = [c for c in fonts.missing(fonts.resolve(*key)[0], chars) if c.isalpha()]
        if letters and fonts.missing(fonts.resolve("gothic", key[1])[0], "".join(letters)):
            alt = fonts.covering(chars, key[1])
            if alt:
                out[key] = alt
    return out


def render(art, items, frame=None, draw_text=True, vertical_default=False):
    """Letter one picture. draw_text=False draws only the panel frame (the model drew the text itself)."""
    art = art.convert("RGBA")
    texts = [it for it in items if it.get("type") == "text" and str(it.get("text") or "").strip()]
    layers = [Layer("Artwork", art, 0, 0, "art")]
    layers += _frame_layers(art.size, items, frame, [] if draw_text else texts)
    report, top = [], []
    if draw_text:
        page_font = _page_fonts(texts)
        for n, it in enumerate(texts, 1):
            if sum(ly.image.width * ly.image.height for ly in layers[1:] + top) > MAX_TOTAL_PIXELS:
                raise ValueError("the balloons and texts are too large in total. Use smaller boxes or fewer texts")
            shape = it.get("balloon") or "normal"
            path, synth, note = fonts.resolve(it.get("font_family") or "", bool(it.get("bold")))
            missing = fonts.missing(path, it["text"])
            alt = page_font.get(_font_key(it)) or (missing and fonts.covering("".join(sorted(set(it["text"]))), bool(it.get("bold"))))
            if alt:
                path, synth = alt
                why = f"The font has no {''.join(missing)}" if missing else "Same font as the other texts of the page"
                note = f"{why}; {fonts.load(path, 16).getname()[0]} was used"
            elif missing:
                note = f"No installed font has {''.join(missing)}"
            vertical = bool(it.get("vertical", vertical_default))
            stroke = round(it.get("outline_width", 0))
            fs, lines, overflow = fit_text(str(it["text"]).strip(), it["w"], it["h"], shape, path, vertical, it.get("font_size"), stroke)
            bold = max(1, round(fs / 28)) if synth else 0
            if shape != "none":
                layers.append(_balloon_layer(it, shape, n, art.size))
            top.append(_text_layer(it, n, lines, fs, path, vertical, stroke, bold))
            info = {"text": it["text"], "font": fonts.load(path, 16).getname()[0], "font_size": fs, "lines": lines}
            if it.get("font_size") and fs < int(it["font_size"]):
                info["shrunk_from"] = it["font_size"]
            if overflow:
                info["overflow"] = "The text does not fit this box; enlarge the box or shorten the text"
            if note:
                info["note"] = note
            report.append(info)
    layers += top                                   # all text above all balloons
    return Result(flatten(layers, art.size), layers, report)


def flatten(layers, size):
    from PIL import Image
    out = Image.new("RGBA", size, (255, 255, 255, 255))
    for ly in layers:
        x0, y0 = max(0, ly.left), max(0, ly.top)        # parts outside the page are cut
        x1, y1 = min(size[0], ly.left + ly.image.width), min(size[1], ly.top + ly.image.height)
        if x1 > x0 and y1 > y0:
            out.alpha_composite(ly.image, (x0, y0), (x0 - ly.left, y0 - ly.top, x1 - ly.left, y1 - ly.top))
    return out.convert("RGB")


def to_psd(result) -> bytes:
    """Layered PSD: artwork, panel frame, every balloon and every text on its own (raster) layer."""
    try:
        from psd_tools import PSDImage
        from psd_tools.api.layers import PixelLayer
    except ImportError:
        raise RuntimeError("psd-tools is not installed in ComfyUI's Python (pip install psd-tools)")
    psd = PSDImage.frompil(result.image.convert("RGBA"))   # merged picture for viewers; in an RGB file, layer transparency would become a mask
    for ly in result.layers:
        # set the name afterwards: frompil() itself cannot store Japanese names
        PixelLayer.frompil(ly.image, psd, name="Layer", top=ly.top, left=ly.left).name = ly.name
    buf = io.BytesIO()
    psd.save(buf)
    return mark_merged_alpha(buf.getvalue())
