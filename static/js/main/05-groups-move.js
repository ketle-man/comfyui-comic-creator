// ============================================================
// main.js 分割ファイル (6/24): グループ機能+移動
// 元 main.js の行 2625-3347 に相当
// type="module" として読み込まれる（ESモジュール化 G2）。
// 主なトップレベル定義: _insetPolygonPoints,_parsePointsStr,_pointsToStr,_polygonCenter,_round2,deleteSelectedObject,duplicateSelectedObject,groupSelectedLayers,initLayoutDeleteShortcut,moveSelectedObject,saveGroupAsAsset,saveSelectedLayersAsAsset,ungroupLayer
// （ヘッダコメントは元main.js分割時のもので非網羅。deleteSelectedObject/initLayoutDeleteShortcutは
//  機械抽出で追加確認したシンボルで、01-state.js/07-pages.jsから外部参照される。
//  saveSelectedLayersAsAssetは後日追加、03-layers-panel.jsから参照される）
// 未ESM化の外部依存（非moduleのグローバル関数はwindowプロパティとして自動的に見えるため、
// 呼び出し箇所は書き換えていない）:
//   state（01-state.js）, getPanelLayerSvg/renderLayerPanel（04b-layer-panel-render.js）,
//   pushHistory/savePanelSvg/_collectReferencedFilters/renderLayoutTab（07-pages.js）,
//   clearHandles/renderHandles（09c-balloon-handles.js）, clearImageHandles/updatePanelSelectDropdown/
//   highlightOverlay/_syncDraftInteractivity/saveDraftSvg/getOrCreateDraftGroup/renderImageHandles（08-panels-images.js）,
//   clearTextHandles/renderTextHandles（09d-balloon-tools.js）, _isObjectLocked（03-layers-panel.js）,
//   _h2CleanupBalloonChainBeforeDelete/_h2RefreshChainAfterDelete/saveOverlaySvg/getOrCreateOverlayGroup（09b-balloon-shapes.js）,
//   _drawShapeSyncProps/clearDrawShapeHandles（17c-layer-draw-handles.js）,
//   _subPanelCurrentSelected/duplicateSubPanel/moveSubPanel（24-sub-panels.js）,
//   updateBalloonPanelSelect（09e-text-tool.js）, loadAssets（02-assets.js、既ESM化・windowブリッジ経由）
// ============================================================

import { t } from '../i18n.js';
import { dbPut, _enqueueActivePageSave } from './00-db.js';
import {
    _applyOffset, _cloneWithNewIds, _selectClone, _applyCenterTranslate,
    renderGroupHandles, clearGroupHandles,
} from './06a-polygon-geometry.js';
import { state } from './01-state.js';
import { getPanelLayerSvg, renderLayerPanel } from './04b-layer-panel-render.js';
import { _collectReferencedFilters, pushHistory, renderLayoutTab, savePanelSvg } from './07-pages.js';
import { clearHandles } from './09c-balloon-handles.js';
import { _syncDraftInteractivity, clearImageHandles, getOrCreateDraftGroup, highlightOverlay, saveDraftSvg, updatePanelSelectDropdown } from './08-panels-images.js';
import { clearTextHandles } from './09d-balloon-tools.js';
import { _drawShapeSyncProps, clearDrawShapeHandles } from './17c-layer-draw-handles.js';
import { loadAssets } from './02-assets.js';
import { _subPanelCurrentSelected, duplicateSubPanel, moveSubPanel } from './24-sub-panels.js';
import { _h2CleanupBalloonChainBeforeDelete, _h2RefreshChainAfterDelete, getOrCreateOverlayGroup, saveOverlaySvg } from './09b-balloon-shapes.js';
import { updateBalloonPanelSelect } from './09e-text-tool.js';
import { _isObjectLocked } from './03-layers-panel.js';

// ==============================
// グループ機能
// ==============================

async function groupSelectedLayers() {
    if (state.checkedLayerEls.size < 2) {
        alert(t('layer.confirmGroupMin2'));
        return;
    }
    const els = Array.from(state.checkedLayerEls);
    // 全要素が同一の直接親かチェック
    const parentEl = els[0].parentNode;
    if (!els.every(el => el.parentNode === parentEl)) {
        alert(t('layer.groupSamePanelOnly'));
        return;
    }
    const panelSvg = getPanelLayerSvg();
    if (!panelSvg) return;

    pushHistory();

    // g[data-group-id] を作成し、DOM順を維持して要素を移動
    const groupEl = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    const groupId = 'group-' + Date.now();
    groupEl.setAttribute('data-group-id', groupId);
    groupEl.id = groupId;
    groupEl.setAttribute('data-tx', '0');
    groupEl.setAttribute('data-ty', '0');
    groupEl.setAttribute('data-angle', '0');

    // 最初の要素の前にグループgを挿入（DOM順を保つ）
    const sortedEls = Array.from(parentEl.children).filter(c => els.includes(c));
    parentEl.insertBefore(groupEl, sortedEls[0]);
    sortedEls.forEach(el => groupEl.appendChild(el));

    const panelId = parentEl.getAttribute('data-clip-panel') ||
                    (parentEl.hasAttribute('data-overlay-layer') ? '__overlay__' : state.selectedPanelId || 'panel-0');

    // 保存前に全ハンドルをクリア（savePanelSvg内のrenderLayerPanelで古いハンドルが残らないよう）
    clearHandles();
    clearImageHandles();
    clearTextHandles(panelSvg);
    clearGroupHandles();
    clearDrawShapeHandles(panelSvg);

    await savePanelSvg(panelId, panelSvg);
    state.checkedLayerEls.clear();
    state.selectedGroupId = groupId;
    renderGroupHandles(groupEl, panelSvg);
    renderLayerPanel();
}

