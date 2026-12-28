// ocr-table-core.js — OCRタブの表の純粋ロジック（DOM非依存）
// ・LightOnOCR-3 の HTML 表、PaddleOCR-VL の OTSL（<fcel>…<nl>）を同じデータへ変換
// ・2つの読み取りの突き合わせ（構造は PaddleOCR-VL、文字は LightOnOCR）と食い違いの検出
// ・行・列・結合セルの編集、TSV / CSV / Markdown への変換
// 表データ: { rows, cols, cells: [{ r, c, rs, cs, text }] }。cells は重ならず、全マスを覆う。
// モデルの出力は信用しない: HTML は画面に入れず、文字と結合数だけを取り出す。

export const TABLE_PROMPT = 'Table Recognition:';   // PaddleOCR-VL の表専用の指示
const MAX_ROWS = 500, MAX_COLS = 100;               // 繰り返し暴走や巨大な rowspan への上限

// ── 基本 ──
/** 占有マップ [行][列] → セル */
export function cellMap(t) {
    const g = Array.from({ length: t.rows }, () => new Array(t.cols).fill(null));
    for (const c of t.cells) for (let r = c.r; r < c.r + c.rs; r++) for (let k = c.c; k < c.c + c.cs; k++) g[r][k] = c;
    return g;
}

