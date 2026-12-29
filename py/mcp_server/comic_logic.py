"""Pure-logic ports of Comic Creator's browser modules, for the MCP tools that need no server call.

Ported 1:1 from (keep in sync when those change):
  static/js/auto-story-core.js   - manga script parsing / normalizing / text form
  static/js/balloon-fit-core.js  - speech balloon size, font size and placement in a panel
  static/js/ocr-core.js          - LightOnOCR / VLM layout output -> boxes -> MOSS-Image layout items
  static/js/auto-layout-core.js  - panel split from a script page -> template SVG (panel_0 + panel_N)

JavaScript semantics that matter are reproduced explicitly: Math.round (half up), toFixed (half up on
the magnitude), String.length (UTF-16 code units), int32 overflow in the seeded random, and \\d being
ASCII-only in JS regexes.
"""

import json
import math
import re
from decimal import ROUND_HALF_UP, Decimal
from functools import cmp_to_key

# ── JS compatibility helpers ────────────────────────────────────────────────


def js_round(x):
    return math.floor(x + 0.5)


def js_to_fixed(x, digits=2):
    q = Decimal(1).scaleb(-digits)
    s = format(Decimal(abs(x)).quantize(q, rounding=ROUND_HALF_UP), "f")
    return ("-" + s) if x < 0 and float(s) != 0 else s


def js_len(s):
    """String.prototype.length (UTF-16 code units)."""
    return len(s.encode("utf-16-le")) // 2


def js_str(v):
    """String(v ?? '') for the JSON values an LLM can return."""
    if v is None:
        return ""
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, float):
        if math.isfinite(v) and v == int(v):
            return str(int(v))
        return repr(v)
    if isinstance(v, (dict, list)):
        return "[object Object]" if isinstance(v, dict) else ",".join(js_str(x) for x in v)
    return str(v)


def js_number(v):
    """Number(v) for JSON values; NaN for anything that does not convert."""
    if v is None:
        return 0.0
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if s == "":
            return 0.0
        try:
            return float(s)
        except ValueError:
            return float("nan")
    return float("nan")


def _coalesce(*vals):
    """a ?? b ?? c"""
    for v in vals:
        if v is not None:
            return v
    return None


def _json_parse(text):
    """JSON.parse: like json.loads but without Python's NaN/Infinity extensions."""
    def bad_constant(c):
        raise ValueError(f"invalid constant {c}")
    return json.loads(text, parse_constant=bad_constant)


# ══════════════════════════════════════════════════════════════════════════
# 1. Manga script (auto-story-core.js)
# ══════════════════════════════════════════════════════════════════════════

IMPORTANCE_LEVELS = ["High", "Medium", "Low"]
BUBBLE_TYPES = ["speech", "thought", "shout", "narrator"]


def blank_dialogue():
    return {"character": "", "text": "", "bubbleType": "speech"}


def blank_panel():
    return {"importance": "Medium", "action": "", "dialogues": [blank_dialogue()], "imageUrl": ""}


def _normalize_importance(v):
    s = js_str(v).strip().lower()
    if s in ("high", "h") or "高" in s or "大" in s:
        return "High"
    if s in ("low", "l") or "低" in s or "小" in s:
        return "Low"
    return "Medium"


def _normalize_bubble_type(v):
    s = js_str(v).strip().lower()
    if s in BUBBLE_TYPES:
        return s
    if "thought" in s or "心" in s or "思" in s:
        return "thought"
    if "shout" in s or "叫" in s or "効果音" in s or "sfx" in s:
        return "shout"
    if "narrat" in s or "ナレ" in s or "地の文" in s:
        return "narrator"
    return "speech"


def _normalize_dialogues(raw, fallback_bubble_type):
    lst = []
    if isinstance(raw.get("dialogues"), list):
        lst = raw["dialogues"]
    elif isinstance(raw.get("dialogue"), str) and raw["dialogue"].strip():
        lst = [{"text": raw["dialogue"], "bubbleType": fallback_bubble_type}]
    result = []
    for d in lst:
        if isinstance(d, str):
            result.append({"character": "", "text": d, "bubbleType": _normalize_bubble_type(fallback_bubble_type)})
        elif isinstance(d, dict):
            result.append({
                "character": js_str(_coalesce(d.get("character"), d.get("speaker"), d.get("name"))).strip(),
                "text": js_str(_coalesce(d.get("text"), d.get("dialogue"), d.get("line"))).strip(),
                "bubbleType": _normalize_bubble_type(_coalesce(d.get("bubbleType"), d.get("type"), d.get("style"))),
            })
    return result if result else [blank_dialogue()]


def _normalize_panel(raw):
    if not isinstance(raw, dict):
        return blank_panel()
    return {
        "importance": _normalize_importance(raw.get("importance")),
        "action": js_str(_coalesce(raw.get("action"), raw.get("description"), raw.get("scene"))).strip(),
        "dialogues": _normalize_dialogues(raw, raw.get("bubbleType")),
        "imageUrl": raw["imageUrl"] if isinstance(raw.get("imageUrl"), str) else "",
    }


def normalize_script(data):
    """The three shapes an LLM returns (object with pages / page array / flat panel array with pageNum)
    -> {"pages": [{"panels": [...]}]}, or None."""
    if not isinstance(data, (dict, list)):
        return None
    pages_raw = None
    if isinstance(data, dict) and isinstance(data.get("pages"), list):
        pages_raw = data["pages"]
    elif isinstance(data, list):
        pages_raw = data
    elif isinstance(data, dict) and isinstance(data.get("script"), list):
        pages_raw = data["script"]
    if not pages_raw:
        return None

    def sub_list(p):
        if not isinstance(p, dict):
            return None
        return _coalesce(p.get("panels"), p.get("scenes"))

    is_nested = any(isinstance(sub_list(p), list) for p in pages_raw)
    if is_nested:
        pages = []
        for p in pages_raw:
            p = p if isinstance(p, dict) else {}
            panels = p.get("panels") if isinstance(p.get("panels"), list) else (
                p.get("scenes") if isinstance(p.get("scenes"), list) else [])
            pages.append({"panels": [_normalize_panel(x) for x in panels]})
    else:
        by_page = {}
        for s in pages_raw:
            n = js_number(_coalesce(s.get("pageNum"), s.get("page")) if isinstance(s, dict) else None)
            n = n if (n == n and n != 0) else 1.0  # NaN or 0 -> 1
            by_page.setdefault(n, []).append(_normalize_panel(s))
        pages = [{"panels": by_page[n]} for n in sorted(by_page)]
    pages = [p for p in pages if p["panels"]]
    return {"pages": pages} if pages else None


_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.I)


