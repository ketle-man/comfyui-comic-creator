// ============================================================
// main.js 分割ファイル (9/24): パネル操作+画像操作+画像挿入
// 元 main.js の行 5898-6844 に相当
// type="module" として読み込まれる（ESモジュール化 G3）。07-pages.js とは相互import（循環）。
// 循環先シンボルの参照はすべて関数内部（呼び出し時点で評価）に閉じているため安全。
// 主なトップレベル定義: _clearObjectSelection,_isSvgImageEl,applySvgImageColors,clearImageHandles,getBoundingBoxFromPoints,getOrCreateDraftGroup,getStrokeWidthFromElement,getSvgImageColors,handleInsertImageFromLocal,highlightOverlay,initDragAndDrop,initImageManipulation,initPanelsOnSvg,insertImage,insertImageFromUrl,insertImageToDraft,insertImageToOverlay,renderImageHandles,saveDraftSvg,selectDraft,selectPanel,updateImageHandlePositions,updatePanelSelectDropdown
// （getOrCreateDraftGroup/saveDraftSvg/selectDraftは機械抽出で追加確認したシンボル。ヘッダコメントは元main.js分割時のもので非網羅）
// 未ESM化の外部依存（非moduleのグローバル関数はwindowプロパティとして自動的に見えるため、
// 呼び出し箇所は書き換えていない）:
//   state（01-state.js）, selectOverlay（09b-balloon-shapes.js）, _subPanelSyncBorderWidthUI（24-sub-panels.js）,
//   updateBalloonUI/renderHandles（09c-balloon-handles.js）, getPanelLayerSvg（04b-layer-panel-render.js）,
//   clearHandles（09c-balloon-handles.js）, clearTextHandles（09d-balloon-tools.js）,
//   clearDrawShapeHandles（17c-layer-draw-handles.js）, clearGroupHandles（06a-polygon-geometry.js）,
//   switchTab（01-state.js）, _svgBase64ToText（16-processing-edit-tabs.js）, _isObjectLocked（03-layers-panel.js）,
//   syncPanelSelectionToObject（03-layers-panel.js）, renderLayerPanel（04b-layer-panel-render.js）,
//   applyImageTransform（09c-balloon-handles.js）, _h2ChainAllDescendants/_updateH2ShapePath/_updateH2HandlePositions（09b-balloon-shapes.js）
// ============================================================

import { t } from '../i18n.js';
import { dbPut, _enqueueActivePageSave, readFileAsDataURL } from './00-db.js';
import { savePanelSvg, pushHistory, renderLayoutTab } from './07-pages.js';
import { state, switchTab } from './01-state.js';
import { _layerDrawFlushPendingSave } from './17a-layer-draw-input.js';
import { getPanelLayerSvg, renderLayerPanel } from './04b-layer-panel-render.js';
import { _h2ChainAllDescendants, _updateH2ShapePath, selectOverlay, updateBalloonUI } from './09b-balloon-shapes.js';
import { _updateH2HandlePositions, applyImageTransform, clearHandles, renderHandles } from './09c-balloon-handles.js';
import { clearTextHandles } from './09d-balloon-tools.js';
import { clearDrawShapeHandles } from './17c-layer-draw-handles.js';
import { clearGroupHandles } from './06a-polygon-geometry.js';
import { _subPanelSyncBorderWidthUI } from './24-sub-panels.js';
import { refreshDeformOverlay } from './24b-panel-deform.js';
import { updateBalloonPanelSelect } from './09e-text-tool.js';
import { _isObjectLocked, syncPanelSelectionToObject } from './03-layers-panel.js';

// ==============================
// パネル操作（変更なし）
// ==============================

// SVG要素からstroke-widthを取得（style属性 > 直接属性 > CSSクラス定義の順で検索）
function getStrokeWidthFromElement(el) {
    // inline style属性内の stroke-width を優先
    const style = el.getAttribute('style') || '';
    const styleMatch = style.match(/stroke-width\s*:\s*([\d.]+)/);
    if (styleMatch) return parseFloat(styleMatch[1]);
    // 直接属性
    const attr = el.getAttribute('stroke-width');
    if (attr) return parseFloat(attr);
    // CSSクラス経由: 同一SVGドキュメント内の<style>タグからクラス定義を探す
    const classAttr = el.getAttribute('class') || '';
    if (classAttr) {
        const svgEl = el.closest('svg');
        const styleTag = svgEl && svgEl.querySelector('style');
        if (styleTag) {
            const cssText = styleTag.textContent || '';
            for (const cls of classAttr.split(/\s+/)) {
                const re = new RegExp(`\\.${cls}\\s*\\{[^}]*stroke-width\\s*:\\s*([\\d.]+)`, 'i');
                const m = cssText.match(re);
                if (m) return parseFloat(m[1]);
            }
        }
    }
    return 0;
}

function initPanelsOnSvg(svgEl) {
    if (!state.activePage.panels) return;

    // 既存のoverlay/border要素を除去
    svgEl.querySelectorAll('.panel-overlay, .panel-border').forEach(el => el.remove());

    // overlayの挿入基準点。「panels配列で後ろにあるものほど手前（クリック優先）」にするため、
    // 挿入するたびにこの参照を最後に追加したoverlayへ進める（defs直後に固定挿入すると配列の
    // 逆順になり、親コマの内側に重なるサブコマ(parentPanelId持ち)のクリックが親に奪われるため）
    const defsEl = svgEl.querySelector('defs');
    let overlayInsertRef = defsEl ? defsEl.nextSibling : svgEl.firstChild;

    state.activePage.panels.forEach(panel => {
        if (!panel.points) return;

        // --- クリック検出用 overlay（最背面・視覚効果なし）---
        const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        overlay.setAttribute('points', panel.points);
        overlay.setAttribute('class', 'panel-overlay');
        overlay.setAttribute('data-panel-id', panel.id);
        overlay.setAttribute('fill', 'transparent');
        overlay.setAttribute('stroke', 'none');
        overlay.setAttribute('stroke-width', '0');
        overlay.style.cursor = 'pointer';

        overlay.addEventListener('click', (e) => {
            if (state.balloon.isTextMode) return;
            e.stopPropagation();
            selectPanel(panel.id);
        });

        if (overlayInsertRef) {
            svgEl.insertBefore(overlay, overlayInsertRef);
        } else {
            svgEl.appendChild(overlay);
        }
        overlayInsertRef = overlay.nextSibling;

        // --- 枠線・ハイライト用 border（最前面）---
        const border = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        border.setAttribute('points', panel.points);
        border.setAttribute('class', 'panel-border');
        border.setAttribute('data-panel-id', panel.id);
        border.setAttribute('fill', 'none');
        border.style.pointerEvents = 'none'; // クリックを透過

        const isSelected = state.selectedPanelId === panel.id;
        border.setAttribute('stroke', isSelected ? state.panelBorder.activeColor : 'none');
        border.setAttribute('stroke-width', String(state.panelBorder.width));

        svgEl.appendChild(border); // 最前面
    });

    // オーバーレイg要素（data-overlay-layer）が存在する場合、全 panel-border の後（最前面）に移動する
    // 描画順: ... コンテンツg ... → g[data-overlay-layer] → panel-border（選択ハイライト）
    // ※ panel-border は pointer-events=none なのでクリックを透過し、オーバーレイコンテンツの操作を妨げない
    const overlayG = svgEl.querySelector('g[data-overlay-layer]');
    if (overlayG) {
        svgEl.appendChild(overlayG); // 全 panel-border の後（最前面）に移動
        // さらに panel-border を再 appendChild して最前面を確保
        svgEl.querySelectorAll('.panel-border').forEach(b => svgEl.appendChild(b));
    }

    // 下書きg要素（data-draft-layer）はオーバーレイのさらに前面に移動する（ページ最前面）。
    // pointer-events は _syncDraftInteractivity() が編集モード状態に応じて別途制御する
    const draftG = svgEl.querySelector('g[data-draft-layer]');
    if (draftG) {
        svgEl.appendChild(draftG);
        svgEl.querySelectorAll('.panel-border').forEach(b => svgEl.appendChild(b));
    }
}

// 下書きレイヤーの pointer-events を編集モード（state.selectedDraft）に応じて切り替える。
// 編集モードでない間はレイヤー内の画像すべてでクリックを透過させ、下のオーバーレイ/コマ/オブジェクトを
// 選択・操作可能にする（出力にも含まれないため、常時操作不可がデフォルト）
function _syncDraftInteractivity(svgEl) {
    if (!svgEl) return;
    const draftG = svgEl.querySelector('g[data-draft-layer]');
    if (!draftG) return;
    const editing = !!state.selectedDraft;
    draftG.querySelectorAll('.inserted-image').forEach(el => {
        el.style.pointerEvents = editing ? 'auto' : 'none';
    });
}

