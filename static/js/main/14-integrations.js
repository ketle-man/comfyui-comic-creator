// ============================================================
// main.js 分割ファイル (15/24): Eagle連携+WorkflowStudioギャラリー+GMIC連携
// 元 main.js の行 12796-13097 に相当
// type="module" として読み込まれる（ESモジュール化 G6）。
// 主なトップレベル定義: _eagleApiUrl,_eagleSettings,_eagleSettingsInited,_gmicSettingsInited,_i2iSettings,_inpaintSettings,_inpaintSettingsInited,_t2iSettings,_saveEagleSettings,_saveI2ISettings,_saveInpaintSettings,_saveT2ISettings,_wfmGalleryLoaded,gmicAbort,gmicInsertResult,gmicOpenGui,gmicState,gmicWaitForJob,getI2ISettingsState,getT2ISettingsState,initEagleSettings,initGmicSettings,initGmicTab,initInpaintSettings,initWfmGalleryTab,loadWfmGalleryTab,requestLLMPromptFromWorkflowStudio,requestPanelImageFromWorkflowStudio,saveI2ISettingsState,saveT2ISettingsState,saveToEagle,sendI2IRunToWorkflowStudio,sendImageToWorkflowStudioI2I,sendInpaintToWorkflowStudio
// 未ESM化の外部依存（非moduleのグローバル関数はwindowプロパティとして自動的に見えるため、
// 呼び出し箇所は書き換えていない）: state/switchTab（01-state.js）
// ============================================================

import { t, resolveBackendError } from '../i18n.js';
import { insertImage } from './08-panels-images.js';
import { state, switchTab } from './01-state.js';
import { prepareVramForGeneration } from '../vram-prepare.js';
import { fitImageSlots } from '../nb-image-slots.js';

// ==============================
// Eagle 連携
// ==============================

const _eagleSettings = (() => {
    try { return JSON.parse(localStorage.getItem('eagle_settings') || '{}'); } catch { return {}; }
})();

function _saveEagleSettings() {
    localStorage.setItem('eagle_settings', JSON.stringify(_eagleSettings));
}

function _eagleApiUrl() {
    return (_eagleSettings.url || 'http://localhost:41595').replace(/\/$/, '');
}

/**
 * Eagle に画像を保存する共通関数
 * @param {string} url      - 画像URL（http/https/相対パス）またはbase64 dataURL
 * @param {string} name     - ファイル名（拡張子付き）
 * @param {string[]} tags   - タグ配列
 * @returns {Promise<{ok: boolean, message: string|null}>} ok=成功可否、messageは失敗時の多言語化済み理由（成功時null）
 */
async function saveToEagle(url, name, tags = []) {
    // start.py プロキシ経由で Eagle API へ転送（CORS回避 + localhost URL変換）
    try {
        const res = await fetch('/api/ccc/eagle/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ eagleUrl: _eagleApiUrl(), url, name, tags }),
        });
        const data = await res.json();
        const ok = data.status === 'success';
        return { ok, message: ok ? null : (resolveBackendError(data.error_code, data.error_params) || data.message || null) };
    } catch (e) {
        console.error('[Eagle] saveToEagle error:', e);
        return { ok: false, message: e.message || null };
    }
}

let _eagleSettingsInited = false;
function initEagleSettings() {
    if (_eagleSettingsInited) return;
    _eagleSettingsInited = true;
    const urlInput   = document.getElementById('settings-eagle-url');
    const testBtn    = document.getElementById('settings-eagle-test-btn');
    const statusEl   = document.getElementById('settings-eagle-status');
    const saveBtn    = document.getElementById('settings-eagle-save-btn');
    const cbComfyUI  = document.getElementById('eagle-auto-save-comfyui');
    const cbNano     = document.getElementById('eagle-auto-save-nanobanana');
    const cbGmic     = document.getElementById('eagle-auto-save-gmic');

    if (!urlInput) return;

    // 保存済み設定を反映
    urlInput.value        = _eagleSettings.url        || 'http://localhost:41595';
    // ComfyUI 生成画像の自動保存は Workflow Studio 側の設定で行う（CC側は無効表示のみ）
    if (cbComfyUI)  cbComfyUI.checked  = false;
    if (cbNano)    cbNano.checked     = !!_eagleSettings.autoSaveNanobanana;
    if (cbGmic)     cbGmic.checked     = !!_eagleSettings.autoSaveGmic;

    // 接続確認
    if (testBtn) {
        testBtn.addEventListener('click', async () => {
            if (statusEl) statusEl.textContent = t('settings.eagleTesting');
            try {
                const res = await fetch(`${(urlInput.value || '').replace(/\/$/, '')}/api/application/info`, { signal: AbortSignal.timeout(3000) });
                const data = await res.json();
                if (statusEl) statusEl.textContent = data.status === 'success' ? t('settings.eagleConnectOk', data.data?.version || '') : t('settings.eagleConnectFailed');
            } catch {
                if (statusEl) statusEl.textContent = t('settings.eagleConnectFailedHint');
            }
        });
    }

    // 保存
    if (saveBtn) {
        saveBtn.addEventListener('click', () => {
            _eagleSettings.url                = urlInput.value.trim() || 'http://localhost:41595';
            _eagleSettings.autoSaveNanobanana = cbNano     ? cbNano.checked     : false;
            _eagleSettings.autoSaveGmic       = cbGmic     ? cbGmic.checked     : false;
            _saveEagleSettings();
            if (statusEl) statusEl.textContent = t('settings.gmicSaved');
            setTimeout(() => { if (statusEl) statusEl.textContent = ''; }, 2000);
        });
    }
}

