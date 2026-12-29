// kinsoku.js — 日本語の禁則処理つき1文字単位の折り返し（DOM 非依存）
//
// フキダシの文字の折り返し（main/09f-bubble-text.js）と、フキダシの大きさの見積もり
// （balloon-fit-core.js）が同じ規則で折り返すよう、ここにまとめる。
// MCP サーバーの Python 版（py/mcp_server/comic_logic.py の wrap_text_kinsoku）も同じ動きにしてある。
//
// ・行頭禁則: 「、」「。」「！」「」」「ー」小さい仮名などを行の先頭に置かない。
//   「…」「‥」も行頭に置かない（「かわいい／…！」にしない）。ただし文の始まりの「……」は行頭に置いてよい
//   （「待て。／……そうか」はふつうの書き方）。
// ・行末禁則: 「「」「（」などの開き括弧を行の末尾に置かない。
// ・分離禁止: 「……」「‥‥」「——」「――」と「！？」「！！」などの2文字組は分けない。
// ・直し方:
//   追い出し … 前の行の末尾の文字を次の行へ送る（送った文字が次の行に収まる範囲で）。行は上限を超えない。
//   ぶら下げ … 禁則文字（2文字組なら組ごと）を前の行の末尾に付ける。その行だけ上限を超える。
//   ふつうは追い出しを使い、追い出すと前の行が上限の半分以下に縮むときはぶら下げを使う
//   （「チャチャ！！」を「チャ／チャ！！」にしない）。どちらもできないときは禁則を諦めてふつうに改行する。
//   ぶら下げは1行に1回まで（すでに上限を超えている行には付けない）。
// ・英語など、日中韓の文字を含まない段落は、空白の位置（単語の区切り）で折り返す。1行に入らない長い単語だけは途中で切る。

// 行頭に置かない文字
export const NO_LINE_START = new Set(Array.from(
    '、。，．,.）)］]｝}」』】〕〉》〙〗〟’”｠»' +
    'ゝゞヽヾー々〻‐゠–〜～' +
    'ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ' +
    '？！?!‼⁇⁈⁉・：；:;'));

// 行末に置かない文字
export const NO_LINE_END = new Set(Array.from('（(［[｛{「『【〔〈《〘〖〝‘“｟«'));

// 2文字で1組にして分けない文字（同じ文字の連続は2文字ずつ組にする）。「…！」も1組にする
const PAIR_SAME = new Set(Array.from('…‥—―'));
// 「！？」などの感嘆符・疑問符の2文字組
const PAIR_MARKS = new Set(Array.from('！？!?'));
const ELLIPSIS = new Set(Array.from('…‥'));
// この文字の後ろの「…」は文の始まりとみなす
const SENTENCE_END = new Set(Array.from('。．！？!?♪♡♥」』）) \u3000'));

// 段落を「分けない単位」の配列にする（ふつうは1文字、2文字組は2文字で1単位）
export function kinsokuUnits(para) {
    const chars = Array.from(para);
    const units = [];
    for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const next = chars[i + 1];
        if (next !== undefined && ((PAIR_SAME.has(ch) && next === ch) || ((PAIR_MARKS.has(ch) || ELLIPSIS.has(ch)) && PAIR_MARKS.has(next)))) {
            units.push(ch + next);
            i++;
        } else {
            units.push(ch);
        }
    }
    return units;
}

const lastChar = (u) => { const a = Array.from(u); return a[a.length - 1]; };
// 単位 u を行頭に置けないか。prev は u の直前の単位
const startsNoStart = (u, prev) => {
    const c = Array.from(u)[0];
    return NO_LINE_START.has(c) || (ELLIPSIS.has(c) && !SENTENCE_END.has(lastChar(prev)));
};
const endsNoEnd = (u) => NO_LINE_END.has(lastChar(u));

// units（単位の配列）の末尾から、次の行へ送る位置 k を探す（units[k] 以降を次の行へ）。
// units[k] が行頭禁則でなく、units[k-1] が行末禁則でないこと。見つからないときは -1。
function pushOutIndex(units) {
    let k = units.length - 1;
    while (k > 0 && (startsNoStart(units[k], units[k - 1]) || endsNoEnd(units[k - 1]))) k--;
    return k > 0 ? k : -1;
}

// 単語の区切りで折り返す段落か（アルファベットがあり、日中韓の文字や全角の記号が無い）
const isWordText = (para) => /[A-Za-z\u00c0-\u024f\u0370-\u052f]/.test(para) && !/[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(para);
const wordsOf = (para) => para.split(' ').filter(Boolean);

// いちばん長い単語の長さ。フキダシの大きさを決めるとき、単語が途中で切れない幅にするために使う
export function longestWordExtent(text, extentOf) {
    return String(text ?? '').split('\n').filter(isWordText).flatMap(wordsOf).reduce((m, w) => Math.max(m, extentOf(w)), 0);
}

function wrapWords(para, extentOf, maxExtent) {
    if (extentOf(para) <= maxExtent) return [para];
    const lines = [];
    let line = '';
    for (const word of wordsOf(para)) {
        if (line && extentOf(`${line} ${word}`) <= maxExtent) { line += ` ${word}`; continue; }
        if (line) lines.push(line);
        line = '';
        for (const ch of Array.from(word)) {
            if (line && extentOf(line + ch) > maxExtent) { lines.push(line); line = ''; }
            line += ch;
        }
    }
    lines.push(line);
    return lines;
}

// text を折り返して行の配列を返す。extentOf(文字列) はその行の長さ（縦書きなら文字数×サイズ、
// 横書きなら実測幅）、maxExtent は1行の上限。改行（\n）はそのまま段落の区切りにする。
export function wrapTextKinsoku(text, extentOf, maxExtent) {
    const lines = [];
    String(text ?? '').split('\n').forEach((para) => {
        if (para === '') { lines.push(''); return; }
        if (isWordText(para)) { lines.push(...wrapWords(para, extentOf, maxExtent)); return; }
        let line = [];
        for (const u of kinsokuUnits(para)) {
            if (!line.length || extentOf(line.join('') + u) <= maxExtent) { line.push(u); continue; }
            const noStart = startsNoStart(u, line[line.length - 1]);
            if (!noStart && !endsNoEnd(line[line.length - 1])) {
                lines.push(line.join(''));
                line = [u];
                continue;
            }
            const k = pushOutIndex(line);
            const canPush = k > 0 && extentOf(line.slice(k).join('') + u) <= maxExtent;
            const canHang = noStart && extentOf(line.join('')) <= maxExtent;
            const pushLeavesShort = canPush && extentOf(line.slice(0, k).join('')) <= maxExtent / 2;
            if (canHang && (!canPush || pushLeavesShort)) {
                line.push(u);   // ぶら下げ
            } else if (canPush) {
                lines.push(line.slice(0, k).join(''));
                line = [...line.slice(k), u];
            } else {
                lines.push(line.join(''));
                line = [u];
            }
        }
        lines.push(line.join(''));
    });
    return lines;
}
