// ============================================================
// レイアウトタブ: 右ペインの「プロパティ」タブ
// 右ペイン（#template-side-panel）を「レイヤー｜プロパティ」のタブに分け、選択中の
// 単独テキスト／フキダシ内包テキストを、その場で編集できるようにする。
// 以前は「テキスト入力」「テキストを内包」のモーダルで編集していたが、修正のたびに
// モーダルを閉じないと仕上がりを確認できなかったため、モーダルを廃止してここへ移した。
//
// - 選択が変わると renderLayerPanel（04b）の末尾から refreshPropertiesPanel が呼ばれ、
//   表示対象が変わったときだけフォームを作り直す（入力中にフォーカスが外れないように）。
// - 入力はその場でキャンバスに反映し、保存（DB書き込み）は間引いて行う。
//   元に戻す用の履歴は、対象ごとに最初の変更の直前に1回だけ積む。
// type="module" として読み込まれる。09e/09f とは相互import（循環）だが、参照はすべて関数内部。
// ============================================================

import { t } from '../i18n.js';
import { state } from './01-state.js';
import { getPanelLayerSvg } from './04b-layer-panel-render.js';
import { pushHistory, savePanelSvg } from './07-pages.js';
import { renderTextHandles, syncFontFamilyUI } from './09d-balloon-tools.js';
import { _setTextElVertical } from './09e-text-tool.js';
import {
    BUBBLE_TEXT_PADDING_EM, BUBBLE_TEXT_PT_TO_SVG, _bubbleTextCanHoldText, _bubbleTextInitFontTabs, _bubbleTextSaveFor,
    _bubbleTextShapeKind, applyBubbleTextToShape,
} from './09f-bubble-text.js';
import { _scriptMangaGetSelectedDialogue } from './21a-script-manga.js';
import { refreshTextOverflowWarning } from './09h-text-overflow.js';

const PT_TO_SVG = 3.528; // 09e-text-tool.js と同じ pt → SVG単位の係数
const TAB_KEY = 'ccc_side_panel_tab';
const SAVE_DELAY_MS = 500;

let _inited = false;
let _target = null;          // フォームに表示中の要素（text または .balloon-shape）
let _kind = null;            // 'text' | 'bubble' | null
let _historyPushed = false;  // _target に対して履歴を積んだか
let _saveTimer = null;
let _saveEl = null;          // 保存待ちの要素