function highlightOverlay(svgEl, panelId) {
    svgEl.querySelectorAll('.panel-border').forEach(poly => {
        const isSelected = poly.getAttribute('data-panel-id') === panelId;
        poly.setAttribute('stroke', isSelected ? state.panelBorder.activeColor : 'none');
        poly.setAttribute('stroke-width', String(state.panelBorder.width));
    });
}

// コマ/オーバーレイ選択時にオブジェクト選択をすべて解除する
function _clearObjectSelection() {
    // ドローツールのプロパティ変更（色/線幅/不透明度）がdebounce待ちのまま選択が
    // 切り替わると保存されずに失われるため、選択情報を消す前に必ず即時保存させる
    _layerDrawFlushPendingSave();
    const svgEl = getPanelLayerSvg();
    state.selectedImageEl  = null;
    state.selectedImageId  = null;
    state.selectedShapeId  = null;
    state.selectedTextEl   = null;
    state.selectedGroupId  = null;
    state.selectedDrawId   = null;
    state.selectedDrawEl   = null;
    state.balloon.isEditMode = false;
    updateBalloonUI();
    clearHandles();
    clearImageHandles();
    if (svgEl) {
        clearTextHandles(svgEl);
        clearDrawShapeHandles(svgEl);
    }
    clearGroupHandles();
}

function selectPanel(panelId) {
    // オーバーレイ選択
    if (panelId === '__overlay__') {
        selectOverlay();
        return;
    }
    // 下書きレイヤー選択（編集モードに入る）
    if (panelId === '__draft__') {
        selectDraft();
        return;
    }
    _clearObjectSelection();
    state.selectedPanelId = panelId;
    state.selectedOverlay = false;
    state.selectedDraft = false;
    updatePanelSelectDropdown();

    const previewContainer = document.getElementById('layout-preview');
    if (!previewContainer) return;

    const svgEl = previewContainer.querySelector('svg');
    if (svgEl) {
        highlightOverlay(svgEl, panelId);
        renderLayerPanel();
        _syncDraftInteractivity(svgEl); // 下書き編集モードを抜けるのでクリック無視状態に戻す
    } else {
        renderLayoutTab();
    }
    _subPanelSyncBorderWidthUI();
    refreshDeformOverlay();
}

// 下書きレイヤーを選択（編集モードON）。編集モード中のみ下書き内の画像をクリック・操作できる
function selectDraft() {
    _clearObjectSelection();
    state.selectedPanelId = null;
    state.selectedOverlay = false;
    state.selectedDraft = true;
    updatePanelSelectDropdown();
    updateBalloonPanelSelect();
    renderLayerPanel();
    const svgEl = document.querySelector('#layout-preview svg, #text-preview svg');
    if (svgEl) {
        highlightOverlay(svgEl, null);
        _syncDraftInteractivity(svgEl);
    }
    _subPanelSyncBorderWidthUI();
}

function updatePanelSelectDropdown() {
    const selects = [
        document.getElementById('panel-select'),
        document.getElementById('text-panel-select')
    ];
    selects.forEach(select => {
        if (!select) return;
        select.innerHTML = '';
        if (state.activePage && state.activePage.panels) {
            state.activePage.panels.forEach(panel => {
                const option = document.createElement('option');
                option.value = panel.id;
                if (panel.parentPanelId) {
                    const parent = state.activePage.panels.find(p => p.id === panel.parentPanelId);
                    const parentNum = parent
                        ? ((parent.number !== undefined) ? parent.number : state.activePage.panels.indexOf(parent) + 1)
                        : '?';
                    option.textContent = '　' + t('subpanel.optionLabel', parentNum);
                } else {
                    const num = (panel.number !== undefined) ? panel.number : state.activePage.panels.indexOf(panel) + 1;
                    option.textContent = t('common.panelName', num);
                }
                if (state.selectedPanelId === panel.id) option.selected = true;
                select.appendChild(option);
            });
            // オーバーレイオプション
            const overlayOpt = document.createElement('option');
            overlayOpt.value = '__overlay__';
            overlayOpt.textContent = t('common.overlayFull');
            if (state.selectedOverlay) overlayOpt.selected = true;
            select.appendChild(overlayOpt);

            // 下書きオプション（画像タブ用の panel-select のみ。テキスト/フキダシは下書き非対応のため対象外）
            if (select.id === 'panel-select') {
                const draftOpt = document.createElement('option');
                draftOpt.value = '__draft__';
                draftOpt.textContent = t('common.draftFull');
                if (state.selectedDraft) draftOpt.selected = true;
                select.appendChild(draftOpt);
            }
        }
    });
}

// ==============================
// 画像操作
// ==============================