// G'MIC 設定（gmicQtPath はサーバー側 settings.json に保存される）
let _gmicSettingsInited = false;
function initGmicSettings() {
    if (_gmicSettingsInited) return;
    _gmicSettingsInited = true;
    const pathInput = document.getElementById('settings-gmic-path');
    const saveBtn   = document.getElementById('settings-gmic-save-btn');
    const statusEl  = document.getElementById('settings-gmic-status');
    if (!pathInput) return;

    const showStatus = (msg, isError) => {
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.style.color = isError ? 'var(--err-text)' : 'var(--text-dim)';
    };

    // 保存済み設定を反映
    (async () => {
        try {
            const res = await fetch('/api/ccc/local-gmic/settings');
            const data = await res.json();
            pathInput.value = data.gmicQtPath || '';
            if (data.gmicQtPath && !data.exists) {
                showStatus(t('settings.gmicPathNotFound'), true);
            }
        } catch (e) {
            console.error('[gmic] settings load error:', e);
        }
    })();

    if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
            try {
                const res = await fetch('/api/ccc/local-gmic/settings', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ gmicQtPath: pathInput.value.trim() }),
                });
                const data = await res.json();
                if (data.status !== 'ok') throw new Error(resolveBackendError(data.error_code, data.error_params) || data.detail || 'save failed');
                if (pathInput.value.trim() && !data.exists) {
                    showStatus(t('settings.gmicPathNotFound'), true);
                } else {
                    showStatus(t('settings.gmicSaved'), false);
                    setTimeout(() => { if (statusEl && statusEl.textContent === t('settings.gmicSaved')) statusEl.textContent = ''; }, 2000);
                }
            } catch (e) {
                console.error('[gmic] settings save error:', e);
                showStatus(e.message || t('settings.gmicSaveFailed'), true);
            }
        });
    }
}

// I2I設定（デフォルトワークフロー。ブラウザのlocalStorageに保存、ファイル本体はComfyUIのuser/default/workflows配下）
const _i2iSettings = (() => {
    try { return JSON.parse(localStorage.getItem('ccc_i2i_settings') || '{}'); } catch { return {}; }
})();

function _saveI2ISettings() {
    localStorage.setItem('ccc_i2i_settings', JSON.stringify(_i2iSettings));
}

// I2I設定UIは設定タブから撤去し、Imageタブ「Select→I2I」プロパティパネル内に移設した
// （static/js/image-tab.js の _bindI2ISettingsPanel() が下記2関数を使って読み書きする）。
// データ自体（_i2iSettings/_saveI2ISettings）はレイアウトタブの既存I2I送信と共有のため変更しない。
function getI2ISettingsState() {
    return {
        enabled: !!_i2iSettings.defaultWorkflowEnabled,
        file: _i2iSettings.defaultWorkflowFile || 'cc_i2i_default.json',
    };
}

function saveI2ISettingsState(enabled, file) {
    _i2iSettings.defaultWorkflowEnabled = !!enabled;
    _i2iSettings.defaultWorkflowFile    = (file || '').trim() || 'cc_i2i_default.json';
    _saveI2ISettings();
}

// Inpaint設定（デフォルトワークフロー。I2I設定とは独立。OFFならWorkflow Studio側で
// 現在読み込まれているワークフローをそのまま使う）
const _inpaintSettings = (() => {
    try { return JSON.parse(localStorage.getItem('ccc_inpaint_settings') || '{}'); } catch { return {}; }
})();

function _saveInpaintSettings() {
    localStorage.setItem('ccc_inpaint_settings', JSON.stringify(_inpaintSettings));
}

// T2I設定（デフォルトワークフロー。I2I/Inpaint設定とは独立。OFFならWorkflow Studio側で
// 現在読み込まれているワークフローをそのまま使う）
const _t2iSettings = (() => {
    try { return JSON.parse(localStorage.getItem('ccc_t2i_settings') || '{}'); } catch { return {}; }
})();

function _saveT2ISettings() {
    localStorage.setItem('ccc_t2i_settings', JSON.stringify(_t2iSettings));
}

function getT2ISettingsState() {
    return {
        enabled: !!_t2iSettings.defaultWorkflowEnabled,
        file: _t2iSettings.defaultWorkflowFile || 'cc_t2i_default.json',
    };
}

