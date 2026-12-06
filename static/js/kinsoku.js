// kinsoku.js — 日本語の禁則処理つき1文字単位の折り返し（DOM 非依存）
//
// フキダシの文字の折り返し（main/09f-bubble-text.js）と、フキダシの大きさの見積もり
// （balloon-fit-core.js）が同じ規則で折り返すよう、ここにまとめる。
// MCP サーバーの Python 版（py/mcp_server/comic_logic.py の wrap_text_kinsoku）も同じ動きにしてある。
//
// ・行頭禁則: 「、」「。」「！」「」」「ー」小さい仮名などを行の先頭に置かない。
//   「…」「‥」は行頭に置いてよい（「……そうか」はふつうの書き方）。
// ・行末禁則: 「「」「（」などの開き括弧を行の末尾に置かない。
// ・分離禁止: 「……」「‥‥」「——」「――」と「！？」「！！」などの2文字組は分けない。
// ・直し方:
//   追い出し … 前の行の末尾の文字を次の行へ送る（送った文字が次の行に収まる範囲で）。行は上限を超えない。
//   ぶら下げ … 禁則文字（2文字組なら組ごと）を前の行の末尾に付ける。その行だけ上限を超える。
//   ふつうは追い出しを使い、追い出すと前の行が上限の半分以下に縮むときはぶら下げを使う
//   （「チャチャ！！」を「チャ／チャ！！」にしない）。どちらもできないときは禁則を諦めてふつうに改行する。
//   ぶら下げは1行に1回まで（すでに上限を超えている行には付けない）。

// 行頭に置かない文字
export const NO_LINE_START = new Set(Array.from(
    '、。，．,.）)］]｝}」』】〕〉》〙〗〟’”｠»' +
    'ゝゞヽヾー々〻‐゠–〜～' +
    'ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ' +
    '？！?!‼⁇⁈⁉・：；:;'));

// 行末に置かない文字
export const NO_LINE_END = new Set(Array.from('（(［[｛{「『【〔〈《〘〖〝‘“｟«'));

// 2文字で1組にして分けない文字（同じ文字の連続は2文字ずつ組にする）
const PAIR_SAME = new Set(Array.from('…‥—―'));
// 「！？」などの感嘆符・疑問符の2文字組
const PAIR_MARKS = new Set(Array.from('！？!?'));

// 段落を「分けない単位」の配列にする（ふつうは1文字、2文字組は2文字で1単位）
export function kinsokuUnits(para) {
    const chars = Array.from(para);
    const units = [];
    for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const next = chars[i + 1];
        if (next !== undefined && ((PAIR_SAME.has(ch) && next === ch) || (PAIR_MARKS.has(ch) && PAIR_MARKS.has(next)))) {
            units.push(ch + next);
            i++;
        } else {
            units.push(ch);
        }
    }
    return units;
}

const startsNoStart = (u) => NO_LINE_START.has(Array.from(u)[0]);
const endsNoEnd = (u) => { const a = Array.from(u); return NO_LINE_END.has(a[a.length - 1]); };

// units（単位の配列）の末尾から、次の行へ送る位置 k を探す（units[k] 以降を次の行へ）。
// units[k] が行頭禁則でなく、units[k-1] が行末禁則でないこと。見つからないときは -1。
function pushOutIndex(units) {
    let k = units.length - 1;
    while (k > 0 && (startsNoStart(units[k]) || endsNoEnd(units[k - 1]))) k--;
    return k > 0 ? k : -1;
}

// text を折り返して行の配列を返す。extentOf(文字列) はその行の長さ（縦書きなら文字数×サイズ、
// 横書きなら実測幅）、maxExtent は1行の上限。改行（\n）はそのまま段落の区切りにする。
export function wrapTextKinsoku(text, extentOf, maxExtent) {
    const lines = [];
    String(text ?? '').split('\n').forEach((para) => {
        if (para === '') { lines.push(''); return; }
        let line = [];
        for (const u of kinsokuUnits(para)) {
            if (!line.length || extentOf(line.join('') + u) <= maxExtent) { line.push(u); continue; }
            const noStart = startsNoStart(u);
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