function getBoundingBoxFromPoints(pointsStr) {
    if (!pointsStr) return null;

    const coords = pointsStr.split(/[\s,]+/).map(parseFloat).filter(n => !isNaN(n));
    if (coords.length < 2) return null;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < coords.length; i += 2) {
        const x = coords[i], y = coords[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }

    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// レイヤーのg要素に画像を足す。いちばん手前に並んでいるフキダシ・文字（とサブコマの枠線）は、画像に
// 隠れないよう画像より手前に残す。その下にある画像や図形よりは手前に入る
const _LETTERING_SEL = '.balloon-shape, .balloon-connector-fill, .balloon-connector-border, text';
function _insertImageBelowLettering(g, imgEl) {
    let ref = null;
    for (let el = g.lastElementChild; el; el = el.previousElementSibling) {
        if (!el.matches(`.subpanel-border, ${_LETTERING_SEL}`) && !(el.localName === 'g' && el.querySelector(_LETTERING_SEL))) break;
        ref = el;
    }
    g.insertBefore(imgEl, ref);
}

// オーバーレイレイヤーに画像を挿入（クリップなし）
// placement を渡すと、ページ幅40%の中央配置デフォルトの代わりに指定位置・サイズで挿入する
// （例: SVG図形をPNG化した際、元の図形と同じ位置・表示サイズで複製挿入するため）
async function insertImageToOverlay(base64Data, width, height, placement = null, extraAttrs = {}) {
    if (!state.activePage) return;

    pushHistory();

    // state.activePage.overlaySvgContentの読み取り〜反映を直列化キューに通す。
    // ここを外に出すと、他の並行保存（削除等）がキュー内で先に完了する前にこの関数が古い
    // overlaySvgContentを読んでしまい、その並行保存分の変更が後から上書き消失し得る
    // （詳細は_enqueueActivePageSaveのコメント参照）。
    await _enqueueActivePageSave(async () => {
        const ns = 'http://www.w3.org/2000/svg';
        const parser = new DOMParser();

        // ページのviewBoxからサイズを取得
        const imgSvg = parser.parseFromString(state.activePage.svgContent, 'image/svg+xml').querySelector('svg');
        const vb = imgSvg ? imgSvg.getAttribute('viewBox') : '0 0 21000 29700';
        const [, , pageW, pageH] = vb.split(' ').map(Number);

        // 挿入サイズ（ページ幅の40%、placement指定時はそちらを優先）
        let insertW, insertH, insertX, insertY;
        if (placement) {
            ({ x: insertX, y: insertY, width: insertW, height: insertH } = placement);
        } else {
            insertW = pageW * 0.4;
            insertH = insertW * (height / width);
            insertX = (pageW - insertW) / 2;
            insertY = (pageH - insertH) / 2;
        }

        // overlaySvgContent をパースまたは新規作成
        const existingStr = state.activePage.overlaySvgContent || '';
        let overlayDoc, overlaySvg;
        if (existingStr) {
            overlayDoc = parser.parseFromString(existingStr, 'image/svg+xml');
            overlaySvg = overlayDoc.querySelector('svg');
        }
        if (!overlaySvg) {
            overlayDoc = document.implementation.createDocument(ns, 'svg', null);
            overlaySvg = overlayDoc.documentElement;
            overlaySvg.setAttribute('xmlns', ns);
            overlaySvg.setAttribute('viewBox', vb);
        }

        // basePanelPoints がある場合、clipPath定義をdefsに保存
        const basePts = state.activePage.basePanelPoints;
        const overlayClipId = 'overlay-page-clip';
        if (basePts) {
            let defs = overlayDoc.querySelector('defs');
            if (!defs) {
                defs = overlayDoc.createElementNS(ns, 'defs');
                overlaySvg.insertBefore(defs, overlaySvg.firstChild);
            }
            if (!defs.querySelector(`[id="${overlayClipId}"]`)) {
                const clipPath = overlayDoc.createElementNS(ns, 'clipPath');
                clipPath.setAttribute('id', overlayClipId);
                clipPath.setAttribute('clipPathUnits', 'userSpaceOnUse');
                const poly = overlayDoc.createElementNS(ns, 'polygon');
                poly.setAttribute('points', basePts);
                clipPath.appendChild(poly);
                defs.appendChild(clipPath);
            }
        }

        // g[data-overlay-layer] を取得または作成
        let overlayG = overlayDoc.querySelector('g[data-overlay-layer]');
        if (!overlayG) {
            overlayG = overlayDoc.createElementNS(ns, 'g');
            overlayG.setAttribute('data-overlay-layer', 'true');
            if (basePts) overlayG.setAttribute('clip-path', `url(#${overlayClipId})`);
            overlaySvg.appendChild(overlayG);
        }

        // image要素を作成
        const imgEl = overlayDoc.createElementNS(ns, 'image');
        imgEl.setAttribute('href', base64Data);
        imgEl.setAttribute('x', insertX);
        imgEl.setAttribute('y', insertY);
        imgEl.setAttribute('width', insertW);
        imgEl.setAttribute('height', insertH);
        imgEl.setAttribute('class', 'inserted-image');
        imgEl.setAttribute('id', 'img-' + Date.now());
        imgEl.setAttribute('data-panel-id', '__overlay__');
        for (const [k, v] of Object.entries(extraAttrs)) {
            imgEl.setAttribute(k, v);
        }
        _insertImageBelowLettering(overlayG, imgEl);

        const serializer = new XMLSerializer();
        let str = serializer.serializeToString(overlaySvg);
        if (!str.includes('xmlns="http://www.w3.org/2000/svg"')) {
            str = str.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        }

        const updatedRecord = { ...state.activePage, overlaySvgContent: str };
        await dbPut('pages', updatedRecord);
        state.activePage = updatedRecord;
    });

    await renderLayoutTab();
}

// 下書きレイヤーの g[data-draft-layer] を取得または作成する（getOrCreateOverlayGroup相当。複製/移動先としての利用も含む）
function getOrCreateDraftGroup(svgEl) {
    const ns = 'http://www.w3.org/2000/svg';
    const draftClipId = 'draft-page-clip';
    const basePts = state.activePage && state.activePage.basePanelPoints;

    if (basePts) {
        let defs = svgEl.querySelector('defs');
        if (!defs) {
            defs = document.createElementNS(ns, 'defs');
            svgEl.insertBefore(defs, svgEl.firstChild);
        }
        if (!defs.querySelector(`[id="${draftClipId}"]`)) {
            const clipPath = document.createElementNS(ns, 'clipPath');
            clipPath.setAttribute('id', draftClipId);
            clipPath.setAttribute('clipPathUnits', 'userSpaceOnUse');
            const poly = document.createElementNS(ns, 'polygon');
            poly.setAttribute('points', basePts);
            clipPath.appendChild(poly);
            defs.appendChild(clipPath);
        }
    }

    let g = svgEl.querySelector('g[data-draft-layer]');
    if (!g) {
        g = document.createElementNS(ns, 'g');
        g.setAttribute('data-draft-layer', 'true');
        if (basePts) g.setAttribute('clip-path', `url(#${draftClipId})`);
        svgEl.appendChild(g);
    }
    return g;
}

// 下書きレイヤーSVGを保存（saveOverlaySvg相当。draftSvgContentとして独立保存し、出力(buildMergedSvg)には含めない）
async function saveDraftSvg(panelLayerSvgEl) {
    if (!state.activePage || !panelLayerSvgEl) return;

    const clone = panelLayerSvgEl.cloneNode(true);
    clone.querySelectorAll('.image-handle, .image-bbox, .image-rotate-line').forEach(el => el.remove());
    clone.querySelectorAll('.selected').forEach(el => el.classList.remove('selected'));

    const ns = 'http://www.w3.org/2000/svg';
    const draftDoc = document.implementation.createDocument(ns, 'svg', null);
    const draftSvg = draftDoc.documentElement;
    draftSvg.setAttribute('xmlns', ns);
    const vb = panelLayerSvgEl.getAttribute('viewBox') || '0 0 21000 29700';
    draftSvg.setAttribute('viewBox', vb);

    const basePts = state.activePage.basePanelPoints;
    const draftClipId = 'draft-page-clip';
    if (basePts) {
        const defs = draftDoc.createElementNS(ns, 'defs');
        const clipPath = draftDoc.createElementNS(ns, 'clipPath');
        clipPath.setAttribute('id', draftClipId);
        clipPath.setAttribute('clipPathUnits', 'userSpaceOnUse');
        const poly = draftDoc.createElementNS(ns, 'polygon');
        poly.setAttribute('points', basePts);
        clipPath.appendChild(poly);
        defs.appendChild(clipPath);
        draftSvg.appendChild(defs);
    }

    const draftG = clone.querySelector('g[data-draft-layer]');
    if (draftG && draftG.children.length > 0) {
        const importedG = document.importNode(draftG, true);
        if (basePts) importedG.setAttribute('clip-path', `url(#${draftClipId})`);
        draftSvg.appendChild(importedG);
    }

    const serializer = new XMLSerializer();
    let str = serializer.serializeToString(draftSvg);
    if (!str.includes('xmlns="http://www.w3.org/2000/svg"')) {
        str = str.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }

    // state.activePageの読み取り〜反映は直列化キューを通す（他の並行保存との競合でこの変更が
    // 上書き消失するのを防ぐ。詳細は_enqueueActivePageSaveのコメント参照）
    await _enqueueActivePageSave(async () => {
        const updatedRecord = { ...state.activePage, draftSvgContent: str };
        try {
            await dbPut('pages', updatedRecord, { deferThumb: true });
            state.activePage = updatedRecord;
            renderLayerPanel();
        } catch (e) {
            console.error('Draft layer save error:', e);
        }
    });
}

// 下書きレイヤーに画像を挿入（クリップなし・出力対象外）。insertImageToOverlayと同じ構造
async function insertImageToDraft(base64Data, width, height, placement = null, extraAttrs = {}) {
    if (!state.activePage) return;

    pushHistory();

    // state.activePage.draftSvgContentの読み取り〜反映を直列化キューに通す（理由はinsertImageToOverlay参照）
    await _enqueueActivePageSave(async () => {
        const ns = 'http://www.w3.org/2000/svg';
        const parser = new DOMParser();

        const imgSvg = parser.parseFromString(state.activePage.svgContent, 'image/svg+xml').querySelector('svg');
        const vb = imgSvg ? imgSvg.getAttribute('viewBox') : '0 0 21000 29700';
        const [, , pageW, pageH] = vb.split(' ').map(Number);

        let insertW, insertH, insertX, insertY;
        if (placement) {
            ({ x: insertX, y: insertY, width: insertW, height: insertH } = placement);
        } else {
            insertW = pageW * 0.4;
            insertH = insertW * (height / width);
            insertX = (pageW - insertW) / 2;
            insertY = (pageH - insertH) / 2;
        }

        const existingStr = state.activePage.draftSvgContent || '';
        let draftDoc, draftSvg;
        if (existingStr) {
            draftDoc = parser.parseFromString(existingStr, 'image/svg+xml');
            draftSvg = draftDoc.querySelector('svg');
        }
        if (!draftSvg) {
            draftDoc = document.implementation.createDocument(ns, 'svg', null);
            draftSvg = draftDoc.documentElement;
            draftSvg.setAttribute('xmlns', ns);
            draftSvg.setAttribute('viewBox', vb);
        }

        const basePts = state.activePage.basePanelPoints;
        const draftClipId = 'draft-page-clip';
        if (basePts) {
            let defs = draftDoc.querySelector('defs');
            if (!defs) {
                defs = draftDoc.createElementNS(ns, 'defs');
                draftSvg.insertBefore(defs, draftSvg.firstChild);
            }
            if (!defs.querySelector(`[id="${draftClipId}"]`)) {
                const clipPath = draftDoc.createElementNS(ns, 'clipPath');
                clipPath.setAttribute('id', draftClipId);
                clipPath.setAttribute('clipPathUnits', 'userSpaceOnUse');
                const poly = draftDoc.createElementNS(ns, 'polygon');
                poly.setAttribute('points', basePts);
                clipPath.appendChild(poly);
                defs.appendChild(clipPath);
            }
        }

        let draftG = draftDoc.querySelector('g[data-draft-layer]');
        if (!draftG) {
            draftG = draftDoc.createElementNS(ns, 'g');
            draftG.setAttribute('data-draft-layer', 'true');
            if (basePts) draftG.setAttribute('clip-path', `url(#${draftClipId})`);
            draftSvg.appendChild(draftG);
        }

        const imgEl = draftDoc.createElementNS(ns, 'image');
        imgEl.setAttribute('href', base64Data);
        imgEl.setAttribute('x', insertX);
        imgEl.setAttribute('y', insertY);
        imgEl.setAttribute('width', insertW);
        imgEl.setAttribute('height', insertH);
        imgEl.setAttribute('class', 'inserted-image');
        imgEl.setAttribute('id', 'img-' + Date.now());
        imgEl.setAttribute('data-panel-id', '__draft__');
        for (const [k, v] of Object.entries(extraAttrs)) {
            imgEl.setAttribute(k, v);
        }
        draftG.appendChild(imgEl);

        const serializer = new XMLSerializer();
        let str = serializer.serializeToString(draftSvg);
        if (!str.includes('xmlns="http://www.w3.org/2000/svg"')) {
            str = str.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        }

        const updatedRecord = { ...state.activePage, draftSvgContent: str };
        await dbPut('pages', updatedRecord);
        state.activePage = updatedRecord;
    });

    await renderLayoutTab();
}

// placement: { x, y, width, height } を渡すと、コマ幅いっぱいに拡大するデフォルトの代わりに
// 指定位置・サイズで挿入する（例: SVG図形をPNG化した際、元の図形と同じ位置・表示サイズで複製挿入するため）
async function insertImage(base64Data, width, height, extraAttrs = {}, placement = null) {
    // 下書きレイヤー編集モード中の場合は下書きに挿入
    if (state.selectedDraft) {
        await insertImageToDraft(base64Data, width, height, placement, extraAttrs);
        return true;
    }
    // オーバーレイ選択中の場合はオーバーレイに挿入
    if (state.selectedOverlay) {
        await insertImageToOverlay(base64Data, width, height, placement, extraAttrs);
        return true;
    }

    if (!state.selectedPanelId) {
        alert(t('layout.msgSelectPanelForImage'));
        return false;
    }

    pushHistory();

    // state.activePage.panelsの読み取り〜反映を直列化キューに通す（理由はinsertImageToOverlay参照）。
    // panel自体もキュー内で最新のstate.activePageから取得し直す（古い参照を使わない）。
    let failReason = null; // null=成功, 'no-panel'|'no-size'=失敗理由
    await _enqueueActivePageSave(async () => {
        const panel = state.activePage.panels.find(p => p.id === state.selectedPanelId);
        if (!panel) { failReason = 'no-panel'; return; }

        const ns = 'http://www.w3.org/2000/svg';
        const parser = new DOMParser();

        // コマのbboxを計算
        let pWidth, pHeight, pX, pY;
        if (panel.points) {
            const bbox = getBoundingBoxFromPoints(panel.points);
            if (bbox) { pWidth = bbox.width; pHeight = bbox.height; pX = bbox.x; pY = bbox.y; }
        }
        if (!pWidth && panel.width) {
            pWidth = panel.width; pHeight = panel.height; pX = panel.x; pY = panel.y;
        }
        if (!pWidth || !pHeight) { failReason = 'no-size'; return; }

        // panelSvgContent をパース（または新規作成）
        const existingSvgStr = panel.panelSvgContent || '';
        const imgSvg = parser.parseFromString(state.activePage.svgContent, 'image/svg+xml').querySelector('svg');
        const vb = imgSvg ? imgSvg.getAttribute('viewBox') : '0 0 21000 29700';

        let panelDoc, panelSvg;
        if (existingSvgStr) {
            panelDoc = parser.parseFromString(existingSvgStr, 'image/svg+xml');
            panelSvg = panelDoc.querySelector('svg');
        }
        if (!panelSvg) {
            panelDoc = document.implementation.createDocument(ns, 'svg', null);
            panelSvg = panelDoc.documentElement;
            panelSvg.setAttribute('xmlns', ns);
            panelSvg.setAttribute('viewBox', vb);
        }

        // defs に clipPath を追加（なければ）
        const clipId = `panel-clip-${panel.id}`;
        let defs = panelDoc.querySelector('defs');
        if (!defs) {
            defs = panelDoc.createElementNS(ns, 'defs');
            panelSvg.insertBefore(defs, panelSvg.firstChild);
        }
        if (!panelDoc.querySelector(`[id="${clipId}"]`) && panel.points) {
            const clipPath = panelDoc.createElementNS(ns, 'clipPath');
            clipPath.setAttribute('id', clipId);
            clipPath.setAttribute('clipPathUnits', 'userSpaceOnUse');
            const poly = panelDoc.createElementNS(ns, 'polygon');
            poly.setAttribute('points', panel.points);
            clipPath.appendChild(poly);
            defs.appendChild(clipPath);
        }

        // コマのコンテンツg要素（clip-path適用）を取得または作成
        let contentG = panelDoc.querySelector(`g[data-clip-panel="${panel.id}"]`);
        if (!contentG) {
            contentG = panelDoc.createElementNS(ns, 'g');
            contentG.setAttribute('clip-path', `url(#${clipId})`);
            contentG.setAttribute('data-clip-panel', panel.id);
            panelSvg.appendChild(contentG);
        }

        // image要素を作成してgに追加
        const imgEl = panelDoc.createElementNS(ns, 'image');
        imgEl.setAttribute('href', base64Data);
        let newX, newY, newWidth, newHeight;
        if (placement) {
            ({ x: newX, y: newY, width: newWidth, height: newHeight } = placement);
        } else {
            newX = pX; newY = pY;
            newWidth  = pWidth;
            newHeight = newWidth * (height / width);
        }
        imgEl.setAttribute('x', newX);
        imgEl.setAttribute('y', newY);
        imgEl.setAttribute('width', newWidth);
        imgEl.setAttribute('height', newHeight);
        imgEl.setAttribute('class', 'inserted-image');
        imgEl.setAttribute('id', 'img-' + Date.now());
        imgEl.setAttribute('data-panel-id', panel.id);
        // 追加属性（3Dポーズ再編集用 data-pose3d-* 等）
        for (const [k, v] of Object.entries(extraAttrs)) {
            imgEl.setAttribute(k, v);
        }
        _insertImageBelowLettering(contentG, imgEl);

        const serializer = new XMLSerializer();
        let newPanelSvgStr = serializer.serializeToString(panelSvg);
        if (!newPanelSvgStr.includes('xmlns="http://www.w3.org/2000/svg"')) {
            newPanelSvgStr = newPanelSvgStr.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        }

        // panels配列の該当コマを更新
        const updatedPanels = state.activePage.panels.map(p =>
            p.id === panel.id ? { ...p, panelSvgContent: newPanelSvgStr } : p
        );
        const updatedRecord = { ...state.activePage, panels: updatedPanels };
        await dbPut('pages', updatedRecord);
        state.activePage = updatedRecord;
    });

    if (failReason === 'no-panel') return false;
    if (failReason === 'no-size') {
        alert(t('layout.msgPanelSizeUnavailable'));
        return false;
    }

    await renderLayoutTab();
    return true;
}

/**
 * URL（/ccc_comfyui_output/... 等）を fetch して base64 dataURL に変換し、
 * insertImage() でコマに挿入する共通ヘルパー。
 * placement（{x,y,width,height}、SVG座標系）を渡すと、insertImage側の既定サイズ
 * （コマ/オーバーレイ幅の40%等）を使わずその位置・サイズで挿入する
 * （レイアウトタブ「I2I」モーダルのページ全体対象で、結果をページ全面サイズのまま
 * オーバーレイへ挿入するために使用）。
 */
async function insertImageFromUrl(url, placement = null) {
    if (typeof insertImage !== 'function') return;
    try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
        const blob = await res.blob();
        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
        const img = new Image();
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = dataUrl;
        });
        let imgW = img.naturalWidth;
        let imgH = img.naturalHeight;
        // SVGはnaturalWidth/Heightが0になる場合があるのでviewBoxから取得
        if ((!imgW || !imgH) && dataUrl.startsWith('data:image/svg')) {
            try {
                const svgText = typeof _svgBase64ToText === 'function'
                    ? _svgBase64ToText(dataUrl)
                    : new TextDecoder().decode(Uint8Array.from(atob(dataUrl.split(',')[1] || ''), c => c.charCodeAt(0)));
                const parser = new DOMParser();
                const svgDoc = parser.parseFromString(svgText, 'image/svg+xml');
                const svgEl = svgDoc.querySelector('svg');
                if (svgEl) {
                    const vb = svgEl.getAttribute('viewBox');
                    if (vb) {
                        const parts = vb.trim().split(/[\s,]+/);
                        imgW = parseFloat(parts[2]) || 1000;
                        imgH = parseFloat(parts[3]) || 1000;
                    } else {
                        imgW = parseFloat(svgEl.getAttribute('width')) || 1000;
                        imgH = parseFloat(svgEl.getAttribute('height')) || 1000;
                    }
                }
            } catch (_) {
                imgW = 1000; imgH = 1000;
            }
        }
        await insertImage(dataUrl, imgW, imgH, {}, placement);
        if (typeof switchTab === 'function') switchTab('layout');
    } catch (e) {
        console.error('insertImageFromUrl error:', e);
        alert(t('layout.msgImageInsertFailed', e.message));
    }
}

