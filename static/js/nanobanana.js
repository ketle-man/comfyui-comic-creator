/**
 * Nanobanana API 連携ロジック
 * type="module" として読み込まれる（ESモジュール化 G6）。
 */

import { SVG_NS, sanitizeSvg } from './svg-sanitize.js';
import { t, resolveBackendError } from './i18n.js';
import { insertImage, getBoundingBoxFromPoints } from './main/08-panels-images.js';
import { insertGroupAsset, sanitizeSvgTree } from './main/02-assets.js';
import { getPanelLayerSvg } from './main/04b-layer-panel-render.js';
import { saveToEagle, _eagleSettings, sendMultiImageI2IToWorkflowStudio } from './main/14-integrations.js';
import { attachTranslateButton, refreshTranslateButtons, autoTranslateTexts } from './prompt-translate.js';
import { state, switchTab } from './main/01-state.js';
import { maxImageSlots } from './nb-image-slots.js';
import { openMaskEditor, buildMaskRequest, applyMaskResult } from './nb-mask-editor.js';

const HISTORY_AUTO_KEY = 'ccc_nanobanana_history_auto';
const ENGINE_KEY = 'ccc_nanobanana_engine';   // 'gemini'（Gemini API直叩き） | 'comfyui'（ComfyUIネイティブノード）
const ENGINE_EVENT = 'ccc-nanobanana-engine-changed';

// 生成方式の設定。設定タブ・Nanobananaタブ・半自動マンガ・Autoタブ（画像生成エンジン=Gemini）で共通に使う。
function getNanobananaEngine() {
    try { return localStorage.getItem(ENGINE_KEY) === 'comfyui' ? 'comfyui' : 'gemini'; } catch { return 'gemini'; }
}
function setNanobananaEngine(engine) {
    const v = engine === 'comfyui' ? 'comfyui' : 'gemini';
    try { localStorage.setItem(ENGINE_KEY, v); } catch { /* 無視 */ }
    window.dispatchEvent(new CustomEvent(ENGINE_EVENT, { detail: v }));
}

// Nanobanana+タブの「ローカル」モード設定（Workflow Studioの保存済みワークフローを表示名つきで複数登録）。
// ブラウザのlocalStorageに保存: { mode: 'cloud'|'local', selected: id, entries: [{ id, label, file }] }
const LOCAL_KEY = 'ccc_nanobanana_local';
function loadLocalConfig() {
    try {
        const c = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
        return {
            mode: c.mode === 'local' ? 'local' : 'cloud',
            selected: c.selected || '',
            entries: Array.isArray(c.entries) ? c.entries.filter(e => e && e.id && e.label && e.file) : [],
            seedMode: ['random', 'fixed', 'increment'].includes(c.seedMode) ? c.seedMode : 'random',
            seed: Number.isFinite(c.seed) ? c.seed : -1,
        };
    } catch { return { mode: 'cloud', selected: '', entries: [], seedMode: 'random', seed: -1 }; }
}
function saveLocalConfig(cfg) {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(cfg)); } catch { /* 無視 */ }
}

// Workflow Studioの保存済みワークフロー名一覧（WFS未導入・未接続なら空配列）
async function fetchWorkflowFilenames() {
    try {
        const res = await fetch('/api/wfm/workflows');
        if (!res.ok) return [];
        const list = await res.json();
        return (list || []).map(w => w.filename).filter(name => name && !name.startsWith('.'));
    } catch { return []; }
}

class NanobananaManager {
    constructor() {
        this.engine = 'gemini';
        this.status = 'disconnected';
        this.i2iImages = [];   // { b64: 'data:...', mime: 'image/png' }[]  最大14枚
        this.MAX_I2I = 14;
        this.localMax = null;           // ローカルのワークフローが持つ画像入力の上限（Qwen Image 2.1 は10。不明なら null=既定）
        this.localMaxCache = new Map();  // ワークフローのファイル名 → 上限
        this.generatedImages = [];
        this.selectedResultIndex = 0; // 結果表示・「コマに挿入」の対象（サムネイルで選択）
        this.apiUrl = '/api/ccc/nanobanana/generate';
        this.lastGenerationMeta = null;   // 直近の生成パラメータ（履歴の手動記録用）
        this.local = loadLocalConfig();   // ローカルモード設定

        this.init();
    }

    async init() {
        console.log('NanobananaManager Initializing...');
        this.restoreEngineSetting();
        this.restoreModeSetting();
        // 🌐はローカル（Workflow Studio）のときだけ。Nanobanana（Gemini）は日本語をそのまま理解するので訳さない
        for (const id of ['nanobanana-prompt', 'nanobanana-negative']) {
            attachTranslateButton(document.getElementById(id), { visible: () => this.isLocal() });
        }
        await this.refreshApiKey();
        this.bindEvents();
        this.renderI2IGrid();
        this.restoreHistoryAutoSetting();
    }

    // 生成方式（Gemini API / ComfyUIネイティブノード）の選択を復元し、表示を切り替える
    restoreEngineSetting() {
        const sel = document.getElementById('nanobanana-engine');
        this.engine = getNanobananaEngine();
        if (sel) {
            sel.value = this.engine;
            sel.addEventListener('change', () => setNanobananaEngine(sel.value));
        }
        this.applyEngineUi();
        // 設定タブなど他の場所で切り替えられたときも、この画面の表示と接続状態を追従させる
        window.addEventListener(ENGINE_EVENT, () => {
            this.engine = getNanobananaEngine();
            if (sel) sel.value = this.engine;
            this.applyEngineUi();
            this.refreshApiKey();
        });
    }

    // 上部メニューの「Nanobanana / ローカル」ラジオと、ローカル用ドロップダウン・⚙設定ボタン
    restoreModeSetting() {
        document.querySelectorAll('input[name="nanobanana-mode"]').forEach(r => {
            r.checked = r.value === this.local.mode;
            r.addEventListener('change', () => {
                if (!r.checked) return;
                this.local.mode = r.value;
                saveLocalConfig(this.local);
                this.applyModeUi();
                this.refreshApiKey();
            });
        });
        document.getElementById('nanobanana-local-select')?.addEventListener('change', (e) => {
            this.local.selected = e.target.value;
            saveLocalConfig(this.local);
            this.refreshApiKey();
            this.refreshLocalMax();
        });
        document.getElementById('nanobanana-local-settings-btn')?.addEventListener('click', () => this.openLocalSettings());
        const sizeSel = document.getElementById('nanobanana-local-size');
        sizeSel?.addEventListener('change', () => {
            const c = document.getElementById('nanobanana-local-size-custom');
            if (c) c.style.display = sizeSel.value === 'custom' ? 'inline' : 'none';
        });
        this.renderLocalSelect();
        this.applyModeUi();
        this.loadSamplerOptions();
        this.initSeedControls();
    }

    // シード設定（ローカル専用。MOSS-Imageタブと同じ ランダム/固定/生成ごとに+1 ＋「このシードを固定」）
    initSeedControls() {
        const modeEl = document.getElementById('nanobanana-seed-mode');
        const seedEl = document.getElementById('nanobanana-seed');
        if (!modeEl || !seedEl) return;
        this.lastSeed = null;
        modeEl.value = this.local.seedMode;
        seedEl.value = this.local.seed;
        const persist = () => {
            this.local.seedMode = modeEl.value;
            const v = parseInt(seedEl.value);
            this.local.seed = Number.isFinite(v) ? v : -1;
            saveLocalConfig(this.local);
        };
        modeEl.addEventListener('change', () => { this.updateSeedUi(); persist(); });
        seedEl.addEventListener('change', persist);
        document.getElementById('nanobanana-seed-keep')?.addEventListener('click', () => {
            if (this.lastSeed == null) return;
            modeEl.value = 'fixed';
            seedEl.value = this.lastSeed;
            this.updateSeedUi();
            persist();
        });
        this.updateSeedUi();
    }

    updateSeedUi() {
        const modeEl = document.getElementById('nanobanana-seed-mode');
        const seedEl = document.getElementById('nanobanana-seed');
        if (!modeEl || !seedEl) return;
        seedEl.disabled = modeEl.value === 'random';
        const keep = document.getElementById('nanobanana-seed-keep');
        if (keep) keep.disabled = this.lastSeed == null;
        const last = document.getElementById('nanobanana-seed-last');
        if (last) last.textContent = this.lastSeed == null ? '' : t('moss.seedLast', this.lastSeed);
    }

