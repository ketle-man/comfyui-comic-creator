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
// 登場人物: element.ipc = { name, json }（要素に登録した見た目。name はコマの JSON の中の人物の目印）
//           コマには人物を名前付きで入れ、登録を直すと、コマごとに変えた所を残して反映する（相手の cast.js）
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
const _targets = new Map();      // token → { isAlive(), read(), write(text) → 送り先の名前 }
const _tokens = new WeakMap();   // コマ・要素 → token
const _refresh = new WeakMap();  // コマ・要素 → 表示中のセルを描き直す関数

// 相手の窓口。無ければ null（あとから入ることもあるので、失敗は覚えない）
async function _loadHost() {
    try { return (_host ??= await import(`${IPC_URL}/static/js/host.js`)); } catch { return null; }
}

const _allPanels = () => ['manga', 'semiAutoManga'].flatMap(key => (_script.data?.[key]?.pages || []).flatMap(page => page.panels));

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

function _openEditor(owner, target) {
    let token = _tokens.get(owner);
    if (!token) {
        token = `ccc|${_session}|${_targets.size + 1}`;
        _tokens.set(owner, token);
    }
    _targets.set(token, target);
    const win = window.open(`${IPC_URL}?node=${encodeURIComponent(token)}`, `ipc_${token}`);
    if (!win) alert(t('script.ipcPopupBlocked'));
}

// コマのプロンプトを作る
function _openPanel(panel, label) {
    _openEditor(panel, {
        isAlive: () => _allPanels().includes(panel),
        read: () => _withPanelSize(panel, JSON.parse(panel.ipc?.json || '{}')),
        write(text) {
            _setPanelJson(panel, text);
            return label;
        },
    });
}

// 登場人物の見た目を登録する。送られたら、その人物を使っているコマにも反映する
function _openElement(el) {
    _openEditor(el, {
        isAlive: () => !!_script.data?.elements.includes(el),
        read: () => ({ ...JSON.parse(el.ipc?.json || '{}'), name: el.name.trim() }),
        write(text) {
            _host.cast.check(text);
            const before = el.ipc?.json;
            el.ipc = { name: el.ipc?.name || _freeName(el), json: JSON.stringify(JSON.parse(text)) };
            const { updated, kept } = before ? _updatePanels(el.ipc.name, json => _host.cast.update(json, el.ipc.name, before, el.ipc.json)) : { updated: 0, kept: 0 };
            _scriptSaveCurrent();
            _refresh.get(el)?.();
            _allPanels().forEach(panel => _refresh.get(panel)?.()); // プロットを表示中なら、人物のボタンを出す
            return el.name + (updated ? t('script.ipcCastUpdated', updated) : '') + (kept ? t('script.ipcCastKept', kept) : '');
        },
    });
}

window.imagePromptCreatorBridge = {
    read(token) {
        const target = _targets.get(token);
        return target ? JSON.stringify(target.read()) : null;
    },
    write(token, text) {
        const target = _targets.get(token);
        if (!target?.isAlive()) return { ok: false, message: t('script.ipcTargetGone') };
        try {
            const title = target.write(text);
            return { ok: true, title: `Comic Creator: ${title}` };
        } catch (e) {
            return { ok: false, message: e.message };
        }
    },
};

// ── コマの JSON ─────────────────────────────────────────

// 出力サイズはコマの縦横比に合わせる（一括生成と同じ解像度）。対応するコマが無ければ、JSON の値のまま
function _withPanelSize(panel, doc) {
    const target = _layoutPanelOf(panel);
    return target ? { ...doc, size: _sizeFor(target.bbox) } : doc;
}

function _setPanelJson(panel, text) {
    const { positive, negative } = _host.describe(text);
    panel.imagePrompt = positive;
    panel.ipc = { json: JSON.stringify(JSON.parse(text)), negative };
    _scriptSaveCurrent();
    _refresh.get(panel)?.();
}

// 画像プロンプト欄に、手で書いた（直した）文があるか
function _isHandWritten(panel) {
    if (!panel.imagePrompt.trim()) return false;
    try { return !panel.ipc || panel.imagePrompt !== _host.describe(panel.ipc.json).positive; } catch { return true; }
}

// name の人物がいるコマを change で書き換える。文を手で直したコマは、消してしまわないようそのまま残す
function _updatePanels(name, change) {
    let updated = 0, kept = 0;
    for (const panel of _allPanels()) {
        try {
            if (!panel.ipc || !_host.cast.names(panel.ipc.json).includes(name)) continue;
            const next = change(panel.ipc.json);
            if (next === JSON.stringify(JSON.parse(panel.ipc.json))) continue;
            if (_isHandWritten(panel)) { kept++; continue; }
            _setPanelJson(panel, next);
            updated++;
        } catch { /* 壊れた JSON のコマは触らない */ }
    }
    return { updated, kept };
}