// ---- カスタムSVG画像の配置後 fill/stroke 変更 ----
// アセット（assets/speech 等）から挿入したSVGは <image href="data:image/svg+xml;base64,..."> として
// 配置されるため、hrefのSVGテキストを書き換えることで配置後の色変更を実現する

function _isSvgImageEl(el) {
    return !!(el && el.classList && el.classList.contains('inserted-image') &&
        (el.getAttribute('href') || '').startsWith('data:image/svg'));
}

function _svgTextToBase64DataUrl(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return 'data:image/svg+xml;base64,' + btoa(bin);
}

function _cssColorToHex(color) {
    const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(color || '');
    if (!m) return null;
    return '#' + [m[1], m[2], m[3]].map(v => (+v).toString(16).padStart(2, '0')).join('');
}

const _SVG_IMAGE_SHAPE_SELECTOR = 'path, rect, circle, ellipse, polygon, polyline, line';

// SVG画像のhrefをデコードし、documentに一時追加した状態で callback(svgNode) を呼ぶ。
// CSSクラス指定（CorelDRAW出力の .fil0/.str0 等）の実効 fill/stroke を getComputedStyle で
// 解決するにはdocumentへの接続が必要なため。同期的に追加→即削除するので描画には影響しない
function _withResolvedSvgImage(imgEl, callback) {
    const href = imgEl.getAttribute('href') || '';
    if (!href.startsWith('data:image/svg')) return null;
    let svgText;
    try { svgText = _svgBase64ToText(href); } catch (_) { return null; }
    const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml').querySelector('svg');
    if (!parsed) return null;
    const svgNode = document.importNode(parsed, true);
    const holder = document.createElement('div');
    holder.style.cssText = 'position:fixed;left:-99999px;top:0;width:0;height:0;overflow:hidden;';
    holder.appendChild(svgNode);
    document.body.appendChild(holder);
    try {
        return callback(svgNode);
    } finally {
        holder.remove();
    }
}

