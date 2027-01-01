// ============================================================
// ページタブ — 出力: 出力前チェック
// 絵のないコマ・空のフキダシ・はみ出した文字・脚本にあるのにページにないセリフ・題名と著者名の未入力を、
// 出力するページ全部について一覧にする。知らせるだけで、出力は止めない。ページには何も書き込まない。
// 主なトップレベル定義: readPage, scriptForPage, initPreflight
// readPage は AIチャットの「通し査読」（31a）も使う。計算は ../work-check-core.js
// ============================================================

import { t } from '../i18n.js';
import { matchScriptPage, pageIssues } from '../work-check-core.js';
import { state, switchTab } from './01-state.js';
import { dbGet, dbGetAllPagesMeta } from './00-db.js';
import { sanitizeSvgTree } from './02-assets.js';
import { buildMergedSvg, renderPageSelector, switchActivePage } from './07-pages.js';
import { getBoundingBoxFromPoints, selectPanel } from './08-panels-images.js';
import { _bubbleTextCanHoldText } from './09f-bubble-text.js';
import { balloonTextOverflow, selectBalloonById } from './09h-text-overflow.js';
import { _workMeta, _workSetActive } from './11a-work-manager.js';
import { _pageMgrGroups } from './11b-page-manager-tab.js';
import { exportTargetNames } from './12-text-png-export.js';
import { allAutoWorks } from './28-auto-tab.js';

const MEASURE_PX = 2000;   // 測るときに描くページの幅
const DRAWN = 'image, path, rect, circle, ellipse, polygon, polyline, line, use';
const NOT_DRAWN = '.balloon-shape, [class*="balloon-connector"], .subpanel-border, text, defs, clipPath, mask, pattern, symbol, [data-draft-layer]';

const $ = (id) => document.getElementById(id);

// 埋め込んだ画像（1枚で数十MBのこともある）は、測るのに要らないので外す
const withoutImageData = (svg) => String(svg || '').replace(/((?:xlink:)?href)="data:[^"]*"/g, '$1="#"');
const lightRecord = (r) => ({
    ...r,
    svgContent: withoutImageData(r.svgContent),
    overlaySvgContent: withoutImageData(r.overlaySvgContent),
    panels: (r.panels || []).map((p) => ({ ...p, panelSvgContent: withoutImageData(p.panelSvgContent) })),
});

const visible = (el) => (el.checkVisibility ? el.checkVisibility() : getComputedStyle(el).display !== 'none');
const holds = (box, x, y) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
const middle = (box) => [(box.left + box.right) / 2, (box.top + box.bottom) / 2];

/**
 * 保存されているページを画面の外に描いて、コマ・フキダシ・文字を読み取る（出力と同じ合成。下書きは除く）
 * 戻り値: { name, width, panels: [{ id, number, hasPicture, landscape }], balloons: [{ id, panel, text, empty, overflow }], texts }
 *   number・panel は読み順の番号（1から）。panel: null はコマの外
 */