def _extract_json_text(raw):
    text = js_str(raw).strip()
    m = _FENCE_RE.search(text)
    body = m.group(1).strip() if m else text
    candidates = []
    o1, o2 = body.find("{"), body.rfind("}")
    a1, a2 = body.find("["), body.rfind("]")
    if o1 != -1 and o2 > o1:
        candidates.append(body[o1:o2 + 1])
    if a1 != -1 and a2 > a1:
        candidates.append(body[a1:a2 + 1])
    candidates.append(body)
    return candidates


def _repair_truncated_json(text):
    """Append the closing brackets (and quote) an output cut off at max tokens is missing."""
    stack = []
    in_string = escape = False
    for ch in text:
        if in_string:
            if escape:
                escape = False
                continue
            if ch == "\\":
                escape = True
                continue
            if ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
            continue
        if ch in "{[":
            stack.append(ch)
        elif ch in "}]":
            if stack:
                stack.pop()
    if not in_string and not stack:
        return None
    repaired = text
    if in_string:
        repaired += '"'
    while stack:
        repaired += "}" if stack.pop() == "{" else "]"
    return repaired


_LINE_TRIM_RE = re.compile(r'^[\s\-*#>"\',{\[]+|[\s",}\]]+$')
_PAGE_LINE_RE = re.compile(r"^(第?\s*[0-9]+\s*ページ|page\s*[0-9]+)", re.I)
_PANEL_LINE_RE = re.compile(r"^(第?\s*[0-9]+\s*コマ目?|コマ\s*[0-9]+|scene\s*[0-9]+|panel\s*[0-9]+)", re.I)
_PANEL_IMPORTANCE_RE = re.compile(r"[（(]\s*(?:重要度|importance)\s*[:：]\s*([^)）]+)[)）]", re.I)
_QUOTED_LINE_RE = re.compile(r"^(?:([^「『:：]{1,20}?)\s*[:：]?\s*)?[「『](.+)[」』]\s*(?:[（(]\s*([A-Za-z_぀-ヿ一-鿿]+)\s*[)）])?$")
_DIALOGUE_KEY_RE = re.compile(r"^(dialogue|セリフ|台詞)", re.I)
_NON_DIALOGUE_KEY_RE = re.compile(r"^(action|描写|演技|アクション|importance|重要度|bubbletype|タイプ|種別)", re.I)
_PANEL_REST_TRIM_RE = re.compile(r"^[\s:：、。.．\-–—)）]+")
_KV_RE = re.compile("^[\"']?([A-Za-z_぀-ヿ一-鿿]+)[\"']?\\s*[:：]\\s*(.*)$")
_QUOTE_EDGE_RE = re.compile(r"^[\"']|[\"']$")


def _parse_script_lines(raw):
    """Loose recovery for broken JSON or hand-written line scripts: 'コマ1: action', '描写: …', 'セリフ: …', '名前「セリフ」'."""
    pages = []
    cur = {"page": None, "panel": None}

    def start_page():
        cur["page"] = {"panels": []}
        pages.append(cur["page"])
        cur["panel"] = None

    def start_panel():
        if cur["page"] is None:
            start_page()
        p = blank_panel()
        p["dialogues"] = []
        cur["page"]["panels"].append(p)
        cur["panel"] = p

    for line in re.split(r"\r?\n", js_str(raw)):
        s = _LINE_TRIM_RE.sub("", line).strip()
        if not s:
            continue
        if _PAGE_LINE_RE.search(s):
            start_page()
            continue
        pm = _PANEL_LINE_RE.search(s)
        if pm:
            start_panel()
            # importance / action written on the heading line ("コマ1（重要度: 高）: 少女が振り向く")
            rest = s[pm.end():]
            im = _PANEL_IMPORTANCE_RE.search(rest)
            if im:
                cur["panel"]["importance"] = _normalize_importance(im.group(1))
                rest = rest.replace(im.group(0), "", 1)
            rest = _PANEL_REST_TRIM_RE.sub("", rest).strip()
            if rest:
                cur["panel"]["action"] = rest
            continue
        qm = _QUOTED_LINE_RE.match(s)
        if qm and not (qm.group(1) and _NON_DIALOGUE_KEY_RE.match(qm.group(1).strip())):
            if cur["panel"] is None:
                start_panel()
            name = (qm.group(1) or "").strip()
            cur["panel"]["dialogues"].append({
                "character": "" if _DIALOGUE_KEY_RE.match(name) else name,
                "text": qm.group(2).strip(),
                "bubbleType": _normalize_bubble_type(qm.group(3)) if qm.group(3) else "speech",
            })
            continue
        kv = _KV_RE.match(s)
        if not kv:
            continue
        key = kv.group(1).lower()
        val = _QUOTE_EDGE_RE.sub("", kv.group(2)).strip()
        if cur["panel"] is None and re.match(r"^(action|描写|演技|アクション|dialogue|セリフ|台詞|importance|重要度)", key):
            start_panel()
        panel = cur["panel"]
        if panel is None:
            continue
        if re.match(r"^(importance|重要度)", key):
            panel["importance"] = _normalize_importance(val)
        elif re.match(r"^(action|描写|演技|アクション)", key):
            panel["action"] = val
        elif re.match(r"^(dialogue|セリフ|台詞)", key):
            panel["dialogues"].append({"character": "", "text": val, "bubbleType": "speech"})
        elif re.match(r"^(bubbletype|タイプ|種別)", key) and panel["dialogues"]:
            panel["dialogues"][-1]["bubbleType"] = _normalize_bubble_type(val)
        elif re.match(r"^(character|話者|キャラ)", key) and panel["dialogues"]:
            panel["dialogues"][-1]["character"] = val
    for p in pages:
        for pn in p["panels"]:
            if not pn["dialogues"]:
                pn["dialogues"].append(blank_dialogue())
    kept = [p for p in pages if any(pn["action"] or any(d["text"] for d in pn["dialogues"]) for pn in p["panels"])]
    return normalize_script({"pages": kept})


def parse_script_response(raw):
    """-> {"script": ..., "method": "json" | "json-repaired" | "lines"} or None."""
    candidates = _extract_json_text(raw)
    for text in candidates:
        try:
            script = normalize_script(_json_parse(text))
        except ValueError:
            continue
        if script:
            return {"script": script, "method": "json"}
    for text in candidates:
        repaired = _repair_truncated_json(text)
        if not repaired:
            continue
        try:
            script = normalize_script(_json_parse(repaired))
        except ValueError:
            continue
        if script:
            return {"script": script, "method": "json-repaired"}
    script = _parse_script_lines(raw)
    return {"script": script, "method": "lines"} if script else None