// コマの中の目印にする名前。ほかの登録と重なったら番号を付ける（要素名を後から変えても、この目印は変えない）
function _freeName(el) {
    const used = new Set(_script.data.elements.filter(x => x !== el && x.ipc).map(x => x.ipc.name));
    const base = el.name.trim();
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    return name;
}

// コマに人物を入れる／外す
function _toggleCast(panel, el) {
    const { cast } = _host, { name, json: look } = el.ipc, text = panel.ipc?.json || '';
    try {
        const on = cast.names(text).includes(name);
        if (_isHandWritten(panel) && !confirm(t('script.ipcOverwriteConfirm'))) return;
        if (on && cast.isCustom(text, name, look) && !confirm(t('script.ipcCastRemoveConfirm', el.name))) return;
        const next = on ? cast.remove(text, name) : cast.add(text, name, look);
        _setPanelJson(panel, JSON.stringify(_withPanelSize(panel, JSON.parse(next))));
    } catch (e) {
        alert(e.message);
    }
}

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
        const members = _host.cast ? _script.data.elements.filter(el => el.ipc) : [];
        const here = info && _host.cast ? _host.cast.names(panel.ipc.json) : [];
        box.innerHTML = `
            <button type="button" class="btn small secondary script-ipc-open" data-ic="drama" title="${_escHtml(t('script.ipcOpenTitle'))}">Image Prompt Creator</button>
            ${members.length ? `<div class="script-ipc-cast" title="${_escHtml(t('script.ipcCastTitle'))}">${members.map((el, i) =>
                `<button type="button" class="btn small secondary" data-cast="${i}" aria-pressed="${here.includes(el.ipc.name)}">${_escHtml(el.name || el.ipc.name)}</button>`).join('')}</div>` : ''}
            ${info ? `
                <img class="script-ipc-thumb" alt="" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(info.svg)}">
                ${panel.ipc.negative ? `<div class="script-ipc-negative" title="${_escHtml(t('script.ipcNegativeTitle'))}">Negative: ${_escHtml(panel.ipc.negative)}</div>` : ''}
                <div class="script-ipc-actions">
                    <button type="button" class="btn small secondary script-ipc-insert" data-ic="image" title="${_escHtml(t('script.ipcInsertTitle'))}">${_escHtml(t('script.ipcInsert'))}</button>
                    <button type="button" class="btn small secondary script-ipc-clear" data-ic="x" title="${_escHtml(t('script.ipcClearTitle'))}"></button>
                </div>` : ''}
        `;
        box.querySelector('.script-ipc-open').addEventListener('click', () => _openPanel(panel, label));
        box.querySelectorAll('[data-cast]').forEach(btn =>
            btn.addEventListener('click', () => _toggleCast(panel, members[btn.dataset.cast])));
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

// 要素の行に、見た目の登録欄を足す
async function attachIpcToElementCell(cell, el) {
    if (!cell || !(await _loadHost())?.cast || !cell.isConnected) return;
    const box = document.createElement('div');
    box.className = 'script-ipc';
    cell.appendChild(box);

    const draw = () => {
        let info = null;
        try { if (el.ipc) info = _host.describe(el.ipc.json); } catch { /* 壊れた JSON は、見本なしで扱う */ }
        box.innerHTML = `
            ${info ? `<img class="script-ipc-thumb" alt="" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(info.svg)}">` : ''}
            <div class="script-ipc-actions">
                <button type="button" class="btn small secondary script-ipc-insert" data-ic="drama" title="${_escHtml(t('script.ipcLookTitle'))}">${_escHtml(t(el.ipc ? 'script.ipcLookEdit' : 'script.ipcLookAdd'))}</button>
                ${el.ipc ? `<button type="button" class="btn small secondary script-ipc-clear" data-ic="x" title="${_escHtml(t('script.ipcLookClearTitle'))}"></button>` : ''}
            </div>
        `;
        box.querySelector('.script-ipc-insert').addEventListener('click', () => {
            if (!el.name.trim()) { alert(t('script.ipcLookNeedsName')); return; }
            _openElement(el);
        });
        box.querySelector('.script-ipc-clear')?.addEventListener('click', () => {
            if (!confirm(t('script.ipcLookClearConfirm'))) return;
            delete el.ipc;
            _scriptSaveCurrent();
            draw();
        });
    };
    _refresh.set(el, () => { if (cell.isConnected) draw(); });
    draw();
}

export { attachIpcToPanelCell, attachIpcToElementCell };