    // サンプラー/スケジューラの選択肢をComfyUIのKSamplerノード定義から取得（取得できなければ「既定」のみ）
    async loadSamplerOptions() {
        try {
            const info = (await (await fetch('/api/object_info/KSampler')).json())?.KSampler?.input?.required;
            const fill = (id, list) => {
                const sel = document.getElementById(id);
                if (!sel || !Array.isArray(list)) return;
                list.forEach(v => { const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); });
            };
            fill('nanobanana-local-sampler', info?.sampler_name?.[0]);
            fill('nanobanana-local-scheduler', info?.scheduler?.[0]);
        } catch (e) {
            console.warn('[Nanobanana+] sampler list unavailable:', e);
        }
    }

    isLocal() { return this.local.mode === 'local'; }

    /** I2I入力の上限。ローカルで画像入力が複数あるワークフロー（Qwen Image 2.1 など）はその数、それ以外は既定の14 */
    maxI2I() { return this.isLocal() && this.localMax ? this.localMax : this.MAX_I2I; }

    /** 選択中のローカルワークフローの画像入力の上限を調べて、画像グリッドに反映する（取得できなければ既定のまま） */
    async refreshLocalMax() {
        const cur = this.isLocal() ? this.getSelectedLocal() : null;
        if (cur && !this.localMaxCache.has(cur.file)) {
            try {
                const r = await fetch(`/api/wfm/workflows/raw?filename=${encodeURIComponent(cur.file)}`);
                if (r.ok) this.localMaxCache.set(cur.file, maxImageSlots(await r.json()));
            } catch { /* 無視 */ }
        }
        if (cur && (!this.isLocal() || this.getSelectedLocal()?.file !== cur.file)) return;   // 調べている間に切り替わった
        this.localMax = cur ? (this.localMaxCache.get(cur.file) ?? null) : null;
        this.renderI2IGrid();
    }

    getSelectedLocal() {
        return this.local.entries.find(e => e.id === this.local.selected) || this.local.entries[0] || null;
    }

    applyModeUi() {
        const tab = document.getElementById('nanobanana-tab');
        if (tab) tab.dataset.mode = this.local.mode;
        this.refreshLocalMax();
        const ctl = document.getElementById('nanobanana-local-controls');
        if (ctl) ctl.style.display = this.isLocal() ? 'inline-flex' : 'none';
        refreshTranslateButtons();
    }

    renderLocalSelect() {
        const sel = document.getElementById('nanobanana-local-select');
        if (!sel) return;
        sel.innerHTML = '';
        if (!this.local.entries.length) {
            const o = document.createElement('option');
            o.value = '';
            o.textContent = t('nb.localNone');
            sel.appendChild(o);
            return;
        }
        this.local.entries.forEach(e => {
            const o = document.createElement('option');
            o.value = e.id;
            o.textContent = e.label;
            o.title = e.file;
            sel.appendChild(o);
        });
        const cur = this.getSelectedLocal();
        this.local.selected = cur.id;
        sel.value = cur.id;
    }

    // ⚙ ローカルワークフローの登録・削除ダイアログ
    async openLocalSettings() {
        if (document.getElementById('nanobanana-local-dialog')) return;
        const overlay = document.createElement('div');
        overlay.id = 'nanobanana-local-dialog';
        overlay.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,0.6); z-index:10000; display:flex; align-items:center; justify-content:center;';
        const box = document.createElement('div');
        box.style.cssText = 'background:#222; color:#eee; border:1px solid #555; border-radius:6px; padding:16px; width:min(560px, 92vw); max-height:80vh; overflow:auto; box-sizing:border-box;';
        overlay.appendChild(box);

        const close = () => { overlay.remove(); this.renderLocalSelect(); this.refreshApiKey(); this.localMaxCache.clear(); this.refreshLocalMax(); };
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

        const files = await fetchWorkflowFilenames();

        const render = () => {
            box.innerHTML = '';
            const h = document.createElement('div');
            h.textContent = t('nb.localSettingsHeading');
            h.style.cssText = 'font-weight:bold; font-size:14px; margin-bottom:6px;';
            box.appendChild(h);
            const desc = document.createElement('div');
            desc.textContent = t('nb.localSettingsDesc');
            desc.style.cssText = 'font-size:12px; color:#aaa; margin-bottom:10px;';
            box.appendChild(desc);

            // 登録済み一覧
            this.local.entries.forEach(e => {
                const row = document.createElement('div');
                row.style.cssText = 'display:flex; align-items:center; gap:6px; margin-bottom:4px; padding:4px 6px; background:#2c2c2c; border-radius:3px;';
                const name = document.createElement('span');
                name.textContent = e.label;
                name.style.cssText = 'font-weight:bold; min-width:130px;';
                const file = document.createElement('span');
                file.textContent = e.file;
                file.style.cssText = 'flex:1; font-size:11px; color:#999; word-break:break-all;';
                const del = document.createElement('button');
                del.className = 'btn small danger';
                del.textContent = t('nb.localDelete');
                del.addEventListener('click', () => {
                    this.local.entries = this.local.entries.filter(x => x.id !== e.id);
                    if (this.local.selected === e.id) this.local.selected = this.local.entries[0]?.id || '';
                    saveLocalConfig(this.local);
                    render();
                });
                row.append(name, file, del);
                box.appendChild(row);
            });

            // 追加フォーム
            const form = document.createElement('div');
            form.style.cssText = 'display:flex; gap:6px; margin-top:10px; flex-wrap:wrap;';
            const label = document.createElement('input');
            label.type = 'text';
            label.className = 'comfyui-input';
            label.placeholder = t('nb.localLabelPlaceholder');
            label.style.cssText = 'flex:1; min-width:140px;';
            const wf = document.createElement('select');
            wf.className = 'comfyui-select';
            wf.style.cssText = 'flex:2; min-width:200px;';
            if (!files.length) {
                const o = document.createElement('option');
                o.value = '';
                o.textContent = t('nb.localNoWfList');
                wf.appendChild(o);
            }
            files.forEach(f => {
                const o = document.createElement('option');
                o.value = f;
                o.textContent = f;
                wf.appendChild(o);
            });
            const add = document.createElement('button');
            add.className = 'btn small primary';
            add.textContent = t('nb.localAdd');
            add.addEventListener('click', () => {
                const lb = label.value.trim();
                if (!lb || !wf.value) { alert(t('nb.localNeedLabel')); return; }
                const id = `l${Date.now().toString(36)}`;
                this.local.entries.push({ id, label: lb, file: wf.value });
                if (!this.local.selected) this.local.selected = id;
                saveLocalConfig(this.local);
                render();
            });
            form.append(label, wf, add);
            box.appendChild(form);

            const foot = document.createElement('div');
            foot.style.cssText = 'text-align:right; margin-top:12px;';
            const closeBtn = document.createElement('button');
            closeBtn.className = 'btn small secondary';
            closeBtn.textContent = t('nb.localClose');
            closeBtn.addEventListener('click', close);
            foot.appendChild(closeBtn);
            box.appendChild(foot);
        };
        render();
        document.body.appendChild(overlay);
    }

    // ネイティブ方式では出力PNGに設定が埋め込まれるため、履歴記録のUIは不要
    applyEngineUi() {
        const native = this.engine === 'comfyui';
        const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
        show('nanobanana-model', !native);
        show('nanobanana-model-native', native);
        show('nanobanana-history-auto-field', !native);
        show('nanobanana-history-record-btn', !native);
        this.applyModelUi();
    }

    // モデルごとの選択肢: 8K と思考レベルは Gemini API 経由の gemini-nano-banana-3 だけ
    applyModelUi() {
        const modelSel = document.getElementById('nanobanana-model');
        if (modelSel && !modelSel.dataset.nbModelBound) {
            modelSel.dataset.nbModelBound = '1';
            modelSel.addEventListener('change', () => this.applyModelUi());
        }
        const caps = nanobananaModelCaps(this.engine === 'comfyui' ? '' : modelSel?.value);
        const field = document.getElementById('nanobanana-thinking-field');
        if (field) field.style.display = caps.thinking ? '' : 'none';
        const opField = document.getElementById('nanobanana-nb3-op-field');
        if (opField) opField.style.display = caps.ops ? '' : 'none';
        this.updateMaskUi();
        const sizeSel = document.getElementById('nanobanana-image-size');
        const opt8k = sizeSel?.querySelector('option[value="8K"]');
        if (opt8k) {
            opt8k.disabled = !caps.size8k;
            if (!caps.size8k && sizeSel.value === '8K') sizeSel.value = '4K';
        }
    }

    // マスク編集の欄。マスクは I2I の1枚目の画像に付ける（画像を消せばマスクも消える）
    updateMaskUi() {
        const row = document.getElementById('nanobanana-mask-row');
        const op = document.getElementById('nanobanana-nb3-op');
        if (!row || !op) return;
        if (!op.dataset.nbMaskBound) {
            op.dataset.nbMaskBound = '1';
            op.addEventListener('change', () => this.updateMaskUi());
            document.getElementById('nanobanana-mask-edit-btn')?.addEventListener('click', () => this.editMask());
        }
        const caps = nanobananaModelCaps(this.engine === 'comfyui' ? '' : document.getElementById('nanobanana-model')?.value);
        row.style.display = caps.ops && op.value === 'mask' ? '' : 'none';
        const status = document.getElementById('nanobanana-mask-status');
        if (status) status.textContent = t(this.i2iImages[0]?.mask ? 'nb.maskSet' : 'nb.maskUnset');
    }

    async editMask() {
        const img = this.i2iImages[0];
        if (!img) { alert(t('nb.maskNeedsImage')); return; }
        try {
            const mask = await openMaskEditor(img.b64, img.mask);
            if (mask !== undefined) img.mask = mask;
        } catch (e) {
            alert(t('common.errorPrefix', e.message));
        }
        this.updateMaskUi();
    }

    /** Image タブのマスクから: 画像とマスクを I2I の1枚目に入れ、NB3 の「マスク編集」に切り替えて開く。
     *  今の設定や画像が変わるときは先に確認し、やめたら false を返す */
    async openMaskEdit(dataUrl, mask) {
        const notes = [];
        if (this.i2iImages.length) notes.push(t('nb.maskSendReplace'));
        if (this.engine === 'comfyui') notes.push(t('nb.maskSendEngine'));
        if (notes.length && !confirm(`${notes.join('\n')}\n\n${t('nb.maskSendConfirm')}`)) return false;

        if (this.isLocal()) {
            const cloud = document.querySelector('input[name="nanobanana-mode"][value="cloud"]');
            cloud.checked = true;
            cloud.dispatchEvent(new Event('change'));
        }
        if (this.engine === 'comfyui') setNanobananaEngine('gemini');
        document.getElementById('nanobanana-model').value = 'gemini-nano-banana-3';
        document.getElementById('nanobanana-nb3-op').value = 'mask';
        this.applyModelUi();
        this.i2iImages[0] = { b64: dataUrl, mime: 'image/png', mask };
        this.renderI2IGrid();

        document.querySelector('[data-nanobanana-subtab="prompt"]')?.click();
        await switchTab('nanobanana');
        document.getElementById('nanobanana-progress-text').textContent = t('nb.maskSent');
        document.getElementById('nanobanana-prompt')?.focus();
        return true;
    }

    restoreHistoryAutoSetting() {
        const checkbox = document.getElementById('nanobanana-history-auto');
        if (!checkbox) return;
        try { checkbox.checked = localStorage.getItem(HISTORY_AUTO_KEY) === '1'; } catch { /* 無視 */ }
        checkbox.addEventListener('change', () => {
            try { localStorage.setItem(HISTORY_AUTO_KEY, checkbox.checked ? '1' : '0'); } catch { /* 無視 */ }
        });
    }

    async refreshApiKey() {
        if (this.isLocal()) {
            const cur = this.getSelectedLocal();
            this.updateStatus(cur ? 'connected' : 'disconnected', cur ? t('nb.localStatus', cur.label) : t('nb.localNoWorkflow'));
            return;
        }
        const { connected, text } = await checkNanobananaKeyStatus();
        if (this.isLocal()) return;   // 確認中にローカルへ切り替えられた場合は古い結果で上書きしない
        this.updateStatus(connected ? 'connected' : 'disconnected', text);
    }

    updateStatus(status, text) {
        this.status = status;
        const label = document.getElementById('nanobanana-status-label');
        if (label) {
            label.textContent = text;
            label.className = `comfyui-status ${status}`;
        }
    }

    bindEvents() {
        // タブ切り替え
        document.querySelectorAll('[data-nanobanana-subtab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const subtab = btn.dataset.nanobananaSubtab;
                document.querySelectorAll('[data-nanobanana-subtab]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                document.querySelectorAll('#nanobanana-tab .comfyui-subtab-content').forEach(c => c.style.display = 'none');
                document.getElementById(`nanobanana-subtab-${subtab}`).style.display = 'block';
                if (subtab === 'history') this.loadHistory();
            });
        });

        // 履歴
        document.getElementById('nanobanana-history-refresh-btn')?.addEventListener('click', () => this.loadHistory());
        document.getElementById('nanobanana-history-record-btn')?.addEventListener('click', () => this.recordHistory());

        // APIキー再読込
        document.getElementById('nanobanana-refresh-key-btn')?.addEventListener('click', () => this.refreshApiKey());

        // I2I ファイル選択（複数対応）
        document.getElementById('nanobanana-i2i-file')?.addEventListener('change', (e) => this.handleI2IFiles(e));
        document.getElementById('nanobanana-i2i-clear-all-btn')?.addEventListener('click', () => this.clearAllI2I());

        // I2I グリッドへのドラッグ&ドロップ
        const grid = document.getElementById('nanobanana-i2i-grid');
        if (grid) {
            grid.addEventListener('dragover', (e) => {
                if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    grid.style.outline = '2px solid var(--accent-primary, #0077ff)';
                    grid.style.outlineOffset = '-2px';
                }
            });
            grid.addEventListener('dragleave', (e) => {
                if (!grid.contains(e.relatedTarget)) {
                    grid.style.outline = '';
                    grid.style.outlineOffset = '';
                }
            });
            grid.addEventListener('drop', (e) => {
                e.preventDefault();
                grid.style.outline = '';
                grid.style.outlineOffset = '';
                const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
                if (files.length) this.addI2IFiles(files);
            });
        }

        // 生成ボタン
        document.getElementById('nanobanana-generate-btn')?.addEventListener('click', () => this.generate());

        // コマに挿入ボタン
        document.getElementById('nanobanana-insert-btn')?.addEventListener('click', () => this.insertToPanel());
        // レイヤー分解の結果を Image タブで開く
        document.getElementById('nanobanana-open-layers-btn')?.addEventListener('click', () => this.openLayerSetInImageTab());
        document.getElementById('nanobanana-svg-insert-btn')?.addEventListener('click', () => this.insertSvgToPanel());
        document.getElementById('nanobanana-svg-download-btn')?.addEventListener('click', () => this.downloadSvg());
    }

    // 直近の結果がレイヤー分解のときだけ「Imageタブでレイヤーとして開く」、SVGモードのときだけ「コマにSVGで挿入／SVGを保存」を出す
    updateLayerSetUi() {
        const row = document.getElementById('nanobanana-open-layers-row');
        if (row) row.style.display = this.lastLayerSet?.layers.length ? '' : 'none';
        const svgRow = document.getElementById('nanobanana-svg-row');
        if (svgRow) svgRow.style.display = this.lastSvg ? 'flex' : 'none';
    }

    // SVGモードの結果を、選択中のコマ（またはオーバーレイ）にベクターのままグループとして挿入する
    async insertSvgToPanel() {
        if (!this.lastSvg) return;
        if (!state.selectedPanelId && !state.selectedOverlay) {
            alert(t('nb.selectTargetPanel'));
            return;
        }
        const mb = this.lastSvg.text.length / (1024 * 1024);
        // 絵の部分が画像で埋め込まれたSVGは数MBになり、作品データが重くなる
        if (mb > 2 && !confirm(t('nb.svgLarge', mb.toFixed(1)))) return;
        try {
            const assetSvg = buildSvgAssetForPanel(this.lastSvg.text, this.lastSvg.name);
            await insertGroupAsset(assetSvg);
        } catch (e) {
            console.error('SVG insert error:', e);
            alert(t('common.errorPrefix', e.message));
        }
    }

    downloadSvg() {
        if (!this.lastSvg) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([this.lastSvg.text], { type: 'image/svg+xml' }));
        a.download = this.lastSvg.name || 'nanobanana.svg';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    async openLayerSetInImageTab() {
        const set = this.lastLayerSet;
        if (!set?.layers.length) return;
        if (!window._ccImageTab) { alert(t('asset.imageTabNotInitialized')); return; }
        await switchTab('image');
        await window._ccImageTab.openLayerSet(set);
    }

    // 複数ファイル読み込み（ファイル選択input用）
    handleI2IFiles(e) {
        const files = Array.from(e.target.files);
        e.target.value = '';
        this.addI2IFiles(files);
    }

    // 複数ファイルをi2iImagesに追加（ファイル選択・ドロップ共通）
    addI2IFiles(files) {
        if (!files.length) return;

        const remaining = this.maxI2I() - this.i2iImages.length;
        if (remaining <= 0) {
            alert(t('nb.maxImagesReached', this.maxI2I()));
            return;
        }
        const toLoad = files.slice(0, remaining);
        if (files.length > remaining) {
            alert(t('nb.maxImagesTruncated', this.maxI2I(), remaining));
        }

        let loaded = 0;
        toLoad.forEach(file => {
            const reader = new FileReader();
            reader.onload = (ev) => {
                const b64 = ev.target.result;
                const mime = file.type || 'image/png';
                this.i2iImages.push({ b64, mime });
                loaded++;
                if (loaded === toLoad.length) {
                    this.renderI2IGrid();
                }
            };
            reader.readAsDataURL(file);
        });
    }

    // 特定インデックスの画像を削除
    removeI2IImage(idx) {
        this.i2iImages.splice(idx, 1);
        this.renderI2IGrid();
    }

    // 全クリア
    clearAllI2I() {
        this.i2iImages = [];
        this.renderI2IGrid();
    }

    // グリッドを再描画
    renderI2IGrid() {
        const grid = document.getElementById('nanobanana-i2i-grid');
        const countEl = document.getElementById('nb-i2i-count');
        if (!grid) return;

        grid.innerHTML = '';
        const count = this.i2iImages.length;
        if (countEl) countEl.textContent = `(${count}/${this.maxI2I()})`;
        this.updateMaskUi();

        this.i2iImages.forEach((img, idx) => {
            const cell = document.createElement('div');
            cell.style.cssText = 'position:relative; width:100%; height:100%; background:#222; border:1px solid #444; border-radius:3px; overflow:hidden; cursor:default;';

            const thumb = document.createElement('img');
            thumb.src = img.b64;
            thumb.style.cssText = 'width:100%; height:100%; object-fit:contain; display:block; background:#111; transition:transform 0.15s ease;';
            // ホバーで拡大（セル内でfitして全体確認）
            thumb.addEventListener('mouseenter', () => { thumb.style.objectFit = 'contain'; });
            cell.appendChild(thumb);

            const delBtn = document.createElement('button');
            delBtn.textContent = '✕';
            delBtn.title = t('common.delete');
            delBtn.style.cssText = 'position:absolute; top:2px; right:2px; width:18px; height:18px; padding:0; font-size:10px; line-height:18px; text-align:center; background:rgba(0,0,0,0.7); color:#fff; border:none; border-radius:2px; cursor:pointer;';
            delBtn.addEventListener('click', () => this.removeI2IImage(idx));
            cell.appendChild(delBtn);

            // スロット番号バッジ
            const badge = document.createElement('span');
            badge.textContent = idx + 1;
            badge.style.cssText = 'position:absolute; bottom:2px; left:3px; font-size:9px; color:#ccc; background:rgba(0,0,0,0.5); padding:0 2px; border-radius:2px; pointer-events:none;';
            cell.appendChild(badge);

            grid.appendChild(cell);
        });

        // 空スロットを12個まで表示
        for (let i = count; i < this.maxI2I(); i++) {
            const empty = document.createElement('div');
            empty.style.cssText = 'width:100%; height:100%; background:#1a1a1a; border:1px dashed #333; border-radius:3px;';
            grid.appendChild(empty);
        }
    }

    async generate() {
        if (this.isLocal()) return this.generateLocal();
        if (this.status !== 'connected') {
            alert(t('nb.apiKeyMissing'));
            return;
        }

        const prompt = document.getElementById('nanobanana-prompt').value;
        const model = document.getElementById('nanobanana-model').value;
        const caps = nanobananaModelCaps(model);
        // NB3 の機能（Gemini API方式のみ）: transparent / layers / svg / upscale / mask
        const op = (this.engine !== 'comfyui' && caps.ops) ? (document.getElementById('nanobanana-nb3-op')?.value || '') : '';
        // 拡大は文字の指示を使わない。レイヤー分解はI2I画像があれば指示なしでよい（サーバー側で既定の指示を入れる）
        const promptOptional = op === 'upscale' || (op === 'layers' && this.i2iImages.length > 0);
        if (!prompt && !promptOptional) {
            alert(t('nb.promptRequired'));
            return;
        }
        if (this.engine === 'comfyui') return this.generateNative(prompt);
        if (op === 'upscale' && !this.i2iImages.length) {
            alert(t('nb.opNeedsImage'));
            return;
        }
        if (op === 'mask' && !this.i2iImages[0]?.mask) {
            alert(t(this.i2iImages.length ? 'nb.maskNeedsPaint' : 'nb.maskNeedsImage'));
            return;
        }

        const negative = document.getElementById('nanobanana-negative').value;
        const resolution = document.getElementById('nanobanana-resolution').value;
        const [width, height] = resolution.split('x').map(Number);
        let imageSize = document.getElementById('nanobanana-image-size')?.value;
        if (op === 'upscale' && !['2K', '4K', '8K'].includes(imageSize)) imageSize = '2K';   // 拡大先は2K以上
        if (op === 'layers' || op === 'svg') imageSize = '';   // svg_layering は出力解像度を指定しない（実測で通った形）
        // レイヤー分解・SVG・拡大は1回分だけ（サーバー側でも1に固定）
        const batchSize = (op === 'layers' || op === 'svg' || op === 'upscale') ? 1 : (parseInt(document.getElementById('nanobanana-batch-size').value) || 1);
        const seed = -1;   // シード設定はローカル専用（Gemini APIにはシードが送られず、ネイティブ経路でもキャッシュキーにしか使われない）
        const thinkingLevel = caps.thinking ? (document.getElementById('nanobanana-thinking')?.value || '') : '';
        // 8K は1枚 約$0.34（2026-12時点のGemini API料金）と高いため、生成前に確認する
        if (imageSize === '8K' && !confirm(t('nb.confirm8k', batchSize, (0.34 * batchSize).toFixed(2)))) return;

        const btn = document.getElementById('nanobanana-generate-btn');
        const progress = document.getElementById('nanobanana-progress-text');

        btn.disabled = true;
        progress.textContent = t('nb.generating');

        try {
            const payload = {
                model: model,
                prompt: prompt,
                negative_prompt: negative,
                width: width,
                height: height,
                num_images: batchSize,
                seed: seed === -1 ? Math.floor(Math.random() * 1000000) : seed
            };
            if (imageSize) payload.image_size = imageSize;
            if (thinkingLevel) payload.thinking_level = thinkingLevel;
            if (op === 'transparent') payload.background = 'transparent';
            // SVGモードもAPI上はレイヤー分解と同じ task。違いは結果の扱い（ラスターに分けず、SVGをそのまま使う）
            if (op === 'layers' || op === 'svg') payload.task = 'svg_layering';
            if (op === 'upscale') payload.task = 'upscale';

            // I2I: 複数画像を配列で送る
            if (this.i2iImages.length > 0) {
                payload.images = this.i2iImages.map(img => ({
                    data: img.b64,
                    mime: img.mime
                }));
            }

            // マスク編集: 1枚目を元画像として、同じ大きさの白黒マスクと一緒に送る。2枚目以降は参照画像
            let maskReq = null;
            if (op === 'mask') {
                maskReq = await buildMaskRequest(this.i2iImages[0].b64, this.i2iImages[0].mask);
                payload.images[0] = maskReq.base;
                payload.mask = maskReq.mask;
                payload.width = maskReq.layout.W;
                payload.height = maskReq.layout.H;
            }
            const keepOutside = document.getElementById('nanobanana-mask-keep')?.checked !== false;

            const data = await requestNanobananaGenerateRaw(payload, { allowEmpty: op === 'layers' || op === 'svg' });
            let images = data.images || [];
            if (maskReq) {
                images = await Promise.all(images.map(b64 => applyMaskResult(_normalizeNanobananaImage(b64).dataUrl, maskReq, keepOutside)));
            }

            progress.textContent = t('nb.saving');
            this.generatedImages = [];
            this.lastLayerSet = null;
            this.lastSvg = null;
            const savedNames = [];

            for (let i = 0; i < images.length; i++) {
                const { url, dataUrl } = await saveNanobananaImageAndMaybeEagle(images[i], `nanobanana_${op ? op + '_' : ''}${i}`);
                this.generatedImages.push({ url, b64: dataUrl });
                savedNames.push(url.split('/').pop());
            }

            // レイヤー分解: SVG本体を cc_nanobanana に保存し、レイヤーごとに透過PNGへ書き出して結果に並べる
            if ((op === 'layers' || op === 'svg') && data.svgs?.length) {
                const svgName = `nanobanana_${op}_${Date.now()}.svg`;
                await _saveNanobananaImageToServer(data.svgs[0], svgName);
                savedNames.push(svgName);
            }
            if (op === 'svg') {
                if (!data.svgs?.length) throw new Error(t('nb.svgNoResult'));
                this.lastSvg = { text: decodeBase64Utf8(data.svgs[0]), name: savedNames[savedNames.length - 1] };
            }
            if (op === 'layers' && data.svgs?.length) {
                const svgName = savedNames[savedNames.length - 1];
                const set = await splitLayeredSvg(decodeBase64Utf8(data.svgs[0]));
                set.name = svgName.replace(/\.svg$/, '');
                this.lastLayerSet = set;
                for (const l of set.layers) this.generatedImages.push({ url: l.dataUrl, b64: l.dataUrl, label: l.name });
            }
            if (op === 'svg' && !this.generatedImages.length) {
                // プレビューPNGが付かなかったときは、SVGを描いてプレビュー代わりにする
                const { width: w, height: h } = svgCanvasSize(this.lastSvg.text);
                const png = await svgStringToPngDataUrl(this.lastSvg.text, w, h);
                this.generatedImages.push({ url: png, b64: png });
            }
            if (!this.generatedImages.length) throw new Error(t('nb.noImagesGenerated'));
            this.updateLayerSetUi();

            this.lastGenerationMeta = {
                engine: 'gemini', model, width: payload.width, height: payload.height, image_size: imageSize || '', seed: payload.seed,
                ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
                ...(payload.background ? { background: payload.background } : {}),
                ...(payload.task || maskReq ? { task: payload.task || 'mask_edit' } : {}),
                prompt, negative_prompt: negative,
                filenames: savedNames,
            };
            const recordBtn = document.getElementById('nanobanana-history-record-btn');
            if (recordBtn) recordBtn.disabled = false;
            if (document.getElementById('nanobanana-history-auto')?.checked) {
                this.recordHistory({ silent: true });
            }

            this.showResult(0);
            progress.textContent = t('common.done');

            // ギャラリーを更新
            if (typeof loadGalleryImages === 'function') loadGalleryImages();

        } catch (e) {
            console.error('Generation error:', e);
            alert(t('common.errorPrefix', e.message));
            progress.textContent = t('nb.generationErrorStatus');
        } finally {
            btn.disabled = false;
        }
    }

    // ローカル（Workflow Studio経由のImage Editワークフロー）での生成。I2I入力画像はワークフロー内の
    // LoadImageノードへ1枚目から順に割り当てられる。結果はNanobananaと同じcc_nanobananaフォルダへ保存する。
    async generateLocal() {
        const cur = this.getSelectedLocal();
        if (!cur) {
            alert(t('nb.localNoWorkflow'));
            return;
        }
        const prompt = document.getElementById('nanobanana-prompt').value;
        if (!prompt) {
            alert(t('nb.promptRequired'));
            return;
        }
        const negative = document.getElementById('nanobanana-negative').value;
        const batchSize = Math.max(1, Math.min(4, parseInt(document.getElementById('nanobanana-batch-size').value) || 1));

        // 共通の基本設定（空欄/既定=ワークフローの値のまま）
        const numOrUndef = (id) => { const v = parseFloat(document.getElementById(id)?.value); return Number.isFinite(v) ? v : undefined; };
        const sizeSel = document.getElementById('nanobanana-local-size')?.value || '';
        let width, height;
        if (sizeSel === 'custom') {
            width = numOrUndef('nanobanana-local-width');
            height = numOrUndef('nanobanana-local-height');
        } else if (sizeSel) {
            [width, height] = sizeSel.split('x').map(Number);
        }
        const steps = numOrUndef('nanobanana-local-steps');
        const cfg = numOrUndef('nanobanana-local-cfg');
        const denoise = numOrUndef('nanobanana-local-denoise');
        const sampler_name = document.getElementById('nanobanana-local-sampler')?.value || undefined;
        const scheduler = document.getElementById('nanobanana-local-scheduler')?.value || undefined;
        // シード: ランダムはこちらで乱数を決めて固定値として渡す（直前のシードを表示・固定できるように）
        const seedMode = document.getElementById('nanobanana-seed-mode')?.value || 'random';
        const seedInput = parseInt(document.getElementById('nanobanana-seed')?.value);
        const baseSeed = (seedMode !== 'random' && Number.isFinite(seedInput) && seedInput >= 0)
            ? seedInput : Math.floor(Math.random() * 2 ** 32);

        const btn = document.getElementById('nanobanana-generate-btn');
        const progress = document.getElementById('nanobanana-progress-text');
        btn.disabled = true;

        try {
            // 設定タブ「プロンプト翻訳」で自動翻訳がオンなら、送る Positive/Negative だけ英語に訳す（入力欄はそのまま。失敗したら生成しない）
            const [promptTr, negativeTr] = await autoTranslateTexts([prompt, negative || ''],
                { onStart: () => { progress.textContent = t('pt.running'); } });
            const blobs = [];
            for (const img of this.i2iImages) blobs.push(await (await fetch(img.b64)).blob());

            this.generatedImages = [];
            this.lastLayerSet = null;   // レイヤー分解以外の結果では「レイヤーとして開く」を隠す
            this.lastSvg = null;
            for (let i = 0; i < batchSize; i++) {
                progress.textContent = batchSize > 1 ? `${t('nb.generating')} (${i + 1}/${batchSize})` : t('nb.generating');
                const seed = baseSeed + i;   // 枚数ごとに+1して同一画像を避ける
                const result = await sendMultiImageI2IToWorkflowStudio(blobs, { positive: promptTr, negative: negativeTr, width, height, steps, cfg, denoise, sampler_name, scheduler, seed }, cur.file);
                if (!result?.ok || !result.url) throw new Error(result?.message || t('nb.generateFailed'));
                if (i === 0 && result.slotCount != null && blobs.length > result.slotCount) {
                    alert(t('nb.localTruncated', result.usedImages, blobs.length, result.slotCount));
                }
                const dataUrl = await this.urlToBase64(result.url);   // WFSのblob: URLは一時参照のためdata URLへ変換して保存する
                const saved = await saveNanobananaImageAndMaybeEagle(dataUrl, `nanobanana_local_${i}`, ['comfyui-comic-creator', 'nanobanana', 'local']);
                this.generatedImages.push({ url: saved.url, b64: saved.dataUrl });
            }

            this.lastGenerationMeta = null;
            this.lastSeed = baseSeed;
            if (seedMode === 'increment') {
                document.getElementById('nanobanana-seed').value = baseSeed + batchSize;
                this.local.seed = baseSeed + batchSize;
                saveLocalConfig(this.local);
            }
            this.updateSeedUi();
            this.showResult(0);
            progress.textContent = t('common.done');
            if (typeof loadGalleryImages === 'function') loadGalleryImages();
        } catch (e) {
            console.error('Local generation error:', e);
            alert(t('common.errorPrefix', e.message));
            progress.textContent = t('nb.generationErrorStatus');
        } finally {
            btn.disabled = false;
        }
    }

    // ComfyUIネイティブノード（Nano Banana 2.1）経由の生成。結果はComfyUIのoutput/cc_nanobanana_native/へ
    // プロンプト・設定入りのPNGとして保存される（SaveImageの埋め込み）ため、history.jsonlへの記録は行わない。
    async generateNative(prompt) {
        const model = document.getElementById('nanobanana-model-native').value;
        const negative = document.getElementById('nanobanana-negative').value;
        const [width, height] = document.getElementById('nanobanana-resolution').value.split('x').map(Number);
        const imageSize = document.getElementById('nanobanana-image-size')?.value || '1K';
        const batchSize = parseInt(document.getElementById('nanobanana-batch-size').value) || 1;
        const seed = -1;   // シード設定はローカル専用（Gemini APIにはシードが送られず、ネイティブ経路でもキャッシュキーにしか使われない）

        const btn = document.getElementById('nanobanana-generate-btn');
        const progress = document.getElementById('nanobanana-progress-text');
        btn.disabled = true;
        progress.textContent = t('nb.generating');

        try {
            const payload = {
                model, prompt, negative_prompt: negative, width, height,
                num_images: batchSize, image_size: imageSize,
                seed: seed === -1 ? Math.floor(Math.random() * 1000000) : seed,
            };
            if (this.i2iImages.length > 0) {
                payload.images = this.i2iImages.map(img => ({ data: img.b64, mime: img.mime }));
            }
            const outputs = await requestNanobananaNativeGenerate(payload);

            this.generatedImages = [];
            this.lastLayerSet = null;   // レイヤー分解以外の結果では「レイヤーとして開く」を隠す
            this.lastSvg = null;
            for (const im of outputs) {
                const q = `filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder || '')}&type=${encodeURIComponent(im.type || 'output')}`;
                const url = `/api/view?${q}`;
                this.generatedImages.push({ url, b64: await this.urlToBase64(url) });
                if (_eagleSettings.autoSaveNanobanana) {
                    // Eagleは相対パスをプラグイン内ファイルとして扱うため、ComfyUIの/viewは絶対URLで渡す
                    saveToEagle(`${location.origin}${url}`, im.filename, ['comfyui-comic-creator', 'nanobanana', 'comfyui-native']);
                }
            }

            this.lastGenerationMeta = null;
            const recordBtn = document.getElementById('nanobanana-history-record-btn');
            if (recordBtn) recordBtn.disabled = true;

            this.showResult(0);
            progress.textContent = t('common.done');
        } catch (e) {
            console.error('Native generation error:', e);
            alert(t('common.errorPrefix', e.message));
            progress.textContent = t('nb.generationErrorStatus');
        } finally {
            btn.disabled = false;
        }
    }

    // 直近の生成パラメータを履歴ファイルへ記録する（基本設定の自動記録チェック・手動「履歴に記録」ボタン共通）
    async recordHistory({ silent = false } = {}) {
        if (!this.lastGenerationMeta) return;
        try {
            await appendNanobananaHistoryEntry(this.lastGenerationMeta);
            if (!silent) {
                const progress = document.getElementById('nanobanana-progress-text');
                if (progress) progress.textContent = t('nb.historyRecorded');
            }
        } catch (e) {
            console.error('History record error:', e);
            if (!silent) alert(t('nb.historyRecordFailed', e.message));
        }
    }

    // 履歴サブタブを開いた・更新ボタンを押したときに history.jsonl を読み込み、見やすいブロック形式に整形して表示する
    // （保存形式は1行1件のJSONだが、表示は従来どおり日時・設定・プロンプトをまとめたテキストにする）
    async loadHistory() {
        const content = document.getElementById('nanobanana-history-content');
        const pathEl = document.getElementById('nanobanana-history-path');
        if (!content) return;
        try {
            const { entries, path } = await fetchNanobananaHistory();
            content.value = entries.map(formatHistoryEntry).join('\n');
            content.scrollTop = content.scrollHeight;
            if (pathEl) pathEl.textContent = path;
        } catch (e) {
            console.error('History load error:', e);
            content.value = '';
            if (pathEl) pathEl.textContent = t('nb.historyLoadFailed', e.message);
        }
    }

    async urlToBase64(url) {
        const response = await fetch(url);
        const blob = await response.blob();
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }

    // index番目の生成結果をプレビュー表示する。2枚以上ある場合はサムネイル一覧を出し、選んだ画像が挿入対象になる
    showResult(index = 0) {
        if (!this.generatedImages.length) return;
        this.updateLayerSetUi();
        this.selectedResultIndex = Math.min(Math.max(0, index), this.generatedImages.length - 1);
        const img = document.getElementById('nanobanana-result-img');
        if (img) {
            img.src = this.generatedImages[this.selectedResultIndex].url;
            document.getElementById('nanobanana-insert-btn').disabled = false;
        }

        const thumbs = document.getElementById('nanobanana-result-thumbs');
        if (!thumbs) return;
        if (this.generatedImages.length < 2) {
            thumbs.style.display = 'none';
            thumbs.innerHTML = '';
            return;
        }
        thumbs.innerHTML = '';
        this.generatedImages.forEach((g, i) => {
            const th = document.createElement('img');
            th.src = g.url;
            th.className = 'comfyui-result-thumb' + (i === this.selectedResultIndex ? ' selected' : '');
            th.title = `${i + 1} / ${this.generatedImages.length}${g.label ? ` — ${g.label}` : ''}`;
            th.addEventListener('click', () => this.showResult(i));
            thumbs.appendChild(th);
        });
        thumbs.style.display = 'flex';
    }

    async insertToPanel() {
        if (!this.generatedImages.length) return;
        const currentImg = this.generatedImages[this.selectedResultIndex] || this.generatedImages[0]; // サムネイルで選択中の画像
        
        if (!state.selectedPanelId) {
            alert(t('nb.selectTargetPanel'));
            return;
        }

        // main.js の insertImage を活用
        const img = new Image();
        img.onload = async () => {
            await insertImage(currentImg.b64, img.width, img.height);
            console.log('Nanobanana image inserted');
        };
        img.src = currentImg.b64;
    }
}