def script_to_text(script):
    if not script or not script.get("pages"):
        return ""
    out = []
    for pi, page in enumerate(script["pages"]):
        body = []
        for ci, panel in enumerate(page["panels"]):
            lines = [f"  コマ{ci + 1}（重要度: {panel['importance']}）"]
            if panel["action"]:
                lines.append(f"    描写: {panel['action']}")
            for d in panel["dialogues"]:
                if d["text"]:
                    lines.append(f"    {d['character'] + ': ' if d['character'] else ''}「{d['text']}」({d['bubbleType']})")
            body.append("\n".join(lines))
        out.append(f"【{pi + 1}ページ】\n" + "\n".join(body))
    return "\n".join(out)


_LANG_LABEL = {"ja": "日本語", "en": "English", "zh": "中文（简体中文）"}
_STORY_HEADINGS = {
    "ja": {"title": "【タイトル】", "characters": "【登場人物】", "synopsis": "【あらすじ】", "pages": "【ページ配分】"},
    "en": {"title": "[Title]", "characters": "[Characters]", "synopsis": "[Synopsis]", "pages": "[Page Breakdown]"},
    "zh": {"title": "【标题】", "characters": "【登场人物】", "synopsis": "【剧情简介】", "pages": "【页面分配】"},
}


def _lang_label(lang):
    return _LANG_LABEL.get(lang, _LANG_LABEL["ja"])


def build_story_messages(theme, page_count, lang):
    """Same prompt as buildStoryMessages() in auto-story-core.js."""
    h = _STORY_HEADINGS.get(lang, _STORY_HEADINGS["ja"])
    system = "\n".join([
        f"あなたはプロのマンガ原作者です。ユーザーのお題から、指定ページ数のマンガのストーリーを{_lang_label(lang)}で作ります。",
        f"出力は次の見出し（{_lang_label(lang)}に翻訳したり書き換えたりせず、この記号のまま使う）だけで構成し、前置きや挨拶は書かないでください。",
        h["title"],
        f"{h['characters']}（名前・性格・見た目の特徴を1人1行）",
        f"{h['synopsis']}（起承転結が分かる文章）",
        f"{h['pages']}（各ページで何を描くかを1ページ1〜2行）",
    ])
    user = f"お題: {theme}\n総ページ数: {page_count}ページ\nこのお題で、{page_count}ページに収まるマンガのストーリーを作ってください。"
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def build_script_messages(story, theme, page_count, lang):
    """Same prompt as buildScriptMessages() in auto-story-core.js."""
    system = "\n".join([
        "あなたはプロのマンガのネーム（コマ割りの脚本）作家です。与えられたストーリーを、ページとコマに分けた脚本にします。",
        "必ず次のJSON形式のみを返してください。挨拶や説明文、```json などの装飾は一切含めないでください。",
        '{"pages":[{"page":1,"panels":[{"importance":"High","action":"コマの背景描写やキャラクターの演技指示","dialogues":[{"character":"話者名","text":"セリフ","bubbleType":"speech"}]}]}]}',
        '- importance は "High"（見せ場の大きなコマ）, "Medium"（標準）, "Low"（小さなつなぎコマ）のいずれか。',
        '- bubbleType は "speech"（通常）, "thought"（心の声）, "shout"（叫び・効果音）, "narrator"（ナレーション）のいずれか。',
        '- セリフの無いコマは "dialogues" を空配列にする。1コマに複数のセリフを入れてよい。',
        "- 1ページあたり3〜5コマを目安にする。",
        f'- JSONのキー名（page/panels/importance/action/dialogues/character/text/bubbleType）や importance・bubbleType の値（High/Medium/Low、speech/thought/shout/narrator）はそのまま維持し、"action"・"character"・"text" の中身は{_lang_label(lang)}で書いてください。',
    ])
    lines = []
    if theme:
        lines.append(f"お題: {theme}")
    lines.append(f'総ページ数: {page_count}ページ（"page" は 1 から {page_count} まで）')
    lines.extend(["ストーリー:", story])
    lines.extend(["", f"このストーリーを、全{page_count}ページの脚本のJSONにしてください。"])
    return [{"role": "system", "content": system}, {"role": "user", "content": "\n".join(lines)}]


SAMPLE_SCRIPT = {
    "pages": [
        {"panels": [
            {"importance": "High", "action": "荒涼とした月面に降り立つ柴犬の宇宙飛行士ポチ。遠景で地球が青く光っている。",
             "dialogues": [{"character": "ポチ", "text": "ここが月面か…小さな一歩だワン！", "bubbleType": "speech"}]},
            {"importance": "Medium", "action": "クレーターの底に、骨の形をした白い岩を見つけて目を見開くポチ。",
             "dialogues": [{"character": "ポチ", "text": "あれは…骨…？", "bubbleType": "thought"}]},
            {"importance": "Low", "action": "管制室でモニターを見ながら呆れ顔の猫の管制官ミケ。",
             "dialogues": [{"character": "ミケ", "text": "ポチ、任務を思い出しなさい。", "bubbleType": "speech"}]},
            {"importance": "Medium", "action": "ヘルメット越しによだれを垂らして骨へ駆け出すポチ。",
             "dialogues": [{"character": "", "text": "ダッ", "bubbleType": "shout"}]},
        ]},
        {"panels": [
            {"importance": "Medium", "action": "必死に月の砂を掘るポチ。砂が舞い上がる。",
             "dialogues": [{"character": "ポチ", "text": "掘れワンワン！", "bubbleType": "speech"}]},
            {"importance": "High", "action": "ただの白い岩だと分かって崩れ落ちるポチ。背景に落ち込みの効果線。",
             "dialogues": [{"character": "ポチ", "text": "ただの岩じゃないか…", "bubbleType": "thought"}]},
            {"importance": "High", "action": "掘った穴の奥から、本物の巨大な宇宙骨が輝きながら顔を出す。ポチのしっぽが跳ね上がる。",
             "dialogues": [{"character": "", "text": "ゴゴゴゴ…", "bubbleType": "shout"},
                           {"character": "ミケ", "text": "…あったのね。", "bubbleType": "narrator"}]},
        ]},
    ],
}


# ══════════════════════════════════════════════════════════════════════════
# 2. Speech balloon fitting (balloon-fit-core.js)
# ══════════════════════════════════════════════════════════════════════════

PT_TO_SVG = 3.528  # same as BUBBLE_TEXT_PT_TO_SVG in main/09f-bubble-text.js (1 unit = 0.01 mm)
_SHAPE_FONT_SCALE = {"bomb": 1.25, "thought": 0.95, "caption": 0.9}
_SHOUT_MAX_AREA, _SHOUT_MIN_SCALE = 0.22, 0.8      # SHOUT_MAX_AREA, SHOUT_MIN_SCALE in balloon-fit-core.js
_OVAL_SHAPES = {"normal", "thought", "bomb", "cloudpuffy", "cloudwavy", "textbox-oval"}
_ROUGH_SHAPES = {"bomb", "cloudpuffy", "cloudwavy"}
_CHARS_PER_LINE = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 20, 24]
BALLOON_SHAPES = ["normal", "thought", "bomb", "cloudpuffy", "cloudwavy", "textbox-oval", "caption"]
_BUBBLE_SHAPE_MAP = {"speech": "normal", "thought": "thought", "shout": "bomb", "narrator": "caption"}
_NARROW_RE = re.compile(r"[ -~｡-ﾟ]")
_INF = float("inf")