// アセット登録ダイアログ（登録先グループ選択・ファイル名入力・保存）の共通処理。
// buildPayload は OKボタン押下時に呼ばれ、保存内容を { svg: '<svg data-group-asset="true">...' }
// または { image: 'data:image/png;base64,...' }（画像1件を直接保存したい場合）のどちらかの
// 形で返す関数。onSaved は保存成功後（アセットパネル再取得の直後）に呼ばれる任意のコールバック。
// グループ登録(saveGroupAsAsset)・チェック選択レイヤー登録(saveSelectedLayersAsAsset)の両方で共有する。
async function _openSaveAssetDialog(defaultName, buildPayload, onSaved) {
    // ─ 登録先・ファイル名の入力 ─
    // 既存アセットフォルダ一覧を取得してドロップダウンに使う
    let existingGroups = [];
    try {
        const res = await fetch('/ccc_assets/assets.json');
        if (res.ok) {
            const data = await res.json();
            existingGroups = (data.folders || []).map(f => f.name);
        }
    } catch (_) {}

    // ダイアログ用HTML
    const dlgId = 'save-asset-dialog';
    let dlg = document.getElementById(dlgId);
    if (dlg) dlg.remove();

    dlg = document.createElement('div');
    dlg.id = dlgId;
    dlg.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;z-index:9999;';

    // フォルダ名・既定名は外部由来（アセットの data-group-name、SVG の文字など）なので必ずエスケープする
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const optionsHtml = existingGroups.map(g =>
        `<option value="${esc(g)}">${esc(g)}</option>`
    ).join('');

    dlg.innerHTML = `
        <div style="background:var(--bg-primary);border:1px solid var(--border-color);border-radius:8px;padding:20px;min-width:320px;display:flex;flex-direction:column;gap:12px;">
            <div style="font-weight:bold;font-size:14px;">${t('layer.saveAssetModalTitle')}</div>
            <div style="display:flex;flex-direction:column;gap:6px;">
                <label style="font-size:12px;">${t('layer.saveAssetGroupLabel')}</label>
                <select id="sga-group-select" style="padding:4px;font-size:13px;">
                    ${optionsHtml}
                    <option value="__new__">${t('layer.saveAssetNewGroupOption')}</option>
                </select>
                <input id="sga-new-group" placeholder="${t('layer.saveAssetNewGroupPlaceholder')}" style="display:none;padding:4px;font-size:13px;" />
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;">
                <label style="font-size:12px;">${t('layer.saveAssetFilenameLabel')}</label>
                <input id="sga-filename" placeholder="${esc(defaultName || 'asset')}" style="padding:4px;font-size:13px;" />
            </div>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
                <button id="sga-cancel" class="btn small">${t('common.cancel')}</button>
                <button id="sga-ok" class="btn small secondary">${t('layer.saveAssetOkBtn')}</button>
            </div>
            <div id="sga-status" style="font-size:11px;min-height:14px;"></div>
        </div>
    `;
    document.body.appendChild(dlg);

    const sel = dlg.querySelector('#sga-group-select');
    const newInput = dlg.querySelector('#sga-new-group');
    sel.addEventListener('change', () => {
        newInput.style.display = sel.value === '__new__' ? '' : 'none';
    });

    dlg.querySelector('#sga-cancel').addEventListener('click', () => dlg.remove());

    dlg.querySelector('#sga-ok').addEventListener('click', async () => {
        const statusEl = dlg.querySelector('#sga-status');
        let targetGroup = sel.value === '__new__' ? newInput.value.trim() : sel.value;
        if (!targetGroup) { statusEl.textContent = t('layer.saveAssetGroupNameRequired'); return; }

        const rawFilename = dlg.querySelector('#sga-filename').value.trim() || (defaultName || 'asset');
        const payload = buildPayload();

        statusEl.textContent = t('nb.saving');
        try {
            const res = await fetch('/api/ccc/save-group-asset', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ group: targetGroup, filename: rawFilename, ...payload }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
            statusEl.textContent = t('layer.saveAssetDone', data.path);
            // アセットパネルを更新（サーバー側で再生成済みのassets.jsonを確実に反映するためtrueで再取得）
            await loadAssets(true);
            if (onSaved) onSaved();
            setTimeout(() => dlg.remove(), 1200);
        } catch (err) {
            statusEl.textContent = t('common.errorPrefix', err.message);
        }
    });
}

async function saveGroupAsAsset(groupEl, groupName) {
    await _openSaveAssetDialog(groupName, () => {
        // グループ要素のSVGを取り出す（ハンドル等UI要素を除外してクローン）
        const clone = groupEl.cloneNode(true);
        clone.querySelectorAll('.group-handle, .group-bbox, .group-rotate-line, .resize-handle, .rotate-handle').forEach(el => el.remove());
        // IDと座標情報を削除してアセット挿入時に再計算できるようにする
        clone.removeAttribute('id');
        clone.removeAttribute('transform');
        clone.removeAttribute('data-tx');
        clone.removeAttribute('data-ty');
        clone.removeAttribute('data-angle');

        // getBBox でサイズを取得し、スタンドアロンSVGとして包む
        let bboxAttr = '';
        try {
            const bb = groupEl.getBBox();
            bboxAttr = `viewBox="${bb.x} ${bb.y} ${bb.width} ${bb.height}" width="${bb.width}" height="${bb.height}"`;
        } catch (_) {}

        // data-group-asset="true" でグループアセットとして識別
        return { svg: `<svg xmlns="http://www.w3.org/2000/svg" data-group-asset="true" ${bboxAttr}>${clone.outerHTML}</svg>` };
    });
}

// レイヤーパネルでチェックボックス選択した個別アイテム（グループ化されていない
// 画像・フキダシ・テキスト・描画レイヤー）を、1件だけアセットとして登録する。
// グループ化(groupSelectedLayers)はDOM構造を恒久的に変更するのに対し、こちらは選択中の
// 要素をその場ではクローンして保存するだけで、レイヤーパネル上の元の要素はそのまま残す。
async function saveSelectedLayersAsAsset() {
    const checked = Array.from(state.checkedLayerEls);
    if (checked.length < 1) {
        alert(t('layer.confirmSelectAssetItems'));
        return;
    }
    // 複数アイテムを1つのアセットにまとめる操作ではないため、2件以上のチェックは受け付けない
    if (checked.length > 1) {
        alert(t('layer.saveAssetOnlyOneItem'));
        return;
    }
    // 全要素が同一の直接親かチェック（グループ化と同じ制約。座標系が異なる要素は束ねられない）
    const parentEl = checked[0].parentNode;
    if (!parentEl || !checked.every(el => el.parentNode === parentEl)) {
        alert(t('layer.groupSamePanelOnly'));
        return;
    }
    if (checked.some(el => _isObjectLocked(el))) {
        alert(t('layer.saveAssetLockedItems'));
        return;
    }

    const panelSvg = getPanelLayerSvg();
    if (!panelSvg) return;

    // DOM順（＝現在の重ね順）で並べ替え
    const sorted = Array.from(parentEl.children).filter(c => checked.includes(c));

    await _openSaveAssetDialog('asset', () => {
        // 選択が画像1件のみの場合は、SVGグループでラップせず画像そのものを直接保存する。
        // グループ経由だと、コマへ挿入する際に画像1枚だけなのに insertGroupAsset が
        // 余分な <g data-group-id> を作ってしまうため（フキダシ・テキスト・描画レイヤーは
        // ネイティブな編集可能要素として復元する必要があるため、従来通りグループ化する）。
        const only = sorted[0];
        if (sorted.length === 1 && only.tagName?.toLowerCase() === 'image' && only.classList.contains('inserted-image')) {
            const href = only.getAttribute('href') || only.getAttribute('xlink:href') || '';
            if (href) return { image: href };
        }

        // 選択要素を、位置(transform/x/y等)はそのまま保った状態で g[data-group-id] にまとめてクローンする。
        // グループ自身には座標を持たせない（子要素はパネル内の元の絶対座標のまま、viewBoxで
        // その範囲だけを切り出す）ことで、グループ化して登録した場合(saveGroupAsAsset)と
        // 同じ座標系のアセット（挿入時は insertGroupAsset が g[data-group-id] を前提に読む）として保存できる。
        const ns = 'http://www.w3.org/2000/svg';
        const tempG = document.createElementNS(ns, 'g');
        tempG.setAttribute('data-group-id', 'group-' + Date.now());
        sorted.forEach(el => {
            const clone = el.cloneNode(true);
            clone.classList.remove('selected');
            clone.querySelectorAll(
                '.image-handle, .image-bbox, .image-rotate-line, .group-handle, .group-bbox, .group-rotate-line, .resize-handle, .rotate-handle'
            ).forEach(h => h.remove());
            tempG.appendChild(clone);
        });

        // getBBox はライブDOMに属していないと正しく計算できないため、計測後は同期的に
        // （間に await を挟まず）取り外す。挟むと、他の保存処理と競合した際にこの一時グループが
        // 実パネルの panelSvgContent へ紛れ込んでしまう可能性がある
        panelSvg.appendChild(tempG);
        let bboxAttr = '';
        try {
            const bb = tempG.getBBox();
            bboxAttr = `viewBox="${bb.x} ${bb.y} ${bb.width} ${bb.height}" width="${bb.width}" height="${bb.height}"`;
        } catch (_) {}
        tempG.remove();

        return { svg: `<svg xmlns="${ns}" data-group-asset="true" ${bboxAttr}>${tempG.outerHTML}</svg>` };
    }, () => {
        // 登録完了後、チェック状態を解除してレイヤーパネルの表示にも反映する
        checked.forEach(el => state.checkedLayerEls.delete(el));
        renderLayerPanel();
    });
}

