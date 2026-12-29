// ============================================================
// ページのPSD出力: 絵・フキダシ・文字を別々のレイヤーにする
// ページSVGの表示対象を切り替えながらラスタライズし、サーバー（psd-tools）で1つのPSDに組み立てる。
// 文字も画像のレイヤーになる（PSDの編集できるテキストレイヤーを作れるライブラリが無いため）。
// レイヤーの重なりは「絵 → フキダシ → 文字」に固定。フキダシより手前に置いた絵は、PSDではフキダシの後ろになる。
// ============================================================

import { t, resolveBackendError } from '../i18n.js';
import { buildMergedSvg } from './07-pages.js';
import { drawSvgOnCanvas, embedFontsInSvg } from './12-text-png-export.js';

const MAX_TEXT_LAYERS = 60;   // これを超えた分の文字は1枚のレイヤーにまとめる
const BALLOON_SEL = '.balloon-shape, .balloon-connector-fill, .balloon-connector-border';
const DEF_SEL = 'defs, clipPath, mask, pattern, symbol';

const isHidden = (el) => {
    for (let n = el; n && n.getAttribute; n = n.parentNode) {
        const style = n.getAttribute('style') || '';
        if (n.getAttribute('display') === 'none' || /display\s*:\s*none/.test(style)) return true;
        if (n.getAttribute('visibility') === 'hidden' || /visibility\s*:\s*hidden/.test(style)) return true;
    }
    return false;
};
const drop = (el) => el.setAttribute('style', `${el.getAttribute('style') || ''};display:none`);
const hide = (el) => el.setAttribute('style', `${el.getAttribute('style') || ''};visibility:hidden`);
const show = (el) => el.setAttribute('style', `${el.getAttribute('style') || ''};visibility:visible`);

/** 対象の種類（'art' | 'balloon' | 'text'）だけが見えるSVG文字列。textIndexes は text のとき表示する文字の番号 */
function variantSvg(svgText, kind, textIndexes = null) {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const root = doc.documentElement;
    const texts = pageTexts(root);
    const balloons = [...root.querySelectorAll(BALLOON_SEL)].filter(el => !el.closest(DEF_SEL));
    if (kind === 'art') {
        [...balloons, ...texts].forEach(drop);
    } else {
        // 全体を隠して対象だけを見せる（親グループの変形・切り抜き・不透明度はそのまま効く）
        const targets = kind === 'balloon' ? balloons.filter(el => !isHidden(el)) : texts.filter((_, i) => !textIndexes || textIndexes.has(i));
        const others = kind === 'balloon' ? texts : texts.filter(el => !targets.includes(el));
        // 見えない画像はデコードさせない（ページの絵は大きい）
        root.querySelectorAll('image').forEach(el => {
            if (!el.closest(DEF_SEL) && !(kind === 'balloon' && el.closest(BALLOON_SEL))) el.remove();
        });
        // <svg> 自体を hidden にすると画像として読み込んだとき何も描かれないため、直下の要素を隠す。
        // 切り抜きの図形は hidden を引き継ぐと切り抜きごと消えるので、見える状態に戻しておく
        [...root.children].filter(el => !el.matches(DEF_SEL)).forEach(hide);
        root.querySelectorAll(DEF_SEL).forEach(show);
        targets.forEach(show);
        others.forEach(drop);
    }
    return new XMLSerializer().serializeToString(root);
}

/** ページに見えている文字（コード順＝重なり順） */
function pageTexts(root) {
    return [...root.querySelectorAll('text')].filter(el => !el.closest(DEF_SEL) && !isHidden(el) && el.textContent.trim());
}

/** 透明でない範囲だけを切り抜いた { imageData, left, top }。何も描かれていなければ null */
function cropCanvas(canvas) {
    const { width: w, height: h } = canvas;
    const px = new Uint32Array(canvas.getContext('2d').getImageData(0, 0, w, h).data.buffer);
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
        const row = y * w;
        let l = 0;
        while (l < w && !(px[row + l] >>> 24)) l++;
        if (l === w) continue;
        let r = w - 1;
        while (!(px[row + r] >>> 24)) r--;
        if (y0 === h) y0 = y;
        y1 = y;
        if (l < x0) x0 = l;
        if (r > x1) x1 = r;
    }
    if (x1 < 0) return null;
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(canvas, -x0, -y0);
    return { imageData: out.toDataURL('image/png'), left: x0, top: y0 };
}

/** ページ1枚をPSDのBlobにする */
async function buildPagePsd(pageRecord, width, height) {
    const svg = await embedFontsInSvg(buildMergedSvg(pageRecord) || pageRecord.svgContent);
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const draw = async (svgText, background) => {
        ctx.clearRect(0, 0, width, height);
        if (background) { ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, width, height); }
        await drawSvgOnCanvas(ctx, svgText, width, height);
    };

    await draw(svg, true);
    const composite = canvas.toDataURL('image/png');
    await draw(variantSvg(svg, 'art'), true);
    const layers = [{ name: t('page.psdLayerArt'), imageData: canvas.toDataURL('image/png'), left: 0, top: 0 }];

    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    if ([...root.querySelectorAll(BALLOON_SEL)].some(el => !el.closest(DEF_SEL))) {
        await draw(variantSvg(svg, 'balloon'));
        const c = cropCanvas(canvas);
        if (c) layers.push({ name: t('page.psdLayerBalloons'), ...c });
    }
    const texts = pageTexts(root).map(el => el.textContent.replace(/\s+/g, ' ').trim());
    const groups = texts.slice(0, MAX_TEXT_LAYERS).map((s, i) => ({ name: s.slice(0, 40), idx: new Set([i]) }));
    if (texts.length > MAX_TEXT_LAYERS) {
        groups.push({ name: t('page.psdLayerMoreText'), idx: new Set(texts.map((_, i) => i).slice(MAX_TEXT_LAYERS)) });
    }
    for (const g of groups) {
        await draw(variantSvg(svg, 'text', g.idx));
        const c = cropCanvas(canvas);
        if (c) layers.push({ name: g.name, ...c });
    }

    const res = await fetch('/api/ccc/psd/export-layers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ width, height, composite, layers }),
    });
    if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(resolveBackendError(e.error_code, e.error_params) || e.message || `HTTP ${res.status}`);
    }
    return new Blob([await res.arrayBuffer()], { type: 'image/vnd.adobe.photoshop' });
}

export { buildPagePsd, variantSvg };