// SVG画像の代表色（最初に見つかった none 以外の実効 fill / stroke）を #rrggbb で返す
function getSvgImageColors(imgEl) {
    return _withResolvedSvgImage(imgEl, (svgNode) => {
        let fill = null, stroke = null;
        for (const el of svgNode.querySelectorAll(_SVG_IMAGE_SHAPE_SELECTOR)) {
            const cs = getComputedStyle(el);
            if (!fill && cs.fill && cs.fill !== 'none' && !cs.fill.startsWith('url')) fill = _cssColorToHex(cs.fill);
            if (!stroke && cs.stroke && cs.stroke !== 'none' && !cs.stroke.startsWith('url')) stroke = _cssColorToHex(cs.stroke);
            if (fill && stroke) break;
        }
        return { fill, stroke };
    });
}

// SVG画像の fill / stroke を一括変更して href を差し替える。
// 適用ルール: 実効値が none の要素（穴・透明部分）と url() 参照（グラデーション等）は維持し、
// それ以外の図形要素の色を新色に置換する。inline style で上書きするためCSSクラス指定の色にも効く
function applySvgImageColors(imgEl, { fill, stroke } = {}) {
    const newHref = _withResolvedSvgImage(imgEl, (svgNode) => {
        svgNode.querySelectorAll(_SVG_IMAGE_SHAPE_SELECTOR).forEach(el => {
            const cs = getComputedStyle(el);
            if (fill != null && cs.fill && cs.fill !== 'none' && !cs.fill.startsWith('url')) el.style.fill = fill;
            if (stroke != null && cs.stroke && cs.stroke !== 'none' && !cs.stroke.startsWith('url')) el.style.stroke = stroke;
        });
        let str = new XMLSerializer().serializeToString(svgNode);
        if (!str.includes('xmlns="http://www.w3.org/2000/svg"')) {
            str = str.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        }
        return _svgTextToBase64DataUrl(str);
    });
    if (!newHref) return false;
    imgEl.setAttribute('href', newHref);
    if (fill != null) imgEl.dataset.fillColor = fill;
    if (stroke != null) imgEl.dataset.strokeColor = stroke;
    return true;
}

// ---- 画像ハンドルユーティリティ ----
function clearImageHandles(svgEl) {
    const root = svgEl || document;
    root.querySelectorAll('.image-handle, .image-bbox, .image-rotate-line').forEach(h => h.remove());
}

// 無回転のバウンディングボックス(x,y,w,h)と回転角(度)から、回転後の8ハンドル位置(絶対座標)を計算する。
// SVGのtransform="rotate(angle,cx,cy)"と同じ回転行列(x'=cx+lx*cos-ly*sin, y'=cy+lx*sin+ly*cos)を使うことで、
// 画像本体の回転描画とハンドル表示位置を一致させる。
function _imageGetRotatedHandlePositions(x, y, w, h, angleDeg) {
    const hw = w / 2, hh = h / 2;
    const cx = x + hw, cy = y + hh;
    const rad  = angleDeg * Math.PI / 180;
    const cosR = Math.cos(rad), sinR = Math.sin(rad);
    const rot = (lx, ly) => [cx + lx * cosR - ly * sinR, cy + lx * sinR + ly * cosR];
    return {
        nw: rot(-hw, -hh), n: rot(0, -hh), ne: rot(hw, -hh),
        e:  rot(hw, 0),    se: rot(hw, hh), s: rot(0, hh),
        sw: rot(-hw, hh),  w: rot(-hw, 0),
    };
}

// 回転を考慮した回転ハンドル(上辺中央からoffset上)の位置を返す
function _imageGetRotateHandlePos(x, y, w, h, angleDeg, offset) {
    const hh = h / 2;
    const cx = x + w / 2, cy = y + hh;
    const rad  = angleDeg * Math.PI / 180;
    const cosR = Math.cos(rad), sinR = Math.sin(rad);
    const rotTopX = cx + hh * sinR;
    const rotTopY = cy - hh * cosR;
    const rotHx   = rotTopX + offset * sinR;
    const rotHy   = rotTopY - offset * cosR;
    return { rotTopX, rotTopY, rotHx, rotHy };
}

function renderImageHandles(el, svgEl) {
    clearImageHandles(svgEl);
    el.classList.add('selected');

    // SVG画像なら塗り/枠のカラーピッカーを現在色に同期（配置後の色変更UI用）
    if (_isSvgImageEl(el)) {
        let fill = el.dataset.fillColor || null;
        let stroke = el.dataset.strokeColor || null;
        if (!fill || !stroke) {
            const c = getSvgImageColors(el) || {};
            fill = fill || c.fill;
            stroke = stroke || c.stroke;
        }
        if (fill) ['box-color', 'box-color-serif'].forEach(id => {
            const inp = document.getElementById(id);
            if (inp) inp.value = fill;
        });
        if (stroke) ['border-color', 'border-color-serif'].forEach(id => {
            const inp = document.getElementById(id);
            if (inp) inp.value = stroke;
        });
    }

    const x = parseFloat(el.getAttribute('x'));
    const y = parseFloat(el.getAttribute('y'));
    const w = parseFloat(el.getAttribute('width'));
    const h = parseFloat(el.getAttribute('height'));
    const angle = parseFloat(el.dataset.angle || 0);

    // バウンディングボックス線（回転する画像に追従させる）
    const bbox = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bbox.setAttribute('x', x);
    bbox.setAttribute('y', y);
    bbox.setAttribute('width', w);
    bbox.setAttribute('height', h);
    bbox.setAttribute('class', 'image-bbox');
    bbox.style.pointerEvents = 'none';
    if (angle) bbox.setAttribute('transform', `rotate(${angle},${x + w / 2},${y + h / 2})`);
    svgEl.appendChild(bbox);

    // viewBox座標系でのスケール計算
    const vb = svgEl.viewBox.baseVal;
    const rect = svgEl.getBoundingClientRect();
    const scale = rect.width ? vb.width / rect.width : 1;
    const r = Math.round(scale * 8);
    const strokeW = Math.round(scale * 1.5);

    // バウンディングボックスにstroke-widthを設定
    bbox.setAttribute('stroke-width', strokeW);

    // 8点ハンドル。回転を考慮した位置に配置する
    const rotated = _imageGetRotatedHandlePositions(x, y, w, h, angle);
    ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(type => {
        const [hx, hy] = rotated[type];
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', hx);
        circle.setAttribute('cy', hy);
        circle.setAttribute('r', r);
        circle.setAttribute('stroke-width', Math.round(r * 0.25));
        circle.setAttribute('class', `image-handle resize-handle resize-${type}`);
        circle.style.pointerEvents = 'auto';
        circle.dataset.handleType = type;
        svgEl.appendChild(circle);
    });

    // 回転ハンドル（上辺中央から offset 上に配置）
    const offset = scale * 24;
    const { rotTopX, rotTopY, rotHx, rotHy } = _imageGetRotateHandlePos(x, y, w, h, angle, offset);

    const rotateLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    rotateLine.setAttribute('x1', rotTopX); rotateLine.setAttribute('y1', rotTopY);
    rotateLine.setAttribute('x2', rotHx); rotateLine.setAttribute('y2', rotHy);
    rotateLine.setAttribute('class', 'image-rotate-line');
    rotateLine.setAttribute('stroke-width', strokeW);
    rotateLine.style.pointerEvents = 'none';
    svgEl.appendChild(rotateLine);

    const rotateCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    rotateCircle.setAttribute('cx', rotHx);
    rotateCircle.setAttribute('cy', rotHy);
    rotateCircle.setAttribute('r', r);
    rotateCircle.setAttribute('stroke-width', Math.round(r * 0.25));
    rotateCircle.setAttribute('class', 'image-handle rotate-handle');
    rotateCircle.style.pointerEvents = 'auto';
    rotateCircle.dataset.handleType = 'rotate';
    svgEl.appendChild(rotateCircle);
}