// Nanobanana APIキーの設定状況を確認する（NanobananaManager.refreshApiKey()・
// 半自動マンガのNanobananaモーダル双方から利用する共通ロジック）。
async function checkNanobananaKeyStatus() {
    if (getNanobananaEngine() === 'comfyui') return checkNanobananaNativeStatus();   // 生成方式の設定に従う
    try {
        const response = await fetch('/api/ccc/nanobanana/key');
        const data = await response.json();
        if (data.status === 'ok') return { connected: true, text: t('nb.connected') };
        return { connected: false, text: t('nb.noApiKey') };
    } catch (e) {
        console.error('Failed to fetch Nanobanana key:', e);
        return { connected: false, text: t('nb.serverError') };
    }
}

// ComfyUIネイティブノード経路のCOMFY_API_KEY設定状況を確認する（キー本体は返らない）
async function checkNanobananaNativeStatus() {
    try {
        const response = await fetch('/api/ccc/nanobanana/native/status');
        const data = await response.json();
        if (data.status === 'ok') return { connected: true, text: t('nb.nativeConnected') };
        return { connected: false, text: t('nb.nativeNoKey') };
    } catch (e) {
        console.error('Failed to fetch native Nanobanana status:', e);
        return { connected: false, text: t('nb.serverError') };
    }
}