def bubble_type_to_balloon_shape(bubble_type):
    return _BUBBLE_SHAPE_MAP.get(bubble_type, "normal")


def shape_font_scale(shape_type):
    return _SHAPE_FONT_SCALE.get(shape_type, 1)


def estimate_measure(text, font_svg):
    """Horizontal text width without a canvas: full-width characters 1 em, ASCII / half-width kana
    0.55 em (the same rule as lineEm() in ocr-core.js). The browser measures the real font instead."""
    return sum(0.55 if _NARROW_RE.match(ch) else 1.0 for ch in text) * font_svg


# Line-direction wrap multiplier (same as BUBBLE_TEXT_WRAP_BASE in main/09f-bubble-text.js
# and WRAP_BASE in balloon-fit-core.js).
_WRAP_BASE = 1.2


def _text_factors(shape_type):
    return (math.sqrt(2) if shape_type in _OVAL_SHAPES else 1), (0.75 if shape_type in _ROUGH_SHAPES else 1)


# Kinsoku (Japanese line breaking rules), same as static/js/kinsoku.js
NO_LINE_START = frozenset(
    "、。，．,.）)］]｝}」』】〕〉》〙〗〟’”｠»"
    "ゝゞヽヾー々〻‐゠–〜～"
    "ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ"
    "？！?!‼⁇⁈⁉・：；:;")
NO_LINE_END = frozenset("（(［[｛{「『【〔〈《〘〖〝‘“｟«")
_PAIR_SAME = frozenset("…‥—―")
_PAIR_MARKS = frozenset("！？!?")
_ELLIPSIS = frozenset("…‥")
_SENTENCE_END = frozenset("。．！？!?♪♡♥」』）) \u3000")     # an ellipsis after these begins a new sentence


def kinsoku_units(para):
    """Split a paragraph into units that must not be broken: one character, or a pair such as
    '……', '‥‥', '——', '！？', '…！'."""
    units, i = [], 0
    while i < len(para):
        ch = para[i]
        nxt = para[i + 1] if i + 1 < len(para) else None
        if nxt is not None and ((ch in _PAIR_SAME and nxt == ch) or (ch in _PAIR_MARKS | _ELLIPSIS and nxt in _PAIR_MARKS)):
            units.append(ch + nxt)
            i += 2
        else:
            units.append(ch)
            i += 1
    return units


def starts_no_start(ch, prev):
    """ch must not begin a line. An ellipsis may only do so at the start of a sentence (prev = the character before it)."""
    return ch in NO_LINE_START or (ch in _ELLIPSIS and prev not in _SENTENCE_END)


def _push_out_index(units):
    k = len(units) - 1
    while k > 0 and (starts_no_start(units[k][0], units[k - 1][-1]) or units[k - 1][-1] in NO_LINE_END):
        k -= 1
    return k if k > 0 else -1


# Paragraphs with letters and no CJK are wrapped at spaces (kinsoku.js isWordText / wrapWords)
_LETTERS = re.compile("[A-Za-z\u00c0-\u024f\u0370-\u052f]")
_CJK = re.compile("[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]")


def _is_word_text(para):
    return bool(_LETTERS.search(para)) and not _CJK.search(para)


def _words(para):
    return [w for w in para.split(" ") if w]


def longest_word_extent(text, extent_of):
    return max((extent_of(w) for para in js_str(text).split("\n") if _is_word_text(para) for w in _words(para)), default=0)


def _wrap_words(para, extent_of, max_extent):
    if extent_of(para) <= max_extent:
        return [para]
    lines, line = [], ""
    for word in _words(para):
        if line and extent_of(f"{line} {word}") <= max_extent:
            line += f" {word}"
            continue
        if line:
            lines.append(line)
        line = ""
        for ch in word:
            if line and extent_of(line + ch) > max_extent:
                lines.append(line)
                line = ""
            line += ch
    lines.append(line)
    return lines


def wrap_text_kinsoku(text, extent_of, max_extent):
    """Wrap one unit at a time with kinsoku. Push the previous line's tail down when it fits on the
    next line; hang the unit instead when pushing would leave the previous line at half the limit or
    less (or when pushing is impossible); otherwise give up kinsoku and break normally."""
    lines = []
    for para in js_str(text).split("\n"):
        if para == "":
            lines.append("")
            continue
        if _is_word_text(para):
            lines.extend(_wrap_words(para, extent_of, max_extent))
            continue
        line = []
        for u in kinsoku_units(para):
            if not line or extent_of("".join(line) + u) <= max_extent:
                line.append(u)
                continue
            no_start = starts_no_start(u[0], line[-1][-1])
            if not no_start and line[-1][-1] not in NO_LINE_END:
                lines.append("".join(line))
                line = [u]
                continue
            k = _push_out_index(line)
            can_push = k > 0 and extent_of("".join(line[k:]) + u) <= max_extent
            can_hang = no_start and extent_of("".join(line)) <= max_extent
            push_leaves_short = can_push and extent_of("".join(line[:k])) <= max_extent / 2
            if can_hang and (not can_push or push_leaves_short):
                line.append(u)  # hang
            elif can_push:
                lines.append("".join(line[:k]))
                line = line[k:] + [u]
            else:
                lines.append("".join(line))
                line = [u]
        lines.append("".join(line))
    return lines


def balloon_text_lines(text, rx, ry, shape_type, font_pt, vertical=True, measure=None):
    """The lines Comic Creator's editor draws in a balloon of this size (main/09f-bubble-text.js
    _bubbleTextAreaFor / _bubbleTextRenderText)."""
    fs = js_round(font_pt * PT_TO_SVG)
    pad = fs * 0.5
    k, safety = _text_factors(shape_type)
    rng = (ry if vertical else rx) * safety / k
    lines, _ = wrap_lines(text, fs, max(fs, max(0, rng - pad) * 2 * _WRAP_BASE), vertical, measure or estimate_measure)
    return lines


def wrap_lines(text, font_svg, max_extent, vertical, measure):
    lines = wrap_text_kinsoku(
        text, (lambda s: js_len(s) * font_svg) if vertical else (lambda s: measure(s, font_svg)), max_extent)
    max_line = 0
    for ln in lines:
        max_line = max(max_line, js_len(ln) * font_svg if vertical else measure(ln, font_svg))
    return lines, max_line