// レイヤーパネルが1行として扱えるオブジェクトか（04b-layer-panel-render.js の一覧条件と同じ）
function _isLayerObject(el) {
    return el.classList.contains('balloon-shape') || el.classList.contains('inserted-image') ||
        el.classList.contains('draw-shape') || el.localName === 'text' || el.hasAttribute('data-group-id');
}

// Nano Banana 3 の SVG など、中身がレイアウトのオブジェクトではない「ベクター図形のグループ」を
// パーツごとの小グループに分ける。普通の解除だと中身がレイヤーパネルに出ず操作できなくなるため。
// 拡大・回転を含むグループの transform を各パーツにそのまま持たせるので、見た目は変わらない。
async function _splitVectorGroup(groupEl, panelSvg) {
    let tf = groupEl.getAttribute('transform') || '';
    let box = groupEl;
    // transform だけの包み <g> は中へたどる（たどった分の transform は合成する）
    while (box.children.length === 1 && box.firstElementChild.localName === 'g' &&
           [...box.firstElementChild.attributes].every(a => /^(transform|id|class|data-ccc-part)$/.test(a.name))) {
        box = box.firstElementChild;
        tf = `${tf} ${box.getAttribute('transform') || ''}`;
    }
    const parts = [...box.children];
    if (parts.length < 2) {
        alert(t('layer.ungroupVectorSingle'));
        return;
    }
    pushHistory();
    const parentEl = groupEl.parentNode;
    const baseName = groupEl.getAttribute('data-group-name') || 'SVG';
    const base = Date.now();
    parts.forEach((part, i) => {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const id = `group-${base}-${i}`;
        g.id = id;
        g.setAttribute('data-group-id', id);
        // 名前は SVG（外部由来）から取るので、制御文字・HTML の特殊文字を除いて短くする（表示側でもエスケープされる）
        const clean = s => (s || '').replace(/[\u0000-\u001f\u007f<>"'&`]/g, '').trim().slice(0, 40);
        const text = part.localName === 'text' ? clean(part.textContent).slice(0, 20) : '';
        g.setAttribute('data-group-name', clean(part.getAttribute('data-ccc-part')) || text || `${clean(baseName) || 'SVG'} ${i + 1}`);
        g.setAttribute('data-tx', '0');
        g.setAttribute('data-ty', '0');
        g.setAttribute('data-angle', '0');
        const inner = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        if (tf.trim()) inner.setAttribute('transform', tf.trim());
        inner.appendChild(part);
        g.appendChild(inner);
        parentEl.insertBefore(g, groupEl);
    });
    groupEl.remove();
    if (state.selectedGroupId === groupEl.id) {
        state.selectedGroupId = null;
        clearGroupHandles();
    }
    const panelId = parentEl.getAttribute('data-clip-panel') ||
                    (parentEl.hasAttribute('data-overlay-layer') ? '__overlay__' : state.selectedPanelId || 'panel-0');
    await savePanelSvg(panelId, panelSvg);
    renderLayerPanel();
}

async function ungroupLayer(groupEl) {
    const panelSvg = getPanelLayerSvg();
    if (!panelSvg) return;

    if (groupEl.children.length && ![...groupEl.children].some(_isLayerObject)) {
        await _splitVectorGroup(groupEl, panelSvg);
        return;
    }

    pushHistory();

    const parentEl = groupEl.parentNode;

    // グループの translate 量を取得（子要素の座標に転写するため）
    const tx = parseFloat(groupEl.getAttribute('data-tx') || '0');
    const ty = parseFloat(groupEl.getAttribute('data-ty') || '0');

    // 子要素をグループの直前に移動し、translate を転写
    Array.from(groupEl.children).forEach(child => {
        if (tx !== 0 || ty !== 0) {
            const tag = child.tagName.toLowerCase();
            if (tag === 'image' || tag === 'text' || tag === 'rect') {
                child.setAttribute('x', parseFloat(child.getAttribute('x') || 0) + tx);
                child.setAttribute('y', parseFloat(child.getAttribute('y') || 0) + ty);
                if (tag === 'text') {
                    child.querySelectorAll('tspan').forEach(ts => {
                        if (ts.hasAttribute('x')) ts.setAttribute('x', parseFloat(ts.getAttribute('x')) + tx);
                        if (ts.hasAttribute('y')) ts.setAttribute('y', parseFloat(ts.getAttribute('y')) + ty);
                    });
                }
            } else if (child.hasAttribute('data-group-id')) {
                // ネストグループ: data-tx/ty に加算して transform を再構築
                const childTx = parseFloat(child.getAttribute('data-tx') || '0') + tx;
                const childTy = parseFloat(child.getAttribute('data-ty') || '0') + ty;
                const childAngle = parseFloat(child.getAttribute('data-angle') || '0');
                child.setAttribute('data-tx', childTx);
                child.setAttribute('data-ty', childTy);
                child.dataset.rotateCx = '0';
                child.dataset.rotateCy = '0';
                child.dataset.bboxX = '0';
                child.dataset.bboxY = '0';
                child.dataset.bboxW = '0';
                child.dataset.bboxH = '0';
                child.setAttribute('transform', `translate(${childTx},${childTy}) rotate(${childAngle},0,0)`);
            } else {
                // フキダシ(path)等: 既存 transform の前に translate を付与
                const existing = child.getAttribute('transform') || '';
                if (existing) {
                    child.setAttribute('transform', `translate(${tx},${ty}) ${existing}`);
                } else {
                    child.setAttribute('transform', `translate(${tx},${ty})`);
                }
            }

            // フキダシ(balloon-shape)等の座標管理属性を更新
            ['data-cx', 'data-cy', 'data-rotate-cx', 'data-rotate-cy'].forEach(attr => {
                if (child.hasAttribute(attr)) {
                    const baseVal = parseFloat(child.getAttribute(attr) || '0');
                    const offset = attr.endsWith('x') ? tx : ty;
                    child.setAttribute(attr, baseVal + offset);
                }
            });
        }
        parentEl.insertBefore(child, groupEl);
    });
    groupEl.remove();

    if (state.selectedGroupId === groupEl.id) {
        state.selectedGroupId = null;
        clearGroupHandles();
    }

    const panelId = parentEl.getAttribute('data-clip-panel') ||
                    (parentEl.hasAttribute('data-overlay-layer') ? '__overlay__' : state.selectedPanelId || 'panel-0');
    await savePanelSvg(panelId, panelSvg);
    renderLayerPanel();
}

// ── 複製機能 ──

// 選択中のオブジェクト（画像/フキダシ/テキスト/グループ）を複製する
// targetPanelId: 複製先コマID（省略時は同コマ）
async function duplicateSelectedObject(targetPanelId) {
    const panelSvg = getPanelLayerSvg();
    if (!panelSvg) return;

    // 複製対象の SVG 要素を特定（常にIDでDOM再取得し古い参照を使わない）
    let srcEl = null;

    if (state.selectedGroupId) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedGroupId)}`);
    } else if (state.selectedShapeId) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedShapeId)}`);
    } else if (state.selectedImageEl?.id) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedImageEl.id)}`);
    } else if (state.selectedImageEl) {
        srcEl = state.selectedImageEl;
    } else if (state.selectedTextEl?.id) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedTextEl.id)}`);
    } else if (state.selectedTextEl) {
        srcEl = state.selectedTextEl;
    } else if (state.selectedDrawId) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedDrawId)}`);
    }

    if (!srcEl || !srcEl.parentNode) {
        // 選択中がサブコマ（コマ扱いのpanelsエントリ）の場合は専用の複製処理に委譲する
        const subPanel = _subPanelCurrentSelected();
        if (subPanel) { await duplicateSubPanel(subPanel.id, targetPanelId); return; }
        alert(t('layer.confirmSelectDuplicateTarget'));
        return;
    }

    // 複製元のコマIDを取得。実際のDOM上の所属レイヤー（.closest()で祖先を辿って判定）を優先する
    // （グループ化されたオブジェクト等、直接の親が data-clip-panel / data-overlay-layer / data-draft-layer
    //   のいずれでもないケースにも対応するため。moveSelectedObjectと同じロジック）
    const srcParentG = srcEl.parentNode;
    const srcAncestorLayer = srcEl.closest('g[data-clip-panel], g[data-overlay-layer], g[data-draft-layer]');
    const srcPanelId = (srcAncestorLayer && (
                           srcAncestorLayer.getAttribute('data-clip-panel') ||
                           (srcAncestorLayer.hasAttribute('data-overlay-layer') ? '__overlay__' : '__draft__')
                       )) ||
                       (state.selectedPanelId || 'panel-0');

    pushHistory();

    // ── 同コマへの複製：DOMに直接appendしてsavePanelSvg ──
    const isSamePanel = !targetPanelId || targetPanelId === srcPanelId;

    if (isSamePanel) {
        const clone = _cloneWithNewIds(srcEl);
        const OFFSET = 20;
        _applyOffset(clone, OFFSET);
        srcParentG.appendChild(clone);
        await savePanelSvg(srcPanelId, panelSvg);
        _selectClone(clone, panelSvg);
        renderLayerPanel();
        return;
    }

    // 複製元の表示上の中心をライブDOMから取得
    // getBBox() はローカル座標（transform除外）を返すため、
    // グループは data-tx/ty を加えた値が表示中心になる
    let srcCx = 0, srcCy = 0;
    try {
        const srcTagLower = srcEl.tagName.toLowerCase();
        if (srcEl.classList.contains('draw-shape') && (srcTagLower === 'path' || srcTagLower === 'g')) {
            // path/g系ドロー図形（曲線・鎖・ロープ・My曲線・ベクター曲線）はdata-x/y/w/hが
            // 現在の論理座標そのもの。getBBox()は<path>の元のd属性・移動/リサイズ前の生ジオメトリしか
            // 返さない（transformで動かしている分は反映されない）ため、一度でも移動・リサイズ済みの
            // 図形だと中心計算がズレて複製・移動先の位置がおかしくなる（別コマへの移動を繰り返すと
            // 誤差が蓄積し、コマの外へはみ出て見えなくなることもある）。
            srcCx = parseFloat(srcEl.getAttribute('data-x') || 0) + parseFloat(srcEl.getAttribute('data-w') || 0) / 2;
            srcCy = parseFloat(srcEl.getAttribute('data-y') || 0) + parseFloat(srcEl.getAttribute('data-h') || 0) / 2;
        } else {
            const bb = srcEl.getBBox();
            const extraTx = parseFloat(srcEl.getAttribute('data-tx') || '0');
            const extraTy = parseFloat(srcEl.getAttribute('data-ty') || '0');
            srcCx = bb.x + extraTx + bb.width / 2;
            srcCy = bb.y + extraTy + bb.height / 2;
        }
    } catch(e) { /* getBBox失敗時は0,0のまま */ }

    // ── 異コマへの複製：panelSvgContent を直接パースして追加・保存 ──
    if (targetPanelId === '__overlay__') {
        // オーバーレイ中心 = basePanelPoints のポリゴン重心
        const basePts = state.activePage.basePanelPoints || '';
        const destCenter = _polygonCenter(basePts) || { x: srcCx, y: srcCy };
        const destParentG = panelSvg.querySelector('g[data-overlay-layer]') || getOrCreateOverlayGroup(panelSvg);
        const clone = _cloneWithNewIds(srcEl);
        // 画像はdata-panel-idで所属レイヤーを追跡している（削除・ロック・移動元判定等が参照）ため、
        // オーバーレイへ複製した際は'__overlay__'に更新しておく（放置すると複製元パネルのIDを
        // 指したままになり、以後そのオブジェクトを移動しようとした際に移動元判定を誤る）
        if (clone.tagName && clone.tagName.toLowerCase() === 'image') {
            clone.setAttribute('data-panel-id', '__overlay__');
        }
        _applyCenterTranslate(clone, srcCx, srcCy, destCenter.x, destCenter.y);
        destParentG.appendChild(clone);
        await saveOverlaySvg(panelSvg);
        _selectClone(clone, panelSvg);
        renderLayerPanel();
        return;
    }

    // ── 下書きレイヤーへの複製（画像のみ対応） ──
    if (targetPanelId === '__draft__') {
        if (!srcEl.classList.contains('inserted-image')) {
            alert(t('layer.draftImagesOnly'));
            return;
        }
        // 下書きも下書きページ全面（basePanelPoints）にクリップされるためオーバーレイと同じ中心を使う
        const basePts = state.activePage.basePanelPoints || '';
        const destCenter = _polygonCenter(basePts) || { x: srcCx, y: srcCy };
        const destParentG = panelSvg.querySelector('g[data-draft-layer]') || getOrCreateDraftGroup(panelSvg);
        const clone = _cloneWithNewIds(srcEl);
        clone.setAttribute('data-panel-id', '__draft__');
        _applyCenterTranslate(clone, srcCx, srcCy, destCenter.x, destCenter.y);
        destParentG.appendChild(clone);
        await saveDraftSvg(panelSvg);
        state.selectedPanelId = null;
        state.selectedOverlay = false;
        state.selectedDraft = true;
        updatePanelSelectDropdown();
        updateBalloonPanelSelect();
        _syncDraftInteractivity(panelSvg);
        _selectClone(clone, panelSvg);
        renderLayerPanel();
        return;
    }

    // 複製先コマのpanelSvgContentを直接パースして要素を追加
    const destPanel = state.activePage.panels.find(p => p.id === targetPanelId);
    if (!destPanel) {
        alert(t('layer.duplicateTargetPanelNotFound'));
        return;
    }

    // 複製先コマ中心を panel.points から計算
    const destCenter = _polygonCenter(destPanel.points || '') || { x: srcCx, y: srcCy };

    const ns = 'http://www.w3.org/2000/svg';
    const parser = new DOMParser();
    const serializer = new XMLSerializer();

    // 複製先パネルのSVGをパース（空でも新規作成）
    const vb = panelSvg.getAttribute('viewBox') || '0 0 21000 29700';
    let destDoc, destSvg;
    if (destPanel.panelSvgContent) {
        destDoc = parser.parseFromString(destPanel.panelSvgContent, 'image/svg+xml');
        destSvg = destDoc.querySelector('svg');
    }
    if (!destSvg) {
        destDoc = document.implementation.createDocument(ns, 'svg', null);
        destSvg = destDoc.documentElement;
        destSvg.setAttribute('xmlns', ns);
        destSvg.setAttribute('viewBox', vb);
    }

    // clipPath が defs にあることを確認（なければ作成）
    const clipId = `panel-clip-${targetPanelId}`;
    let destDefs = destSvg.querySelector('defs');
    if (!destDefs) {
        destDefs = destDoc.createElementNS(ns, 'defs');
        destSvg.insertBefore(destDefs, destSvg.firstChild);
    }
    if (!destDefs.querySelector(`[id="${clipId}"]`)) {
        if (destPanel.points) {
            const cp = destDoc.createElementNS(ns, 'clipPath');
            cp.setAttribute('id', clipId);
            cp.setAttribute('clipPathUnits', 'userSpaceOnUse');
            const poly = destDoc.createElementNS(ns, 'polygon');
            poly.setAttribute('points', destPanel.points);
            cp.appendChild(poly);
            destDefs.appendChild(cp);
        }
    }

    // g[data-clip-panel] がなければ作成
    let destG = destSvg.querySelector(`g[data-clip-panel="${targetPanelId}"]`);
    if (!destG) {
        destG = destDoc.createElementNS(ns, 'g');
        destG.setAttribute('clip-path', `url(#${clipId})`);
        destG.setAttribute('data-clip-panel', targetPanelId);
        destSvg.appendChild(destG);
    }

    // 複製元をクローンし、複製先コマ中心に座標を移動してからシリアライズ→保存
    const cloneForSave = _cloneWithNewIds(srcEl);
    _applyCenterTranslate(cloneForSave, srcCx, srcCy, destCenter.x, destCenter.y);
    const cloneStr = serializer.serializeToString(cloneForSave);
    const cloneDoc = parser.parseFromString(`<svg xmlns="${ns}">${cloneStr}</svg>`, 'image/svg+xml');
    const clonedEl = cloneDoc.querySelector('svg').firstElementChild;
    const clonedElId = clonedEl?.id || null;
    if (clonedEl) {
        const importedNode = destDoc.importNode(clonedEl, true);
        // 画像は data-panel-id で所属パネルを追跡している（削除・ロック・表示切替ボタン等が参照）ため、
        // 異コマへ複製した際は複製先のIDに更新しておく（放置すると複製元パネルのIDを指したままになる）
        if (importedNode.tagName && importedNode.tagName.toLowerCase() === 'image') {
            importedNode.setAttribute('data-panel-id', targetPanelId);
        }
        destG.appendChild(importedNode);
    }

    // 複製要素が参照するフィルタ定義（袋文字・影のテキストスタイル等）を表示SVGのdefsから持ち回る
    _collectReferencedFilters(destSvg, panelSvg.querySelector('defs'));

    // 新しいpanelSvgContentを生成して保存
    let newPanelSvgStr = serializer.serializeToString(destSvg);
    if (!newPanelSvgStr.includes('xmlns="http://www.w3.org/2000/svg"')) {
        newPanelSvgStr = newPanelSvgStr.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }

    // state.activePageの読み取り〜反映は直列化キューを通す（他の並行保存との競合を防ぐ。
    // 詳細はinsertImageToOverlay/_enqueueActivePageSaveのコメント参照）
    await _enqueueActivePageSave(async () => {
        const updatedPanels = state.activePage.panels.map(p =>
            p.id === targetPanelId ? { ...p, panelSvgContent: newPanelSvgStr } : p
        );
        const updatedRecord = { ...state.activePage, panels: updatedPanels };
        await dbPut('pages', updatedRecord);
        state.activePage = updatedRecord;
    });

    // 再描画（DOM再構築）。この時点では複製元の選択状態を一旦クリアしておく
    state.selectedGroupId = null;
    state.selectedShapeId = null;
    state.selectedImageEl = null;
    state.selectedImageId = null;
    state.selectedTextEl  = null;
    state.selectedDrawId  = null;
    state.selectedDrawEl  = null;
    await renderLayoutTab();

    // 再描画後、複製先コマをアクティブにして新しく複製したオブジェクトを選択状態にする
    // （これをしないと選択フレームが複製元コマに取り残されたままになり操作できない）
    state.selectedPanelId = targetPanelId;
    state.selectedOverlay = false;
    const newPanelSvg = getPanelLayerSvg();
    if (newPanelSvg) {
        updatePanelSelectDropdown();
        updateBalloonPanelSelect();
        highlightOverlay(newPanelSvg, targetPanelId);
        const liveClone = clonedElId ? newPanelSvg.querySelector(`#${CSS.escape(clonedElId)}`) : null;
        if (liveClone) _selectClone(liveClone, newPanelSvg);
    }
    renderLayerPanel();
}