/** 行の配列（各セル {rs,cs,text}）→ 表データ。HTML の表と同じ規則で詰め、空いたマスは空セルで埋める */
function layoutRows(rows) {
    const cells = [], used = new Map();
    const key = (r, c) => r * 1000 + c;
    const R = Math.min(rows.length, MAX_ROWS);
    let C = 0;
    for (let r = 0; r < R; r++) {
        let c = 0;
        for (const s of rows[r]) {
            while (used.has(key(r, c))) c++;
            if (c >= MAX_COLS) break;
            const rs = Math.min(Math.max(1, s.rs || 1), R - r);
            let cs = Math.min(Math.max(1, s.cs || 1), MAX_COLS - c);
            for (let k = 1; k < cs; k++) if (used.has(key(r, c + k))) { cs = k; break; }
            for (let i = 0; i < rs; i++) for (let k = 0; k < cs; k++) used.set(key(r + i, c + k), true);
            cells.push({ r, c, rs, cs, text: s.text });
            c += cs;
            C = Math.max(C, c);
        }
    }
    if (!R || !C) return null;
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (!used.has(key(r, c))) cells.push({ r, c, rs: 1, cs: 1, text: '' });
    return sorted({ rows: R, cols: C, cells });
}
function sorted(t) { t.cells.sort((a, b) => a.r - b.r || a.c - b.c); return t; }

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', yen: '¥' };
function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (m, e) => {
        if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
        const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    });
}
const cleanText = (s) => s.split('\n').map(l => l.replace(/[ \t\r\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');

/** <table> を含む出力 → { table, truncated }。表が無ければ null。タグは解釈するだけで、文字以外は捨てる */
export function parseHtmlTable(raw) {
    const s = String(raw || '');
    const start = s.search(/<table\b/i);
    if (start < 0) return null;
    const rest = s.slice(start), end = rest.search(/<\/table\s*>/i);
    const body = end < 0 ? rest : rest.slice(0, end);
    const rows = [];
    let cell = null;
    const close = () => { if (cell) { cell.text = cleanText(decodeEntities(cell.text)); cell = null; } };
    const span = (attrs, name) => { const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']?\\s*(\\d{1,4})`, 'i')); return m ? +m[1] : 1; };
    // 既知の書式タグだけをタグとみなす（「<5」のような本文の不等号を消さない）
    const re = /<(\/?)(table|thead|tbody|tfoot|tr|td|th|br|p|div|span|b|i|u|em|strong|sub|sup|caption|colgroup|col)\b([^>]*)>/gi;
    let last = 0;
    for (const m of body.matchAll(re)) {
        if (cell) cell.text += body.slice(last, m.index).replace(/\s*\n\s*/g, ' ');
        last = m.index + m[0].length;
        const tag = m[2].toLowerCase(), closing = !!m[1];
        if (tag === 'tr') { close(); if (!closing) rows.push([]); }
        else if (tag === 'td' || tag === 'th') {
            close();
            if (closing) continue;
            if (!rows.length) rows.push([]);
            cell = { rs: span(m[3], 'rowspan'), cs: span(m[3], 'colspan'), text: '' };
            rows[rows.length - 1].push(cell);
        } else if (cell && (tag === 'br' || (closing && (tag === 'p' || tag === 'div')))) cell.text += '\n';
    }
    if (cell) cell.text += body.slice(last).replace(/<[^>]*$/, '');
    close();
    const table = layoutRows(rows.filter(r => r.length));
    return table ? { table, truncated: end < 0 } : null;
}

/** Markdown の表（| a | b |）→ { table, truncated }。HTML 以外で返したときの受け皿 */
export function parseMarkdownTable(raw) {
    const lines = String(raw || '').split(/\r?\n/).map(l => l.trim()).filter(l => /^\|.*\|$/.test(l));
    if (lines.length < 2) return null;
    const rows = lines.filter(l => !/^[\s|:-]+$/.test(l))
        .map(l => l.slice(1, -1).split(/(?<!\\)\|/).map(c => ({ rs: 1, cs: 1, text: cleanText(c.replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '\n')) })));
    const table = layoutRows(rows);
    return table ? { table, truncated: false } : null;
}

/** PaddleOCR-VL の OTSL → { table, truncated }。fcel=文字, ecel=空, lcel=左と結合, ucel=上と結合, xcel=左上と結合, nl=改行 */
export function parseOtsl(raw) {
    let s = String(raw || '').trim();
    if (!/<(fcel|ecel|lcel|ucel|xcel|nl)>/.test(s)) return null;
    if (!/^<(fcel|ecel|lcel|ucel|xcel|nl)>/.test(s)) s = `<fcel>${s}`;   // 先頭の <fcel> が落ちることがある
    const truncated = !/<nl>\s*$/.test(s);
    const g = [];
    for (const line of s.split('<nl>')) {
        const row = [...line.matchAll(/<(fcel|ecel|lcel|ucel|xcel)>((?:(?!<(?:fcel|ecel|lcel|ucel|xcel)>)[\s\S])*)/g)]
            .map(m => ({ k: m[1], text: cleanText(decodeEntities(m[2])) })).slice(0, MAX_COLS);
        if (row.length) g.push(row);
        if (g.length >= MAX_ROWS) break;
    }
    const rows = g.length, cols = Math.max(0, ...g.map(r => r.length));
    if (!rows || !cols) return null;
    const kind = (r, c) => g[r]?.[c]?.k || 'ecel';
    const used = new Set(), cells = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (used.has(r * 1000 + c)) continue;
        let cs = 1, rs = 1;
        const head = kind(r, c) === 'fcel' || kind(r, c) === 'ecel';   // 結合の印だけが孤立していたら空セルにする
        if (head) {
            while (c + cs < cols && kind(r, c + cs) === 'lcel' && !used.has(r * 1000 + c + cs)) cs++;
            const joins = (y) => { for (let k = 0; k < cs; k++) { const q = kind(y, c + k); if (used.has(y * 1000 + c + k) || (k === 0 ? q !== 'ucel' : q !== 'xcel' && q !== 'ucel')) return false; } return true; };
            while (r + rs < rows && joins(r + rs)) rs++;
        }
        for (let i = 0; i < rs; i++) for (let k = 0; k < cs; k++) used.add((r + i) * 1000 + c + k);
        cells.push({ r, c, rs, cs, text: g[r]?.[c]?.text || '' });
    }
    return { table: sorted({ rows, cols, cells }), truncated };
}

/** どの形式でも読む。読めなければ null */
export const parseAnyTable = (raw) => parseHtmlTable(raw) || parseOtsl(raw) || parseMarkdownTable(raw);

// ── 突き合わせ ──
const norm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '');
const digits = (s) => norm(s).replace(/\D/g, '');

/** 文字単位の類似度 0〜1（編集距離） */
export function charSimilarity(a, b) {
    const x = [...a], y = [...b];
    if (!x.length || !y.length) return 0;
    let prev = y.map((_, i) => i + 1); prev.unshift(0);
    for (let i = 1; i <= x.length; i++) {
        const cur = [i];
        for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
        prev = cur;
    }
    return 1 - prev[y.length] / Math.max(x.length, y.length);
}
const FIX_MIN_SIM = 0.6, FIX_MIN_LEN = 3;
const FIX_MIN_SIM_MULTI = 0.85;   // 複数行の文字（別の品目までまとめて返したセル）には、ほぼ同じときだけ直す

// 形が似ていて取り違えやすい文字（濁点・半濁点・小書き・ひらがな/カタカナの違いは foldKana で吸収する）
const LOOKALIKE = ['ンソ', 'シツ', 'ロ口', 'カ力', 'ニ二', 'エ工', 'ー一-', 'ハ八', 'タ夕', 'ト卜', 'O0', 'Il1'];
const SMALL = { ぁ: 'あ', ぃ: 'い', ぅ: 'う', ぇ: 'え', ぉ: 'お', っ: 'つ', ゃ: 'や', ゅ: 'ゆ', ょ: 'よ', ゎ: 'わ' };
function foldKana(ch) {
    const h = ch.normalize('NFD')[0].replace(/[ァ-ヶ]/, k => String.fromCharCode(k.charCodeAt(0) - 0x60));
    return SMALL[h] || h;
}
// カタカナの小書きが自然な並び。大きい字が普通に続くもの（タイヤ・リヤカー・ジエチル・ウエスト・テイクアウト・スポーツカーなど）は入れない
const SMALL_RULES = [
    [/(?<=[キシチギジビピ])ヤ/g, 'ャ'], [/(?<=[キシチニヒミリギジビピフヴテデ])ユ/g, 'ュ'], [/(?<=[キシチリギジビピ])ヨ/g, 'ョ'],
    [/(?<=[フヴ])ア/g, 'ァ'], [/(?<=[フヴ])イ/g, 'ィ'], [/(?<=[フヴ])エ/g, 'ェ'], [/(?<=[フヴ])オ/g, 'ォ'],
    [/(?<=[ア-ヲヴ])(?<![ャュョ])ツ(?=[カ-ヂテ-ドパピプペポ])/g, 'ッ'],
];
/** 大きい字で読まれたカタカナを、並びから見て自然な小書きに直す（文字数は変わらない） */
const toSmallKana = (s) => SMALL_RULES.reduce((x, [re, to]) => x.replace(re, to), s);
/**
 * from を to で直した文字。小書きだけの違いは、並びから見て小書きが自然ならどちらの読み取りかに関係なく小書きにする
 * （LightOnOCR が「レジャー」を「レジヤー」と読むことがある）。2つが同じ文字の所は変えない
 */
export function mergeTypo(from, to) {
    const a = [...norm(from)], b = [...norm(to)], small = [...toSmallKana(b.join(''))], raw = [...to];
    if (a.length !== b.length || raw.filter(ch => !/\s/.test(ch)).length !== b.length) return to;   // 全角の記号などで文字数が変わる
    let i = -1;
    return raw.map(ch => { if (/\s/.test(ch)) return ch; i++; return a[i] !== b[i] && foldKana(a[i]) === foldKana(b[i]) && small[i] !== b[i] ? small[i] : ch; }).join('');
}
let jisSet = null;
/** 日本語の文字集合（JIS X 0208）にあるか。「烧」のような中国語の字形を見分ける */
function inJis(ch) {
    if (!jisSet) {
        jisSet = new Set();
        try {
            const dec = new TextDecoder('shift_jis');
            for (let hi = 0x81; hi <= 0xef; hi++) {
                if (hi > 0x9f && hi < 0xe0) continue;
                for (let lo = 0x40; lo <= 0xfc; lo++) if (lo !== 0x7f) jisSet.add(dec.decode(new Uint8Array([hi, lo])));
            }
        } catch (_) { /* 非対応の環境では字形の判定をしない */ }
    }
    return jisSet.has(ch);
}
const isKanji = (ch) => /\p{Script=Han}/u.test(ch), isPunct = (ch) => /[\p{P}\p{S}]/u.test(ch);
/** from を to に直してよいか。同じ長さで、違う文字がすべて「形の似た誤字」のときだけ true（助詞や言い回しの違いは false） */
export function isTypoFix(from, to) {
    const a = [...norm(from)], b = [...norm(to)];
    return a.length === b.length && a.every((x, i) => {
        const y = b[i];
        if (x === y || (isPunct(x) && isPunct(y))) return true;
        if (/[ぁ-ゖァ-ヶ]/.test(x) && /[ぁ-ゖァ-ヶ]/.test(y) && foldKana(x) === foldKana(y)) return true;
        if (LOOKALIKE.some(g => g.includes(x) && g.includes(y))) return true;
        return isKanji(x) && isKanji(y) && !inJis(x) && inJis(y);
    });
}

/**
 * structure のセルの文字を、source（別モデルの読み取り）の似た文字と比べた新しい表を返す。
 * 形の似た誤字だけを直し、orig（元の文字）を残す。それ以外の違いは直さず、other（もう一方の文字）として残す
 * （どちらのモデルが正しいかは決められない。実画像では LightOnOCR が「静電気が」を「静電気は」と読んだ）。
 * 数字が違うもの（200 L と 400 L など）は、似ていても対応づけない。
 */
export function correctTexts(structure, source) {
    const pieces = new Map();   // 正規化した文字 → 元の文字（セル全体と、改行で分けた各行）
    for (const c of source.cells) for (const p of [c.text, ...c.text.split('\n')]) if (norm(p) && !pieces.has(norm(p))) pieces.set(norm(p), p);
    const exact = new Set(structure.cells.map(c => norm(c.text)));
    const free = [...pieces.keys()].filter(k => !exact.has(k));   // すでに一致したものは別のセルの文字なので候補にしない
    const cells = structure.cells.map(c => ({ ...c }));
    const cand = [];
    cells.forEach((c, i) => {
        const n = norm(c.text);
        if (!n || pieces.has(n) || [...n].length < FIX_MIN_LEN) return;
        for (const k of free) {
            if (digits(k) !== digits(n)) continue;
            const s = charSimilarity(n, k);
            if (s >= (pieces.get(k).includes('\n') ? FIX_MIN_SIM_MULTI : FIX_MIN_SIM)) cand.push({ i, k, s, n });
        }
    });
    cand.sort((a, b) => b.s - a.s);
    const doneCell = new Set(), usedBy = new Map();
    for (const { i, k, n } of cand) {   // 似ている順に1対1で割り当てる（同じ誤字のセルは同じ文字へ）
        if (doneCell.has(i) || (usedBy.has(k) && usedBy.get(k) !== n)) continue;
        doneCell.add(i); usedBy.set(k, n);
        if (isTypoFix(n, k)) {
            const text = mergeTypo(cells[i].text, pieces.get(k));
            if (norm(text) !== n) { cells[i].orig = cells[i].text; cells[i].text = text; }   // 元の文字が正しければ何もしない
        }
        else cells[i].other = pieces.get(k);
    }
    return { ...structure, cells };
}

/** 比べるための文字。小書きの違いは correctTexts で解決済みなのでそろえる（補正の対象にならない短い文字はそのまま） */
const compareKey = (s) => { const n = norm(s); return [...n].length < FIX_MIN_LEN ? n : toSmallKana(n); };

/**
 * 行ごとの「同じ行にある文字の組」。複数行の文字を持つセルは行に分ける（1セルに品目をまとめて返すモデルと比べるため）。
 * plain は左右の順だけ、placed は列番号も含む。other のあるセルは、対応づけた相手の文字で比べる（文字の違いは別に数える）
 */
function rowPairs(t) {
    return cellMap(t).map(row => {
        const seen = new Set(), items = [];
        row.forEach((cell, c) => {
            if (!cell || seen.has(cell)) return;
            seen.add(cell);
            const lines = (cell.other ?? cell.text).split('\n').map(compareKey).filter(Boolean);
            if (lines.length) items.push({ c, lines });
        });
        const pairs = [];
        const add = (a, x, b, y) => pairs.push({ plain: `${x}\t${y}`, placed: `${a}\t${x}\t${b}\t${y}` });
        for (let i = 0; i < items.length; i++) {
            const a = items[i];
            for (const x of a.lines) add(a.c, x, '', '');
            for (let j = i + 1; j < items.length; j++) {
                const b = items[j];
                if (a.lines.length > 1 && b.lines.length > 1) {   // 両方が複数行: 行数が同じなら順に対応、違えば比べられない
                    if (a.lines.length === b.lines.length) a.lines.forEach((x, k) => add(a.c, x, b.c, b.lines[k]));
                    continue;
                }
                for (const x of a.lines) for (const y of b.lines) add(a.c, x, b.c, y);
            }
        }
        return pairs;
    });
}

/**
 * 2つの読み取りを比べる。
 * rows: 行の対応か列の位置が食い違う a の行番号 / shift: 行の対応は同じで、列の位置だけ違う行がある
 * 横の結合セルがある行の列ずれは、相手が結合を落としただけのことが多いので rows には入れず、shift だけ立てる
 */
export function compareTables(a, b) {
    const pa = rowPairs(a), pb = rowPairs(b);
    const plainB = new Set(pb.flat().map(p => p.plain)), placedB = new Set(pb.flat().map(p => p.placed)), plainA = new Set(pa.flat().map(p => p.plain));
    const spanned = new Set();
    for (const c of a.cells) if (c.cs > 1) for (let r = c.r; r < c.r + c.rs; r++) spanned.add(r);
    const rows = []; let shift = false;
    pa.forEach((pairs, r) => {
        if (pairs.some(p => !plainB.has(p.plain))) { rows.push(r); return; }
        if (pairs.some(p => !placedB.has(p.placed))) { shift = true; if (!spanned.has(r)) rows.push(r); }
    });
    const missing = [...plainB].some(p => !plainA.has(p));
    return { same: !rows.length && !shift && !missing, rows, shift, missing };
}

/**
 * LightOnOCR の表と PaddleOCR-VL の表から採用する表を決める。それぞれ parse* の戻り値または null。
 * 戻り値: { table, alt, state, rows, shift, texts }
 * state: 'ok'（一致）| 'differs'（食い違い）| 'single'（片方だけ）| 'truncated'（途中で切れた）/ texts: 文字の読みが違うセルの数
 */
export function resolveTable(light, paddle) {
    if (!light && !paddle) return null;
    if (!light || !paddle) {
        const one = light || paddle;
        return { table: one.table, alt: null, state: one.truncated ? 'truncated' : 'single', rows: [], shift: false, texts: 0 };
    }
    const fixed = correctTexts(paddle.table, light.table);
    const texts = countOther(fixed);
    if (paddle.truncated && !light.truncated) {
        const c = compareTables(light.table, fixed);
        return { table: light.table, alt: fixed, state: 'differs', rows: c.rows, shift: c.shift, texts: 0 };
    }
    const c = compareTables(fixed, light.table);
    return { table: fixed, alt: c.same && !texts ? null : light.table, state: paddle.truncated ? 'truncated' : c.same && !texts ? 'ok' : 'differs', rows: c.rows, shift: c.shift, texts };
}
export const countOther = (t) => t.cells.filter(c => c.other !== undefined).length;

// ── 編集（すべて新しい表を返す） ──
export const emptyTable = (rows = 2, cols = 2) => layoutRows(Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text: '' }))));
const transpose = (t) => sorted({ rows: t.cols, cols: t.rows, cells: t.cells.map(c => ({ ...c, r: c.c, c: c.r, rs: c.cs, cs: c.rs })) });