def _balloon_for_text(text, pt, chars, shape_type, vertical, measure, lh_mult):
    fs = js_round(pt * PT_TO_SVG)
    pad = fs * 0.5
    lh = fs * lh_mult
    k, safety = _text_factors(shape_type)
    word = longest_word_extent(text, (lambda s: js_len(s) * fs) if vertical else (lambda s: measure(s, fs)))
    lines, max_line = wrap_lines(text, fs, max(fs, chars * fs, word), vertical, measure)
    along = max(max_line, fs)
    across = len(lines) * lh
    w = across if vertical else along / _WRAP_BASE
    h = along / _WRAP_BASE if vertical else across
    return {"rx": (k * (w / 2 + pad) / safety) * 1.02, "ry": (k * (h / 2 + pad) / safety) * 1.02, "lines": len(lines)}


def _best_fitting(text, pt, shape_type, vertical, measure, lh_mult, slot_w, slot_h):
    pref_aspect = 0.8 if vertical else 1.6
    best, best_score, prev_lines = None, _INF, -1
    for chars in _CHARS_PER_LINE:
        b = _balloon_for_text(text, pt, chars, shape_type, vertical, measure, lh_mult)
        if b["lines"] == prev_lines and best:
            continue
        prev_lines = b["lines"]
        if b["rx"] * 2 > slot_w or b["ry"] * 2 > slot_h:
            continue
        score = abs(math.log((b["rx"] / b["ry"]) / pref_aspect))
        if score < best_score:
            best, best_score = b, score
    return best


def _least_overflow(text, pt, shape_type, vertical, measure, lh_mult, slot_w, slot_h):
    best, best_ratio = None, _INF
    for chars in _CHARS_PER_LINE:
        b = _balloon_for_text(text, pt, chars, shape_type, vertical, measure, lh_mult)
        ratio = max((b["rx"] * 2) / slot_w, (b["ry"] * 2) / slot_h)
        if ratio < best_ratio:
            best, best_ratio = b, ratio
    return best


def _start_pt(item, slot_w, slot_h, o):
    """The largest letters to try. Shouting is lettered larger, but the balloon must not cover the picture: the letters
    shrink (to _SHOUT_MIN_SCALE of the normal size at most) until it takes _SHOUT_MAX_AREA of the panel."""
    pt = o["maxFontPt"] * shape_font_scale(item["shapeType"])
    if item["shapeType"] != "bomb":
        return pt
    floor = o["maxFontPt"] * _SHOUT_MIN_SCALE
    args = (item["shapeType"], o["vertical"], o["measure"], o["lineHeightMult"], slot_w, slot_h)
    while pt > floor:
        b = _best_fitting(item["text"], pt, *args) or _least_overflow(item["text"], pt, *args)
        if 4 * b["rx"] * b["ry"] <= o["panelArea"] * _SHOUT_MAX_AREA:
            return pt
        pt *= 0.92
    return floor


def _fit_one(item, slot_w, slot_h, o):
    desired = _start_pt(item, slot_w, slot_h, o)
    min_pt = min(desired, o["minFontPt"])
    pts = []
    pt = desired
    while pt > min_pt:
        pts.append(pt)
        pt *= 0.92
    pts.append(min_pt)
    for pt in pts:
        b = _best_fitting(item["text"], pt, item["shapeType"], o["vertical"], o["measure"], o["lineHeightMult"], slot_w, slot_h)
        if b:
            return {"rx": b["rx"], "ry": b["ry"], "fontSizePt": js_round(pt), "ratio": pt / desired, "overflow": False}
    b = _least_overflow(item["text"], min_pt, item["shapeType"], o["vertical"], o["measure"], o["lineHeightMult"], slot_w, slot_h)
    return {"rx": b["rx"], "ry": b["ry"], "fontSizePt": js_round(min_pt), "ratio": min_pt / desired, "overflow": True}


def _allocate(needs, avail):
    total = sum(needs) or 1
    if total <= avail:
        extra = (avail - total) / len(needs)
        return [v + extra for v in needs]
    return [(avail * v) / total for v in needs]


def _plan_arrangement(items, inset, mode, o):
    n = len(items)
    gap = inset["margin"]
    cross_limit = inset["h"] * 0.6 if mode == "row" else inset["w"] * 0.75
    axis_len = (inset["w"] if mode == "row" else inset["h"]) - gap * (n - 1)
    needs = []
    for it in items:
        slot = (_INF, cross_limit) if mode == "row" else (cross_limit, _INF)
        pt = _start_pt(it, *slot, o)
        args = (it["text"], pt, it["shapeType"], o["vertical"], o["measure"], o["lineHeightMult"])
        b = _best_fitting(*args, *slot) or _least_overflow(*args, *slot)
        needs.append(b["rx"] * 2 if mode == "row" else b["ry"] * 2)
    slots = _allocate(needs, max(1, axis_len))
    fits = [(_fit_one(it, slots[i], cross_limit, o) if mode == "row" else _fit_one(it, cross_limit, slots[i], o))
            for i, it in enumerate(items)]
    start_right = o["readingOrder"] != "ltr"
    placed = []
    cursor = 0
    for i, f in enumerate(fits):
        if mode == "row":
            ln = f["rx"] * 2
            cx = inset["x"] + inset["w"] - cursor - ln / 2 if start_right else inset["x"] + cursor + ln / 2
            cy = inset["y"] + f["ry"]
            cursor += ln + gap
        else:
            ln = f["ry"] * 2
            cy = inset["y"] + cursor + ln / 2
            right = (i % 2 == 0) == start_right
            cx = inset["x"] + inset["w"] - f["rx"] if right else inset["x"] + f["rx"]
            cursor += ln + gap
        overflow = f["overflow"] or cursor - gap > (inset["w"] if mode == "row" else inset["h"]) + 1
        placed.append({"cx": cx, "cy": cy, "rx": f["rx"], "ry": f["ry"], "fontSizePt": f["fontSizePt"], "overflow": overflow})
    return {"placed": placed, "minRatio": min(f["ratio"] for f in fits),
            "overflowCount": sum(1 for p in placed if p["overflow"])}


def plan_panel_balloons(bbox, items, max_font_pt, min_font_pt=None, vertical=True, reading_order="rtl",
                        line_height_mult=1.4, measure=None):
    """Balloon centers/radii/font sizes for one panel. bbox = {x, y, width, height}; items =
    [{text, shapeType}] (empty texts excluded by the caller). Returns a list in the same order."""
    if not items:
        return []
    o = {
        "maxFontPt": max_font_pt,
        "minFontPt": min_font_pt or max(12, js_round(max_font_pt * 0.45)),
        "vertical": bool(vertical),
        "readingOrder": reading_order or "rtl",
        "measure": measure or estimate_measure,
        "lineHeightMult": line_height_mult or 1.4,
        "panelArea": bbox["width"] * bbox["height"],
    }
    margin = min(bbox["width"], bbox["height"]) * 0.04
    inset = {"x": bbox["x"] + margin, "y": bbox["y"] + margin,
             "w": bbox["width"] - margin * 2, "h": bbox["height"] - margin * 2, "margin": margin}
    row = _plan_arrangement(items, inset, "row", o)
    col = _plan_arrangement(items, inset, "col", o)
    if row["overflowCount"] != col["overflowCount"]:
        return (row if row["overflowCount"] < col["overflowCount"] else col)["placed"]
    if abs(row["minRatio"] - col["minRatio"]) > 0.01:
        return (row if row["minRatio"] > col["minRatio"] else col)["placed"]
    return (row if o["vertical"] else col)["placed"]