function updateImageHandlePositions(el, svgEl) {
    const x = parseFloat(el.getAttribute('x'));
    const y = parseFloat(el.getAttribute('y'));
    const w = parseFloat(el.getAttribute('width'));
    const h = parseFloat(el.getAttribute('height'));
    const angle = parseFloat(el.dataset.angle || 0);

    const bbox = svgEl.querySelector('.image-bbox');
    if (bbox) {
        bbox.setAttribute('x', x);
        bbox.setAttribute('y', y);
        bbox.setAttribute('width', w);
        bbox.setAttribute('height', h);
        if (angle) bbox.setAttribute('transform', `rotate(${angle},${x + w / 2},${y + h / 2})`);
        else bbox.removeAttribute('transform');
    }

    const positions = _imageGetRotatedHandlePositions(x, y, w, h, angle);

    // 回転ハンドル位置を計算
    const vb = svgEl.viewBox.baseVal;
    const sRect = svgEl.getBoundingClientRect();
    const sc = sRect.width ? vb.width / sRect.width : 1;
    const offset = sc * 24;
    const { rotTopX, rotTopY, rotHx, rotHy } = _imageGetRotateHandlePos(x, y, w, h, angle, offset);
    positions['rotate'] = [rotHx, rotHy];

    svgEl.querySelectorAll('.image-handle').forEach(h => {
        const pos = positions[h.dataset.handleType];
        if (pos) {
            h.setAttribute('cx', pos[0]);
            h.setAttribute('cy', pos[1]);
        }
    });

    // 回転ライン更新
    const rotateLine = svgEl.querySelector('.image-rotate-line');
    if (rotateLine) {
        rotateLine.setAttribute('x1', rotTopX); rotateLine.setAttribute('y1', rotTopY);
        rotateLine.setAttribute('x2', rotHx); rotateLine.setAttribute('y2', rotHy);
    }
}
// ---- ここまで画像ハンドルユーティリティ ----

// document登録リスナーの現在の参照（renderLayoutTab()経由で再初期化されるたびに
// documentへの登録が積み上がってメモリリークするのを防ぐため、再登録前に解除する）
let _imgManipDocMouseMove = null;
let _imgManipDocMouseUp = null;
let _balloonManipDocMouseMove = null;
let _balloonManipDocMouseUp = null;