/** at の位置（0〜rows）に空の行を入れる。結合セルをまたぐ位置なら、そのセルを伸ばす */
export function insertRow(t, at) {
    if (t.rows >= MAX_ROWS) return t;
    const cells = [], covered = new Set();
    for (const c of t.cells) {
        if (c.r < at && c.r + c.rs > at) { cells.push({ ...c, rs: c.rs + 1 }); for (let k = 0; k < c.cs; k++) covered.add(c.c + k); }
        else cells.push(c.r >= at ? { ...c, r: c.r + 1 } : { ...c });
    }
    for (let k = 0; k < t.cols; k++) if (!covered.has(k)) cells.push({ r: at, c: k, rs: 1, cs: 1, text: '' });
    return sorted({ rows: t.rows + 1, cols: t.cols, cells });
}
export function deleteRow(t, at) {
    if (t.rows <= 1) return t;
    const cells = [];
    for (const c of t.cells) {
        if (c.r <= at && c.r + c.rs > at) { if (c.rs > 1) cells.push({ ...c, rs: c.rs - 1 }); }
        else cells.push(c.r > at ? { ...c, r: c.r - 1 } : { ...c });
    }
    return sorted({ rows: t.rows - 1, cols: t.cols, cells });
}
export const insertCol = (t, at) => (t.cols >= MAX_COLS ? t : transpose(insertRow(transpose(t), at)));
export const deleteCol = (t, at) => transpose(deleteRow(transpose(t), at));