// ComfyUIネイティブノード経由で生成し、出力画像の情報（filename/subfolder/type）の配列を返す。
// エラー時はresolveBackendErrorで多言語化済みメッセージのErrorをthrowする。
async function requestNanobananaNativeGenerate(payload) {
    const response = await fetch('/api/ccc/nanobanana/native/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (data.status !== 'ok') {
        throw new Error(resolveBackendError(data.error_code, data.error_params) || data.message || t('nb.generateFailed'));
    }
    const images = data.images || [];
    if (images.length === 0) {
        throw new Error(t('nb.noImagesGenerated'));
    }
    return images;
}

// Nanobanana画像生成APIを呼び出し、base64画像文字列の配列を返す（NanobananaManager.generate()・
// 半自動マンガのNanobananaバッチ生成・Autoタブ 共通の入口）。生成方式の設定（getNanobananaEngine）に従い、
// ネイティブ方式ではComfyUIネイティブノードで生成して同じ「base64画像の配列」で返す（return_b64。
// 呼び出し側が自前の保存先へ保存する前提で、ComfyUIのoutputには残さない）。
// エラー時はresolveBackendErrorで多言語化済みメッセージのErrorをthrowする。
// Gemini APIの画像モデルごとの追加機能（2026-12-09 実測）。
// gemini-nano-banana-3: imageSize 8K と thinkingConfig.thinkingLevel（MINIMAL/MEDIUM/HIGH。LOWは400）に対応。
// ops: 背景透過・レイヤー分解（task svg_layering）・アップスケール（task upscale）。いずれも generateContent の imageConfig で指定できる。
function nanobananaModelCaps(model) {
    const nb3 = model === 'gemini-nano-banana-3';
    return { size8k: nb3, thinking: nb3, ops: nb3 };
}

