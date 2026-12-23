// ============================================================
// アプリ内ヘルプの検索（DOM非依存）。AIチャットの「CCの使い方案内」用
//
// 日本語・中国語は単語に区切れないので2文字ずつ、英語は単語で照らし、珍しい語ほど重く数える。
// data: [{ label, tab, sections: [{ heading, body(HTML) }] }]（22-help-tab.js の getHelpData()）
// ============================================================

// ヘルプの表記と違う言い方。質問にあれば、ヘルプの語も足して探す
const SYNONYMS = [
    [/吹き?出し|ふきだし|バルーン/, 'フキダシ'], [/消す|消し|消した|けす|取り除/, '削除'], [/セーブ|ほぞん/, '保存'],
    [/印刷|書き出|エクスポート/, '出力 エクスポート'], [/やり直|取り消|間違え|まちがえ/, '元に戻す'], [/コマ割り|枠線|枠/, 'テンプレート コマ'],
    [/文字|文章/, 'テキスト'], [/絵|イラスト|写真/, '画像'], [/重い|遅い|メモリ/, 'VRAM'], [/言葉|言語|英語表示|日本語表示/, '言語'],
    [/バックアップ|引っ越|別のpc|移行/i, 'バックアップ 復元'], [/切り抜|背景を消|背景透過/, '背景除去 切り抜き'],
    [/脚本|ネーム/, 'スクリプト 脚本 Auto'], [/导出|保存成/, '输出'], [/しっぽ/, '尻尾'], [/追加|入れる|入れた|入れて/, '配置 挿入 追加'], [/ショートカット|キー操作/, 'ショートカット キー'], [/縦書き|横書き/, 'テキスト フキダシ プロパティ'], [/png|jpe?g|webp|pdf/i, '出力 ファイル名 export 输出'],
    [/speech bubble|bubble/i, 'balloon'], [/\b(remove|erase)\b/i, 'delete'], [/气泡|对话框/, '对话气泡'],
];
const STOP = new Set('a an the to of in on at is are be do does did how what where when which who why can could i my me you your it its this that for with and or from there want'.split(' '));

const plain = (html) => String(html || '')
    .replace(/<\/(li|p|div|tr|h\d|pre)>|<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

const linesOf = (html) => plain(html).split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);

// → Map(語 → 重み)。ひらがなだけの2文字は助詞や語尾が多いので軽くする
function words(text) {
    const s = String(text || '').normalize('NFKC').toLowerCase();
    const out = new Map();
    for (const w of s.match(/[a-z0-9][a-z0-9+']*/g) || []) {
        if (STOP.has(w)) continue;
        out.set(w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w, 1);
    }
    for (const run of s.match(/[\u3040-\u30ff\u3400-\u9fff]+/g) || []) {
        if (run.length === 1) out.set(run, 0.5);
        for (let i = 0; i + 2 <= run.length; i++) {
            const w = run.slice(i, i + 2);
            const kana = (w.match(/[\u3040-\u309f]/g) || []).length;
            out.set(w, [1, 0.5, 0.1][kana]);
        }
    }
    return out;
}

function buildIndex(data) {
    const docs = data.flatMap((page) => page.sections.map((s) => {
        const lines = linesOf(s.body);
        return { id: page.id, page: page.label, tab: page.tab, appendix: page.group === 'appendix', heading: s.heading, lines, head: words(s.heading), label: words(page.label), body: words(lines.join('\n')), size: lines.join('').length };
    }));
    const df = new Map();
    for (const d of docs) for (const w of new Set([...d.head.keys(), ...d.label.keys(), ...d.body.keys()])) df.set(w, (df.get(w) || 0) + 1);
    return { docs, df, avg: docs.reduce((n, d) => n + d.size, 0) / (docs.length || 1) };
}

// 質問に合う項目を、合う順に返す: [{ id, page, tab, heading, text }]。text は合う行を優先して maxChars まで
// tab: 開いているタブ。同じくらい合うなら、そのタブの項目を先にする
export function searchHelp(query, data, { limit = 4, maxChars = 900, tab = '' } = {}) {
    const { docs, df, avg } = buildIndex(data);
    const extra = SYNONYMS.filter(([re]) => re.test(query)).map(([, w]) => w).join(' ');
    const q = [...words(`${query} ${extra}`)].filter(([w]) => df.has(w)).map(([w, k]) => [w, k * Math.log(1 + docs.length / df.get(w))]);
    // 見出しの語のうち、質問にも出てくる割合（重みつき）
    const asked = new Set(q.map(([w]) => w));
    const covered = (set) => {
        let hit = 0;
        let all = 0;
        for (const [w, k] of set) { all += k; if (asked.has(w)) hit += k; }
        return all ? hit / all : 0;
    };
    const score = (set) => q.reduce((n, [w, k]) => n + (set.has(w) ? k : 0), 0);
    return docs
        .map((d) => ({
            d,
            points: (score(d.head) * 2 + score(d.label) + score(d.body)) * (1 + covered(d.head)) * (1 + covered(d.label) * 0.5)
                * (d.appendix && !/svg|inkscape|付録|appendix|附录/i.test(query) ? 0.3 : 1) * (d.tab === tab ? 1.25 : 1) / (0.8 + 0.2 * (d.size / avg)) ** 0.5,
        }))
        .filter((x) => x.points > 0)
        .sort((a, b) => b.points - a.points)
        .slice(0, limit)
        .map(({ d }) => {
            // 先頭の行には基本の操作や概要が書いてあるので、必ず入れる
            const ranked = d.lines.map((line, i) => ({ line, i, points: i ? score(words(line)) : Infinity })).sort((a, b) => b.points - a.points || a.i - b.i);
            let left = maxChars;
            const picked = [];
            for (const r of ranked) {
                if (left <= 0) break;
                picked.push({ i: r.i, line: r.line.length > left ? `${r.line.slice(0, left)}…` : r.line });
                left -= r.line.length;
            }
            return { id: d.id, page: d.page, tab: d.tab, heading: d.heading, text: picked.sort((a, b) => a.i - b.i).map((x) => x.line).join('\n') };
        });
}

// 1つのページの概要: 最初の項目の全文と、残りの項目の見出しと先頭の行
export function helpOverview(page) {
    const [first, ...rest] = page.sections;
    const lead = (s) => { const l = linesOf(s.body)[0] || ''; return l.length > 160 ? `${l.slice(0, 160)}…` : l; };
    return `## ${page.label} > ${first.heading}\n${linesOf(first.body).join('\n').slice(0, 900)}\n\n${rest.map((s) => `- ${s.heading}: ${lead(s)}`).join('\n')}`;
}
