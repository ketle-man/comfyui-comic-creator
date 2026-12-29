"""Installed fonts for the lettering of the MCP tools: presets (manga, gothic, mincho ...) and lookup by name.

Only fonts that are already on this machine are used; nothing is downloaded.
"""

import functools
import os
import re
import sys
from pathlib import Path

EXTS = (".ttf", ".otf", ".ttc")
SAMPLE = "あ漢ア"

# preset -> file name patterns, best first (Windows, macOS, Noto / IPA on Linux, popular free fonts).
# Every preset falls back to gothic.
PRESETS = {
    "manga": [r"GenEiAntique[NP]?v\d", r"YasashisaAntique", r"antique"],
    "gothic": [r"NotoSansJP-Medium", r"BIZ-?UDGothic", r"YuGoth(M|R)\b", r"NotoSansJP-Regular", r"NotoSansJP", r"NotoSansCJK.*Regular",
               r"meiryo\b", r"ヒラギノ角ゴシック W[45]", r"Hiragino ?Sans|HiraginoSans", r"ipaexg|ipag\b", r"msgothic", r"TakaoGothic|VL-Gothic"],
    "mincho": [r"BIZ-?UDMincho", r"NotoSerifJP", r"NotoSerifCJK", r"yumin\b", r"ヒラギノ明朝", r"ipaexm|ipam\b", r"msmincho", r"HGRMB"],
    "rounded": [r"ZenMaruGothic", r"MPLUSRounded", r"KosugiMaru", r"GenJyuu|GenSenRounded", r"ヒラギノ丸ゴ", r"HGRSMP"],
    "handwritten": [r"Yomogi", r"KleeOne|Klee", r"ZenKurenaido", r"HachiMaruPop", r"UDDigiKyokasho", r"HGRKK", r"HGRGY"],
    "pop": [r"MochiyPop", r"GenEiPOPle", r"DelaGothic", r"PottaOne", r"HGRPP1", r"RocknRoll"],
    "brush": [r"YujiSyuku|YujiBoku", r"HGRGY", r"GEKIFUDE", r"KsoTouryu"],
}
# Fonts for text that the Japanese fonts cannot show (simplified / traditional Chinese, Korean), best first
OTHER_CJK = [r"NotoSansSC", r"SourceHanSans(SC|CN)", r"msyh", r"PingFang", r"NotoSansCJK", r"Hiragino ?Sans ?GB", r"wqy", r"simhei", r"simsun\b",
             r"NotoSansTC", r"msjh", r"NotoSansKR", r"malgun", r"AppleSDGothicNeo", r"NanumGothic"]
_BOLD = re.compile(r"(bold|heavy|black|(msyh|msjh|malgun)bd|[-_ ](b|eb|bk)$|w[6-9]\b|gothicb$|minchob$|yugothb|meiryob)", re.I)


class FontError(ValueError):
    pass