# ══════════════════════════════════════════════════════════════════════════
# 3. OCR / VLM layout (ocr-core.js)
# ══════════════════════════════════════════════════════════════════════════

OCR_CLASSES = {
    "text": {"mossType": "text", "source": "ocr"},
    "balloon": {"mossType": "text", "source": "vlm", "container": True, "phrase": "Speech bubble."},
    "sfx": {"mossType": "text", "source": "vlm", "container": True, "phrase": "Sound effect lettering."},
    "caption": {"mossType": "text", "source": "vlm", "container": True, "phrase": "Caption box."},
    "panel": {"mossType": "panel", "source": "vlm"},
    "character": {"mossType": "character", "source": "vlm"},
    "face": {"mossType": "character", "source": "vlm", "phrase": "Face close-up."},
    "object": {"mossType": "object", "source": "vlm"},
}
_LABEL_ALIASES = {
    "text": "text", "title": "text", "paragraph": "text", "dialogue": "text", "dialog": "text", "line": "text",
    "balloon": "balloon", "bubble": "balloon", "speech_bubble": "balloon", "speech bubble": "balloon",
    "speech": "balloon", "thought_bubble": "balloon",
    "sfx": "sfx", "sound_effect": "sfx", "sound effect": "sfx", "onomatopoeia": "sfx", "effect_text": "sfx",
    "caption": "caption", "narration": "caption", "caption box": "caption",
    "panel": "panel", "frame": "panel", "koma": "panel",
    "character": "character", "person": "character", "figure": "character", "people": "character", "body": "character",
    "face": "face", "head": "face",
    "object": "object", "item": "object", "prop": "object", "image": "object", "picture": "object", "figure_image": "object",
}
OCR_PROMPT = "Detect all text regions and output each as text with bounding box [x1,y1,x2,y2] normalized to 0-1000."


def normalize_label(label):
    k = re.sub(r"[-\s]+", "_", js_str(label).strip().lower())
    return _LABEL_ALIASES.get(k) or _LABEL_ALIASES.get(k.replace("_", " "))


def _clamp01(v):
    return min(1.0, max(0.0, v))


def _make_box(cls, x1, y1, x2, y2, **extra):
    a, b = _clamp01(min(x1, x2)), _clamp01(min(y1, y2))
    c, d = _clamp01(max(x1, x2)), _clamp01(max(y1, y2))
    if c - a < 0.004 or d - b < 0.004:
        return None
    box = {"cls": cls, "x1": a, "y1": b, "x2": c, "y2": d, "text": "", "caption": ""}
    box.update(extra)
    return box


_OCR_SPLIT_RE = re.compile(r"(?=!\[[^\]]*\]\(\s*[0-9]+\s*,\s*[0-9]+\s*,\s*[0-9]+\s*,\s*[0-9]+\s*\))")
_OCR_CHUNK_RE = re.compile(r"^!\[([^\]]*)\]\(\s*([0-9]+)\s*,\s*([0-9]+)\s*,\s*([0-9]+)\s*,\s*([0-9]+)\s*\)([\s\S]*)$")


def parse_ocr_output(raw):
    """LightOnOCR output `![label](x1,y1,x2,y2) text` (0-1000) -> boxes."""
    out = []
    for chunk in _OCR_SPLIT_RE.split(js_str(raw)):
        m = _OCR_CHUNK_RE.match(chunk)
        if not m:
            continue
        label = normalize_label(m.group(1)) or "text"
        body = re.sub(r"^\s*#+\s*", "", m.group(6)).strip()
        x1, y1, x2, y2 = (int(m.group(i)) / 1000 for i in range(2, 6))
        if label == "object":
            box = _make_box("object", x1, y1, x2, y2, caption=body, fromOcrImage=True)
        else:
            box = _make_box("text", x1, y1, x2, y2, text=body)
        if box:
            out.append(box)
    return out


def _finite_number(n):
    if isinstance(n, bool):
        return math.isfinite(float(n))
    v = js_number(n)
    return v == v and math.isfinite(v)


def parse_layout_output(raw, img_w=0, img_h=0):
    """General VLM output (JSON array, code fences allowed) -> boxes. box_2d is [y1,x1,y2,x2];
    bbox_2d / bbox / box are [x1,y1,x2,y2]. Values above 1000 are taken as pixels."""
    text = re.sub(r"```(?:json)?", "", js_str(raw), flags=re.I)
    s, e = text.find("["), text.rfind("]")
    arr = None
    if s >= 0 and e > s:
        try:
            arr = _json_parse(text[s:e + 1])
        except ValueError:
            arr = None
    if not isinstance(arr, list):
        arr = []
        for m in re.finditer(r"\{[^{}]*\}", text):
            try:
                arr.append(_json_parse(m.group(0)))
            except ValueError:
                pass
    out = []
    for o in arr:
        if not isinstance(o, dict):
            continue
        cls = normalize_label(o.get("label") or o.get("class") or o.get("type"))
        if not cls or cls not in OCR_CLASSES:
            continue
        yx = isinstance(o.get("box_2d"), list)
        v = o.get("box_2d") or o.get("bbox_2d") or o.get("bbox") or o.get("box")
        if not isinstance(v, list) or len(v) != 4 or not all(_finite_number(n) for n in v):
            continue
        a, b, c, d = (js_number(n) for n in v)
        big = max(a, b, c, d) > 1000
        dw = img_w if big and img_w > 0 else 1000
        dh = img_h if big and img_h > 0 else 1000
        box = _make_box(cls, b / dw, a / dh, d / dw, c / dh) if yx else _make_box(cls, a / dw, b / dh, c / dw, d / dh)
        if not box:
            continue
        box["caption"] = o["caption"].strip() if isinstance(o.get("caption"), str) else ""
        if isinstance(o.get("text"), str):
            box["text"] = o["text"].strip()
        out.append(box)
    return out


def _area(b):
    return (b["x2"] - b["x1"]) * (b["y2"] - b["y1"])


def _center(b):
    return (b["x1"] + b["x2"]) / 2, (b["y1"] + b["y2"]) / 2