// ── 削除機能 ──

// 選択中のオブジェクト（画像/フキダシ/テキスト/グループ/描画図形）を削除する
// レイヤーパネル各行の削除ボタンと同じ処理を、キャンバス上の選択状態（state.selected*）から呼び出せるようにしたもの
// 戻り値: 削除を実行したら true、対象なし／ロック中で何もしなければ false
async function deleteSelectedObject() {
    const panelSvg = getPanelLayerSvg();
    if (!panelSvg) return false;

    // 削除対象の SVG 要素を特定（常にIDでDOM再取得し古い参照を使わない）
    let el = null, kind = null;
    if (state.selectedGroupId) {
        el = panelSvg.querySelector(`#${CSS.escape(state.selectedGroupId)}`);
        kind = 'group';
    } else if (state.selectedShapeId) {
        el = panelSvg.querySelector(`#${CSS.escape(state.selectedShapeId)}`);
        kind = 'shape';
    } else if (state.selectedImageEl?.id) {
        el = panelSvg.querySelector(`#${CSS.escape(state.selectedImageEl.id)}`);
        kind = 'image';
    } else if (state.selectedImageEl) {
        el = state.selectedImageEl;
        kind = 'image';
    } else if (state.selectedTextEl?.id) {
        el = panelSvg.querySelector(`#${CSS.escape(state.selectedTextEl.id)}`);
        kind = 'text';
    } else if (state.selectedTextEl) {
        el = state.selectedTextEl;
        kind = 'text';
    } else if (state.selectedDrawId) {
        el = panelSvg.querySelector(`#${CSS.escape(state.selectedDrawId)}`);
        kind = 'draw';
    }

    if (!el || !el.parentNode) return false;
    if (_isObjectLocked(el)) return false; // 個別ロック中／コマ一括ロック中は削除不可（レイヤーパネルと同じ挙動）

    pushHistory();
    state.checkedLayerEls.delete(el);

    // 延長フキダシ自身を削除する場合、削除後にベース側の枠線/共有リングを再計算するため
    // 削除前にベースIDを控えておく（elを消した後ではdataset自体が読めなくなるため）
    let deletedLinkedToId = null;

    switch (kind) {
        case 'group':
            if (state.selectedGroupId === el.id) { state.selectedGroupId = null; clearGroupHandles(); }
            break;
        case 'shape': {
            if (state.selectedShapeId === el.id) { state.selectedShapeId = null; clearHandles(); }
            // 延長フキダシの道連れ削除・ネック/共有リングの後始末は09b-balloon-shapes.jsの
            // 共通ヘルパーに集約（レイヤーパネルの✕ボタンとも共有）
            deletedLinkedToId = _h2CleanupBalloonChainBeforeDelete(el);
            break;
        }
        case 'image':
            if (state.selectedImageId === el.id || state.selectedImageEl === el) {
                state.selectedImageId = null; state.selectedImageEl = null; clearImageHandles();
            }
            break;
        case 'text':
            if (state.selectedTextEl === el) { state.selectedTextEl = null; clearTextHandles(panelSvg); }
            break;
        case 'draw':
            if (state.selectedDrawId === el.id) {
                state.selectedDrawId = null; state.selectedDrawEl = null;
                clearDrawShapeHandles(); _drawShapeSyncProps(null);
            }
            break;
    }

    let panelId;
    if (kind === 'group') {
        const ancestorLayer = el.closest('g[data-clip-panel], g[data-overlay-layer], g[data-draft-layer]');
        panelId = (ancestorLayer && (
                      ancestorLayer.getAttribute('data-clip-panel') ||
                      (ancestorLayer.hasAttribute('data-overlay-layer') ? '__overlay__' : '__draft__')
                  )) ||
                  (state.selectedPanelId || 'panel-0');
    } else if (kind === 'image') {
        // 実際のDOM上の所属レイヤー（data-clip-panel/data-overlay-layer/data-draft-layerを
        // .closest()で祖先から辿って判定）を最優先にする。data-panel-id属性を先に見ると、
        // 何らかの理由で属性が実際の所属レイヤーとズレていた場合（例: オーバーレイへの移動時に
        // 属性更新が漏れていた等）、削除保存が誤ったコマ/レイヤーのsvgContentに対して行われ、
        // 本来のオーバーレイ/コマ側は未更新のまま残り、見た目は削除済みなのに次の保存を
        // 挟んで再描画すると復活する不具合になる
        const ancestorLayer = el.closest('g[data-clip-panel], g[data-overlay-layer], g[data-draft-layer]');
        panelId = (ancestorLayer && (
                      ancestorLayer.getAttribute('data-clip-panel') ||
                      (ancestorLayer.hasAttribute('data-overlay-layer') ? '__overlay__' : '__draft__')
                  )) ||
                  el.getAttribute('data-panel-id') || state.selectedPanelId || 'panel-0';
    } else {
        panelId = state.selectedPanelId || 'panel-0';
    }

    el.remove();

    // 延長フキダシを削除した場合、ベース側の枠線表示・共有リングを現在の延長数に合わせて更新する
    _h2RefreshChainAfterDelete(deletedLinkedToId);

    const curSvg = getPanelLayerSvg();
    if (curSvg) {
        if (kind === 'draw' && state.selectedOverlay) await saveOverlaySvg(curSvg);
        else await savePanelSvg(panelId, curSvg);
    }
    renderLayerPanel();
    return true;
}