/** 結合を解除し、同じ文字を各マスへ入れる */
export function splitCell(t, r, c) {
    const cells = [];
    for (const x of t.cells) {
        if (x.r !== r || x.c !== c) { cells.push({ ...x }); continue; }
        for (let i = 0; i < x.rs; i++) for (let k = 0; k < x.cs; k++) cells.push({ r: r + i, c: c + k, rs: 1, cs: 1, text: x.text });
    }
    return sorted({ ...t, cells });
}

/** セルを右（'right'）または下（'down'）の隣と結合する。はみ出す結合セルも含む長方形まで広げる。同じ文字は1つにまとめる */
export function mergeCell(t, r, c, dir) {
    const g = cellMap(t), a = g[r]?.[c];
    const b = a && (dir === 'right' ? g[a.r][a.c + a.cs] : g[a.r + a.rs]?.[a.c]);
    if (!a || !b) return t;
    let r0 = a.r, c0 = a.c, r1 = a.r + a.rs, c1 = a.c + a.cs;
    for (const x of [b]) { r0 = Math.min(r0, x.r); c0 = Math.min(c0, x.c); r1 = Math.max(r1, x.r + x.rs); c1 = Math.max(c1, x.c + x.cs); }
    const hit = (x) => x.r < r1 && x.r + x.rs > r0 && x.c < c1 && x.c + x.cs > c0;
    for (let grew = true; grew;) {
        grew = false;
        for (const x of t.cells) if (hit(x) && (x.r < r0 || x.c < c0 || x.r + x.rs > r1 || x.c + x.cs > c1)) {
            r0 = Math.min(r0, x.r); c0 = Math.min(c0, x.c); r1 = Math.max(r1, x.r + x.rs); c1 = Math.max(c1, x.c + x.cs); grew = true;
        }
    }
    const inside = t.cells.filter(hit);
    const text = [...new Set(inside.map(x => x.text).filter(Boolean))].join('\n');
    return sorted({ ...t, cells: [...t.cells.filter(x => !hit(x)).map(x => ({ ...x })), { r: r0, c: c0, rs: r1 - r0, cs: c1 - c0, text }] });
}