// 生成APIを呼んで応答JSONをそのまま返す（images に加えて svgs などを使う呼び出し側用）。
// allowEmpty: images が空でもエラーにしない（レイヤー分解はSVGだけが返ることがあるため）
async function requestNanobananaGenerateRaw(payload, { allowEmpty = false } = {}) {
    const native = getNanobananaEngine() === 'comfyui';
    const response = await fetch(native ? '/api/ccc/nanobanana/native/generate' : '/api/ccc/nanobanana/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(native ? { ...payload, return_b64: true } : payload)
    });
    const data = await response.json();
    if (data.status !== 'ok') {
        throw new Error(resolveBackendError(data.error_code, data.error_params) || data.message || t('nb.generateFailed'));
    }
    if (!allowEmpty && !(data.images || []).length) {
        throw new Error(t('nb.noImagesGenerated'));
    }
    return data;
}

function svgRootSize(root) {
    const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const ok = vb.length === 4 && vb[2] > 0 && vb[3] > 0;
    return {
        x: ok ? vb[0] : 0, y: ok ? vb[1] : 0,
        width: Math.round(ok ? vb[2] : parseFloat(root.getAttribute('width')) || 1024),
        height: Math.round(ok ? vb[3] : parseFloat(root.getAttribute('height')) || 1024),
    };
}

