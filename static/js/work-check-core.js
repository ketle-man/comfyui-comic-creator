// ============================================================
// 作品チェックの計算（DOM・保存領域に触れない）
//   - 出力前チェック（main/10a-preflight.js）と AIチャットの「通し査読」（main/31a）が使う
//   - ページ名は 28b-auto-layout-tab.js の transferAllPages が付ける「作品名_p番号_時刻」
// ============================================================

// セリフの比べ方: 空白・記号・全角半角の違いは見ない。記号だけのセリフ（「！？」など）は記号で比べる
export function normalizeLine(text) {
    const s = String(text || '').normalize('NFKC').replace(/\s/g, '');
    return s.replace(/[\p{P}\p{S}]/gu, '') || s;
}

/** 2文字ずつの重なりで見た近さ（0〜1） */
export function similarity(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const count = new Map();
    for (let i = 0; i < a.length - 1; i++) count.set(a.slice(i, i + 2), (count.get(a.slice(i, i + 2)) || 0) + 1);
    let same = 0;
    for (let i = 0; i < b.length - 1; i++) {
        const k = b.slice(i, i + 2);
        if (count.get(k) > 0) { same++; count.set(k, count.get(k) - 1); }
    }
    return (2 * same) / (a.length + b.length - 2);
}

/**
 * 脚本のページのうち、ページ上に見つからないセリフ。
 * 直したセリフ（似ている文）と、つながったフキダシに分けたセリフは「ある」と数える。
 * 戻り値: { missing: [{ panel, character, text }], found: 見つかった数, total }
 */
export function compareLines(scriptPanels, pageTexts) {
    const lines = (scriptPanels || []).flatMap((p, i) => (p.dialogues || [])
        .map((d) => ({ panel: i + 1, character: d.character || '', text: String(d.text || '').trim(), key: normalizeLine(d.text) }))
        .filter((l) => l.key));
    const left = pageTexts.map(normalizeLine).filter(Boolean);
    const whole = left.join('');
    // 同じセリフが2回あるときに1つで済ませないよう、一致したものから使っていく
    const rest = lines.filter((l) => {
        const i = left.indexOf(l.key);
        if (i >= 0) left.splice(i, 1);
        return i < 0;
    });
    const missing = rest.filter((l) => {
        const best = left.reduce((m, x, i) => { const s = similarity(l.key, x); return s > m.s ? { s, i } : m; }, { s: 0, i: -1 });
        if (best.s >= 0.5) { left.splice(best.i, 1); return false; }
        return !(l.key.length >= 4 && whole.includes(l.key) && !pageTexts.some((x) => normalizeLine(x) === l.key));
    });
    return { missing: missing.map(({ key, ...l }) => l), found: lines.length - missing.length, total: lines.length };
}

/**
 * ページの元になった脚本のページを探す。コマ数が違う、またはセリフが1つも合わない（翻訳した・作り直した）ときは null
 * page: { name, panelCount, texts }、works: Autoタブの作品、untitled: 名前のない作品の呼び名
 */
export function matchScriptPage(page, works, untitled) {
    const m = String(page.name || '').match(/^([\s\S]*)_p(\d+)_\d+$/);
    if (!m) return null;
    let best = null;
    for (const work of works) {
        if ((work.name || untitled) !== m[1]) continue;
        const panels = work.script?.pages?.[m[2] - 1]?.panels;
        if (!panels || panels.length !== page.panelCount) continue;
        const result = compareLines(panels, page.texts);
        if (result.total && !result.found && page.texts.some((x) => normalizeLine(x))) continue;
        if (!best || result.found > best.found) best = { work, pageNumber: Number(m[2]), panels, ...result };
    }
    return best;
}

/** ページの内容（main/10a-preflight.js の readPage）から、気になる点を並べる */
export function pageIssues(facts, script) {
    const issues = [];
    const empty = facts.panels.filter((p) => !p.hasPicture);
    if (empty.length) issues.push({ kind: 'noPicture', panels: empty.map((p) => p.number), panelId: empty[0].id });
    facts.balloons.filter((b) => b.empty).forEach((b) => issues.push({ kind: 'emptyBalloon', panel: b.panel, balloonId: b.id }));
    facts.balloons.filter((b) => b.overflow).forEach((b) => issues.push({ kind: b.overflow === 'panel' ? 'cutOff' : 'overflow', panel: b.panel, balloonId: b.id, text: b.text }));
    (script?.missing || []).forEach((l) => issues.push({ kind: 'missingLine', panel: l.panel, panelId: facts.panels[l.panel - 1]?.id, text: l.text }));
    return issues;
}
