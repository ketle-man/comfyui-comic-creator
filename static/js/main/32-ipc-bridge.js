// ============================================================
// Image Prompt Creator 連携（スクリプトタブの「画像プロンプト」欄）
// ------------------------------------------------------------
// Image Prompt Creator（別パック ComfyUI-Image-Prompt-Creator, /image_prompt_creator）は、
// 人物・服・ポーズ・カメラなどを絵で選んでプロンプトを作るエディタ。同じ ComfyUI オリジンで
// 配信されるので、window.open で開くと、エディタの window.opener がこのページになる:
//   エディタ → CC: window.imagePromptCreatorBridge.read(token)        起動時に編集中の JSON を取得
//                  window.imagePromptCreatorBridge.write(token, json) 「送る」でコマへ書き込む
// プロンプト化と見本の描画は、相手の static/js/host.js に任せる（同じ処理をこちらに書き写さない）。
// コマのデータ: panel.imagePrompt（送られた文。今までどおり手でも直せる）
//               panel.ipc = { json, negative }（開き直すための JSON と、そのコマだけの Negative）
// 入っていないときは何も表示しない。
// ============================================================

import { t } from '../i18n.js';
import { state } from './01-state.js';
import { _script, _escHtml, _scriptSaveCurrent } from './21-script-tab.js';
import { _scriptManga, _scriptMangaData } from './21a-script-manga.js';
import { mapScriptPageToPanels, pickSdxlResolution } from '../auto-comic-core.js';
import { getBoundingBoxFromPoints, insertImage } from './08-panels-images.js';

const IPC_URL = '/image_prompt_creator';
// 再読み込みの前に開いたエディタから、別のコマへ書き込まれないよう、読み込みごとに変える
const _session = Math.random().toString(36).slice(2, 10);

let _host = null;
const _targets = new Map();      // token → { panel, size, label }
const _tokens = new WeakMap();   // panel → token
const _refresh = new WeakMap();  // panel → 表示中のセルを描き直す関数

// 相手の窓口。無ければ null（あとから入ることもあるので、失敗は覚えない）
async function _loadHost() {
    try { return (_host ??= await import(`${IPC_URL}/static/js/host.js`)); } catch { return null; }
}

// いまの作品に残っているコマか（作品の切り替え・コマの削除のあとに送られたら断る）
function _isAlive(panel) {
    return ['manga', 'semiAutoManga'].some(key =>
        _script.data?.[key]?.pages?.some(page => page.panels.includes(panel)));
}

// スクリプトのコマに対応する、レイアウトタブの実コマ（一括生成と同じ、パネル番号順の対応付け）
function _layoutPanelOf(panel) {
    const page = _scriptMangaData()?.pages?.[_scriptManga.pageIdx];
    const idx = page ? page.panels.indexOf(panel) : -1;
    const panels = state.activePage?.panels;
    if (idx < 0 || !panels?.length) return null;
    const item = mapScriptPageToPanels(page, panels).mapped[idx];
    const target = item && panels.find(p => p.id === item.panelId);
    const bbox = target?.points ? getBoundingBoxFromPoints(target.points) : null;
    return bbox?.width && bbox?.height ? { id: target.id, bbox } : null;
}

function _open(panel, label) {
    let token = _tokens.get(panel);
    if (!token) {
        token = `ccc|${_session}|${_targets.size + 1}`;
        _tokens.set(panel, token);
    }
    // 出力サイズはコマの縦横比に合わせる（一括生成と同じ解像度）。対応するコマが無ければ、JSON の値のまま
    const target = _layoutPanelOf(panel);
    _targets.set(token, { panel, label, size: target && _sizeFor(target.bbox) });
    const win = window.open(`${IPC_URL}?node=${encodeURIComponent(token)}`, `ipc_${token}`);
    if (!win) alert(t('script.ipcPopupBlocked'));
}

window.imagePromptCreatorBridge = {
    read(token) {
        const target = _targets.get(token);
        if (!target) return null;
        const doc = JSON.parse(target.panel.ipc?.json || '{}');
        if (target.size) doc.size = target.size;
        return JSON.stringify(doc);
    },
    write(token, text) {
        const target = _targets.get(token);
        if (!target || !_isAlive(target.panel)) return { ok: false, message: t('script.ipcTargetGone') };
        try {
            const { positive, negative } = _host.describe(text);
            target.panel.imagePrompt = positive;
            target.panel.ipc = { json: JSON.stringify(JSON.parse(text)), negative };
            _scriptSaveCurrent();
        } catch (e) {
            return { ok: false, message: e.message };
        }
        _refresh.get(target.panel)?.();
        return { ok: true, title: `Comic Creator: ${target.label}` };
    },
};