function saveT2ISettingsState(enabled, file) {
    _t2iSettings.defaultWorkflowEnabled = !!enabled;
    _t2iSettings.defaultWorkflowFile    = (file || '').trim() || 'cc_t2i_default.json';
    _saveT2ISettings();
}

let _inpaintSettingsInited = false;
function initInpaintSettings() {
    if (_inpaintSettingsInited) return;
    _inpaintSettingsInited = true;
    const enabledCb = document.getElementById('settings-inpaint-default-wf-enabled');
    const nameInput = document.getElementById('settings-inpaint-default-wf-name');
    const saveBtn   = document.getElementById('settings-inpaint-save-btn');
    const statusEl  = document.getElementById('settings-inpaint-status');
    if (!enabledCb) return;

    enabledCb.checked = !!_inpaintSettings.defaultWorkflowEnabled;
    if (nameInput) nameInput.value = _inpaintSettings.defaultWorkflowFile || 'cc_inpaint_default.json';

    if (saveBtn) {
        saveBtn.addEventListener('click', () => {
            _inpaintSettings.defaultWorkflowEnabled = enabledCb.checked;
            _inpaintSettings.defaultWorkflowFile    = (nameInput?.value || '').trim() || 'cc_inpaint_default.json';
            _saveInpaintSettings();
            if (statusEl) statusEl.textContent = t('settings.gmicSaved');
            setTimeout(() => { if (statusEl) statusEl.textContent = ''; }, 2000);
        });
    }
}

// Outpaint設定（デフォルトワークフロー。Inpaint設定とは独立。OFFならWorkflow Studio側で
// 現在読み込まれているワークフローをそのまま使う。Outpaintはマスク不要のImage Editモデル系
// ワークフローを使うケースが多いことを想定し、Inpaint設定とは別に切り替えられるようにしている）
const _outpaintSettings = (() => {
    try { return JSON.parse(localStorage.getItem('ccc_outpaint_settings') || '{}'); } catch { return {}; }
})();

function _saveOutpaintSettings() {
    localStorage.setItem('ccc_outpaint_settings', JSON.stringify(_outpaintSettings));
}

let _outpaintSettingsInited = false;
function initOutpaintSettings() {
    if (_outpaintSettingsInited) return;
    _outpaintSettingsInited = true;
    const enabledCb = document.getElementById('settings-outpaint-default-wf-enabled');
    const nameInput = document.getElementById('settings-outpaint-default-wf-name');
    const saveBtn   = document.getElementById('settings-outpaint-save-btn');
    const statusEl  = document.getElementById('settings-outpaint-status');
    if (!enabledCb) return;

    enabledCb.checked = !!_outpaintSettings.defaultWorkflowEnabled;
    if (nameInput) nameInput.value = _outpaintSettings.defaultWorkflowFile || 'cc_outpaint_default.json';

    if (saveBtn) {
        saveBtn.addEventListener('click', () => {
            _outpaintSettings.defaultWorkflowEnabled = enabledCb.checked;
            _outpaintSettings.defaultWorkflowFile    = (nameInput?.value || '').trim() || 'cc_outpaint_default.json';
            _saveOutpaintSettings();
            if (statusEl) statusEl.textContent = t('settings.gmicSaved');
            setTimeout(() => { if (statusEl) statusEl.textContent = ''; }, 2000);
        });
    }
}

// ==============================
// Workflow Studio ギャラリー (iframe埋め込み)
// ==============================

let _wfmGalleryLoaded = false;

function initWfmGalleryTab() {
    const reloadBtn = document.getElementById('ws-nav-reload-btn');
    if (reloadBtn) {
        reloadBtn.addEventListener('click', () => {
            const iframe = document.getElementById('wfmgallery-iframe');
            if (_wfmGalleryLoaded && iframe && iframe.style.display !== 'none') {
                try {
                    iframe.contentWindow.location.reload();
                    return;
                } catch (e) {
                    // 同一オリジンでない等の理由で失敗した場合は下のフルリロードにフォールバック
                }
            }
            _wfmGalleryLoaded = false;
            loadWfmGalleryTab();
        });
    }
}