function initImageManipulation(svgEl, balloonSvgEl) {
    if (_imgManipDocMouseMove) { document.removeEventListener('mousemove', _imgManipDocMouseMove); _imgManipDocMouseMove = null; }
    if (_imgManipDocMouseUp)   { document.removeEventListener('mouseup', _imgManipDocMouseUp); _imgManipDocMouseUp = null; }
    if (_balloonManipDocMouseMove) { document.removeEventListener('mousemove', _balloonManipDocMouseMove); _balloonManipDocMouseMove = null; }
    if (_balloonManipDocMouseUp)   { document.removeEventListener('mouseup', _balloonManipDocMouseUp); _balloonManipDocMouseUp = null; }

    const images = svgEl.querySelectorAll('.inserted-image');

    // 画像ドラッグ/リサイズ/回転の状態
    let imgDragging = false;
    let imgResizing = false;
    let imgRotating = false;
    let imgResizeDir = null;
    let imgHistoryPushed = false; // 実際にドラッグで動かした場合のみhistoryへ積む（クリック選択だけでは積まない）
    let imgMoved = false; // 実際に動かした（移動/リサイズ/回転）場合のみ保存する。クリックだけで全SVG複製+DB保存が走ると操作が重くなる
    let selectedImage = null;
    let startX, startY;
    let initX, initY, initW, initH;
    let initAngle = 0;
    let startAngleRad = 0;

    const getSvgPt = (clientX, clientY) => {
        const pt = svgEl.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        return pt.matrixTransform(svgEl.getScreenCTM().inverse());
    };

    const getBalloonSvgPt = (clientX, clientY) => {
        if (!balloonSvgEl) return getSvgPt(clientX, clientY);
        const pt = balloonSvgEl.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        return pt.matrixTransform(balloonSvgEl.getScreenCTM().inverse());
    };

    const selectImage = (el) => {
        // 動的に現在のinserted-imageを取得（後から追加された画像にも対応）
        svgEl.querySelectorAll('.inserted-image').forEach(i => i.classList.remove('selected'));
        if (balloonSvgEl) balloonSvgEl.querySelectorAll('.balloon-shape').forEach(b => b.classList.remove('selected'));
        // 排他選択: 他の種類（テキスト/グループ等）の選択も含めて完全にクリアしてから選択する
        _clearObjectSelection();
        el.classList.add('selected');
        state.selectedImageId = el.id || 'selected';
        state.selectedImageEl = el;
        // data-angle / data-flipH / data-flipV が未設定なら初期化
        if (!el.dataset.angle) el.dataset.angle = '0';
        if (!el.dataset.flipH) el.dataset.flipH = '0';
        if (!el.dataset.flipV) el.dataset.flipV = '0';
        renderImageHandles(el, svgEl);
        syncPanelSelectionToObject(el);
        renderLayerPanel();
        const reeditBtn = document.getElementById('text3d-reedit-btn');
        if (reeditBtn) reeditBtn.disabled = !el.dataset.text3dParams;
        if (typeof window._ccVideoOnObjectSelected === 'function') window._ccVideoOnObjectSelected(el);
    };

    svgEl.addEventListener('click', (e) => {
        if (e.target === svgEl) {
            svgEl.querySelectorAll('.inserted-image').forEach(img => img.classList.remove('selected'));
            if (balloonSvgEl) balloonSvgEl.querySelectorAll('.balloon-shape').forEach(b => b.classList.remove('selected'));
            clearImageHandles(svgEl);
            state.selectedImageId = null;
            state.selectedImageEl = null;
            state.selectedShapeId = null;
            const reeditBtn = document.getElementById('text3d-reedit-btn');
            if (reeditBtn) reeditBtn.disabled = true;
            if (typeof window._ccVideoOnObjectSelected === 'function') window._ccVideoOnObjectSelected(null);
        }
    });

    // 画像ハンドルのmousedown（イベント委譲）
    svgEl.addEventListener('mousedown', (e) => {
        // 画像ハンドルのリサイズ/回転
        const handle = e.target.closest('.image-handle');
        if (handle && state.selectedImageEl) {
            selectedImage = state.selectedImageEl;
            e.preventDefault();
            e.stopPropagation();
            initX = parseFloat(selectedImage.getAttribute('x'));
            initY = parseFloat(selectedImage.getAttribute('y'));
            initW = parseFloat(selectedImage.getAttribute('width'));
            initH = parseFloat(selectedImage.getAttribute('height'));
            initAngle = parseFloat(selectedImage.dataset.angle || 0);

            if (handle.dataset.handleType === 'rotate') {
                imgRotating = true;
                const cx = initX + initW / 2;
                const cy = initY + initH / 2;
                const pt = getSvgPt(e.clientX, e.clientY);
                startAngleRad = Math.atan2(pt.y - cy, pt.x - cx);
            } else {
                imgResizing = true;
                imgResizeDir = handle.dataset.handleType;
                const pt = getSvgPt(e.clientX, e.clientY);
                startX = pt.x;
                startY = pt.y;
            }
            return;
        }

        // 画像本体のドラッグ移動
        const img = e.target.closest('.inserted-image');
        if (img) {
            if (img.closest('[data-group-id]')) return; // グループ内はグループ操作に委ねる
            if (_isObjectLocked(img)) return; // ロック中は操作不可
            e.stopPropagation();
            e.preventDefault();
            selectImage(img);
            selectedImage = img;
            imgDragging = true;
            imgHistoryPushed = false; // 実際に動かした最初のmousemoveで積む（クリックのみなら積まない）
            const pt = getSvgPt(e.clientX, e.clientY);
            startX = pt.x;
            startY = pt.y;
            initX = parseFloat(img.getAttribute('x'));
            initY = parseFloat(img.getAttribute('y'));
            initW = parseFloat(img.getAttribute('width'));
            initH = parseFloat(img.getAttribute('height'));
            state.selectedImageId = img.id || 'selected';

            const clipUrl = img.getAttribute('clip-path');
            if (clipUrl) {
                const match = clipUrl.match(/#clip-(.+)\)/);
                if (match && match[1] && state.selectedPanelId !== match[1]) {
                    state.selectedPanelId = match[1];
                    updatePanelSelectDropdown();
                    highlightOverlay(svgEl, match[1]);
                }
            }
        }
    });

    _imgManipDocMouseMove = (e) => {
        if (!selectedImage) selectedImage = state.selectedImageEl || null;
        if (!selectedImage) return;
        if (imgDragging || imgResizing || imgRotating) imgMoved = true;

        if (imgDragging) {
            if (!imgHistoryPushed) { pushHistory(); imgHistoryPushed = true; }
            e.preventDefault();
            const pt = getSvgPt(e.clientX, e.clientY);
            const dx = pt.x - startX;
            const dy = pt.y - startY;
            selectedImage.setAttribute('x', initX + dx);
            selectedImage.setAttribute('y', initY + dy);
            applyImageTransform(selectedImage);
            updateImageHandlePositions(selectedImage, svgEl);
            return;
        }

        if (imgResizing) {
            e.preventDefault();
            const pt = getSvgPt(e.clientX, e.clientY);
            const dx = pt.x - startX;
            const dy = pt.y - startY;
            const MIN = 10;

            // 回転を考慮: マウスの移動量(dx,dy)を画像のローカル座標系(無回転)へ逆回転する
            const rad  = initAngle * Math.PI / 180;
            const cosR = Math.cos(rad), sinR = Math.sin(rad);
            const ldx  = dx * cosR + dy * sinR;
            const ldy  = -dx * sinR + dy * cosR;

            let nx = initX, ny = initY, nw = initW, nh = initH;
            const fixedRight = initX + initW;
            const fixedBottom = initY + initH;

            if (e.altKey) {
                // Alt押下中: 縦横比の固定を解除して自由変形する。
                // preserveAspectRatio未指定のSVGデフォルト（meet）だと枠を歪めても画像の
                // 中身は縦横比を保ったままになるため、'none'を設定して枠に合わせて伸縮させる。
                selectedImage.setAttribute('preserveAspectRatio', 'none');
                if (imgResizeDir === 'se') {
                    nw = Math.max(MIN, initW + ldx); nh = Math.max(MIN, initH + ldy);
                } else if (imgResizeDir === 'sw') {
                    nw = Math.max(MIN, initW - ldx); nx = fixedRight - nw; nh = Math.max(MIN, initH + ldy);
                } else if (imgResizeDir === 'ne') {
                    nw = Math.max(MIN, initW + ldx); nh = Math.max(MIN, initH - ldy); ny = fixedBottom - nh;
                } else if (imgResizeDir === 'nw') {
                    nw = Math.max(MIN, initW - ldx); nx = fixedRight - nw;
                    nh = Math.max(MIN, initH - ldy); ny = fixedBottom - nh;
                } else if (imgResizeDir === 'e') {
                    nw = Math.max(MIN, initW + ldx);
                } else if (imgResizeDir === 'w') {
                    nw = Math.max(MIN, initW - ldx); nx = fixedRight - nw;
                } else if (imgResizeDir === 's') {
                    nh = Math.max(MIN, initH + ldy);
                } else if (imgResizeDir === 'n') {
                    nh = Math.max(MIN, initH - ldy); ny = fixedBottom - nh;
                }
            } else {
                // 通常ドラッグ: 枠の縦横比を固定してリサイズする。
                // 角ハンドルは伸び率の大きい方の軸に追従、辺ハンドルはその軸の伸び率で
                // 両軸を等倍スケールし、反対側の辺/角を固定点にする（辺ハンドルの
                // 直交方向は中央固定）。
                const dirW = imgResizeDir.includes('w') ? -1 : (imgResizeDir.includes('e') ? 1 : 0);
                const dirH = imgResizeDir.includes('n') ? -1 : (imgResizeDir.includes('s') ? 1 : 0);
                const sW = dirW ? (initW + dirW * ldx) / initW : -Infinity;
                const sH = dirH ? (initH + dirH * ldy) / initH : -Infinity;
                let s = Math.max(sW, sH);
                s = Math.max(s, MIN / initW, MIN / initH);
                nw = initW * s;
                nh = initH * s;
                nx = dirW < 0 ? fixedRight - nw : (dirW === 0 ? initX + (initW - nw) / 2 : initX);
                ny = dirH < 0 ? fixedBottom - nh : (dirH === 0 ? initY + (initH - nh) / 2 : initY);
            }

            if (initAngle) {
                // ローカル座標系での中心移動量を回転してグローバル座標系に変換し、
                // 回転中心(=画像の中心)が正しい位置に来るようx,yを補正する
                const oldCx = initX + initW / 2, oldCy = initY + initH / 2;
                const newCxLocal = nx + nw / 2, newCyLocal = ny + nh / 2;
                const dcxLocal = newCxLocal - oldCx, dcyLocal = newCyLocal - oldCy;
                const dcxGlobal = dcxLocal * cosR - dcyLocal * sinR;
                const dcyGlobal = dcxLocal * sinR + dcyLocal * cosR;
                nx = oldCx + dcxGlobal - nw / 2;
                ny = oldCy + dcyGlobal - nh / 2;
            }

            selectedImage.setAttribute('x', nx);
            selectedImage.setAttribute('y', ny);
            selectedImage.setAttribute('width', nw);
            selectedImage.setAttribute('height', nh);
            applyImageTransform(selectedImage);
            updateImageHandlePositions(selectedImage, svgEl);
        }

        if (imgRotating) {
            e.preventDefault();
            const cx = initX + initW / 2;
            const cy = initY + initH / 2;
            const pt = getSvgPt(e.clientX, e.clientY);
            const currentRad = Math.atan2(pt.y - cy, pt.x - cx);
            const deltaDeg = (currentRad - startAngleRad) * 180 / Math.PI;
            const newAngle = initAngle + deltaDeg;
            selectedImage.dataset.angle = newAngle;
            applyImageTransform(selectedImage);
            updateImageHandlePositions(selectedImage, svgEl);
        }
    };
    document.addEventListener('mousemove', _imgManipDocMouseMove);

    const onImgMouseUp = async () => {
        if (imgDragging || imgResizing || imgRotating) {
            imgDragging = false;
            imgResizing = false;
            imgRotating = false;
            imgResizeDir = null;
            const moved = imgMoved;
            imgMoved = false;
            if (moved && selectedImage) {
                const panelId = selectedImage.getAttribute('data-panel-id') ||
                    selectedImage.closest('g[data-clip-panel]')?.getAttribute('data-clip-panel') || state.selectedPanelId || 'panel-0';
                await savePanelSvg(panelId, svgEl);
            }
        }
    };

    svgEl.addEventListener('mouseup', onImgMouseUp);
    _imgManipDocMouseUp = onImgMouseUp;
    document.addEventListener('mouseup', _imgManipDocMouseUp);

    images.forEach(img => { img.style.cursor = 'move'; });

    // フキダシ操作はイベント委譲でballoonSvgEl上に登録（後から追加されたシェイプにも対応）
    if (balloonSvgEl) {
        let balloonDragging = false;
        let balloonTarget = null;
        let balloonHistoryPushed = false; // 実際にドラッグで動かした場合のみhistoryへ積む（クリック選択だけでは積まない）
        let balloonStartX, balloonStartY, balloonInitialCx, balloonInitialCy;
        let balloonLinkedExts = []; // ドラッグ中のベースにリンクされた延長フキダシ（{el, cx0, cy0}）

        balloonSvgEl.addEventListener('mousedown', (e) => {
            // ハンドル操作はinitBalloonToolsに委ねる（balloon-handleはスキップ）
            if (e.target.closest('.balloon-handle')) return;

            const shape = e.target.closest('.balloon-shape');
            if (!shape) return;
            if (shape.closest('[data-group-id]')) return; // グループ内はグループ操作に委ねる

            e.stopPropagation();
            e.preventDefault();

            svgEl.querySelectorAll('.inserted-image').forEach(i => i.classList.remove('selected'));
            balloonSvgEl.querySelectorAll('.balloon-shape').forEach(b => b.classList.remove('selected'));
            // 排他選択: 他の種類（画像/テキスト/グループ等）の選択も含めて完全にクリアしてから選択する
            _clearObjectSelection();
            shape.classList.add('selected');
            selectedImage = null;

            balloonDragging = true;
            balloonTarget = shape;
            balloonHistoryPushed = false; // 実際に動かした最初のmousemoveで積む（クリックのみなら積まない）

            const pt = getBalloonSvgPt(e.clientX, e.clientY);
            balloonStartX = pt.x;
            balloonStartY = pt.y;
            balloonInitialCx = parseFloat(shape.dataset.cx);
            balloonInitialCy = parseFloat(shape.dataset.cy);
            state.selectedShapeId = shape.id;

            // このシェイプがベースの場合、リンクされた延長フキダシ（孫・ひ孫まで含めたチェーン
            // 全体）も同じ量だけ平行移動させる（延長側をドラッグした場合はここが空配列になり、
            // ベースは動かずネックだけが伸縮する）。直接の子だけを見ると、親→子→孫のように
            // 多段連結された場合に孫が置き去りになる（09b-balloon-shapes.jsの
            // _h2ChainAllDescendantsと同じ理由）
            balloonLinkedExts = _h2ChainAllDescendants(shape)
                .map(ext => ({ el: ext, cx0: parseFloat(ext.dataset.cx), cy0: parseFloat(ext.dataset.cy) }));

            // 編集モードをONにしてハンドルを表示
            state.balloon.isEditMode = true;
            updateBalloonUI();
            renderHandles(shape);
            syncPanelSelectionToObject(shape);
            renderLayerPanel();
        });

        _balloonManipDocMouseMove = (e) => {
            if (!balloonDragging || !balloonTarget) return;
            if (!balloonHistoryPushed) { pushHistory(); balloonHistoryPushed = true; }

            const pt = getBalloonSvgPt(e.clientX, e.clientY);
            const dx = pt.x - balloonStartX;
            const dy = pt.y - balloonStartY;

            const newCx = balloonInitialCx + dx;
            const newCy = balloonInitialCy + dy;

            balloonTarget.dataset.cx = newCx;
            balloonTarget.dataset.cy = newCy;

            // h2タイプはtailAngleDeg+tailLengthで尻尾制御、cx/cyのみ更新
            _updateH2ShapePath(balloonTarget);
            if (state.balloon.isEditMode && state.selectedShapeId === balloonTarget.id) {
                _updateH2HandlePositions(balloonTarget);
            }

            // ベースを移動した場合、リンクされた延長フキダシも同じ量だけ平行移動させる
            // （ネックは_updateH2ShapePath内のフックで自動的に再計算される）
            balloonLinkedExts.forEach(({ el, cx0, cy0 }) => {
                el.dataset.cx = cx0 + dx;
                el.dataset.cy = cy0 + dy;
                _updateH2ShapePath(el);
            });
        };
        document.addEventListener('mousemove', _balloonManipDocMouseMove);

        const balloonMouseUp = async () => {
            if (balloonDragging && balloonTarget) {
                balloonDragging = false;
                // クリック選択だけ（実際に動かしていない）なら全SVG複製+DB保存は不要。
                // 保存後のレイヤーパネル再描画がクリック中のレイヤー行を差し替えて選択が効かなくなるのも防ぐ
                if (balloonHistoryPushed) {
                    const panelId = balloonTarget.closest('g[data-clip-panel]')?.getAttribute('data-clip-panel') || state.selectedPanelId || 'panel-0';
                    await savePanelSvg(panelId, balloonSvgEl);
                }
                balloonTarget = null;
                balloonLinkedExts = [];
            }
        };

        balloonSvgEl.addEventListener('mouseup', balloonMouseUp);
        _balloonManipDocMouseUp = balloonMouseUp;
        document.addEventListener('mouseup', _balloonManipDocMouseUp);
    }
}

// ==============================
// 画像挿入 (ローカル + D&D)
// ==============================

async function handleInsertImageFromLocal() {
    const input = document.getElementById('image-upload');
    input.click();

    input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        try {
            const base64 = await readFileAsDataURL(file);
            const img = new Image();
            img.onload = async () => {
                await insertImage(base64, img.width, img.height);
            };
            img.src = base64;
        } catch (err) {
            console.error('Image load error:', err);
            alert(t('layout.msgImageLoadFailed'));
        }
        input.value = '';
    };
}