def iou(a, b):
    w = min(a["x2"], b["x2"]) - max(a["x1"], b["x1"])
    h = min(a["y2"], b["y2"]) - max(a["y1"], b["y1"])
    if w <= 0 or h <= 0:
        return 0
    i = w * h
    return i / (_area(a) + _area(b) - i)


def sort_reading(lst):
    """Top to bottom; within a 5% band, right to left."""
    band = 0.05

    def cmp(a, b):
        v = (b["x1"] - a["x1"]) if abs(a["y1"] - b["y1"]) < band else (a["y1"] - b["y1"])
        return -1 if v < 0 else (1 if v > 0 else 0)
    return sorted(lst, key=cmp_to_key(cmp))


def merge_detections(ocr_boxes, vlm_boxes):
    allb = []
    for b in ocr_boxes:
        if b.get("fromOcrImage") and _area(b) > 0.85:
            continue
        allb.append({**b, "src": "ocr"})
    for b in vlm_boxes:
        allb.append({**b, "src": "vlm"})
    kept = []
    for b in sorted(allb, key=lambda x: -_area(x)):
        if b.get("fromOcrImage") and any(k["src"] == "vlm" and iou(k, b) > 0.5 for k in kept):
            continue
        if any(k["cls"] == b["cls"] and iou(k, b) > 0.8 for k in kept):
            continue
        kept.append(b)
    return [{**b, "id": i + 1} for i, b in enumerate(sort_reading(kept))]


_CJK_RE = re.compile(r"[぀-ヿ㐀-鿿ｦ-ﾟ]")


def guess_vertical(box, text, aspect):
    t = re.sub(r"\s", "", js_str(text))
    if not t or not _CJK_RE.search(t) or len(t) < 2:
        return False
    return ((box["y2"] - box["y1"]) / (box["x2"] - box["x1"])) * (1 / (aspect or 1)) > 1.4


def _position_phrase(cx, cy):
    v = "Top" if cy < 1 / 3 else ("Middle" if cy < 2 / 3 else "Bottom")
    h = "left" if cx < 1 / 3 else ("center" if cx < 2 / 3 else "right")
    return "Center" if v == "Middle" and h == "center" else f"{v}-{h}"


def to_moss_items(boxes, aspect=1, use_containers=True):
    """Boxes -> MOSS-Image layout items {type, caption, text, vertical, x1..y2} (0-1). OCR text whose
    center lies in a balloon/sfx/caption box becomes that box's text; containers without text are dropped."""
    containers = [b for b in boxes if OCR_CLASSES.get(b["cls"], {}).get("container")] if use_containers else []
    used = set()
    out = []

    def holder_of(b):
        cx, cy = _center(b)
        inside = [k for k in containers if k["x1"] <= cx <= k["x2"] and k["y1"] <= cy <= k["y2"]]
        return sorted(inside, key=_area)[0] if inside else None

    bucket = {}
    for b in boxes:
        if b["cls"] != "text":
            continue
        h = holder_of(b)
        if not h:
            continue
        used.add(b.get("id"))
        bucket.setdefault(h.get("id"), []).append(b)
    for b in boxes:
        d = OCR_CLASSES.get(b["cls"])
        if not d:
            continue
        coords = {k: b[k] for k in ("x1", "y1", "x2", "y2")}
        if d.get("container") and use_containers:
            inside = sort_reading(bucket.get(b.get("id"), []))
            text = "\n".join(i["text"] for i in inside if i["text"]) or b["text"]
            if not text:
                continue
            caption = f"{d['phrase']} {b['caption']}" if b["cls"] == "sfx" and b["caption"] else d["phrase"]
            out.append({"type": "text", "text": text, "vertical": guess_vertical(b, text, aspect), **coords, "caption": caption})
            continue
        if b["cls"] == "text":
            if b.get("id") in used or not b["text"]:
                continue
            out.append({"type": "text", "text": b["text"], "vertical": guess_vertical(b, b["text"], aspect), **coords,
                        "caption": "Narration text."})
            continue
        if d.get("container"):
            if b["text"]:
                out.append({"type": "text", "text": b["text"], "vertical": False, **coords, "caption": d["phrase"]})
            continue
        cx, cy = _center(b)
        caption = b["caption"] or d.get("phrase", "")
        if b["cls"] == "panel":
            caption = f"{_position_phrase(cx, cy)} panel." + (f" {b['caption']}" if b["caption"] else "")
        elif b["cls"] == "character" and not caption:
            caption = "Character."
        elif b["cls"] == "object" and not caption:
            caption = "Object."
        out.append({"type": d["mossType"], "text": "", "vertical": False, "caption": caption, **coords})
    return out


def collect_text(boxes):
    sel = [b for b in boxes if b["cls"] == "text" or (OCR_CLASSES.get(b["cls"], {}).get("container") and b["text"])]
    return "\n".join(b["text"] for b in sort_reading(sel) if b["text"])


# ══════════════════════════════════════════════════════════════════════════
# 4. Auto layout (auto-layout-core.js)
# ══════════════════════════════════════════════════════════════════════════

IMPORTANCE_WEIGHT = {"High": 3, "Medium": 2, "Low": 1}
LAYOUT_STYLES = ["balanced", "asymmetric", "diagonal", "vertical-strip", "horizontal-strip"]
READING_ORDERS = ["rtl", "ltr"]


def _weight_of(panel):
    return IMPORTANCE_WEIGHT.get((panel or {}).get("importance"), IMPORTANCE_WEIGHT["Medium"])


def _lerp(a, b, t):
    return {"x": a["x"] + (b["x"] - a["x"]) * t, "y": a["y"] + (b["y"] - a["y"]) * t}


def _quad_bounds(q):
    xs, ys = [p["x"] for p in q], [p["y"] for p in q]
    return {"x": min(xs), "y": min(ys), "width": max(xs) - min(xs), "height": max(ys) - min(ys)}


def _seeded_signed_random(seed):
    """Same as the JS: h = (h * 31 + charCode) | 0 over UTF-16 code units, then a value in -1..1."""
    h = 0
    data = js_str(seed).encode("utf-16-le")
    for i in range(0, len(data), 2):
        c = data[i] | (data[i + 1] << 8)
        x = (h * 31 + c) & 0xFFFFFFFF
        h = x - 0x100000000 if x >= 0x80000000 else x
    frac = ((h & 0xFFFFFFFF) % 100000) / 100000
    return frac * 2 - 1