// レイアウトタブがアクティブな間、Delete/Backspaceキーで選択中オブジェクトを削除できるようにする
function initLayoutDeleteShortcut() {
    document.addEventListener('keydown', async (e) => {
        if (e.key !== 'Delete' && e.key !== 'Backspace') return;
        if (!document.getElementById('layout-tab')?.classList.contains('active')) return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
        const deleted = await deleteSelectedObject();
        if (deleted) e.preventDefault();
    });
}

// ==============================
// 移動
// ==============================

async function moveSelectedObject(targetPanelId) {
    const panelSvg = getPanelLayerSvg();
    if (!panelSvg) return;

    // 移動対象のSVG要素を特定（常にIDでDOM再取得し古い参照を使わない）
    let srcEl = null;
    if (state.selectedGroupId) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedGroupId)}`);
    } else if (state.selectedShapeId) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedShapeId)}`);
    } else if (state.selectedImageEl?.id) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedImageEl.id)}`);
    } else if (state.selectedImageEl) {
        srcEl = state.selectedImageEl;
    } else if (state.selectedTextEl?.id) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedTextEl.id)}`);
    } else if (state.selectedTextEl) {
        srcEl = state.selectedTextEl;
    } else if (state.selectedDrawId) {
        srcEl = panelSvg.querySelector(`#${CSS.escape(state.selectedDrawId)}`);
    }

    if (!srcEl || !srcEl.parentNode) {
        // 選択中がサブコマ（コマ扱いのpanelsエントリ）の場合は専用の移動処理（親コマ付け替え）に委譲する
        const subPanel = _subPanelCurrentSelected();
        if (subPanel) { await moveSubPanel(subPanel.id, targetPanelId); return; }
        alert(t('layer.confirmSelectMoveTarget'));
        return;
    }

    // 移動元のコマIDを取得。実際のDOM上の所属レイヤー（.closest()で祖先を辿って判定）を
    // 最優先にする。data-panel-id属性は、グループ化等で直接の親が data-clip-panel / data-overlay-layer /
    // data-draft-layer のいずれでもない場合のみのフォールバックとする
    // （属性を先に見ると、複製・移動時にdata-panel-idの更新漏れがあった場合、実際の所属レイヤーと
    // ズレたまま「移動できない（同コマ扱いされる）」「保存先を取り違えて複製に見える」不具合になる）。
    const srcParentG = srcEl.parentNode;
    const srcAncestorLayer = srcEl.closest('g[data-clip-panel], g[data-overlay-layer], g[data-draft-layer]');
    const srcPanelId = (srcAncestorLayer && (
                           srcAncestorLayer.getAttribute('data-clip-panel') ||
                           (srcAncestorLayer.hasAttribute('data-overlay-layer') ? '__overlay__' : '__draft__')
                       )) ||
                       srcEl.getAttribute?.('data-panel-id') ||
                       (state.selectedPanelId || 'panel-0');

    // 同コマへの移動は意味がないので通知
    const isSamePanel = !targetPanelId || targetPanelId === srcPanelId;
    if (isSamePanel) {
        alert(t('layer.selectMoveDestination'));
        return;
    }

    pushHistory();

    // 以降で例外が起きた場合、これまでは無反応（コンソールに未捕捉のPromise拒否が出るのみ）で
    // ユーザーからは「移動が効かない」ようにしか見えなかったため、原因を可視化できるようtry/catchで囲む
    try {

    // 移動元の表示上の中心をライブDOMから取得
    let srcCx = 0, srcCy = 0;
    try {
        const srcTagLower = srcEl.tagName.toLowerCase();
        if (srcEl.classList.contains('draw-shape') && (srcTagLower === 'path' || srcTagLower === 'g')) {
            // path/g系ドロー図形（曲線・鎖・ロープ・My曲線・ベクター曲線）はdata-x/y/w/hが
            // 現在の論理座標そのもの。getBBox()は移動/リサイズ前の生ジオメトリしか返さないため、
            // 一度でも移動・リサイズ済みの図形だと中心計算がズレる（詳細はduplicateSelectedObject参照）
            srcCx = parseFloat(srcEl.getAttribute('data-x') || 0) + parseFloat(srcEl.getAttribute('data-w') || 0) / 2;
            srcCy = parseFloat(srcEl.getAttribute('data-y') || 0) + parseFloat(srcEl.getAttribute('data-h') || 0) / 2;
        } else {
            const bb = srcEl.getBBox();
            const extraTx = parseFloat(srcEl.getAttribute('data-tx') || '0');
            const extraTy = parseFloat(srcEl.getAttribute('data-ty') || '0');
            srcCx = bb.x + extraTx + bb.width / 2;
            srcCy = bb.y + extraTy + bb.height / 2;
        }
    } catch (e) { /* getBBox失敗時は0,0のまま */ }

    // ── オーバーレイへの移動 ──
    if (targetPanelId === '__overlay__') {
        const basePts = state.activePage.basePanelPoints || '';
        const destCenter = _polygonCenter(basePts) || { x: srcCx, y: srcCy };
        const destParentG = panelSvg.querySelector('g[data-overlay-layer]') || getOrCreateOverlayGroup(panelSvg);
        const clone = _cloneWithNewIds(srcEl);
        // 画像はdata-panel-idで所属レイヤーを追跡している（削除・ロック・移動元判定等が参照）ため、
        // オーバーレイへ移動した際は'__overlay__'に更新しておく（放置すると移動元パネルのIDを
        // 指したままになり、以後そのオブジェクトを移動しようとした際に移動元判定を誤り、
        // 「移動できない」「保存先を取り違えて複製のように見える」不具合の原因になる）
        if (clone.tagName && clone.tagName.toLowerCase() === 'image') {
            clone.setAttribute('data-panel-id', '__overlay__');
        }
        _applyCenterTranslate(clone, srcCx, srcCy, destCenter.x, destCenter.y);
        destParentG.appendChild(clone);
        const clonedElId = clone.id || null;

        // 移動元を削除してコマ保存
        state.checkedLayerEls.delete(srcEl);
        srcEl.remove();
        if (srcPanelId === '__overlay__') {
            await saveOverlaySvg(panelSvg);
        } else {
            await savePanelSvg(srcPanelId, panelSvg);
        }
        await saveOverlaySvg(panelSvg);

        // 選択状態リセット → 再描画
        state.selectedGroupId = null;
        state.selectedShapeId = null;
        state.selectedImageEl = null;
        state.selectedImageId = null;
        state.selectedTextEl  = null;
        state.selectedDrawId  = null;
        state.selectedDrawEl  = null;
        await renderLayoutTab();

        // 再描画後、移動先（オーバーレイ）をアクティブにして移動したオブジェクトを選択状態にする
        // （これをしないと選択フレームが移動元コマに取り残されたままになり操作できない）
        state.selectedPanelId = null;
        state.selectedOverlay = true;
        const newPanelSvgOv = getPanelLayerSvg();
        if (newPanelSvgOv) {
            updatePanelSelectDropdown();
            updateBalloonPanelSelect();
            highlightOverlay(newPanelSvgOv, null);
            const liveClone = clonedElId ? newPanelSvgOv.querySelector(`#${CSS.escape(clonedElId)}`) : null;
            if (liveClone) _selectClone(liveClone, newPanelSvgOv);
        }
        renderLayerPanel();
        return;
    }

    // ── 下書きレイヤーへの移動（画像のみ対応） ──
    if (targetPanelId === '__draft__') {
        if (!srcEl.classList.contains('inserted-image')) {
            alert(t('layer.draftImagesOnly'));
            return;
        }
        const basePts = state.activePage.basePanelPoints || '';
        const destCenter = _polygonCenter(basePts) || { x: srcCx, y: srcCy };
        const destParentG = panelSvg.querySelector('g[data-draft-layer]') || getOrCreateDraftGroup(panelSvg);
        const clone = _cloneWithNewIds(srcEl);
        clone.setAttribute('data-panel-id', '__draft__');
        _applyCenterTranslate(clone, srcCx, srcCy, destCenter.x, destCenter.y);
        destParentG.appendChild(clone);
        const clonedElId = clone.id || null;

        // 移動元を削除してコマ保存
        state.checkedLayerEls.delete(srcEl);
        srcEl.remove();
        if (srcPanelId === '__draft__') {
            await saveDraftSvg(panelSvg);
        } else {
            await savePanelSvg(srcPanelId, panelSvg);
        }
        await saveDraftSvg(panelSvg);

        // 選択状態リセット → 再描画
        state.selectedGroupId = null;
        state.selectedShapeId = null;
        state.selectedImageEl = null;
        state.selectedImageId = null;
        state.selectedTextEl  = null;
        state.selectedDrawId  = null;
        state.selectedDrawEl  = null;
        await renderLayoutTab();

        // 再描画後、移動先（下書き）をアクティブにして移動したオブジェクトを選択状態にする
        state.selectedPanelId = null;
        state.selectedOverlay = false;
        state.selectedDraft = true;
        const newPanelSvgDraft = getPanelLayerSvg();
        if (newPanelSvgDraft) {
            updatePanelSelectDropdown();
            updateBalloonPanelSelect();
            highlightOverlay(newPanelSvgDraft, null);
            _syncDraftInteractivity(newPanelSvgDraft);
            const liveClone = clonedElId ? newPanelSvgDraft.querySelector(`#${CSS.escape(clonedElId)}`) : null;
            if (liveClone) _selectClone(liveClone, newPanelSvgDraft);
        }
        renderLayerPanel();
        return;
    }

    // ── 異コマへの移動：panelSvgContent直接編集 ──
    const destPanel = state.activePage.panels.find(p => p.id === targetPanelId);
    if (!destPanel) {
        alert(t('layer.moveTargetPanelNotFound'));
        return;
    }

    const destCenter = _polygonCenter(destPanel.points || '') || { x: srcCx, y: srcCy };

    const ns = 'http://www.w3.org/2000/svg';
    const parser = new DOMParser();
    const serializer = new XMLSerializer();

    // 複製先パネルのSVGをパース（空でも新規作成）
    const vb = panelSvg.getAttribute('viewBox') || '0 0 21000 29700';
    let destDoc, destSvg;
    if (destPanel.panelSvgContent) {
        destDoc = parser.parseFromString(destPanel.panelSvgContent, 'image/svg+xml');
        destSvg = destDoc.querySelector('svg');
    }
    if (!destSvg) {
        destDoc = document.implementation.createDocument(ns, 'svg', null);
        destSvg = destDoc.documentElement;
        destSvg.setAttribute('xmlns', ns);
        destSvg.setAttribute('viewBox', vb);
    }

    // clipPath が defs にあることを確認（なければ作成）
    const clipId = `panel-clip-${targetPanelId}`;
    let destDefs = destSvg.querySelector('defs');
    if (!destDefs) {
        destDefs = destDoc.createElementNS(ns, 'defs');
        destSvg.insertBefore(destDefs, destSvg.firstChild);
    }
    if (!destDefs.querySelector(`[id="${clipId}"]`)) {
        if (destPanel.points) {
            const cp = destDoc.createElementNS(ns, 'clipPath');
            cp.setAttribute('id', clipId);
            cp.setAttribute('clipPathUnits', 'userSpaceOnUse');
            const poly = destDoc.createElementNS(ns, 'polygon');
            poly.setAttribute('points', destPanel.points);
            cp.appendChild(poly);
            destDefs.appendChild(cp);
        }
    }

    // g[data-clip-panel] がなければ作成
    let destG = destSvg.querySelector(`g[data-clip-panel="${targetPanelId}"]`);
    if (!destG) {
        destG = destDoc.createElementNS(ns, 'g');
        destG.setAttribute('clip-path', `url(#${clipId})`);
        destG.setAttribute('data-clip-panel', targetPanelId);
        destSvg.appendChild(destG);
    }

    // 移動元をクローンし、移動先コマ中心に座標を移動してからシリアライズ→保存
    const cloneForSave = _cloneWithNewIds(srcEl);
    _applyCenterTranslate(cloneForSave, srcCx, srcCy, destCenter.x, destCenter.y);
    const cloneStr = serializer.serializeToString(cloneForSave);
    const cloneDoc = parser.parseFromString(`<svg xmlns="${ns}">${cloneStr}</svg>`, 'image/svg+xml');
    const clonedEl = cloneDoc.querySelector('svg').firstElementChild;
    const clonedElId = clonedEl?.id || null;
    if (clonedEl) {
        const importedNode = destDoc.importNode(clonedEl, true);
        // 画像は data-panel-id で所属パネルを追跡している（削除・ロック・表示切替ボタン等が参照）ため、
        // 異コマへ移動した際は移動先のIDに更新しておく（放置すると移動元パネルのIDを指したままになり、
        // 移動後にそのオブジェクトを削除・ロック等すると誤って移動元パネル側を保存してしまう）
        if (importedNode.tagName && importedNode.tagName.toLowerCase() === 'image') {
            importedNode.setAttribute('data-panel-id', targetPanelId);
        }
        destG.appendChild(importedNode);
    }

    // 移動要素が参照するフィルタ定義（袋文字・影のテキストスタイル等）を表示SVGのdefsから持ち回る
    _collectReferencedFilters(destSvg, panelSvg.querySelector('defs'));

    // 移動先panelSvgContentを保存（パース済みdestSvgをシリアライズ）
    let newPanelSvgStr = serializer.serializeToString(destSvg);
    if (!newPanelSvgStr.includes('xmlns="http://www.w3.org/2000/svg"')) {
        newPanelSvgStr = newPanelSvgStr.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    // 移動先パネルをDBに先行保存（state.activePage を最新化）。読み取り〜反映は直列化キューを通す
    // （他の並行保存との競合を防ぐ。詳細はinsertImageToOverlay/_enqueueActivePageSaveのコメント参照）
    await _enqueueActivePageSave(async () => {
        const preSavePanels = state.activePage.panels.map(p =>
            p.id === targetPanelId ? { ...p, panelSvgContent: newPanelSvgStr } : p
        );
        await dbPut('pages', { ...state.activePage, panels: preSavePanels });
        state.activePage = { ...state.activePage, panels: preSavePanels };
    });

    // 移動元からライブDOMで要素を削除し、savePanelSvg でライブDOM全体を保存
    // → 保存済み文字列のパース編集ではなくライブDOMを使うことで他オブジェクトの位置が保たれる
    state.checkedLayerEls.delete(srcEl);
    if (srcPanelId === '__overlay__') {
        srcEl.remove();
        await saveOverlaySvg(panelSvg);
    } else {
        srcEl.remove();
        await savePanelSvg(srcPanelId, panelSvg);
    }

    // 選択状態リセット → 再描画
    state.selectedGroupId = null;
    state.selectedShapeId = null;
    state.selectedImageEl = null;
    state.selectedImageId = null;
    state.selectedTextEl  = null;
    state.selectedDrawId  = null;
    state.selectedDrawEl  = null;
    await renderLayoutTab();

    // 再描画後、移動先コマをアクティブにして移動したオブジェクトを選択状態にする
    // （これをしないと選択フレームが移動元コマに取り残されたままになり操作できない）
    state.selectedPanelId = targetPanelId;
    state.selectedOverlay = false;
    const newPanelSvg = getPanelLayerSvg();
    if (newPanelSvg) {
        updatePanelSelectDropdown();
        updateBalloonPanelSelect();
        highlightOverlay(newPanelSvg, targetPanelId);
        const liveClone = clonedElId ? newPanelSvg.querySelector(`#${CSS.escape(clonedElId)}`) : null;
        if (liveClone) _selectClone(liveClone, newPanelSvg);
    }
    renderLayerPanel();

    } catch (e) {
        console.error('Move object error:', e);
        alert(t('common.errorPrefix', e.message));
    }
}

