// ============================================================
// レイアウトタブ: セリフのはみ出し警告
// フキダシの形からはみ出した文字や、コマの外に出て切れる文字を見つけ、プレビューの上に一覧を出す。
// 文字の配置は _bubbleTextRenderText（09f-bubble-text.js）が決めた結果（tspan の座標）を測るだけで、
// ページのSVGには何も書き込まない（保存・出力には影響しない）。
// レイヤーパネルの描き直し（04b）とプロパティの編集（30）から refreshTextOverflowWarning() が呼ばれる。
// ============================================================

import { t } from '../i18n.js';
import { state } from './01-state.js';
import { syncPanelSelectionToObject } from './03-layers-panel.js';
import { getPanelLayerSvg, renderLayerPanel } from './04b-layer-panel-render.js';
import { _clearObjectSelection } from './08-panels-images.js';
import { updateBalloonUI } from './09b-balloon-shapes.js';
import { renderHandles } from './09c-balloon-handles.js';

// 文字の枠はグリフより少し大きいので、この割合までのはみ出しは数えない
const TOLERANCE = 1.04;
const RECT_SHAPES = new Set(['rect', 'caption', 'textbox-rect', 'textbox-rounded']);

let _scheduled = false;

/** 各行の文字の四隅（フキダシのローカル座標）。行の長さは実際の描画から測る */
function lineCorners(textEl) {
    const fs = parseFloat(textEl.getAttribute('font-size')) || 0;
    const vertical = textEl.style.writingMode === 'vertical-rl';
    const anchor = textEl.getAttribute('text-anchor');
    const out = [];
    textEl.querySelectorAll('tspan').forEach((ts) => {
        if (!ts.textContent.trim()) return;
        const x = parseFloat(ts.getAttribute('x')), y = parseFloat(ts.getAttribute('y'));
        const len = ts.getComputedTextLength();
        if (!(len > 0) || !Number.isFinite(x + y)) return;
        const from = anchor === 'middle' ? -len / 2 : anchor === 'end' ? -len : 0;
        const box = vertical
            ? [x - fs / 2, y + from, x + fs / 2, y + from + len]
            : [x + from, y - fs * 0.85, x + from + len, y + fs * 0.1];
        out.push([box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]);
    });
    return out;
}

function inPolygon([x, y], pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

function panelPoints(panelId, panels) {
    const pts = panels?.find((p) => p.id === panelId)?.points;
    const n = String(pts || '').trim().split(/[\s,]+/).map(Number);
    const out = [];
    for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i], n[i + 1]]);
    return out.length >= 3 ? out : null;
}

/** フキダシの文字がはみ出しているか。'balloon'=フキダシの外 / 'panel'=コマの外（切れる） / null=収まっている。panels: そのページのコマ */
function balloonTextOverflow(shape, panels = state.activePage?.panels) {
    const textEl = shape.querySelector('.bubbletext-text');
    if (!textEl) return null;
    const corners = lineCorners(textEl);
    const { cx, cy, rx, ry } = Object.fromEntries(['cx', 'cy', 'rx', 'ry'].map((k) => [k, parseFloat(shape.dataset[k]) || 0]));
    const rect = RECT_SHAPES.has(shape.dataset.shapeType);
    const outside = corners.some(([x, y]) => {
        const a = Math.abs(x - cx) / rx, b = Math.abs(y - cy) / ry;
        return (rect ? Math.max(a, b) : Math.hypot(a, b)) > TOLERANCE;
    });
    if (outside) return 'balloon';

    const layer = shape.closest('g[data-clip-panel]');
    const pts = layer && panelPoints(layer.getAttribute('data-clip-panel'), panels);
    const m = layer && textEl.getCTM(), p = layer && layer.getCTM();
    if (!pts || !m || !p) return null;
    const toPanel = p.inverse().multiply(m);
    // 四隅を文字の中心へ少し寄せて、枠線ぎりぎりの文字を数えないようにする
    const cut = corners.some(([x, y]) => {
        const q = new DOMPoint(cx + (x - cx) / TOLERANCE, cy + (y - cy) / TOLERANCE).matrixTransform(toPanel);
        return !inPolygon([q.x, q.y], pts);
    });
    return cut ? 'panel' : null;
}

function selectBalloon(shape) {
    if (!shape.isConnected) return;
    _clearObjectSelection();
    state.selectedShapeId = shape.id;
    state.balloon.isEditMode = true;
    updateBalloonUI();
    renderHandles(shape);
    syncPanelSelectionToObject(shape);
    renderLayerPanel();
    shape.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** 開いているページのフキダシを選ぶ（出力前チェックの一覧から） */
function selectBalloonById(id) {
    const shape = getPanelLayerSvg()?.querySelector(`.balloon-shape[id="${CSS.escape(id)}"]`);
    if (shape) selectBalloon(shape);
}

function render() {
    const bar = document.getElementById('layout-text-overflow');
    if (!bar) return;
    const svg = state.activePage && getPanelLayerSvg();
    const found = [];
    // 表示されていない間（別のタブ）は文字の長さを測れない
    if (svg && svg.getBoundingClientRect().width > 0) {
        svg.querySelectorAll('.balloon-shape').forEach((shape) => {
            if (shape.closest('g[data-draft-layer]') || getComputedStyle(shape).display === 'none') return;
            const kind = balloonTextOverflow(shape);
            if (kind) found.push({ shape, kind });
        });
    }
    bar.hidden = !found.length;
    bar.replaceChildren();
    if (!found.length) return;
    const msg = document.createElement('span');
    msg.textContent = t('textOverflow.warn', found.length);
    bar.append(msg);
    found.forEach(({ shape, kind }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn small secondary';
        const text = (shape.dataset.bubbleText || '').replace(/\s+/g, ' ').trim();
        btn.textContent = text.length > 14 ? `${text.slice(0, 14)}…` : text;
        btn.title = t(kind === 'panel' ? 'textOverflow.panelTitle' : 'textOverflow.balloonTitle');
        btn.addEventListener('click', () => selectBalloon(shape));
        bar.append(btn);
    });
}

/** 警告を更新する。続けて呼ばれても1フレームに1回だけ測る */
function refreshTextOverflowWarning() {
    if (_scheduled) return;
    _scheduled = true;
    requestAnimationFrame(() => {
        _scheduled = false;
        try { render(); } catch (e) { console.error('Text overflow check error:', e); }
    });
}

// フォントの読み込みが終わると文字の幅が変わる
document.fonts?.addEventListener?.('loadingdone', refreshTextOverflowWarning);

export { balloonTextOverflow, refreshTextOverflowWarning, selectBalloonById };