def _split_quad(quad, axis, ratio, skew=0):
    tl, tr, br, bl = quad
    r = min(0.9, max(0.1, ratio))
    sk = max(-0.12, min(0.12, skew))
    if axis == "vertical":
        top = _lerp(tl, tr, min(0.95, max(0.05, r + sk)))
        bottom = _lerp(bl, br, min(0.95, max(0.05, r - sk)))
        return [[tl, top, bottom, bl], [top, tr, br, bottom]]
    left = _lerp(tl, bl, min(0.95, max(0.05, r + sk)))
    right = _lerp(tr, br, min(0.95, max(0.05, r - sk)))
    return [[tl, tr, right, left], [left, right, br, bl]]


def _split_group(group, quad, opts, depth, seed_prefix):
    if len(group) <= 1:
        return [quad]
    style = opts["style"]
    if style == "vertical-strip":
        axis = "horizontal"
    elif style == "horizontal-strip":
        axis = "vertical"
    else:
        b = _quad_bounds(quad)
        axis = "vertical" if (b["width"] * opts["pageAspect"]) >= b["height"] else "horizontal"
    total = sum(_weight_of(p) for p in group)
    target = 0.5
    if style == "asymmetric":
        target += _seeded_signed_random(f"{seed_prefix}:{depth}") * 0.16
    target = min(0.85, max(0.15, target))
    k, best, cum = 1, _INF, 0
    for i in range(len(group) - 1):
        cum += _weight_of(group[i])
        diff = abs(cum / total - target)
        if diff < best:
            best, k = diff, i + 1
    ratio = sum(_weight_of(p) for p in group[:k]) / total
    skew = _seeded_signed_random(f"{seed_prefix}:{depth}:skew") * 0.1 if style == "diagonal" else 0
    # rtl left/right split: the first group goes to the right, and ratio is the left share -> split at 1 - ratio
    rtl_h = axis == "vertical" and opts["readingOrder"] == "rtl"
    qa, qb = _split_quad(quad, axis, 1 - ratio if rtl_h else ratio, skew)
    first, second = (qb, qa) if rtl_h else (qa, qb)
    return (_split_group(group[:k], first, opts, depth + 1, seed_prefix)
            + _split_group(group[k:], second, opts, depth + 1, seed_prefix))


def layout_panels(panels, style="balanced", reading_order="rtl", page_width=0, page_height=0, seed="auto-layout"):
    lst = panels if isinstance(panels, list) else []
    if not lst:
        return []
    opts = {
        "style": style if style in LAYOUT_STYLES else "balanced",
        "readingOrder": reading_order if reading_order in READING_ORDERS else "rtl",
        "pageAspect": page_width / page_height if page_width > 0 and page_height > 0 else 1,
    }
    full = [{"x": 0, "y": 0}, {"x": 100, "y": 0}, {"x": 100, "y": 100}, {"x": 0, "y": 100}]
    return _split_group(lst, full, opts, 0, seed)


def _line_intersect(p1, d1, p2, d2):
    denom = d1[0] * d2[1] - d1[1] * d2[0]
    if abs(denom) < 1e-9:
        return p1
    ex, ey = p2[0] - p1[0], p2[1] - p1[1]
    t = (ex * d2[1] - ey * d2[0]) / denom
    return (p1[0] + d1[0] * t, p1[1] + d1[1] * t)


def quad_to_page_points(quad, cw, ch, gap=0, ox=0, oy=0):
    """Percent quad -> list of (x, y) in page units, with interior edges inset by gap/2."""
    px = [(ox + (p["x"] / 100) * cw, oy + (p["y"] / 100) * ch) for p in quad]
    if not gap:
        return px
    inset = gap / 2
    n = len(px)
    minx, maxx, miny, maxy, eps = ox, ox + cw, oy, oy + ch, 1e-6

    def on_boundary(a, b):
        return ((a[0] <= minx + eps and b[0] <= minx + eps) or (a[0] >= maxx - eps and b[0] >= maxx - eps)
                or (a[1] <= miny + eps and b[1] <= miny + eps) or (a[1] >= maxy - eps and b[1] >= maxy - eps))

    lines = []
    for i, a in enumerate(px):
        b = px[(i + 1) % n]
        dx, dy = b[0] - a[0], b[1] - a[1]
        ln = math.hypot(dx, dy) or 1
        d = (dx / ln, dy / ln)
        off = 0 if on_boundary(a, b) else inset
        nx, ny = -d[1], d[0]
        lines.append(((a[0] + nx * off, a[1] + ny * off), d))
    return [_line_intersect(lines[(i - 1) % n][0], lines[(i - 1) % n][1], lines[i][0], lines[i][1]) for i in range(n)]


def content_area_from_margins(page_width, page_height, margin_top=0, margin_bottom=0, margin_left=0, margin_right=0):
    mt, mb, ml, mr = (max(0, v or 0) for v in (margin_top, margin_bottom, margin_left, margin_right))
    min_w, min_h = max(1, page_width * 0.1), max(1, page_height * 0.1)
    if ml + mr > page_width - min_w:
        s = max(0, (page_width - min_w) / (ml + mr))
        ml, mr = ml * s, mr * s
    if mt + mb > page_height - min_h:
        s = max(0, (page_height - min_h) / (mt + mb))
        mt, mb = mt * s, mb * s
    return {"width": max(1, page_width - ml - mr), "height": max(1, page_height - mt - mb), "offsetX": ml, "offsetY": mt}


def points_str(pts):
    return " ".join(f"{js_to_fixed(x)},{js_to_fixed(y)}" for x, y in pts)


def build_page_layout(script_page, page_width=18200, page_height=25700, margins=(0, 0, 0, 0), gap=200,
                      stroke_width=60, style="balanced", reading_order="rtl", seed="auto-layout"):
    """Script page -> panel polygons (page units, 1 unit = 0.01 mm) and a template SVG in the same
    skeleton as the Template wizard (white rect, panel_0 = page frame, panel_1..N)."""
    mt, mb, ml, mr = margins
    content = content_area_from_margins(page_width, page_height, mt, mb, ml, mr)
    panels_in = script_page.get("panels") if isinstance(script_page, dict) and isinstance(script_page.get("panels"), list) else []
    quads = layout_panels(panels_in, style, reading_order, content["width"], content["height"], seed)
    polys = [quad_to_page_points(q, content["width"], content["height"], gap, content["offsetX"], content["offsetY"])
             for q in quads]
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {page_width} {page_height}">',
             f'  <rect x="0" y="0" width="{page_width}" height="{page_height}" fill="#ffffff"/>',
             f'  <polygon id="panel_0" points="0,0 {page_width},0 {page_width},{page_height} 0,{page_height}" '
             f'fill="none" stroke="#000" stroke-width="{stroke_width}"/>']
    for i, pts in enumerate(polys):
        parts.append(f'  <polygon id="panel_{i + 1}" points="{points_str(pts)}" fill="none" stroke="#000" '
                     f'stroke-width="{stroke_width}"/>')
    parts.append("</svg>")
    return {"polygons": polys, "quads": quads, "svg": "\n".join(parts)}