function initDragAndDrop() {
    ['layout-preview'].forEach(id => {
        const previewContainer = document.getElementById(id);
        if (!previewContainer) return;

        previewContainer.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            previewContainer.classList.add('drag-over');
        });

        previewContainer.addEventListener('dragleave', (e) => {
            e.preventDefault();
            previewContainer.classList.remove('drag-over');
        });

        previewContainer.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            previewContainer.classList.remove('drag-over');

            if (!state.activePage) {
                alert(t('layout.msgCreatePageFirst'));
                return;
            }

            // ドロップした座標の直下にあるコマを判定し、そのコマへ挿入する。
            // state.selectedPanelId だけを見ていると、ファイルをドラッグしただけでは
            // 選択状態が変わらないため、以前に選択していた別コマ（例えば直前に画像を削除した
            // コマ）へ誤って挿入されてしまう（見た目上ドロップしたコマとは別の場所に画像が入る）
            const dropTarget = document.elementFromPoint(e.clientX, e.clientY);
            const dropPanelId = dropTarget?.closest('[data-panel-id]')?.getAttribute('data-panel-id')
                || dropTarget?.closest('g[data-clip-panel]')?.getAttribute('data-clip-panel');   // コマ内のフキダシ・文字の上
            if (dropPanelId && dropPanelId !== state.selectedPanelId &&
                state.activePage.panels?.some(p => p.id === dropPanelId)) {
                selectPanel(dropPanelId);
            } else if (dropTarget?.closest('g[data-overlay-layer]')) {
                // オーバーレイ上の既存コンテンツ（画像等）に直接ドロップした場合は、
                // コマの当たり判定が無いオーバーレイでも明示的にオーバーレイへ切り替える
                // （オーバーレイにはコマの panel-overlay のような全面クリック検出用ポリゴンが無いため、
                //  空白部分へのドロップはコマ判定に頼らず、事前に選択されているレイヤーに従う＝下のelse節）
                state.selectedPanelId = null;
                state.selectedOverlay = true;
            }

            // コマ・オーバーレイのどちらも選択されていなければ挿入できない
            // （オーバーレイの空白部分にドロップした場合、上記のコマ当たり判定には掛からないため、
            //  レイアウトタブのレイヤーパネルで事前に「オーバーレイ」を選択しておく必要がある）
            if (!state.selectedPanelId && !state.selectedOverlay) {
                alert(t('layout.msgSelectPanelFirst'));
                return;
            }

            const files = e.dataTransfer.files;
            if (files.length === 0) return;

            const file = files[0];
            const isMp4 = file.type === 'video/mp4' || file.name.toLowerCase().endsWith('.mp4');
            if (isMp4) {
                if (typeof window.handleInsertVideoFromLocal === 'function') {
                    await window.handleInsertVideoFromLocal(file);
                }
                return;
            }
            if (!file.type.startsWith('image/')) {
                alert(t('layout.msgDropImageFile'));
                return;
            }

            try {
                const base64 = await readFileAsDataURL(file);
                const img = new Image();
                img.onload = async () => {
                    await insertImage(base64, img.width, img.height);
                };
                img.src = base64;
            } catch (err) {
                console.error('Drop image error:', err);
                alert(t('layout.msgImageLoadFailed'));
            }
        });
    });
}

export {
    _clearObjectSelection, _isSvgImageEl, _syncDraftInteractivity, applySvgImageColors,
    clearImageHandles, getBoundingBoxFromPoints, getOrCreateDraftGroup, getStrokeWidthFromElement,
    getSvgImageColors, handleInsertImageFromLocal, highlightOverlay, initDragAndDrop,
    initImageManipulation, initPanelsOnSvg, insertImage, insertImageFromUrl, insertImageToDraft,
    insertImageToOverlay, renderImageHandles, saveDraftSvg, selectDraft, selectPanel,
    updateImageHandlePositions, updatePanelSelectDropdown,
};

// まだESM化されていない main/以下の classic <script> から呼べるようにするブリッジ
// （ESモジュール化移行中の一時措置。全分割ファイルのESM化が完了したら、
//  各呼び出し元をimport文に置き換えてこのブロックごと削除する）。
window._isSvgImageEl = _isSvgImageEl;
window.applySvgImageColors = applySvgImageColors;
window.getStrokeWidthFromElement = getStrokeWidthFromElement;
window.getSvgImageColors = getSvgImageColors;
window.handleInsertImageFromLocal = handleInsertImageFromLocal;
window.initDragAndDrop = initDragAndDrop;
window.initImageManipulation = initImageManipulation;
window.insertImageFromUrl = insertImageFromUrl;
window.insertImageToOverlay = insertImageToOverlay;
window.updateImageHandlePositions = updateImageHandlePositions;