function _blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

// 見本の絵を、対応するコマへ入れる（「画像を一括生成（I2I）」の下絵になる）
async function _insertSample(panel) {
    const target = _layoutPanelOf(panel);
    if (!target) { alert(t('script.ipcNoLayoutPanel')); return; }
    // 一括生成と同じ解像度で描き、コマの外接矩形いっぱいに入れる
    const doc = { ...JSON.parse(panel.ipc.json), size: _sizeFor(target.bbox) };
    const dataUrl = await _blobToDataUrl(await _host.drawPng(JSON.stringify(doc)));
    // insertImage は選択状態で挿入先を決めるため、一時的に対応するコマを選択扱いにする
    const prev = { panel: state.selectedPanelId, overlay: state.selectedOverlay, draft: state.selectedDraft };
    Object.assign(state, { selectedPanelId: target.id, selectedOverlay: false, selectedDraft: false });
    try {
        const { x, y, width, height } = target.bbox;
        return await insertImage(dataUrl, doc.size.width, doc.size.height, { preserveAspectRatio: 'none' }, { x, y, width, height });
    } finally {
        Object.assign(state, { selectedPanelId: prev.panel, selectedOverlay: prev.overlay, selectedDraft: prev.draft });
    }
}

function _sizeFor(bbox) {
    const { width, height } = pickSdxlResolution(bbox.width / bbox.height);
    return { width, height };
}

// 「画像プロンプト」のセルに、エディタのボタンと見本を足す
async function attachIpcToPanelCell(cell, panel, label) {
    if (!cell || !await _loadHost() || !cell.isConnected) return;
    const box = document.createElement('div');
    box.className = 'script-ipc';
    cell.appendChild(box);

    const draw = () => {
        let info = null;
        try { if (panel.ipc?.json) info = _host.describe(panel.ipc.json); } catch { /* 壊れた JSON は、見本なしで扱う */ }
        box.innerHTML = `
            <button type="button" class="btn small secondary script-ipc-open" data-ic="drama" title="${_escHtml(t('script.ipcOpenTitle'))}">Image Prompt Creator</button>
            ${info ? `
                <img class="script-ipc-thumb" alt="" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(info.svg)}">
                ${panel.ipc.negative ? `<div class="script-ipc-negative" title="${_escHtml(t('script.ipcNegativeTitle'))}">Negative: ${_escHtml(panel.ipc.negative)}</div>` : ''}
                <div class="script-ipc-actions">
                    <button type="button" class="btn small secondary script-ipc-insert" data-ic="image" title="${_escHtml(t('script.ipcInsertTitle'))}">${_escHtml(t('script.ipcInsert'))}</button>
                    <button type="button" class="btn small secondary script-ipc-clear" data-ic="x" title="${_escHtml(t('script.ipcClearTitle'))}"></button>
                </div>` : ''}
        `;
        box.querySelector('.script-ipc-open').addEventListener('click', () => _open(panel, label));
        box.querySelector('.script-ipc-clear')?.addEventListener('click', () => {
            if (!confirm(t('script.ipcClearConfirm'))) return;
            delete panel.ipc;
            _scriptSaveCurrent();
            draw();
        });
        const insertBtn = box.querySelector('.script-ipc-insert');
        insertBtn?.addEventListener('click', async () => {
            insertBtn.disabled = true;
            try {
                if (await _insertSample(panel)) insertBtn.textContent = t('script.ipcInserted');
            } catch (e) {
                alert(t('script.ipcInsertFailed', e.message));
            } finally {
                insertBtn.disabled = false;
            }
        });
    };
    _refresh.set(panel, () => {
        if (!cell.isConnected) return;
        const textarea = cell.querySelector('.script-image-prompt-textarea');
        if (textarea) textarea.value = panel.imagePrompt;
        draw();
    });
    draw();
}

export { attachIpcToPanelCell };