export async function readPage(record) {
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-${MEASURE_PX * 2}px;top:0;width:${MEASURE_PX}px;visibility:hidden;pointer-events:none;`;
    // 開いているページと同じ id があるため、shadow DOM の中に描く
    const root = host.attachShadow({ mode: 'open' });
    document.body.append(host);
    try {
        const doc = new DOMParser().parseFromString(buildMergedSvg(lightRecord(record)), 'image/svg+xml');
        if (doc.documentElement.localName !== 'svg') throw new Error(t('page.msgPageDataNotFound', record.name));
        // 取り込んだバックアップなどの細工されたSVGを動かさないよう、画面につなぐ前に無害化する
        const svg = document.importNode(sanitizeSvgTree(doc.documentElement), true);
        svg.removeAttribute('height');
        svg.setAttribute('width', '100%');
        root.append(svg);
        svg.getBoundingClientRect();        // ここで配置が決まり、要るフォントの読み込みが始まる
        await document.fonts.ready;

        const panels = [...(record.panels || [])].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
        const toScreen = svg.getScreenCTM();
        const boxes = panels.map((p) => {
            const b = p.points && getBoundingBoxFromPoints(p.points);
            if (!b?.width) return null;
            const from = new DOMPoint(b.x, b.y).matrixTransform(toScreen), to = new DOMPoint(b.x + b.width, b.y + b.height).matrixTransform(toScreen);
            return { left: from.x, top: from.y, right: to.x, bottom: to.y };
        });
        const groupOf = (el) => el.closest('g[data-clip-panel]')?.getAttribute('data-clip-panel');

        // コマの中に描いた物のほか、ページ全体に敷いた画像やオーバーレイの画像がコマの中心を覆っていれば「絵がある」とする
        const drawn = [...svg.querySelectorAll(DRAWN)].filter((el) => !el.closest(NOT_DRAWN) && visible(el));
        const inPanel = new Set(drawn.map(groupOf));
        const over = drawn.filter((el) => el.localName === 'image' && !panels.some((p) => p.id === groupOf(el))).map((el) => el.getBoundingClientRect());

        const shapes = [...svg.querySelectorAll('.balloon-shape')].filter((el) => _bubbleTextCanHoldText(el.dataset.shapeType) && visible(el));
        // フキダシに付けた文字のほか、テキストツールで上に置いた文字もある
        const loose = [...svg.querySelectorAll('g[data-clip-panel] text, g[data-overlay-layer] text')]
            .filter((el) => !el.closest('.balloon-shape') && el.textContent.trim() && visible(el))
            .map((el) => ({ text: el.textContent.trim(), box: el.getBoundingClientRect() }));
        const raw = shapes.map((el) => {
            const box = el.getBoundingClientRect();
            const own = (el.dataset.bubbleText || '').trim();
            const number = panels.findIndex((p) => p.id === groupOf(el)) + 1 || boxes.findIndex((b) => b && holds(b, ...middle(box))) + 1;
            return {
                id: el.id, panel: number || null, text: own, link: el.dataset.linkedToId || '',
                filled: !!own || loose.some((l) => holds(box, ...middle(l.box))),
                overflow: own ? balloonTextOverflow(el, record.panels) : null,
            };
        });
        // つないだフキダシは、どれか1つに文字があれば空ではない
        const top = (b) => { const seen = new Set(); while (b.link && !seen.has(b.id)) { seen.add(b.id); const next = raw.find((x) => x.id === b.link); if (!next) break; b = next; } return b.id; };
        const filled = new Set(raw.filter((b) => b.filled).map(top));
        return {
            name: record.name,
            panels: panels.map((p, i) => ({
                id: p.id, number: i + 1,
                hasPicture: inPanel.has(p.id) || !boxes[i] || over.some((b) => holds(b, ...middle(boxes[i]))),
            })),
            balloons: raw.map((b) => ({ id: b.id, panel: b.panel, text: b.text, empty: !filled.has(top(b)), overflow: b.overflow })),
            texts: [...raw.map((b) => b.text), ...loose.map((l) => l.text)].filter(Boolean),
        };
    } finally {
        host.remove();
    }
}

/** ページの元になった、Autoタブの脚本のページ（分からなければ null） */
export const scriptForPage = (facts) => matchScriptPage({ name: facts.name, panelCount: facts.panels.length, texts: facts.texts }, allAutoWorks(), t('auto.workUntitled'));

// ============================================================
// 画面
// ============================================================

const short = (s) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > 20 ? `${x.slice(0, 20)}…` : x; };

function issueText(issue) {
    const where = issue.panel ? t('preflight.panel', issue.panel) : t('preflight.outside');
    if (issue.kind === 'noPicture') return t('preflight.noPicture', issue.panels.join(', '));
    return t(`preflight.${issue.kind}`, where, short(issue.text));
}

async function openIssue(name, issue) {
    if (!(await dbGet('pages', name))) { setSummary(t('page.msgPageDataNotFound', name)); return; }
    const work = Object.keys(_pageMgrGroups.data).find((g) => _workMeta.get(g) && _pageMgrGroups.data[g].includes(name));
    if (work && state.activeWork?.name !== work) {
        const meta = _workMeta.get(work);
        _workSetActive({ name: work, width: meta.width, height: meta.height });
    }
    await switchTab('layout');
    await switchActivePage(name);
    renderPageSelector();
    if (issue.balloonId) selectBalloonById(issue.balloonId);
    else if (issue.panelId) selectPanel(issue.panelId);
}

const setSummary = (text) => { $('preflight-summary').textContent = text; };

function addRow(list, where, text, title, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preflight-item';
    btn.title = title;
    const page = document.createElement('b');
    page.textContent = where;
    btn.append(page, document.createTextNode(text));
    btn.addEventListener('click', onClick);
    const li = document.createElement('li');
    li.append(btn);
    list.append(li);
}

async function runPreflight() {
    const btn = $('preflight-btn');
    const list = $('preflight-list');
    if (btn.disabled) return;
    btn.disabled = true;
    $('preflight-result').hidden = false;
    list.replaceChildren();
    let count = 0;
    const add = (...row) => { count++; addRow(list, ...row); };
    try {
        const { names, first } = exportTargetNames((await dbGetAllPagesMeta()).map((p) => p.name));
        if (!names.length) { setSummary(t('page.msgNoExportPages')); return; }
        ['title', 'author'].filter((k) => !$(`export-meta-${k}`).value.trim())
            .forEach((k) => add(t('preflight.meta'), t(`preflight.no_${k}`), '', () => $(`export-meta-${k}`).focus()));
        let compared = 0;
        for (let i = 0; i < names.length; i++) {
            setSummary(t('preflight.running', i + 1, names.length));
            const where = t('preflight.page', first + i);
            const open = (issue) => () => openIssue(names[i], issue);
            try {
                const facts = await readPage(await dbGet('pages', names[i]));
                const script = scriptForPage(facts);
                if (script) compared++;
                pageIssues(facts, script).forEach((issue) => add(where, issueText(issue), names[i], open(issue)));
            } catch (e) {
                console.error('[Preflight]', names[i], e);
                add(where, t('preflight.unreadable'), names[i], open({}));
            }
        }
        setSummary([
            count ? t('preflight.found', names.length, count) : t('preflight.clean', names.length),
            compared < names.length ? t('preflight.compared', compared, names.length) : '',
        ].filter(Boolean).join(' '));
    } catch (e) {
        console.error('[Preflight]', e);
        setSummary(t('preflight.failed', e.message));
    } finally {
        btn.disabled = false;
    }
}

export function initPreflight() {
    $('preflight-btn').addEventListener('click', runPreflight);
    $('preflight-close').addEventListener('click', () => { $('preflight-result').hidden = true; });
}