def _dirs():
    home = Path.home()
    if sys.platform == "win32":
        out = [Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"]
        if os.environ.get("LOCALAPPDATA"):
            out.append(Path(os.environ["LOCALAPPDATA"]) / "Microsoft/Windows/Fonts")
        return out
    if sys.platform == "darwin":
        return [Path("/System/Library/Fonts"), Path("/Library/Fonts"), home / "Library/Fonts"]
    return [Path("/usr/share/fonts"), Path("/usr/local/share/fonts"), home / ".local/share/fonts", home / ".fonts"]


@functools.lru_cache(maxsize=1)
def _files():
    out = []
    for d in _dirs():
        if d.is_dir():
            out += [p for p in sorted(d.rglob("*")) if p.suffix.lower() in EXTS]
    return tuple(out)


@functools.lru_cache(maxsize=256)
def load(path: str, size: int):
    from PIL import ImageFont
    # Basic layout: vertical text is laid out by lettering.py, so the result is the same without libraqm
    return ImageFont.truetype(path, size, layout_engine=ImageFont.Layout.BASIC)


@functools.lru_cache(maxsize=8192)
def has_glyph(path: str, ch: str) -> bool:
    if ch.isspace():
        return True
    f = load(path, 32)
    m = f.getmask(ch)
    return bool(m.getbbox()) and bytes(m) != bytes(f.getmask("\U0010fffd"))


def _supports_japanese(path):
    try:
        return all(has_glyph(path, c) for c in SAMPLE)
    except OSError:
        return False


@functools.lru_cache(maxsize=1)
def _names():
    """[(family, style, path)] of every readable font."""
    out = []
    for p in _files():
        try:
            fam, style = load(str(p), 16).getname()
        except OSError:
            continue
        out.append((fam or p.stem, style or "", str(p)))
    return tuple(out)


@functools.lru_cache(maxsize=32)
def _preset(name: str, bold: bool):
    for rx in PRESETS[name]:
        hits = [str(p) for p in _files() if re.search(rx, p.stem, re.I) and _supports_japanese(str(p))]
        if hits:
            return next((h for h in hits if bool(_BOLD.search(Path(h).stem)) == bold), hits[0])
    return None


def _squash(s):
    return re.sub(r"[\s_-]+", "", s).lower()


@functools.lru_cache(maxsize=64)
def resolve(family: str = "", bold: bool = False):
    """-> (path, synthetic_bold, note). family is a preset, a family name or a file name."""
    family = (family or "manga").strip()
    note = None
    if family.lower() in PRESETS:
        key = family.lower()
        path = _preset(key, bold)
        if not path and key != "gothic":
            path = _preset("gothic", bold)
            note = f"No '{key}' font is installed; a gothic font was used" if path and key != "manga" else None
        if not path:   # unusual setup: any font that has Japanese
            path = next((str(p) for p in _files() if _supports_japanese(str(p))), None)
        if not path:
            raise FontError("No Japanese font was found on the ComfyUI machine. Install one (e.g. Noto Sans JP) or "
                            "name an installed font (see list_fonts)")
    else:
        q = _squash(family)
        hits = [n for n in _names() if q in (_squash(n[0]), _squash(n[0] + n[1]), _squash(Path(n[2]).stem), _squash(Path(n[2]).name))]
        hits = hits or [n for n in _names() if q in _squash(n[0] + n[1]) or q in _squash(Path(n[2]).stem)]
        if not hits:
            raise FontError(f"Font '{family}' is not installed on the ComfyUI machine. Use one of {', '.join(PRESETS)} "
                            "or a name from list_fonts")
        path = next((h[2] for h in hits if bool(_BOLD.search(h[1] or Path(h[2]).stem)) == bold), hits[0][2])
    is_bold = bool(_BOLD.search(Path(path).stem) or _BOLD.search(load(path, 16).getname()[1] or ""))
    return path, bold and not is_bold, note


def missing(path, text):
    return sorted({c for c in text if not has_glyph(path, c)})


@functools.lru_cache(maxsize=256)
def covering(chars: str, bold: bool = False):
    """-> (path, synthetic_bold) of a font that has every character (gothic first, then Chinese / Korean fonts), or None."""
    path, synth, _ = resolve("gothic", bold)
    if not missing(path, chars):
        return path, synth
    for rx in OTHER_CJK:
        hits = []
        for p in _files():
            if re.search(rx, p.stem, re.I):
                try:
                    if not missing(str(p), chars):
                        hits.append(str(p))
                except OSError:
                    continue
        if hits:
            path = next((h for h in hits if bool(_BOLD.search(Path(h).stem)) == bold), hits[0])
            return path, bold and not _BOLD.search(Path(path).stem)
    return None


def catalog(search="", japanese_only=True, limit=200):
    presets = {}
    for k in PRESETS:
        try:
            path, _, note = resolve(k)
            presets[k] = {"font": load(path, 16).getname()[0], "file": Path(path).name, **({"note": note} if note else {})}
        except FontError as e:
            presets[k] = {"error": str(e)}
    q = _squash(search or "")
    fams = {}
    for fam, style, path in _names():
        if q and q not in _squash(fam) and q not in _squash(Path(path).stem):
            continue
        if japanese_only and not _supports_japanese(path):
            continue
        fams.setdefault(fam, []).append({"style": style, "file": Path(path).name})
    names = sorted(fams)
    return {"presets": presets, "total": len(names), "families": [{"name": n, "styles": fams[n]} for n in names[:limit]]}