// ── 複製ヘルパー ──

// polygon points文字列から重心(中心)を返す
function _polygonCenter(pointsStr) {
    if (!pointsStr) return null;
    const pairs = pointsStr.trim().split(/[\s,]+/);
    const coords = [];
    for (let i = 0; i + 1 < pairs.length; i += 2) {
        const x = parseFloat(pairs[i]);
        const y = parseFloat(pairs[i + 1]);
        if (!isNaN(x) && !isNaN(y)) coords.push({ x, y });
    }
    if (coords.length === 0) return null;
    const cx = coords.reduce((s, p) => s + p.x, 0) / coords.length;
    const cy = coords.reduce((s, p) => s + p.y, 0) / coords.length;
    return { x: cx, y: cy };
}

// polygon points を d だけ内側にインセットした新しい points 文字列を返す
// 各辺の内向き法線方向にオフセットした直線の交点を新頂点とする（凸・凹多角形対応）
// points文字列 "x1,y1 x2,y2 ..." ⇔ {x,y}[] の相互変換（テンプレート作成ウィザードの分割処理とも共用）
function _parsePointsStr(pointsStr) {
    if (!pointsStr) return [];
    const pairs = pointsStr.trim().split(/[\s,]+/);
    const pts = [];
    for (let i = 0; i + 1 < pairs.length; i += 2) {
        const x = parseFloat(pairs[i]), y = parseFloat(pairs[i + 1]);
        if (!isNaN(x) && !isNaN(y)) pts.push({ x, y });
    }
    return pts;
}