const $ = (id) => document.getElementById(id);
const _esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ─── タブ切替 ───
function _setTab(tab) {
    const props = tab === 'props';
    document.querySelectorAll('.side-panel-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.sideTab === tab));
    const lv = $('side-panel-view-layers');
    const pv = $('side-panel-view-props');
    if (lv) lv.style.display = props ? 'none' : '';
    if (pv) pv.style.display = props ? '' : 'none';
    try { localStorage.setItem(TAB_KEY, tab); } catch { /* 保存できなくても動作は継続 */ }
    if (props) refreshPropertiesPanel();
}

// ─── 対象の判定 ───
function _currentTarget() {
    const te = state.selectedTextEl;
    if (te && te.isConnected && !te.closest('.balloon-shape')) return te;
    if (state.selectedShapeId) {
        const el = document.getElementById(state.selectedShapeId);
        if (el && _bubbleTextCanHoldText(el.dataset.shapeType)) return el;
    }
    return null;
}

function _isVerticalText(el) {
    return el.style.writingMode === 'vertical-rl' || el.getAttribute('writing-mode') === 'tb';
}

function _hex(v, fallback) {
    return /^#[0-9a-f]{6}$/i.test(v || '') ? v : fallback;
}

// ─── 履歴と保存 ───
function _beforeChange() {
    if (_historyPushed) return;
    pushHistory();
    _historyPushed = true;
}

async function _saveNow(el) {
    const svg = el?.ownerSVGElement || el?.closest('svg');
    if (!el || !svg || !el.isConnected) return;
    if (el.classList.contains('balloon-shape')) { await _bubbleTextSaveFor(el, svg); return; }
    // 単独テキストは要素自身の所属先（下書き／コマ／オーバーレイ）へ保存する
    let panelId = 'panel-0';
    if (el.closest('g[data-draft-layer]')) panelId = '__draft__';
    else panelId = el.closest('g[data-clip-panel]')?.getAttribute('data-clip-panel') || 'panel-0';
    await savePanelSvg(panelId, svg);
}

function _scheduleSave(el) {
    refreshTextOverflowWarning();
    if (_saveEl && _saveEl !== el) _flushSave();
    _saveEl = el;
    clearTimeout(_saveTimer);
    _saveTimer = setTimeout(() => { const e = _saveEl; _saveEl = null; _saveTimer = null; _saveNow(e); }, SAVE_DELAY_MS);
}

function _flushSave() {
    if (!_saveTimer) return Promise.resolve();
    clearTimeout(_saveTimer);
    _saveTimer = null;
    const e = _saveEl;
    _saveEl = null;
    return _saveNow(e);
}

// ─── フォームの部品 ───
function _fontPickerHtml() {
    return `
        <div class="props-field">
            <label class="props-label">${t('bubbleText.fontLabel')}</label>
            <div class="btm-font-tabs props-font-tabs">
                <span class="font-source-tab btm-font-tab active-font-tab" data-src="google" style="color:#66bb6a;">Google</span>
                <span class="font-source-tab btm-font-tab" data-src="system" style="color:#4fc3f7;">${t('layout.fontTabSystem')}</span>
                <span class="font-source-tab btm-font-tab" data-src="favorites" style="color:#ff6e40;">${t('layout.fontTabCategory')}</span>
                <select id="btm-font-fav-cat" style="display:none; font-size:11px; max-width:90px;">
                    <option value="">${t('layout.fontCatAll')}</option>
                </select>
                <span id="btm-font-reload" style="display:none; font-size:11px; cursor:pointer; color:#0066cc; text-decoration:underline; white-space:nowrap;">${t('layout.reloadFonts')}</span>
            </div>
            <select id="btm-font-family" class="props-input"></select>
        </div>`;
}

function _textAreaHtml() {
    return `
        <div class="props-field">
            <label class="props-label props-label-row">
                <span>${t('bubbleText.textLabel')}</span>
                <button type="button" id="props-insert-btn" class="btn small" title="${_esc(t('bubbleText.scriptInsertTitle'))}">Insert</button>
            </label>
            <textarea id="props-text" class="props-input" rows="5" placeholder="${_esc(t('bubbleText.textPlaceholder'))}"></textarea>
        </div>`;
}

// スクリプトタブで選択中のセルを本文欄のカーソル位置に挿入して input を発火させる
function _bindInsert(body) {
    body.querySelector('#props-insert-btn')?.addEventListener('click', () => {
        const text = _scriptMangaGetSelectedDialogue();
        if (text == null) { alert(t('textTool.selectScriptCell')); return; }
        if (!text.trim()) { alert(t('textTool.emptyCell')); return; }
        const ta = body.querySelector('#props-text');
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? ta.value.length;
        ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
        ta.focus();
        const pos = start + text.length;
        ta.setSelectionRange(pos, pos);
        ta.dispatchEvent(new Event('input'));
    });
}

// ─── 単独テキスト ───
function _renderText(body, el) {
    const sizePt = Math.round((parseFloat(el.getAttribute('font-size')) || 0) / PT_TO_SVG) || 150;
    body.innerHTML = `
        <div class="props-form" data-props-kind="text">
            <div class="props-title">${t('props.titleText')}</div>
            ${_textAreaHtml()}
            <div class="props-row">
                <label>pt</label>
                <input type="number" id="props-size" class="props-num" min="6" max="999" step="1" value="${sizePt}" />
                <label class="props-check"><input type="checkbox" id="props-vertical" ${_isVerticalText(el) ? 'checked' : ''} /> ${t('bubbleText.verticalLabel')}</label>
            </div>
            <div class="props-row">
                <label>${t('bubbleText.textColorLabel')}</label>
                <input type="color" id="props-color" value="${_hex(el.getAttribute('fill'), '#000000')}" />
                <button type="button" id="props-style-btn" class="btn small" title="${_esc(t('layout.styleBtnTitle'))}">${t('layout.styleBtn')}</button>
            </div>
            ${_fontPickerHtml()}
        </div>`;

    const ta = body.querySelector('#props-text');
    const lines = Array.from(el.querySelectorAll('tspan')).map((ts) => ts.textContent);
    ta.value = lines.length ? lines.join('\n') : el.textContent;

    const afterChange = () => {
        const svg = getPanelLayerSvg();
        if (svg && state.selectedTextEl === el) renderTextHandles(el, svg);
        _scheduleSave(el);
    };

    ta.addEventListener('input', () => {
        const text = ta.value;
        if (!text) return; // 空のテキスト要素は選択も削除もできなくなるため、空にした間は反映しない
        _beforeChange();
        el.innerHTML = '';
        text.split('\n').forEach((line) => {
            const tspan = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
            tspan.textContent = line;
            el.appendChild(tspan);
        });
        _setTextElVertical(el, _isVerticalText(el));
        afterChange();
    });

    body.querySelector('#props-size').addEventListener('input', (e) => {
        const pt = parseFloat(e.target.value);
        if (!(pt > 0)) return;
        _beforeChange();
        el.setAttribute('font-size', Math.round(pt * PT_TO_SVG));
        state.balloon.fontSize = pt;
        afterChange();
    });

    body.querySelector('#props-vertical').addEventListener('change', (e) => {
        _beforeChange();
        _setTextElVertical(el, e.target.checked, true);
        state.balloon.isVertical = e.target.checked;
        const vc = $('text-vertical');
        if (vc) vc.checked = e.target.checked;
        afterChange();
    });

    body.querySelector('#props-color').addEventListener('input', (e) => {
        _beforeChange();
        el.setAttribute('fill', e.target.value);
        state.balloon.textColor = e.target.value;
        afterChange();
    });

    // 線・袋文字・影はこれまでどおりスタイルモーダルで設定する（テキストサブタブの「スタイル」と同じ）
    body.querySelector('#props-style-btn').addEventListener('click', () => $('text-style-modal-btn')?.click());

    _bubbleTextInitFontTabs(body, el.getAttribute('font-family') || state.balloon.fontFamily);
    body.querySelector('#btm-font-family').addEventListener('change', (e) => {
        if (!e.target.value) return;
        _beforeChange();
        el.setAttribute('font-family', e.target.value);
        syncFontFamilyUI(el);
        afterChange();
    });

    _bindInsert(body);
}

// ─── フキダシ内包テキスト ───
function _renderBubble(body, el) {
    const isTextbox = !!_bubbleTextShapeKind(el.dataset.shapeType);
    let textAlign = el.dataset.textAlign || 'center';
    let textValign = el.dataset.textValign || 'center';
    const sizePt = Math.round((parseFloat(el.dataset.fontSizeSvg) || 0) / BUBBLE_TEXT_PT_TO_SVG) || 150;
    const lh = parseFloat(el.dataset.lineHeightMult) || 1.4;
    const wrap = parseFloat(el.dataset.textWrapScale) || 100;
    const padRaw = parseFloat(el.dataset.textPaddingEm);
    const pad = Number.isFinite(padRaw) ? padRaw : BUBBLE_TEXT_PADDING_EM;

    body.innerHTML = `
        <div class="props-form" data-props-kind="bubble">
            <div class="props-title">${t('props.titleBubble')}</div>
            ${_textAreaHtml()}
            <div class="props-row">
                <label>pt</label>
                <input type="number" id="props-size" class="props-num" min="10" max="999" step="1" value="${sizePt}" />
                <label class="props-check"><input type="checkbox" id="props-vertical" ${el.dataset.bubbleTextVertical === '1' ? 'checked' : ''} /> ${t('bubbleText.verticalLabel')}</label>
            </div>
            <div class="props-row">
                <label>${t('bubbleText.textColorLabel')}</label>
                <input type="color" id="props-color" value="${_hex(el.dataset.textColor, '#000000')}" />
                <label class="props-check"><input type="checkbox" id="props-bold" ${el.dataset.textBold === '1' ? 'checked' : ''} /> ${t('bubbleText.boldLabel')}</label>
            </div>
            <div class="props-row">
                <label>${t('bubbleText.lineHeightLabel')}</label>
                <input type="range" id="props-line-height" min="0.8" max="3" step="0.1" value="${lh}" style="flex:1; min-width:0;" />
                <span id="props-line-height-val" class="props-val">${lh.toFixed(1)}</span>
            </div>
            <div class="props-row" title="${_esc(t('props.wrapTitle'))}">
                <label>${t('props.wrapLabel')}</label>
                <input type="range" id="props-wrap" min="50" max="200" step="5" value="${wrap}" style="flex:1; min-width:0;" />
                <span id="props-wrap-val" class="props-val">${Math.round(wrap)}%</span>
            </div>
            <div class="props-row" title="${_esc(t('props.paddingTitle'))}">
                <label>${t('props.paddingLabel')}</label>
                <input type="range" id="props-padding" min="0" max="1.5" step="0.1" value="${pad}" style="flex:1; min-width:0;" />
                <span id="props-padding-val" class="props-val">${pad.toFixed(1)}</span>
            </div>
            ${isTextbox ? `
            <div class="props-row">
                <label>${t('bubbleText.fillColorLabel')}</label>
                <input type="color" id="props-fill" value="${_hex(el.getAttribute('fill'), '#FFFFFF')}" />
                <label class="props-check"><input type="checkbox" id="props-border" ${el.getAttribute('stroke') !== 'none' && parseFloat(el.getAttribute('stroke-width')) > 0 ? 'checked' : ''} /> ${t('bubbleText.borderLabel')}</label>
            </div>` : ''}
            <div class="props-field">
                <label class="props-label" id="props-valign-label"></label>
                <div class="props-seg">
                    <button type="button" class="btn small secondary props-valign-btn" data-valign="top"></button>
                    <button type="button" class="btn small secondary props-valign-btn" data-valign="center">${t('font.alignCenter')}</button>
                    <button type="button" class="btn small secondary props-valign-btn" data-valign="bottom"></button>
                </div>
            </div>
            <div class="props-field">
                <label class="props-label">${t('font.alignLabel')}</label>
                <div class="props-seg">
                    <button type="button" class="btn small secondary props-align-btn" data-align="left"></button>
                    <button type="button" class="btn small secondary props-align-btn" data-align="center">${t('font.alignCenter')}</button>
                    <button type="button" class="btn small secondary props-align-btn" data-align="right"></button>
                </div>
            </div>
            ${_fontPickerHtml()}
        </div>`;

    const q = (sel) => body.querySelector(sel);
    q('#props-text').value = el.dataset.bubbleText || '';

    // 整列ボタンのラベルは横書き=左/中央/右、縦書き=上/中央/下（09f の旧モーダルと同じ読み替え）
    const syncLabels = () => {
        const v = q('#props-vertical').checked;
        q('.props-align-btn[data-align="left"]').textContent = v ? t('bubbleText.alignTop') : t('font.alignLeft');
        q('.props-align-btn[data-align="right"]').textContent = v ? t('bubbleText.alignBottom') : t('font.alignRight');
        q('#props-valign-label').textContent = v ? t('bubbleText.valignLabelV') : t('bubbleText.valignLabelH');
        q('.props-valign-btn[data-valign="top"]').textContent = v ? t('font.alignLeft') : t('bubbleText.alignTop');
        q('.props-valign-btn[data-valign="bottom"]').textContent = v ? t('font.alignRight') : t('bubbleText.alignBottom');
    };
    const syncButtons = () => {
        body.querySelectorAll('.props-align-btn').forEach((b) => {
            const on = b.dataset.align === textAlign;
            b.classList.toggle('active', on); b.classList.toggle('secondary', !on);
        });
        body.querySelectorAll('.props-valign-btn').forEach((b) => {
            const on = b.dataset.valign === textValign;
            b.classList.toggle('active', on); b.classList.toggle('secondary', !on);
        });
    };
    syncLabels();
    syncButtons();

    _bubbleTextInitFontTabs(body, el.dataset.fontFamily || state.balloon.fontFamily);

    const apply = () => {
        _beforeChange();
        const params = {
            text: q('#props-text').value,
            fontSizePt: parseInt(q('#props-size').value, 10) || 150,
            textAlign,
            textValign,
            fontFamily: el.dataset.fontFamily || undefined,
            vertical: q('#props-vertical').checked,
            textColor: q('#props-color').value,
            lineHeightMult: parseFloat(q('#props-line-height').value) || 1.4,
            bold: q('#props-bold').checked,
            wrapScale: parseFloat(q('#props-wrap').value) || 100,
            paddingEm: parseFloat(q('#props-padding').value),
        };
        if (isTextbox) {
            params.fillColor = q('#props-fill').value;
            params.borderEnabled = q('#props-border').checked;
        }
        applyBubbleTextToShape(el, params, { history: false, save: false });
        _scheduleSave(el);
    };

    q('#props-text').addEventListener('input', apply);
    q('#props-size').addEventListener('input', () => { if (parseInt(q('#props-size').value, 10) > 0) apply(); });
    q('#props-vertical').addEventListener('change', () => { syncLabels(); apply(); });
    q('#props-color').addEventListener('input', apply);
    q('#props-bold').addEventListener('change', apply);
    q('#props-line-height').addEventListener('input', (e) => {
        q('#props-line-height-val').textContent = parseFloat(e.target.value).toFixed(1);
        apply();
    });
    q('#props-wrap').addEventListener('input', (e) => {
        q('#props-wrap-val').textContent = `${Math.round(e.target.value)}%`;
        apply();
    });
    q('#props-padding').addEventListener('input', (e) => {
        q('#props-padding-val').textContent = parseFloat(e.target.value).toFixed(1);
        apply();
    });
    if (isTextbox) {
        q('#props-fill').addEventListener('input', apply);
        q('#props-border').addEventListener('change', apply);
    }
    body.querySelectorAll('.props-align-btn').forEach((b) => b.addEventListener('click', () => { textAlign = b.dataset.align; syncButtons(); apply(); }));
    body.querySelectorAll('.props-valign-btn').forEach((b) => b.addEventListener('click', () => { textValign = b.dataset.valign; syncButtons(); apply(); }));
    q('#btm-font-family').addEventListener('change', (e) => {
        if (!e.target.value) return;
        el.dataset.fontFamily = e.target.value;
        apply();
    });

    _bindInsert(body);
}

// ─── 描画と同期 ───
function _render() {
    const body = $('props-body');
    if (!body) return;
    if (!_target) {
        body.innerHTML = `<p class="empty-message" style="font-size:12px;">${t('props.empty')}</p>`;
        return;
    }
    if (_kind === 'text') _renderText(body, _target);
    else _renderBubble(body, _target);
}

// 同じ対象のまま外部（ハンドルでの拡縮など）で変わった値を、入力中でない欄にだけ反映する
function _syncValues() {
    const size = $('props-size');
    if (!size || document.activeElement === size || !_target) return;
    const svgSize = _kind === 'text' ? parseFloat(_target.getAttribute('font-size')) : parseFloat(_target.dataset.fontSizeSvg);
    const k = _kind === 'text' ? PT_TO_SVG : BUBBLE_TEXT_PT_TO_SVG;
    if (svgSize > 0) size.value = Math.round(svgSize / k);
}

function _setTarget(el, force = false) {
    if (el === _target && !force) return false;
    _flushSave();
    _target = el;
    _kind = !el ? null : (el.classList.contains('balloon-shape') ? 'bubble' : 'text');
    _historyPushed = false;
    _render();
    return true;
}

/** 選択の変化をプロパティへ反映する（04b の renderLayerPanel 末尾から呼ばれる） */
function refreshPropertiesPanel() {
    if (!_inited) return; // 初期化前（モジュール評価中）は何もしない。初期化時に改めて描画する
    let el;
    try { el = _currentTarget(); } catch { return; }
    // 元に戻す等でページが描き直されると、表示中の要素がDOMから外れているので作り直す
    const stale = _target && !_target.isConnected;
    if (!_setTarget(el, stale)) _syncValues();
}

/**
 * プロパティタブを開いて el を表示し、本文欄にフォーカスする
 * （テキストの新規作成・ダブルクリック、「テキストを内包」ボタンから呼ばれる）
 */
function focusPropertiesFor(el, { selectAll = false } = {}) {
    initPropertiesPanel();
    if (!el) return;
    _setTab('props');
    _setTarget(el);
    const ta = $('props-text');
    if (!ta) return;
    setTimeout(() => {
        ta.focus();
        if (selectAll) ta.select();
        else ta.setSelectionRange(ta.value.length, ta.value.length);
    }, 30);
}

function initPropertiesPanel() {
    if (_inited) return;
    _inited = true;
    document.querySelectorAll('.side-panel-tab-btn').forEach((b) => b.addEventListener('click', () => _setTab(b.dataset.sideTab)));
    // フォーム内のキー入力が、キャンバス側のショートカット（削除・ツール切替など）に届かないようにする
    const view = $('side-panel-view-props');
    ['keydown', 'keyup', 'keypress'].forEach((type) => view?.addEventListener(type, (e) => e.stopPropagation()));
    let saved = 'layers';
    try { saved = localStorage.getItem(TAB_KEY) || 'layers'; } catch { /* 既定のまま */ }
    _setTab(saved === 'props' ? 'props' : 'layers');
}

// モジュールの評価中に初期化しない: 04b などから循環importされた時点では 01-state.js の state が
// まだ初期化されておらず、ここで参照すると例外でモジュール全体（＝アプリ全体）の読み込みが止まる。
// すべてのモジュールの評価が終わってから初期化する
setTimeout(() => {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initPropertiesPanel);
    else initPropertiesPanel();
}, 0);

export { _flushSave as flushPropertiesSave, focusPropertiesFor, initPropertiesPanel, refreshPropertiesPanel };