function svgCanvasSize(svgText) {
    return svgRootSize(new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement);
}

// SVG文字列を <img> で描いてPNGのdataURLにする（<img> として描くのでスクリプト等は実行されない）
async function svgStringToPngDataUrl(svgString, width, height) {
    const url = URL.createObjectURL(new Blob([svgString], { type: 'image/svg+xml' }));
    try {
        const img = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error(t('nb.layersParseFailed')));
            i.src = url;
        });
        const c = document.createElement('canvas');
        c.width = width; c.height = height;
        c.getContext('2d').drawImage(img, 0, 0, width, height);
        return c.toDataURL('image/png');
    } finally {
        URL.revokeObjectURL(url);
    }
}

// SVGが @import する Google Fonts のCSSを、ページに <link> で読み込む（fonts.googleapis.com の css2 だけ）
function loadGoogleFontCss(url) {
    if (!/^https:\/\/fonts\.googleapis\.com\/css2\?[\w.:;@%=&+,-]+$/.test(url)) return;
    if ([...document.querySelectorAll('link[data-nb-svg-font]')].some(l => l.href === url)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    link.dataset.nbSvgFont = '1';
    document.head.appendChild(link);
}

const _SVG_NS = SVG_NS;

// レイアウトへインラインで入れるSVGの厳しめのサニタイズ（許可リスト方式、svg-sanitize.js）。既存の sanitizeSvgTree() は
// script/foreignObject・on*属性・javascript: で始まる href だけを消すため、<animate>/<set> による href の書き換えや
// 空白・制御文字を混ぜた javascript: を通してしまう。
function strictSanitizeSvg(root) {
    if (!sanitizeSvg(root)) throw new Error(t('nb.layersParseFailed'));
    return root;
}

function _isWhiteFill(v) {
    return /^(#fff|#ffffff|white)$/i.test((v || '').trim());
}

// 挿入先（選択中のコマ、またはオーバーレイ＝ページ全体）の範囲
function insertTargetBox() {
    const panel = !state.selectedOverlay && state.activePage?.panels?.find(p => p.id === state.selectedPanelId);
    if (panel?.points) return getBoundingBoxFromPoints(panel.points);
    if (panel?.width) return { x: panel.x, y: panel.y, width: panel.width, height: panel.height };
    const [x, y, width, height] = (getPanelLayerSvg()?.getAttribute('viewBox') || '0 0 21000 29700').split(/\s+/).map(Number);
    return { x, y, width, height };
}

// ルートの <svg> に書かれた塗り・線の指定（fill="none" stroke="black" など）。中身だけを取り出すと失われるため <g> へ移す
function copyRootPaint(root, g) {
    for (const a of [...root.attributes]) {
        if (!/^(xmlns|xml|aria-|data-|on)/.test(a.name) && !/^(viewBox|width|height|x|y|id|class|role|version|transform|preserveAspectRatio)$/.test(a.name)) g.setAttribute(a.name, a.value);
    }
}

// NB3 の SVG（task svg_layering）を、insertGroupAsset() に渡せる「アセットSVG」（viewBox＋g[data-group-id]）に整える。
// - レイアウトの保存は <defs> を持ち回らないため、<use href="#id"> を参照先の中身に置き換えて <defs> を外す
// - <style> はページ全体に効いてしまうため外す（@import の Google Fonts だけは <link> で読み込む）
// - 白い下地（最上位の <rect>、白い <rect> だけの layer-background）は外して、コマの絵の上に重ねられるようにする
// - コマ（またはオーバーレイ）の大きさの9割に収まるよう縮尺をかける（ページ座標は 1単位=0.01mm）
//   keepWhiteParts: 白い <rect> のうち、絵の全面を覆うものだけを外す（部品の白い四角は残す）
function buildSvgAssetForPanel(svgText, name, { keepWhiteParts = false } = {}) {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error(t('nb.layersParseFailed'));
    sanitizeSvgTree(root);
    root.querySelectorAll('style').forEach(st => {
        for (const m of st.textContent.matchAll(/@import\s+url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g)) loadGoogleFontCss(m[1]);
        st.remove();
    });
    for (let pass = 0; pass < 5 && root.querySelector('use'); pass++) {
        root.querySelectorAll('use').forEach(u => {
            const ref = u.getAttribute('href') || u.getAttribute('xlink:href') || '';
            const target = ref.startsWith('#') ? doc.getElementById(ref.slice(1)) : null;
            if (!target || target.contains(u)) { u.remove(); return; }
            const g = doc.createElementNS(_SVG_NS, 'g');
            for (const a of [...u.attributes]) {
                if (!/^(href|xlink:href|x|y|width|height|id)$/.test(a.name)) g.setAttribute(a.name, a.value);
            }
            const ux = parseFloat(u.getAttribute('x')) || 0, uy = parseFloat(u.getAttribute('y')) || 0;
            const tf = [g.getAttribute('transform') || '', (ux || uy) ? `translate(${ux},${uy})` : ''].join(' ').trim();
            if (tf) g.setAttribute('transform', tf);
            const c = target.cloneNode(true);
            c.removeAttribute('id');
            g.appendChild(c);
            u.replaceWith(g);
        });
    }
    root.querySelectorAll('defs').forEach(d => d.remove());
    strictSanitizeSvg(root);   // <use> の展開で持ち込まれた中身も含めて、展開後にもう一度かける
    const box = svgRootSize(root);
    const size = (el, k) => { const v = el.getAttribute(k) || '0'; return v.endsWith('%') ? parseFloat(v) / 100 * box[k] : parseFloat(v); };
    const isBackdrop = (el) => size(el, 'width') >= box.width * 0.98 && size(el, 'height') >= box.height * 0.98;
    for (const el of [...root.children]) {
        if (el.localName === 'rect' && _isWhiteFill(el.getAttribute('fill'))) { if (!keepWhiteParts || isBackdrop(el)) el.remove(); }
        else if (!keepWhiteParts && el.localName === 'g' && el.children.length && [...el.children].every(c => c.localName === 'rect' && _isWhiteFill(c.getAttribute('fill')))) el.remove();
    }
    if (!root.children.length) throw new Error(t('nb.svgNoResult'));

    const target = insertTargetBox();
    const sc = Math.min(target.width / box.width, target.height / box.height) * 0.9;

    const asset = doc.createElementNS(_SVG_NS, 'svg');
    asset.setAttribute('viewBox', `0 0 ${box.width * sc} ${box.height * sc}`);
    const group = doc.createElementNS(_SVG_NS, 'g');
    group.setAttribute('data-group-id', 'nb-svg');
    group.setAttribute('data-group-name', (name || 'SVG').replace(/\.svg$/, ''));
    const inner = doc.createElementNS(_SVG_NS, 'g');
    copyRootPaint(root, inner);
    inner.setAttribute('transform', `scale(${sc}) translate(${-box.x},${-box.y})`);
    for (const el of [...root.children]) {
        // グループ解除でパーツごとに分けたときの名前（layer-background 等）。id は挿入時に振り直されるため別属性に残す
        const id = el.getAttribute('id');
        if (id) el.setAttribute('data-ccc-part', id.slice(0, 40));
        inner.appendChild(el);
    }
    group.appendChild(inner);
    asset.appendChild(group);
    return asset;
}

// AIチャットのSVG（無害化済み）を、選択中のコマまたはオーバーレイの中央に入れる。
// レイアウトは <defs> を保存しないので、グラデーション・マスクなどを使う絵はベクターだと色や形が欠ける。その場合はPNGで入れる。
// @returns {Promise<'vector'|'image'>}
async function insertSvgToPanel(svgText, name) {
    const root = new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
    const needsDefs = !!root.querySelector('svg, symbol, textPath') || [...root.querySelectorAll('*')].some(el => [...el.attributes].some(a => /url\(/i.test(a.value)));
    if (!needsDefs) {
        root.querySelectorAll('[class]').forEach(el => el.removeAttribute('class'));   // レイアウトが使うクラス名と混ざらないように
        await insertGroupAsset(buildSvgAssetForPanel(new XMLSerializer().serializeToString(root), name, { keepWhiteParts: true }));
        return 'vector';
    }
    const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const w = vb[2] > 0 ? vb[2] : parseFloat(root.getAttribute('width')) || 1024;
    const h = vb[3] > 0 ? vb[3] : parseFloat(root.getAttribute('height')) || 1024;
    const px = 2048 / Math.max(w, h);
    const [pw, ph] = [Math.max(1, Math.round(w * px)), Math.max(1, Math.round(h * px))];
    root.setAttribute('width', pw);
    root.setAttribute('height', ph);
    const png = await svgStringToPngDataUrl(new XMLSerializer().serializeToString(root), pw, ph);
    const target = insertTargetBox();
    const sc = Math.min(target.width / pw, target.height / ph) * 0.9;
    const [width, height] = [pw * sc, ph * sc];
    if (!await insertImage(png, pw, ph, {}, { x: target.x + (target.width - width) / 2, y: target.y + (target.height - height) / 2, width, height })) {
        throw new Error(t('nb.selectTargetPanel'));
    }
    return 'image';
}

async function requestNanobananaGenerate(payload) {
    return (await requestNanobananaGenerateRaw(payload)).images;
}

function decodeBase64Utf8(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
}

// NB3 のレイヤー分解（task svg_layering）が返すSVGを、レイヤーごとの透過PNG（キャンバスと同じ大きさ）に分ける。
// 実測の構造: <defs> に人物などの <g id="subject-*"><image/></g>、本体は下から順に
// <rect>（白の下地）→ <g id="layer-background"><image/></g> → <g id="layer-*"><use href="#subject-*"/></g>。
// 文字が入る絵では <text> を含むこともあるため、自前で解釈せず「defs＋そのレイヤーだけ」のSVGをブラウザで描いて書き出す。
// SVGは <img> として描くのでスクリプト等は実行されない。下地の <rect> はレイヤーにしない。
// @returns {Promise<{width:number, height:number, layers:{name:string, dataUrl:string, blendMode:string}[]}>}
async function splitLayeredSvg(svgText) {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.nodeName !== 'svg') throw new Error(t('nb.layersParseFailed'));
    const { width, height } = svgRootSize(root);
    const ser = new XMLSerializer();
    const defs = [...root.children].filter(el => el.localName === 'defs').map(el => ser.serializeToString(el)).join('');
    const groups = [...root.children].filter(el => el.localName === 'g');
    if (!groups.length) throw new Error(t('nb.layersParseFailed'));
    const layers = [];
    for (const g of groups) {
        // mix-blend-mode: multiply 等はレイヤーの合成モードとして引き継ぎ、単体の描画からは外す
        const blend = (g.getAttribute('style') || '').match(/mix-blend-mode:\s*([\w-]+)/)?.[1] || '';
        const clone = g.cloneNode(true);
        if (blend) clone.setAttribute('style', (clone.getAttribute('style') || '').replace(/mix-blend-mode:\s*[\w-]+;?/, ''));
        const one = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${defs}${ser.serializeToString(clone)}</svg>`;
        layers.push({
            name: (g.getAttribute('id') || `layer-${layers.length + 1}`).replace(/^layer-/, ''),
            dataUrl: await svgStringToPngDataUrl(one, width, height),
            blendMode: ['multiply', 'screen', 'overlay', 'darken', 'lighten'].includes(blend) ? blend : 'source-over',
        });
    }
    return { width, height, layers };
}

// 生成履歴（history.jsonl、1行1件のJSON）をパース済みentriesとして取得する（Nanobananaタブの履歴サブタブ用）
async function fetchNanobananaHistory() {
    const response = await fetch('/api/ccc/nanobanana/history');
    const data = await response.json();
    if (data.status !== 'ok') throw new Error(data.message || 'failed');
    return { entries: data.entries || [], text: data.text || '', path: data.path || '' };
}

// 履歴1件を表示用のブロックテキストに整形する（手編集等で壊れた行はparse_error付きでそのまま表示）
function formatHistoryEntry(e) {
    if (e.parse_error) {
        return `==== (${e.line}行目: 解析エラー) ====\n${e.raw}\n`;
    }
    const lines = [`==== ${e.timestamp || ''} ====`];
    if (e.engine && e.engine !== 'gemini') lines.push(`エンジン: ${e.engine}`);
    if (e.model) lines.push(`モデル: ${e.model}`);
    let res = (e.width && e.height) ? `${e.width}x${e.height}` : '';
    if (e.image_size) res = res ? `${res} / 出力解像度: ${e.image_size}` : `出力解像度: ${e.image_size}`;
    if (res) lines.push(`解像度: ${res}`);
    if (e.thinking_level) lines.push(`思考レベル: ${e.thinking_level}`);
    if (e.background) lines.push(`背景: ${e.background}`);
    if (e.task) lines.push(`タスク: ${e.task}`);
    if (e.seed !== undefined && e.seed !== null && e.seed !== '') lines.push(`シード: ${e.seed}`);
    lines.push('ファイル:');
    (e.filenames || []).forEach(fn => lines.push(`  ${fn}`));
    lines.push(`Positive: ${e.prompt || ''}`);
    if (e.negative_prompt) lines.push(`Negative: ${e.negative_prompt}`);
    return lines.join('\n') + '\n';
}

// 生成1回分の記録をhistory.jsonlへ1行追記する
async function appendNanobananaHistoryEntry(entry) {
    const response = await fetch('/api/ccc/nanobanana/history/append', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
    });
    const data = await response.json();
    if (data.status !== 'ok') {
        throw new Error(resolveBackendError(data.error_code, data.error_params) || data.message || 'failed');
    }
}

// base64/data-URI文字列をdata URLへ正規化し、ファイル拡張子を判定する
// （マジックバイト方式。APIはPNGとは限らずJPEG等を返すため）。
function _normalizeNanobananaImage(b64) {
    let ext = '.png';
    if (!b64.startsWith('data:')) {
        let mime = 'image/png';
        if (b64.startsWith('/9j/'))        { mime = 'image/jpeg'; ext = '.jpg'; }
        else if (b64.startsWith('UklGR'))  { mime = 'image/webp'; ext = '.webp'; }
        else if (b64.startsWith('R0lGOD')) { mime = 'image/gif';  ext = '.gif'; }
        b64 = `data:${mime};base64,` + b64;
    } else {
        const m = b64.match(/^data:image\/(\w+)/);
        if (m) ext = m[1] === 'jpeg' ? '.jpg' : `.${m[1]}`;
    }
    return { dataUrl: b64, ext };
}

async function _saveNanobananaImageToServer(base64, filename) {
    const response = await fetch('/api/ccc/save-nanobanana-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64, filename: filename })
    });
    return await response.json();
}

/**
 * Nanobanana生成結果1枚を正規化・サーバー保存し、_eagleSettings.autoSaveNanobananaが
 * 有効な場合はEagleへも自動登録する（NanobananaManager.generate()・半自動マンガの
 * Nanobananaバッチ生成 双方から利用する共通処理）。
 * @param {string} rawB64 APIレスポンスの画像文字列（data URIまたは素のbase64）
 * @param {string} filenamePrefix ファイル名の先頭部分（例: 'nanobanana_0' / 'nanobanana_autocomic'）
 * @param {string[]} [tags]
 * @returns {Promise<{url: string, dataUrl: string}>}
 */
async function saveNanobananaImageAndMaybeEagle(rawB64, filenamePrefix, tags = ['comfyui-comic-creator', 'nanobanana']) {
    const { dataUrl, ext } = _normalizeNanobananaImage(rawB64);
    const filename = `${filenamePrefix}_${Date.now()}${ext}`;
    await _saveNanobananaImageToServer(dataUrl, filename);
    const url = `/ccc_nanobanana_output/${filename}`;
    if (_eagleSettings.autoSaveNanobanana) {
        saveToEagle(url, filename, tags);
    }
    return { url, dataUrl };
}

// 設定タブの「生成方式」。Nanobananaタブ側の選択欄と同じ設定（localStorage）を共有し、互いに連動する
function initNanobananaSettingsUi() {
    const sel = document.getElementById('settings-nanobanana-engine');
    if (!sel) return;
    const statusEl = document.getElementById('settings-nanobanana-engine-status');
    const refresh = async () => {
        sel.value = getNanobananaEngine();
        const { connected, text } = await checkNanobananaKeyStatus();
        if (statusEl) {
            statusEl.textContent = text;
            statusEl.style.color = connected ? 'var(--ok-text)' : 'var(--err-text)';
        }
    };
    sel.addEventListener('change', () => setNanobananaEngine(sel.value));
    window.addEventListener(ENGINE_EVENT, refresh);
    refresh();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initNanobananaSettingsUi);
else initNanobananaSettingsUi();

// 初期化
let nanobananaManager = null;
function initNanobananaTab() {
    if (!nanobananaManager) {
        nanobananaManager = new NanobananaManager();
    }
}

/** @returns {Promise<boolean>} 開いたら true（確認でやめたら false） */
function openNanobananaMaskEdit(dataUrl, mask) {
    initNanobananaTab();
    return nanobananaManager.openMaskEdit(dataUrl, mask);
}

export { initNanobananaTab, insertSvgToPanel, openNanobananaMaskEdit, requestNanobananaGenerate, saveNanobananaImageAndMaybeEagle, checkNanobananaKeyStatus, getNanobananaEngine, setNanobananaEngine };

// まだESM化されていない main/以下の classic <script> から呼べるようにするブリッジ
// （ESモジュール化移行中の一時措置。全分割ファイルのESM化が完了したら、
//  各呼び出し元をimport文に置き換えてこのブロックごと削除する）。
window.initNanobananaTab = initNanobananaTab;