// ── 出力 ──
/** 文字だけの二次元配列。repeat=true は結合セルの文字を全マスへ、false は左上だけに入れる */
export function tableRows(t, repeat = true) {
    return cellMap(t).map((row, r) => row.map((x, c) => (x && (repeat || (x.r === r && x.c === c)) ? x.text : '')));
}
/** 表計算ソフトが数式とみなす文字列（=HYPERLINK(…) など）の先頭に ' を付ける。画像の文字は信用できないため。負の数・±・「-」だけのセルはそのまま */
export function escapeFormula(s) {
    if (!/^\s*[=+\-@＝＋－＠]/.test(s)) return s;
    if (/^\s*[+\-＋－]?\s*[¥$€£￥]?[\d,.]+\s*[%％]?\s*$/.test(s) || /^\s*[-+－＋]+\s*$/.test(s)) return s;
    return `'${s}`;
}
const quote = (s, re) => (re.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const toTsv = (t, repeat = true) => tableRows(t, repeat).map(r => r.map(s => quote(escapeFormula(s), /["\t\r\n]/)).join('\t')).join('\n');
export const toCsv = (t, repeat = true) => tableRows(t, repeat).map(r => r.map(s => quote(escapeFormula(s), /[",\r\n]/)).join(',')).join('\r\n');

/** = と @ で始まる文字、+ と - で始まり英字・括弧・| ・! を含む文字（関数やセル参照になりうる）。+81-90-1111 や -5 は含めない */
const FORMULA_LIKE = /^(?:[=@＝＠]|[+\-＋－][^]*[A-Za-zＡ-Ｚａ-ｚ(（|｜!！])/;
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Excel が数値として扱ってよい文字列（先頭0の番号・16桁以上・日付や分数に見えるもの・(20) などは含めない） */
const isPlainNumber = (s) => /^[-+]?[¥$€£]?(0|[1-9]\d{0,2}(,\d{3})+|[1-9]\d*)(\.\d+)?%?$/.test(s) && s.replace(/\D/g, '').length <= 15;
/**
 * Excel などへ結合セルと罫線ごと貼り付けるための HTML。
 * 普通の数値以外は文字列の書式（mso-number-format）にして、001→1、1-2→日付、(20)→-20 のような自動変換と数式の実行を防ぐ。
 * 文字列の書式を解釈しない表計算ソフトのため、式になりうる文字には ' も付ける（FORMULA_LIKE）。
 */
export function toHtml(t) {
    let out = '';
    for (let r = 0; r < t.rows; r++) {
        out += '<tr>';
        for (const c of t.cells.filter(x => x.r === r).sort((a, b) => a.c - b.c)) {
            const s = c.text.trim();
            const text = escHtml(FORMULA_LIKE.test(s) ? `'${s}` : s).replace(/\r?\n/g, '<br style="mso-data-placement:same-cell">');
            const span = (c.rs > 1 ? ` rowspan="${c.rs}"` : '') + (c.cs > 1 ? ` colspan="${c.cs}"` : '');
            out += `<td${span} style="border:0.5pt solid #000;vertical-align:middle${isPlainNumber(s) ? '' : ";mso-number-format:'\\@'"}">${text}</td>`;
        }
        out += '</tr>';
    }
    return `<table style="border-collapse:collapse">${out}</table>`;
}
export function toMarkdown(t, repeat = true) {
    const rows = tableRows(t, repeat).map(r => `| ${r.map(s => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, '<br>')).join(' | ')} |`);
    return [rows[0], `|${' --- |'.repeat(t.cols)}`, ...rows.slice(1)].join('\n');
}

/** PaddleOCR-VL（表の読み取りに対応した通常版）を一覧から選ぶ。マンガ特化版は表では崩れることがあるので選ばない。無ければ '' */
export function pickTableModel(names) {
    return names.find(n => /paddleocr[-_]?vl/i.test(n) && !/manga/i.test(n)) || '';
}