// iframeのロード完了（onload）まで待てるよう Promise化。既存呼び出し元は戻り値を使わないため後方互換。
async function loadWfmGalleryTab() {
    if (_wfmGalleryLoaded) return true;
    _wfmGalleryLoaded = true;

    const iframe = document.getElementById('wfmgallery-iframe');
    const fallback = document.getElementById('wfmgallery-fallback');
    if (!iframe || !fallback) return false;

    fallback.style.display = 'none';
    iframe.style.display = 'none';

    try {
        const res = await fetch('/wfm', { method: 'GET' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
        fallback.textContent = t('settings.wfmNotFound');
        fallback.style.display = 'flex';
        _wfmGalleryLoaded = false;
        return false;
    }

    await new Promise(resolve => {
        iframe.onload = () => {
            // 同一オリジンのため、iframe内のGalleryタブを自動選択する
            try {
                const doc = iframe.contentWindow.document;
                const galleryTabBtn = doc.querySelector('.wfm-tab[data-tab="gallery"]');
                if (galleryTabBtn) galleryTabBtn.click();
            } catch (e) {
                console.warn('[WFM Gallery] Galleryタブの自動選択に失敗:', e);
            }
            resolve();
        };
        iframe.src = '/wfm';
        iframe.style.display = '';
    });
    return true;
}

// ==============================
// I2I連携（Workflow Studio）
// ==============================

/**
 * Comic Creator側の画像(Blob)をWorkflow Studio(iframe)のGenerate UI Image入力スロットへ送信する。
 * 送信元は Send CC ボタン押下時の戻り先分岐のため window._ccI2ITargetMode に記録しておく
 * （Workflow Studio側の gallery-tab.js がこのフラグを window.parent 経由で参照する）。
 * @param {Blob} blob
 * @param {string} name
 * @param {'layout'|'image'} sourceTab
 * @returns {Promise<boolean>}
 */
async function sendImageToWorkflowStudioI2I(blob, name, sourceTab) {
    window._ccI2ITargetMode = sourceTab;

    await switchTab('wfmgallery');

    const iframe = document.getElementById('wfmgallery-iframe');
    const fn = iframe?.contentWindow?._wfmReceiveImageForI2I;
    if (typeof fn !== 'function') {
        alert(t('layout.msgWfmI2INotReady'));
        return false;
    }
    // 同じ画像を続けて送信すると同名ファイルの上書きになり、Workflow Studio側の
    // プレビュー<img>がURL文字列不変のためブラウザキャッシュで更新されない（実際に
    // アップロードされる内容自体は最新のまま）。送信のたびにファイル名をユニーク化して回避する
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}${pad(now.getMilliseconds()).padStart(3, '0')}`;
    const safeBase = (name || 'cc-image').replace(/\.[^.]+$/, '');
    const uniqueName = `${safeBase}-${ts}.png`;

    // 設定タブでデフォルトワークフローが有効な場合、送信前にそのワークフローJSONを取得して
    // Workflow Studio側に渡す（同一オリジンのWorkflow Studio独自API、user/default/workflows配下が対象）
    let workflowData = null;
    let workflowFilename = null;
    if (_i2iSettings.defaultWorkflowEnabled && _i2iSettings.defaultWorkflowFile) {
        workflowFilename = _i2iSettings.defaultWorkflowFile;
        try {
            const wfRes = await fetch(`/api/wfm/workflows/raw?filename=${encodeURIComponent(workflowFilename)}`);
            if (wfRes.ok) {
                workflowData = await wfRes.json();
            } else {
                console.warn('[I2I] default workflow fetch failed:', wfRes.status);
            }
        } catch (e) {
            console.warn('[I2I] default workflow fetch error:', e);
        }
    }

    try {
        return await fn(blob, uniqueName, workflowData, workflowFilename);
    } catch (e) {
        console.error('[I2I] sendImageToWorkflowStudioI2I error:', e);
        alert(t('layout.msgWfmI2ISendFailed', e.message));
        return false;
    }
}

// ==============================
// Inpaint連携（Workflow Studio）
// ==============================

/**
 * Image タブの合成画像(Blob)とマスク(Blob)をWorkflow Studio(iframe)へ送信し、
 * Inpaint実行結果のURLを受け取る。I2Iとは異なりComic Creator側のタブ表示は
 * 変えず（switchTab('wfmgallery')は呼ばない）、loadWfmGalleryTab()でiframeの
 * ロードだけを裏側で保証する（.tab-contentが非activeなら画面には表示されない）。
 * @param {Blob} imageBlob
 * @param {Blob} maskBlob
 * @param {{positive:string, negative:string, growMaskBy:number, denoise:number}} params
 * @returns {Promise<{ok:boolean, url?:string, message?:string}>}
 */
async function sendInpaintToWorkflowStudio(imageBlob, maskBlob, params) {
    const loaded = await loadWfmGalleryTab();
    if (!loaded) {
        return { ok: false, message: t('settings.wfmNotFound') };
    }

    const iframe = document.getElementById('wfmgallery-iframe');
    const fn = iframe?.contentWindow?._wfmReceiveInpaintRequest;
    if (typeof fn !== 'function') {
        return { ok: false, message: 'Workflow Studio inpaint bridge is not ready' };
    }
    await prepareVramForGeneration();   // 設定タブ「VRAM調整」: Ollamaのモデルをアンロードして空きを作る（off なら何もしない）

    let workflowData = null;
    let workflowFilename = null;
    if (_inpaintSettings.defaultWorkflowEnabled && _inpaintSettings.defaultWorkflowFile) {
        workflowFilename = _inpaintSettings.defaultWorkflowFile;
        try {
            const wfRes = await fetch(`/api/wfm/workflows/raw?filename=${encodeURIComponent(workflowFilename)}`);
            if (wfRes.ok) {
                workflowData = await wfRes.json();
            } else {
                console.warn('[Inpaint] default workflow fetch failed:', wfRes.status);
            }
        } catch (e) {
            console.warn('[Inpaint] default workflow fetch error:', e);
        }
    }

    try {
        return await fn(imageBlob, maskBlob, params, workflowData, workflowFilename);
    } catch (e) {
        console.error('[Inpaint] sendInpaintToWorkflowStudio error:', e);
        return { ok: false, message: e.message };
    }
}

// ==============================
// Outpaint連携（Workflow Studio）
// ==============================

/**
 * Image タブの拡張済み画像(Blob、余白部分を含む)とマスク(Blob、余白部分=白/元画像部分=黒)を
 * Workflow Studio(iframe)へ送信し、Outpaint実行結果のURLを受け取る。マスクベースの生成という
 * 点ではInpaintと全く同じ処理のため、WFS側の受け口は_wfmReceiveInpaintRequestをそのまま再利用する
 * （Comic Creator側の設定タブでOutpaint専用のデフォルトワークフローを指定できる点だけがInpaintと異なる）。
 * @param {Blob} imageBlob
 * @param {Blob} maskBlob
 * @param {{positive:string, negative:string, growMaskBy:number, denoise:number}} params
 * @returns {Promise<{ok:boolean, url?:string, message?:string}>}
 */
async function sendOutpaintToWorkflowStudio(imageBlob, maskBlob, params) {
    const loaded = await loadWfmGalleryTab();
    if (!loaded) {
        return { ok: false, message: t('settings.wfmNotFound') };
    }

    const iframe = document.getElementById('wfmgallery-iframe');
    const fn = iframe?.contentWindow?._wfmReceiveInpaintRequest;
    if (typeof fn !== 'function') {
        return { ok: false, message: 'Workflow Studio inpaint bridge is not ready' };
    }
    await prepareVramForGeneration();   // 設定タブ「VRAM調整」: Ollamaのモデルをアンロードして空きを作る（off なら何もしない）

    let workflowData = null;
    let workflowFilename = null;
    if (_outpaintSettings.defaultWorkflowEnabled && _outpaintSettings.defaultWorkflowFile) {
        workflowFilename = _outpaintSettings.defaultWorkflowFile;
        try {
            const wfRes = await fetch(`/api/wfm/workflows/raw?filename=${encodeURIComponent(workflowFilename)}`);
            if (wfRes.ok) {
                workflowData = await wfRes.json();
            } else {
                console.warn('[Outpaint] default workflow fetch failed:', wfRes.status);
            }
        } catch (e) {
            console.warn('[Outpaint] default workflow fetch error:', e);
        }
    }

    try {
        return await fn(imageBlob, maskBlob, params, workflowData, workflowFilename);
    } catch (e) {
        console.error('[Outpaint] sendOutpaintToWorkflowStudio error:', e);
        return { ok: false, message: e.message };
    }
}

// ==============================
// Select I2I連携（Workflow Studio、マスク不要のI2I実行）
// ==============================

/**
 * ImageタブのSelectツール「I2I」パネルから、画像(Blob、composite全体または選択レイヤー単体)を
 * Workflow Studio(iframe)へ送信し、I2I実行結果のURLを受け取る。Inpaintと同様タブ切替はしない
 * （loadWfmGalleryTab()でiframeロードのみ保証）。
 * @param {Blob} imageBlob
 * @param {{positive:string, negative:string, denoise:number}} params
 * @param {{enabled:boolean, file:string}} [wfOverride] - 呼び出し元UIの現在の表示値をそのまま使いたい場合に指定
 *   （省略時は保存済みのI2I設定`getI2ISettingsState()`を使う。モーダル/パネルの「保存」ボタンを押していなくても
 *   画面上の現在のチェックボックス/ファイル名の値をそのまま実行に反映させるために使う）
 * @returns {Promise<{ok:boolean, url?:string, message?:string}>}
 */
async function sendI2IRunToWorkflowStudio(imageBlob, params, wfOverride) {
    const loaded = await loadWfmGalleryTab();
    if (!loaded) {
        return { ok: false, message: t('settings.wfmNotFound') };
    }

    const iframe = document.getElementById('wfmgallery-iframe');
    const fn = iframe?.contentWindow?._wfmReceiveI2IRunRequest;
    if (typeof fn !== 'function') {
        return { ok: false, message: 'Workflow Studio I2I run bridge is not ready' };
    }
    await prepareVramForGeneration();   // 設定タブ「VRAM調整」: Ollamaのモデルをアンロードして空きを作る（off なら何もしない）

    const wf = wfOverride || getI2ISettingsState();

    let workflowData = null;
    let workflowFilename = null;
    if (wf.enabled && wf.file) {
        workflowFilename = wf.file;
        try {
            const wfRes = await fetch(`/api/wfm/workflows/raw?filename=${encodeURIComponent(workflowFilename)}`);
            if (wfRes.ok) {
                workflowData = await wfRes.json();
            } else {
                console.warn('[I2I Run] default workflow fetch failed:', wfRes.status);
            }
        } catch (e) {
            console.warn('[I2I Run] default workflow fetch error:', e);
        }
    }

    try {
        return await fn(imageBlob, params, workflowData, workflowFilename);
    } catch (e) {
        console.error('[I2I Run] sendI2IRunToWorkflowStudio error:', e);
        return { ok: false, message: e.message };
    }
}

/**
 * 複数画像版のI2I実行（Nanobanana+タブ「Local」用）。imageBlobs[i] がワークフロー内 i 番目の
 * LoadImageノードへ割り当てられる。ワークフローは保存済みワークフローのファイル名で指定する。
 * @param {Blob[]} imageBlobs
 * @param {{positive:string, negative?:string, denoise?:number}} params
 * @param {string} workflowFile - Workflow Studioの保存済みワークフローのファイル名
 * @returns {Promise<{ok:boolean, url?:string, slotCount?:number, usedImages?:number, message?:string}>}
 */
async function sendMultiImageI2IToWorkflowStudio(imageBlobs, params, workflowFile) {
    const loaded = await loadWfmGalleryTab();
    if (!loaded) {
        return { ok: false, message: t('settings.wfmNotFound') };
    }

    const iframe = document.getElementById('wfmgallery-iframe');
    const fn = iframe?.contentWindow?._wfmReceiveMultiImageI2IRunRequest;
    if (typeof fn !== 'function') {
        return { ok: false, message: 'Workflow Studio multi-image I2I bridge is not ready (update Workflow Studio)' };
    }
    await prepareVramForGeneration();   // 設定タブ「VRAM調整」: Ollamaのモデルをアンロードして空きを作る（off なら何もしない）

    let workflowData = null;
    try {
        const wfRes = await fetch(`/api/wfm/workflows/raw?filename=${encodeURIComponent(workflowFile)}`);
        if (!wfRes.ok) return { ok: false, message: `workflow fetch failed: ${workflowFile} (${wfRes.status})` };
        workflowData = await wfRes.json();
    } catch (e) {
        return { ok: false, message: `workflow fetch error: ${e.message}` };
    }
    workflowData = fitImageSlots(workflowData, imageBlobs.length).workflow;   // Qwen Image 2.1: 画像の枚数ぶんLoadImageを作る（最大10）

    try {
        return await fn(imageBlobs, params, workflowData, workflowFile);
    } catch (e) {
        console.error('[Nanobanana+ Local] sendMultiImageI2IToWorkflowStudio error:', e);
        return { ok: false, message: e.message };
    }
}

// ==============================
// 半自動マンガ作成連携（Workflow Studio、Phase 3）
// ==============================

/**
 * スクリプトタブのコマ設定（シーン・要素・セリフ・現在の画像プロンプト）から、
 * Workflow Studio(iframe)側のAI設定（Ollama/LM Studio）を使って画像生成プロンプトの
 * 下書きを生成する（「L」ボタン連携）。I2I/Inpaintと異なりタブ切替はしない
 * （loadWfmGalleryTab()でiframeロードのみ保証）。
 * @param {{scene?:string, elements?:string, dialogues?:string, existingPrompt?:string}} context
 * @returns {Promise<{ok:boolean, text?:string, message?:string}>}
 */
async function requestLLMPromptFromWorkflowStudio(context) {
    const loaded = await loadWfmGalleryTab();
    if (!loaded) {
        return { ok: false, message: t('settings.wfmNotFound') };
    }

    const iframe = document.getElementById('wfmgallery-iframe');
    const fn = iframe?.contentWindow?._wfmReceiveLLMPromptRequest;
    if (typeof fn !== 'function') {
        return { ok: false, message: 'Workflow Studio LLM bridge is not ready' };
    }

    try {
        return await fn(context);
    } catch (e) {
        console.error('[AutoComic] requestLLMPromptFromWorkflowStudio error:', e);
        return { ok: false, message: e.message };
    }
}

/**
 * 画像生成プロンプトとサイズ（コマのbboxアスペクト比に応じて算出）から、Workflow Studio
 * (iframe)のGenerate UIでtxt2img生成を実行し、結果URLを受け取る（半自動マンガ作成の
 * コマ単位バッチ画像生成用）。タブ切替はしない。デフォルトワークフローが有効な場合、
 * 実行前にそのワークフローをWorkflow Studio側に読み込ませる（I2I/Inpaintと同じ方式）。
 * 無効な場合はGenerate UIに現在ロード中のワークフローがそのまま使われる。
 * @param {string} prompt
 * @param {number} width
 * @param {number} height
 * @param {string} [negative]
 * @param {{enabled:boolean, file:string}} [wfOverride] - 呼び出し元UIの現在の表示値をそのまま使いたい場合に指定
 *   （省略時は保存済みのT2I設定`getT2ISettingsState()`を使う。モーダルの「保存」ボタンを押していなくても
 *   画面上の現在のチェックボックス/ファイル名の値をそのまま実行に反映させるために使う）
 * @returns {Promise<{ok:boolean, url?:string, message?:string}>}
 */
async function requestPanelImageFromWorkflowStudio(prompt, width, height, negative, wfOverride) {
    const loaded = await loadWfmGalleryTab();
    if (!loaded) {
        return { ok: false, message: t('settings.wfmNotFound') };
    }

    const iframe = document.getElementById('wfmgallery-iframe');
    const fn = iframe?.contentWindow?._wfmReceiveGenerateRequest;
    if (typeof fn !== 'function') {
        return { ok: false, message: 'Workflow Studio generate bridge is not ready' };
    }
    await prepareVramForGeneration();   // 設定タブ「VRAM調整」: Ollamaのモデルをアンロードして空きを作る（off なら何もしない）

    const wf = wfOverride || getT2ISettingsState();

    let workflowData = null;
    let workflowFilename = null;
    if (wf.enabled && wf.file) {
        workflowFilename = wf.file;
        try {
            const wfRes = await fetch(`/api/wfm/workflows/raw?filename=${encodeURIComponent(workflowFilename)}`);
            if (wfRes.ok) {
                workflowData = await wfRes.json();
            } else {
                console.warn('[T2I] default workflow fetch failed:', wfRes.status);
            }
        } catch (e) {
            console.warn('[T2I] default workflow fetch error:', e);
        }
    }

    try {
        return await fn(prompt, width, height, negative, workflowData, workflowFilename);
    } catch (e) {
        console.error('[AutoComic] requestPanelImageFromWorkflowStudio error:', e);
        return { ok: false, message: e.message };
    }
}

// ==============================
// G'MIC連携
// ==============================

const gmicState = {
    lastResultJobId: null,
    processing: false,
    aborted: false,
};

function initGmicTab() {
    const openGuiBtn = document.getElementById('gmic-open-gui-btn');
    const insertBtn  = document.getElementById('gmic-insert-result-btn');
    const abortBtn   = document.getElementById('gmic-abort-btn');

    if (openGuiBtn) openGuiBtn.addEventListener('click', () => gmicOpenGui());
    if (insertBtn)  insertBtn.addEventListener('click',  () => gmicInsertResult());
    if (abortBtn)   abortBtn.addEventListener('click',   () => gmicAbort());
}

async function gmicOpenGui() {
    if (gmicState.processing) return;

    const imgEl = state.selectedImageEl;
    if (!imgEl) {
        alert(t('layout.msgSelectImageFirst'));
        return;
    }

    const href = imgEl.getAttribute('href') || imgEl.getAttribute('xlink:href') || '';
    if (!href.startsWith('data:image/')) {
        alert(t('layout.msgNotImageOrNotBase64'));
        return;
    }

    gmicState.processing = true;
    const openGuiBtn   = document.getElementById('gmic-open-gui-btn');
    const progressArea = document.getElementById('gmic-progress-area');
    const progressText = document.getElementById('gmic-progress-text');
    if (openGuiBtn)   openGuiBtn.disabled = true;
    if (progressArea) progressArea.style.display = 'flex';
    if (progressText) progressText.textContent = t('image.gmicSendingImage');

    try {
        const res = await fetch('/api/ccc/local-gmic/open_in_gui_b64', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image_b64: href })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(resolveBackendError(err.error_code, err.error_params) || err.detail || `HTTP ${res.status}`);
        }
        const data = await res.json();
        gmicState.lastResultJobId = data.job_id;
        if (progressText) progressText.textContent = t('layout.gmicEditingAutoSaveHint');
        await gmicWaitForJob(data.job_id);
    } catch (e) {
        if (e.message !== '__aborted__') alert(t('layout.gmicProcessError', e.message));
    } finally {
        gmicState.processing = false;
        gmicState.aborted = false;
        if (openGuiBtn)   openGuiBtn.disabled = false;
        if (progressArea) progressArea.style.display = 'none';
    }
}

function gmicAbort(reason) {
    gmicState.aborted = true;
    gmicState.processing = false;
    const progressArea = document.getElementById('gmic-progress-area');
    const progressText = document.getElementById('gmic-progress-text');
    const openGuiBtn   = document.getElementById('gmic-open-gui-btn');
    if (openGuiBtn)   openGuiBtn.disabled = false;
    if (progressArea) progressArea.style.display = 'none';
    if (progressText) progressText.textContent = '';
    if (reason) console.log('[gmic] abort:', reason);
}

async function gmicWaitForJob(jobId) {
    const progressText = document.getElementById('gmic-progress-text');
    const insertBtn    = document.getElementById('gmic-insert-result-btn');
    const maxWait = 600;
    const interval = 2000;
    const start = Date.now();
    gmicState.aborted = false;

    while (true) {
        if (gmicState.aborted) throw new Error('__aborted__');
        if ((Date.now() - start) / 1000 > maxWait) throw new Error(t('layout.gmicTimeoutError'));
        await new Promise(r => setTimeout(r, interval));
        if (gmicState.aborted) throw new Error('__aborted__');
        try {
            const res = await fetch(`/api/ccc/local-gmic/status/${jobId}`, { signal: AbortSignal.timeout(5000) });
            if (res.status === 404) {
                if (progressText) progressText.textContent = t('layout.gmicServerRestarted');
                throw new Error('__aborted__');
            }
            if (!res.ok) continue;
            const status = await res.json();
            if (status.status === 'completed') {
                gmicState.lastResultJobId = jobId;
                if (insertBtn)    insertBtn.disabled = false;
                if (progressText) progressText.textContent = t('layout.gmicInsertHint');
                return;
            }
            if (status.status === 'failed') {
                if (progressText) progressText.textContent = resolveBackendError(status.error_code, status.error_params) || t('image.gmicCancelled');
                throw new Error('__aborted__');
            }
            if (progressText) progressText.textContent = resolveBackendError(status.message_code, null) || t('image.gmicEditing');
        } catch (e) {
            if (e.message === '__aborted__' || e.message === t('layout.gmicTimeoutError')) throw e;
        }
    }
}

async function gmicInsertResult() {
    if (!gmicState.lastResultJobId) {
        alert(t('layout.gmicNoResultToInsert'));
        return;
    }
    try {
        const statusRes = await fetch(`/api/ccc/local-gmic/status/${gmicState.lastResultJobId}`);
        if (!statusRes.ok) {
            const err = await statusRes.json().catch(() => ({}));
            throw new Error(resolveBackendError(err.error_code, err.error_params) || err.detail || `HTTP ${statusRes.status}`);
        }
        const statusData = await statusRes.json();
        if (!statusData.result_path) throw new Error(t('layout.gmicNoResultFile'));

        const b64res = await fetch('/api/ccc/local-gmic/result_b64', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ result_path: statusData.result_path })
        });
        if (!b64res.ok) {
            const err = await b64res.json().catch(() => ({}));
            throw new Error(resolveBackendError(err.error_code, err.error_params) || err.detail || `HTTP ${b64res.status}`);
        }
        const { image_b64: dataUrl } = await b64res.json();
        // Eagle 自動保存
        if (_eagleSettings.autoSaveGmic) {
            const gname = `gmic_${Date.now()}.png`;
            saveToEagle(dataUrl, gname, ['comfyui-comic-creator', 'gmic']);
        }
        const img = new Image();
        img.onload = async () => { await insertImage(dataUrl, img.width, img.height); };
        img.onerror = () => alert(t('layout.msgImageLoadFailed'));
        img.src = dataUrl;
    } catch (e) {
        alert(t('layout.gmicInsertError', e.message));
    }
}

export {
    _eagleSettings, saveToEagle, initEagleSettings, initGmicSettings,
    getI2ISettingsState, saveI2ISettingsState, initInpaintSettings, initOutpaintSettings,
    getT2ISettingsState, saveT2ISettingsState,
    initWfmGalleryTab, loadWfmGalleryTab,
    sendImageToWorkflowStudioI2I, sendInpaintToWorkflowStudio, sendOutpaintToWorkflowStudio, sendI2IRunToWorkflowStudio, sendMultiImageI2IToWorkflowStudio,
    requestLLMPromptFromWorkflowStudio, requestPanelImageFromWorkflowStudio,
    initGmicTab,
};

// まだESM化されていない main/以下の classic <script> から呼べるようにするブリッジ
// （ESモジュール化移行中の一時措置。全分割ファイルのESM化が完了したら、
//  各呼び出し元をimport文に置き換えてこのブロックごと削除する）。
// Workflow Studio（iframe埋め込み）のGalleryタブ「Send CC（Image）」からの呼び出し用。
// Imageタブへ切り替えてから画像を読み込む（作業中のレイヤーがあれば新規レイヤー、無ければ新規キャンバス）。
// I2I送信元の記録（_ccI2ITargetMode）には依存しない。戻り値: 成功したか
async function sendImageToImageTab(url, name) {
    await switchTab('image');
    const tab = window._ccImageTab;
    if (!tab || typeof tab.loadFromUrl !== 'function') return false;
    await tab.loadFromUrl(url, name);
    return true;
}
window.sendImageToImageTab = sendImageToImageTab;
window.initEagleSettings = initEagleSettings;
window.initGmicSettings = initGmicSettings;
window.initInpaintSettings = initInpaintSettings;
window.initOutpaintSettings = initOutpaintSettings;
window.initWfmGalleryTab = initWfmGalleryTab;
window.loadWfmGalleryTab = loadWfmGalleryTab;
window.initGmicTab = initGmicTab;