function _pointsToStr(pts) {
    return pts.map(p => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(' ');
}

// 数値を小数点第2位までに丸める（コマ枠線幅の入力・保存で共通利用）
function _round2(n) {
    return Math.round(n * 100) / 100;
}

function _insetPolygonPoints(pointsStr, d) {
    if (!pointsStr || d === 0) return pointsStr;
    const pts = _parsePointsStr(pointsStr);
    const n = pts.length;
    if (n < 3) return pointsStr;

    // 各辺の内向き法線方向にdだけオフセットした直線を求め、隣接直線の交点を新頂点にする
    // 符号: 外積の符号でポリゴンの巻き方向を判定し、内側を正しく向ける
    // 面積の符号（正=反時計回り、負=時計回り）
    let area = 0;
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    }
    const sign = area > 0 ? 1 : -1; // 反時計回りなら1

    // 各辺のオフセット直線（ax + by = c）を計算
    const lines = [];
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const dx = pts[j].x - pts[i].x;
        const dy = pts[j].y - pts[i].y;
        const len = Math.hypot(dx, dy);
        if (len < 1e-9) { lines.push(null); continue; }
        // 内向き法線: 時計回りポリゴンなら右方向, 反時計回りなら左方向
        const nx = -dy / len * sign;
        const ny = dx / len * sign;
        // 辺上の1点をoffset
        const ox = pts[i].x + nx * d;
        const oy = pts[i].y + ny * d;
        // 直線方程式: nx*(x-ox) + ny*(y-oy) = 0 → nx*x + ny*y = nx*ox + ny*oy
        lines.push({ a: nx, b: ny, c: nx * ox + ny * oy, dx, dy });
    }

    // 隣接直線の交点を新頂点とする
    const newPts = [];
    for (let i = 0; i < n; i++) {
        const prev = (i + n - 1) % n;
        const l1 = lines[prev], l2 = lines[i];
        if (!l1 || !l2) { newPts.push(pts[i]); continue; }
        const det = l1.a * l2.b - l2.a * l1.b;
        if (Math.abs(det) < 1e-9) {
            // 平行（同方向辺）: 単純にオフセット点を使う
            newPts.push({ x: pts[i].x + l2.a * d * sign, y: pts[i].y + l2.b * d * sign });
        } else {
            newPts.push({
                x: (l1.c * l2.b - l2.c * l1.b) / det,
                y: (l1.a * l2.c - l2.a * l1.c) / det
            });
        }
    }
    return _pointsToStr(newPts);
}

export {
    _insetPolygonPoints, _parsePointsStr, _pointsToStr, _polygonCenter, _round2,
    deleteSelectedObject, duplicateSelectedObject, groupSelectedLayers,
    initLayoutDeleteShortcut, moveSelectedObject, saveGroupAsAsset,
    saveSelectedLayersAsAsset, ungroupLayer,
};

// まだESM化されていない main/以下の classic <script> から呼べるようにするブリッジ
// （ESモジュール化移行中の一時措置。全分割ファイルのESM化が完了したら、
//  各呼び出し元をimport文に置き換えてこのブロックごと削除する）。
window._polygonCenter = _polygonCenter;
window.initLayoutDeleteShortcut = initLayoutDeleteShortcut;

