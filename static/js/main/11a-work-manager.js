// ============================================================
// 作品/ページ管理 分割ファイル (1/2): 作品管理(ページグループ単位の作品)
// 元 11-works.js（分割前）の行 1-691 に相当
// type="module" として読み込まれる（ESモジュール化 G5）。10-output-pages.js/11b-page-manager-tab.js/
// 06b-template-manager.js とは相互import（循環）。循環先シンボルの参照はすべて関数内部（呼び出し時点で
// 評価）に閉じているため安全。
// _workSelected はモジュールスコープに閉じており、11b-page-manager-tab.js から更新するための
// _setWorkSelected() セッターを新設した（00-db.jsの _setDb() と同じパターン）。
// 主なトップレベル定義: STOCK_GROUP,TRASH_GROUP,_BACKUP_DB_STORES,_BACKUP_FORMAT,_BACKUP_LS_KEYS,_adoptOrphanPagesToStock,_assetTmplExpandedGroups,_assetTmplSelected,_closeWorkCreateDialog,_getOrBuildPageThumb,_initWorkCreateDialog,_initWorkMgr,_openWorkCreateDialog,_renderGroupList,_reservedGroupNames,_scalePointsStr,_scaleSvgContentByWrap,_scaleSvgElementTree,_trashGroupLabel,_workBackupExport,_workBackupImport,_workCreate,_workDlgApplyPreset,_workDlgGetPreset,_workDlgRebuildPresetSelect,_workListTab,_workMeta,_workSelected,_workSetActive,_workSetListTab,_workSizePresetList,_workSizePresets,_workTimestampStr,_workUpdateActiveLabel,_workUpdateOpenBtn,closeActiveWork,insertTemplatePageToWork,openWork,renderAssetTemplateGrid,renderWorkList
// 未ESM化の外部依存（非moduleのグローバル関数はwindowプロパティとして自動的に見えるため、
// 呼び出し箇所は書き換えていない）:
//   state/switchTab/hidePose3DCanvas（01-state.js）, _escHtml（21-script-tab.js）,
//   _layerDrawState/_layerDrawDetachOverlay/_layerDrawUpdateToggle（17a-layer-draw-input.js）
// ============================================================

import { t } from '../i18n.js';
import { dbGet, dbPut, dbGetAll, dbGetAllPagesMeta, _dbPutRaw, svgTextToDataUrl } from './00-db.js';
import { updateTemplateSidePanel } from './02-assets.js';
import { _maskState, _maskSetEditing } from './04a-mask-core.js';
import { renderLayerPanel } from './04b-layer-panel-render.js';
import { _round2 } from './05-groups-move.js';
import { _prepareTemplateSvgDocForPage, _tmplResolveTemplateSvgForPage } from './06c-template-wizard.js';
import { loadPages, renderLayoutTab, renderPageSelector, renderPageThumbGrid, selectInitialLayer, switchActivePage, updateLayoutPageNav } from './07-pages.js';
import { _clearObjectSelection, updatePanelSelectDropdown } from './08-panels-images.js';
import { updateBalloonPanelSelect } from './09e-text-tool.js';
import { _activateOutputSubtab, _setOutputFilterGroup, renderOutputPageList } from './10-output-pages.js';
import { _pageMgrGroups, renderPageMgrGrid } from './11b-page-manager-tab.js';
import { _saveBlob, _pickSaveTarget } from './13-export-pdf-epub.js';
import { state, switchTab } from './01-state.js';
import { hidePose3DCanvas } from './23-pose3d-bridge.js';
import { hideVideoOverlay } from './27-video-bridge.js';
import { _layerDrawDetachOverlay, _layerDrawState, _layerDrawUpdateToggle } from './17a-layer-draw-input.js';
import { _tmplGroups } from './06b-template-manager.js';

// ==============================
// 作品管理（ページグループ単位の作品）
// ==============================

/**
 * 作品メタデータ管理（localStorage）
 * { workName: { width, height, createdAt } }
 * workName はページグループ名と1:1で対応する
 */
const _workMeta = {
    _data: null,

    load() {
        try { this._data = JSON.parse(localStorage.getItem('work_meta') || '{}'); }
        catch { this._data = {}; }
        return this._data;
    },
    save() { localStorage.setItem('work_meta', JSON.stringify(this._data)); },
    get data() { return this._data || this.load(); },

    get(name) { return this.data[name] || null; },
    set(name, meta) { this.data[name] = meta; this.save(); },
    remove(name) { delete this.data[name]; this.save(); },
};

/** 予約済みグループ: ゴミ箱（trashストアの内容を表示する仮想グループ。実グループとしては存在しない） */
const TRASH_GROUP = '__trash__';
// i18n.js（ESM化済み）の t() はモジュールの実行完了後にしか使えないため、
// このファイル（非module）の読み込み時点で即時評価すると実行順序次第でReferenceErrorになる。
// 呼び出し時に都度評価する関数にして、実行タイミングへの依存を無くす。
function _trashGroupLabel() { return t('page.trashLabel'); }
/** 予約済みグループ: stock（未整理ページの置き場。起動時に自動作成される実グループ。削除・リネーム不可） */
const STOCK_GROUP = 'stock';
/** グループ名として新規作成・リネームで使用禁止の予約名 */
function _reservedGroupNames() {
    return new Set([TRASH_GROUP, _trashGroupLabel(), 'ゴミ箱', 'Trash', '回收站', STOCK_GROUP]);
}

/** 作品一覧ペインで選択中の作品/グループ名（中央ペインのフィルタ） */
let _workSelected = null;
/** 11b-page-manager-tab.js から _workSelected を更新するためのセッター */
function _setWorkSelected(name) { _workSelected = name; }
/** 作品一覧ペインのアクティブタブ（'works' | 'groups'） */
let _workListTab = 'works';
/** アセットパネルのテンプレートタブで選択中のテンプレート名 */
let _assetTmplSelected = null;
/** アセットパネルのテンプレートタブで展開中のグループ名の集合（初期状態は空＝全グループ折りたたみ） */
const _assetTmplExpandedGroups = new Set();

function _workTimestampStr(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ------------------------------
// 作品新規作成ダイアログ（サイズプリセット）
// ------------------------------

/** 標準サイズプリセット（SVG座標単位 = mm×100 相当） */
// t() はモジュールの実行完了後にしか使えないため、読み込み時点で即時評価せず呼び出し時に都度構築する
function _workSizePresetList() {
    return [
        { name: t('page.presetA4Portrait'), width: 21000, height: 29700 },
        { name: t('page.presetA4Landscape'), width: 29700, height: 21000 },
        { name: t('page.presetB5Portrait'), width: 18200, height: 25700 },
        { name: t('page.presetB4Portrait'), width: 25700, height: 36400 },
        { name: t('page.presetA5Portrait'), width: 14800, height: 21000 },
        { name: t('page.presetSquare'), width: 21000, height: 21000 },
    ];
}

/** カスタムサイズプリセット（localStorage永続化） */
const _workSizePresets = {
    load() {
        try { return JSON.parse(localStorage.getItem('work_size_presets') || '[]'); }
        catch { return []; }
    },
    save(list) { localStorage.setItem('work_size_presets', JSON.stringify(list)); },
};

/** プリセットselectのvalue（std:n / custom:n）からプリセットを取得 */
function _workDlgGetPreset(value) {
    if (value?.startsWith('std:')) return _workSizePresetList()[parseInt(value.slice(4), 10)] || null;
    if (value?.startsWith('custom:')) return _workSizePresets.load()[parseInt(value.slice(7), 10)] || null;
    return null;
}

/** プリセットselectを再構築（標準＋カスタム＋直接入力） */
function _workDlgRebuildPresetSelect(selectedValue) {
    const sel = document.getElementById('work-dlg-preset');
    if (!sel) return;
    sel.innerHTML = '';
    _workSizePresetList().forEach((p, i) => {
        const opt = document.createElement('option');
        opt.value = `std:${i}`;
        opt.textContent = p.name;
        sel.appendChild(opt);
    });
    _workSizePresets.load().forEach((p, i) => {
        const opt = document.createElement('option');
        opt.value = `custom:${i}`;
        opt.textContent = `★ ${p.name} (${p.width}×${p.height})`;
        sel.appendChild(opt);
    });
    const customOpt = document.createElement('option');
    customOpt.value = 'custom';
    customOpt.textContent = t('page.presetCustomOption');
    sel.appendChild(customOpt);
    sel.value = (selectedValue && [...sel.options].some(o => o.value === selectedValue))
        ? selectedValue : 'std:0';
    _workDlgApplyPreset();
}

/** 選択中プリセットの値を幅・高さ欄に反映し、カスタム削除ボタンの表示を更新 */
function _workDlgApplyPreset() {
    const sel = document.getElementById('work-dlg-preset');
    const p = _workDlgGetPreset(sel?.value);
    if (p) {
        document.getElementById('work-dlg-width').value = p.width;
        document.getElementById('work-dlg-height').value = p.height;
    }
    const delBtn = document.getElementById('work-dlg-preset-delete');
    if (delBtn) delBtn.style.display = sel?.value.startsWith('custom:') ? '' : 'none';
}

function _openWorkCreateDialog() {
    const dlg = document.getElementById('work-create-dialog');
    if (!dlg) return;
    const nameInput = document.getElementById('work-dlg-name');
    if (nameInput) nameInput.value = '';
    _workDlgRebuildPresetSelect();
    dlg.style.display = 'flex';
    nameInput?.focus();
}

function _closeWorkCreateDialog() {
    const dlg = document.getElementById('work-create-dialog');
    if (dlg) dlg.style.display = 'none';
}

/** ダイアログのイベント登録（_initWorkMgr から1回だけ呼ぶ） */
function _initWorkCreateDialog() {
    document.getElementById('work-dlg-preset')?.addEventListener('change', _workDlgApplyPreset);

    // 幅・高さを直接編集したらプリセット選択をカスタムに切り替え
    ['work-dlg-width', 'work-dlg-height'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', () => {
            const sel = document.getElementById('work-dlg-preset');
            const p = _workDlgGetPreset(sel?.value);
            if (!p) return;
            const w = parseInt(document.getElementById('work-dlg-width')?.value, 10);
            const h = parseInt(document.getElementById('work-dlg-height')?.value, 10);
            if (p.width !== w || p.height !== h) {
                sel.value = 'custom';
                _workDlgApplyPreset();
            }
        });
    });

    // カスタムプリセット保存
    document.getElementById('work-dlg-preset-save')?.addEventListener('click', () => {
        const width = parseInt(document.getElementById('work-dlg-width')?.value, 10);
        const height = parseInt(document.getElementById('work-dlg-height')?.value, 10);
        if (!(width > 0 && height > 0)) { alert(t('page.msgInvalidSize')); return; }
        const name = prompt(t('page.promptPresetName'), `${width}×${height}`)?.trim();
        if (!name) return;
        const list = _workSizePresets.load();
        list.push({ name, width, height });
        _workSizePresets.save(list);
        _workDlgRebuildPresetSelect(`custom:${list.length - 1}`);
    });

    // カスタムプリセット削除
    document.getElementById('work-dlg-preset-delete')?.addEventListener('click', () => {
        const sel = document.getElementById('work-dlg-preset');
        if (!sel?.value.startsWith('custom:')) return;
        const idx = parseInt(sel.value.slice(7), 10);
        const list = _workSizePresets.load();
        if (!list[idx]) return;
        if (!confirm(t('page.confirmDeletePreset', list[idx].name))) return;
        list.splice(idx, 1);
        _workSizePresets.save(list);
        _workDlgRebuildPresetSelect();
    });

    // 作成・キャンセル・背景クリックで閉じる
    document.getElementById('work-dlg-create')?.addEventListener('click', async () => {
        const name = document.getElementById('work-dlg-name')?.value;
        const width = parseInt(document.getElementById('work-dlg-width')?.value, 10);
        const height = parseInt(document.getElementById('work-dlg-height')?.value, 10);
        if (!(width > 0 && height > 0)) { alert(t('page.msgInvalidSize')); return; }
        _closeWorkCreateDialog();
        await _workCreate(name, width, height);
    });
    document.getElementById('work-dlg-cancel')?.addEventListener('click', _closeWorkCreateDialog);
    document.getElementById('work-create-dialog')?.addEventListener('click', e => {
        if (e.target === e.currentTarget) _closeWorkCreateDialog();
    });
    // 作品名欄でEnter→作成
    document.getElementById('work-dlg-name')?.addEventListener('keydown', e => {
        if (e.key === 'Enter') document.getElementById('work-dlg-create')?.click();
    });
}

function _initWorkMgr() {
    _workMeta.load();

    // 予約済みグループ stock を常設（未整理ページの置き場）
    if (!_pageMgrGroups.data[STOCK_GROUP]) _pageMgrGroups.createGroup(STOCK_GROUP);
    // 無所属ページを stock へ収容（ページは必ず作品・stock・任意グループのいずれかに属する運用）
    _adoptOrphanPagesToStock();

    // 前回の作業対象作品を復元
    const lastWork = localStorage.getItem('active_work');
    if (lastWork && _workMeta.get(lastWork)) {
        const meta = _workMeta.get(lastWork);
        state.activeWork = { name: lastWork, width: meta.width, height: meta.height };
        _workSelected = lastWork;   // ページ管理でも、作業中の作品を選んだ状態にする
    }
    _workUpdateActiveLabel();

    document.getElementById('work-create-btn')?.addEventListener('click', _openWorkCreateDialog);
    _initWorkCreateDialog();
    document.getElementById('work-open-btn')?.addEventListener('click', () => {
        if (_workSelected) openWork(_workSelected);
    });
    document.getElementById('close-work-btn')?.addEventListener('click', closeActiveWork);
    document.getElementById('work-tab-works')?.addEventListener('click', () => _workSetListTab('works'));
    document.getElementById('work-tab-groups')?.addEventListener('click', () => _workSetListTab('groups'));

    // 出力: 選択中の作品/グループのページを出力サブタブで表示
    document.getElementById('work-export-btn')?.addEventListener('click', async () => {
        if (!_workSelected) return;
        _setOutputFilterGroup(_workSelected);
        await _activateOutputSubtab('export');
    });
    // 出力サブタブのフィルタ解除
    document.getElementById('output-filter-clear-btn')?.addEventListener('click', async () => {
        _setOutputFilterGroup(null);
        await renderOutputPageList();
    });
    document.getElementById('asset-template-insert-btn')?.addEventListener('click', () => insertTemplatePageToWork());

    // プロジェクト一括バックアップ（zip）と復元
    document.getElementById('work-backup-btn')?.addEventListener('click', _workBackupExport);
    document.getElementById('work-restore-file')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) await _workBackupImport(file);
    });

    // 作品管理サブタブは初期表示のため、作品一覧・ページ一覧とも起動時に描画する
    renderWorkList();
    renderPageMgrGrid();
}

/** どのグループにも属さないページを stock へ収容する（起動時マイグレーション） */
async function _adoptOrphanPagesToStock() {
    try {
        const metas = await dbGetAllPagesMeta();
        const orphans = metas.filter(p => !_pageMgrGroups.groupOf(p.name)).map(p => p.name);
        if (orphans.length === 0) return;
        orphans.forEach(n => _pageMgrGroups.assign(n, STOCK_GROUP));
        console.log(`[PageMgr] 無所属ページ ${orphans.length} 件を stock へ収容しました`);
        renderWorkList();
        renderPageMgrGrid();
    } catch (e) {
        console.error('[PageMgr] 無所属ページのstock収容に失敗:', e);
    }
}

function _workSetActive(work) {
    state.activeWork = work;
    if (work) localStorage.setItem('active_work', work.name);
    else localStorage.removeItem('active_work');
    _workUpdateActiveLabel();
    // レイアウトタブのアセットパネル「ページ」タブは作業中の作品のページに絞っているため、作品切替時に合わせて更新する
    renderPageThumbGrid();
}

/**
 * 作品を閉じる: レイアウトタブのプレビューSVG（画像埋め込み込みの巨大なDOM）と
 * 関連する編集状態を破棄し、他タブでの作業時にメモリ・描画負荷を軽くする。
 * 保存データ自体はDB上にそのまま残るため、次回「開く」で同じ状態から再開できる。
 */
async function closeActiveWork() {
    if (!state.activeWork && !state.activePage) return;

    // 開いたままのオーバーレイ編集状態を後片付けしてから閉じる
    // （3DポーズのThree.jsループ停止、マスク編集用canvasの解除、ドロー描画オーバーレイの解除）
    if (state.pose3d.activePanelId !== null) hidePose3DCanvas();
    if (state.video.activePanelId !== null) hideVideoOverlay();
    if (_maskState.editing) await _maskSetEditing(false);
    if (_layerDrawState.active) {
        _layerDrawState.active = false;
        _layerDrawDetachOverlay();
        _layerDrawUpdateToggle();
    }
    _clearObjectSelection();

    state.activePage = null;
    state.selectedPanelId = null;
    state.selectedOverlay = false;
    state.history = [];
    _workSelected = null;
    _workSetActive(null);

    const preview = document.getElementById('layout-preview');
    if (preview) preview.innerHTML = `<p class="empty-message">${t('page.msgNoActiveWork')}</p>`;

    updatePanelSelectDropdown();
    updateBalloonPanelSelect();
    renderLayerPanel();
    updateLayoutPageNav();
    updateTemplateSidePanel(false);
    await renderWorkList();
    await renderPageMgrGrid();
}

function _workUpdateActiveLabel() {
    const label = document.getElementById('work-active-label');
    if (!label) return;
    label.textContent = state.activeWork
        ? t('page.activeWorkLabel', state.activeWork.name, state.activeWork.width, state.activeWork.height)
        : '';
}

/** 新規作成: 作品名_日時 のページグループを作成し、レイアウトで作業を開始する */
async function _workCreate(name, widthVal, heightVal) {
    const baseName = (name || '').trim() || 'name';
    const width = Math.max(1, parseInt(widthVal, 10) || 21000);
    const height = Math.max(1, parseInt(heightVal, 10) || 29700);
    const workName = `${baseName}_${_workTimestampStr()}`;

    if (!_pageMgrGroups.createGroup(workName)) {
        alert(t('page.msgWorkGroupCreateFailed', workName));
        return;
    }
    _workMeta.set(workName, { width, height, createdAt: Date.now() });
    _workSetActive({ name: workName, width, height });
    // グループタブ表示中でも新規作品が見えるよう作品一覧タブへ切り替える
    if (_workListTab !== 'works') {
        _workListTab = 'works';
        document.getElementById('work-tab-works')?.classList.remove('secondary');
        document.getElementById('work-tab-groups')?.classList.add('secondary');
    }
    _workSelected = workName;
    await renderWorkList();
    await renderPageMgrGrid();

    // 新しい作品にはまだページがないため、レイアウトを空にしてテンプレート挿入を促す
    state.activePage = null;
    state.selectedPanelId = null;
    state.history = [];
    const preview = document.getElementById('layout-preview');
    if (preview) preview.innerHTML = `<p class="empty-message">${t('page.msgInsertTemplatePrompt')}</p>`;
    updatePanelSelectDropdown();
    renderPageSelector();
    updateLayoutPageNav();
    await switchTab('layout');
}

/** 開く: 作品の1ページ目をレイアウトに展開する */
async function openWork(workName) {
    const meta = _workMeta.get(workName);
    if (!meta) { alert(t('page.msgWorkMetaNotFound')); return; }
    _workSetActive({ name: workName, width: meta.width, height: meta.height });
    _workSelected = workName;
    await renderWorkList();
    await renderPageMgrGrid();

    const pages = (_pageMgrGroups.data[workName] || []).slice();
    if (pages.length > 0) {
        await switchActivePage(pages[0]);
        renderPageSelector();
    } else {
        state.activePage = null;
        state.selectedPanelId = null;
        state.history = [];
        const preview = document.getElementById('layout-preview');
        if (preview) preview.innerHTML = `<p class="empty-message">${t('page.msgWorkNoPagesYet')}</p>`;
        updatePanelSelectDropdown();
        updateLayoutPageNav();
    }
    await switchTab('layout');
}

/** 作品一覧ペインのタブ切替（作品一覧/グループ） */
function _workSetListTab(tab) {
    if (_workListTab === tab) return;
    _workListTab = tab;
    _workSelected = null;
    document.getElementById('work-tab-works')?.classList.toggle('secondary', tab !== 'works');
    document.getElementById('work-tab-groups')?.classList.toggle('secondary', tab !== 'groups');
    _workUpdateOpenBtn();
    renderWorkList();
    renderPageMgrGrid();
}

/** グループタブ: 通常グループ（作品メタなし）の名前リストと予約済みグループ（ゴミ箱）を描画 */
async function _renderGroupList(grid) {
    const groups = _pageMgrGroups.groupNames().filter(g => !_workMeta.get(g));
    grid.innerHTML = '';

    const makeItem = (name, labelHtml) => {
        const item = document.createElement('div');
        item.className = 'work-group-item';
        item.dataset.groupName = name;
        if (_workSelected === name) item.classList.add('selected');
        item.innerHTML = labelHtml;
        item.addEventListener('click', () => {
            // 再クリックで選択解除（ページ一覧は全ページ表示に戻る）
            _workSelected = (_workSelected === name) ? null : name;
            grid.querySelectorAll('.work-group-item').forEach(el => {
                el.classList.toggle('selected', el.dataset.groupName === _workSelected);
            });
            _workUpdateOpenBtn();
            renderPageMgrGrid();
        });
        return item;
    };

    // 予約済みグループ stock を先頭に固定
    groups.sort((a, b) => (a === STOCK_GROUP ? -1 : b === STOCK_GROUP ? 1 : 0));
    groups.forEach(name => {
        const count = (_pageMgrGroups.data[name] || []).length;
        const prefix = name === STOCK_GROUP ? '📦 ' : '';
        grid.appendChild(makeItem(name,
            `${prefix}${_escHtml(name)} <span style="color:var(--text-secondary); font-size:11px;">${t('page.pageCountSuffix', count)}</span>`));
    });

    // 予約済みグループ: ゴミ箱（削除ページの一時保管。選択で中身を確認できる）
    let trashCount = 0;
    try { trashCount = (await dbGetAll('trash')).length; } catch (_) { /* 取得失敗時は0件表示 */ }
    grid.appendChild(makeItem(TRASH_GROUP,
        `<i data-ic="trash-2"></i> ${_trashGroupLabel()} <span style="color:var(--text-secondary); font-size:11px;">${t('page.pageCountSuffix', trashCount)}</span>`));
}

/**
 * ページのサムネイル(data URL)を取得する。dbPut時に埋め込まれたキャッシュ(pageMeta.thumb)があればそれを返し、
 * 無ければ（保存済み旧データ等）その場でフルレコードを取得して生成し、dbPutで書き戻してキャッシュ化する。
 * 旧フォーマット（挿入画像込みのSVGをそのままdata URL化した重いサムネイル）が残っている場合も
 * 再生成対象として扱い、軽量なラスタ画像へ自動移行する。
 * @param {{name:string, thumb?:string}} pageMeta - dbGetAllPagesMeta() の1件、またはtrashのフルレコード
 * @param {'pages'|'trash'} storeName
 */
async function _getOrBuildPageThumb(pageMeta, storeName) {
    const isLegacySvgThumb = pageMeta.thumb && pageMeta.thumb.startsWith('data:image/svg+xml');
    if (pageMeta.thumb && !isLegacySvgThumb) return pageMeta.thumb;
    try {
        const full = storeName === 'pages' ? await dbGet('pages', pageMeta.name) : pageMeta;
        if (!full?.svgContent) return null;
        await dbPut(storeName, full); // dbPut側でfull.thumbを計算・埋め込み、次回以降のキャッシュとして永続化される
        return full.thumb || null;
    } catch (e) { return null; }
}

/** 作品一覧を描画（グループタブと同様、テキストのみの名前リストで表示）。グループタブ選択中は名前リストを描画 */
async function renderWorkList() {
    const grid = document.getElementById('work-list-grid');
    if (!grid) return;

    if (_workListTab === 'groups') {
        await _renderGroupList(grid);
        return;
    }

    const metas = _workMeta.data;
    const names = Object.keys(metas).sort((a, b) => (metas[b].createdAt || 0) - (metas[a].createdAt || 0));

    if (names.length === 0) {
        grid.innerHTML = `<p class="empty-message">${t('page.noWorks')}</p>`;
        _workUpdateOpenBtn();
        return;
    }

    grid.innerHTML = '';
    for (const name of names) {
        const meta = metas[name];
        const pages = (_pageMgrGroups.data[name] || []).slice();

        const activeBadge = state.activeWork?.name === name
            ? `<span style="font-size:10px; color:var(--accent-primary, #0077ff); font-weight:bold;">${t('page.activeBadge')}</span> `
            : '';

        const item = document.createElement('div');
        item.className = 'work-group-item';
        item.dataset.workName = name;
        if (_workSelected === name) item.classList.add('selected');
        item.title = name;
        item.innerHTML = `${activeBadge}${_escHtml(name)} <span style="color:var(--text-secondary); font-size:11px;">${_escHtml(t('page.workCardInfo', meta.width, meta.height, pages.length))}</span>`;
        item.addEventListener('click', () => {
            // 再クリックで選択解除（ページ一覧は全ページ表示に戻る）
            _workSelected = (_workSelected === name) ? null : name;
            grid.querySelectorAll('.work-group-item').forEach(el => {
                el.classList.toggle('selected', el.dataset.workName === _workSelected);
            });
            _workUpdateOpenBtn();
            renderPageMgrGrid();
        });
        item.addEventListener('dblclick', () => openWork(name));
        grid.appendChild(item);
    }
    _workUpdateOpenBtn();
}

function _workUpdateOpenBtn() {
    const isWork = !!_workSelected && !!_workMeta.get(_workSelected);
    const openBtn = document.getElementById('work-open-btn');
    if (openBtn) openBtn.disabled = !isWork;
    // 出力ボタンは作品・グループどちらの選択でも有効（ゴミ箱は出力対象外）
    const exportBtn = document.getElementById('work-export-btn');
    if (exportBtn) exportBtn.disabled = !_workSelected || _workSelected === TRASH_GROUP;
    // 作品削除ボタン（プロパティペイン）は作品選択時のみ有効
    const workDelBtn = document.getElementById('pagemgr-work-delete-btn');
    if (workDelBtn) workDelBtn.disabled = !isWork;
}

// ------------------------------
// プロジェクト一括バックアップ（zip）
// ------------------------------

/** バックアップ対象のIndexedDBストア */
const _BACKUP_DB_STORES = ['pages', 'templates', 'trash', 'settings'];

/**
 * バックアップ対象のlocalStorageキー。
 * ComfyUIと同一オリジン（同一ポート）でlocalStorageを共有しているため、
 * 全キーのダンプではなく本アプリで使用しているキーのみを明示的に列挙する。
 */
const _BACKUP_LS_KEYS = [
    // 作品・グループ・テンプレートグループ
    'work_meta', 'work_size_presets', 'active_work', 'page_groups', 'template_groups',
    // 表示・出力設定
    'layout_preview_size', 'output_sort_criterion', 'ccc_ui_lang', 'ccc_ui_theme', 'ccc_tab_layout', 'ccc_export_meta', 'ccc_export_dpi',
    // 連携設定（Eagle / I2I・T2I・Inpaint・Outpaintのデフォルトワークフロー / PixiJS FX）
    'eagle_settings', 'ccc_i2i_settings', 'ccc_t2i_settings', 'ccc_inpaint_settings', 'ccc_outpaint_settings',
    'cccPixiFxSettings', 'cccPixiFxMultiPresets',
    // Autoタブ（AI設定・作品・作業中データ・プレビュー表示設定）
    'ccc_auto_ai_settings', 'ccc_auto_works', 'ccc_auto_current', 'ccc_auto_preview_show_action', 'ccc_auto_avoid_past',
    // AIチャットの自作スキル
    'ccc_ai_skills',
    // レイアウトタブの操作設定（コマ分割のコマ間幅・コマ変形の外周ロック）・動画の音量・VRAM調整
    'ccc_split_gap_width', 'ccc_deform_outer_lock', 'ccc_deform_grid', 'cccVideoMuted', 'cccVideoVolume', 'ccc_vram_settings',
    // 脚本タブ
    'cccScriptCurrent', 'cccScriptWorks',
    // フォント管理
    'fontmgr_tags', 'fontmgr_favorites', 'fontmgr_prefs', 'fontmgr_text_styles',
    'fontmgr_style_preview_bg', 'fontmgr_text_presets', 'fontmgr_asset_thumb_bg',
    // テンプレートウィザード
    'tmplwiz_grid_settings',
    // Nanobanana+ タブ（生成方式・履歴の自動記録・ローカルモードのワークフロー一覧とシード）
    'ccc_nanobanana_engine', 'ccc_nanobanana_history_auto', 'ccc_nanobanana_local',
    // MOSS-Image タブ（モデル・生成設定・レイアウト枠、描画ツール・サブタブ・折りたたみ状態）
    'ccc_moss_v1', 'ccc_moss_draw_type', 'ccc_moss_subtab', 'ccc_moss_target_open', 'ccc_moss_asset_open',
    // MOSS-Image タブのキャラ参照（選択中のキャラ・外見の説明の使い方・白黒・開閉。キャラ本体は IndexedDB の settings）
    'ccc_moss_charref',
    // OCR タブ（モデル・モード・検出設定、ステージの表示モード・折りたたみ状態）
    'ccc_ocr_v1', 'ccc_ocr_stage_mode', 'ccc_ocr_mode_open', 'ccc_ocr_models_open',
    // Image タブ（ドローのパレット・切り抜きエンジン）・テキスト挿入モーダル・3Dポーズのエディタ選択
    'ie_draw_palette_v1', 'ccc_image_seg_engine', 'ccc_text_insert_v1', 'ccc_pose3d_editor_engine',
    // プロンプト翻訳（CC 側のオン／オフ・自動翻訳・MOSS の翻訳先）
    'ccc_prompt_translate',
    // 意思決定モデルの接続設定（Workflow Studio と共有するキー。同じ値を書き戻すだけなので WFS 側にも害はない）
    'wfm_decision_settings',
    // 対象外にしているキー: vrmPoseEditor_*（comfyui-vrm-pose-editor のもの）、auto_layout_staged_template（一時データ）、
    // ccc_default_templates_seeded_v1（初回の既定テンプレート投入済みフラグ）、ccc_pdf_meta・eagleComicProject*（旧キー）
];

/** バックアップzip内マニフェスト(backup.json)のフォーマット識別子 */
const _BACKUP_FORMAT = 'comfyui-comic-creator-backup';

/** 全IndexedDBストアと設定localStorageを1つのzipへ書き出す */
async function _workBackupExport() {
    if (typeof JSZip === 'undefined') { alert(t('page.msgJszipLoadFailed')); return; }
    const btn = document.getElementById('work-backup-btn');
    // 保存先ダイアログ（showSaveFilePicker）はクリック直後にしか開けない。DBの読み出し・zip作成の後に開くと
    // 「Must be handling a user gesture」で失敗するため、先に保存先を確保してから作る
    const fileName = `ccc_backup_${_workTimestampStr()}.zip`;
    let saveTarget;
    try {
        saveTarget = await _pickSaveTarget(fileName, 'application/zip', '.zip', t('page.backupFileDesc'));
    } catch (e) {
        alert(t('page.msgBackupFailed', e.message));
        return;
    }
    if (saveTarget === null) return;   // キャンセル
    if (btn) btn.disabled = true;
    try {
        const zip = new JSZip();
        const counts = {};
        for (const store of _BACKUP_DB_STORES) {
            const records = await dbGetAll(store);
            counts[store] = records.length;
            zip.file(`db/${store}.json`, JSON.stringify(records));
        }

        const ls = {};
        _BACKUP_LS_KEYS.forEach(key => {
            const value = localStorage.getItem(key);
            if (value !== null) ls[key] = value;
        });
        zip.file('localStorage.json', JSON.stringify(ls, null, 2));

        zip.file('backup.json', JSON.stringify({
            format: _BACKUP_FORMAT,
            version: 1,
            exportedAt: new Date().toISOString(),
            counts,
        }, null, 2));

        const blob = await zip.generateAsync({
            type: 'blob',
            compression: 'DEFLATE',
            compressionOptions: { level: 6 },
        });
        await _saveBlob(blob, fileName, 'application/zip', '.zip', t('page.backupFileDesc'), saveTarget);
    } catch (e) {
        console.error('[Backup] エクスポート失敗:', e);
        alert(t('page.msgBackupFailed', e.message));
    } finally {
        if (btn) btn.disabled = false;
    }
}

/**
 * バックアップzipからデータを復元する。
 * 同名キーのレコード・設定は上書き、zipに含まれない既存データはそのまま残す（マージ復元）。
 * 復元後は全タブの状態を作り直すためページをリロードする。
 */
async function _workBackupImport(file) {
    if (typeof JSZip === 'undefined') { alert(t('page.msgJszipLoadFailed')); return; }
    try {
        const zip = await JSZip.loadAsync(file);
        const manifestFile = zip.file('backup.json');
        if (!manifestFile) { alert(t('page.msgInvalidBackup')); return; }
        const manifest = JSON.parse(await manifestFile.async('string'));
        if (manifest.format !== _BACKUP_FORMAT) { alert(t('page.msgInvalidBackup')); return; }

        const counts = manifest.counts || {};
        if (!confirm(t('page.confirmRestore', counts.pages ?? 0, counts.templates ?? 0))) return;

        for (const store of _BACKUP_DB_STORES) {
            const entry = zip.file(`db/${store}.json`);
            if (!entry) continue;
            const records = JSON.parse(await entry.async('string'));
            if (!Array.isArray(records)) continue;
            const keyProp = store === 'settings' ? 'id' : 'name';
            for (const record of records) {
                if (record && record[keyProp] != null) await _dbPutRaw(store, record);
            }
        }

        const lsFile = zip.file('localStorage.json');
        if (lsFile) {
            const ls = JSON.parse(await lsFile.async('string'));
            Object.entries(ls).forEach(([key, value]) => {
                if (_BACKUP_LS_KEYS.includes(key) && typeof value === 'string') {
                    localStorage.setItem(key, value);
                }
            });
        }

        alert(t('page.msgRestoreDone'));
        location.reload();
    } catch (e) {
        console.error('[Backup] 復元失敗:', e);
        alert(t('page.msgRestoreFailed', e.message));
    }
}

// ------------------------------
// アセットパネル: テンプレートタブ
// ------------------------------

// テンプレート数が増えても目的のテンプレートを素早く選べるよう、既存のテンプレートグループ機能
// （_tmplGroups、「ページ」タブ→「テンプレート」サブタブのグループ管理で作成・割り当てられたもの、
// 06b-template-manager.js）を流用して折りたたみ可能なグループヘッダーで表示する。
// グループ未所属のテンプレートは従来通りヘッダー無しでそのまま並べる（グループ機能を使っていない
// 場合は見た目が変わらない）。展開状態は_assetTmplExpandedGroupsに保持し、初期状態（未展開時）は
// 全グループ折りたたみになる
function renderAssetTemplateGrid() {
    const grid = document.getElementById('asset-template-grid');
    if (!grid) return;

    if (!state.templates.length) {
        grid.innerHTML = `<p class="empty-message">${t('asset.noTemplates')}</p>`;
        return;
    }

    grid.innerHTML = '';

    const makeCard = (template) => {
        const card = document.createElement('div');
        card.className = 'page-thumb-card';
        card.dataset.templateName = template.name;
        if (_assetTmplSelected === template.name) card.classList.add('active');

        let thumbHtml = '<div class="page-thumb-card-thumb page-thumb-card-thumb-empty">No Image</div>';
        if (template.svgContent) {
            try {
                thumbHtml = `<div class="page-thumb-card-thumb"><img src="${svgTextToDataUrl(template.svgContent)}" loading="lazy" /></div>`;
            } catch (e) { /* サムネイル生成失敗は無視 */ }
        }

        card.innerHTML = `${thumbHtml}<div class="page-thumb-card-name" title="${_escHtml(template.name)}">${_escHtml(template.name)}</div>`;
        card.addEventListener('click', () => {
            _assetTmplSelected = template.name;
            grid.querySelectorAll('.page-thumb-card').forEach(c => {
                c.classList.toggle('active', c.dataset.templateName === template.name);
            });
            const btn = document.getElementById('asset-template-insert-btn');
            if (btn) btn.disabled = false;
        });
        card.addEventListener('dblclick', () => insertTemplatePageToWork(template.name));
        return card;
    };

    // グループ名（アルファベット順）ごとにテンプレートを振り分け、未所属は別扱い
    const groupedMembers = new Map(); // groupName -> template[]
    const ungrouped = [];
    state.templates.forEach(template => {
        const g = _tmplGroups.groupOf(template.name);
        if (g) {
            if (!groupedMembers.has(g)) groupedMembers.set(g, []);
            groupedMembers.get(g).push(template);
        } else {
            ungrouped.push(template);
        }
    });

    _tmplGroups.groupNames().forEach(groupName => {
        const members = groupedMembers.get(groupName);
        if (!members || !members.length) return; // 空グループは表示しない

        const isExpanded = _assetTmplExpandedGroups.has(groupName);
        const header = document.createElement('div');
        header.className = 'asset-folder' + (isExpanded ? '' : ' collapsed');
        header.innerHTML =
            `<span class="asset-folder-icon">${isExpanded ? '▼' : '▶'}</span>` +
            `<span class="asset-folder-name">${_escHtml(groupName)}</span>` +
            `<span class="asset-tmpl-group-count">${members.length}</span>`;

        const list = document.createElement('div');
        list.className = 'asset-tmpl-group-list' + (isExpanded ? '' : ' collapsed');
        members.forEach(template => list.appendChild(makeCard(template)));

        header.addEventListener('click', () => {
            const nowExpanded = !_assetTmplExpandedGroups.has(groupName);
            if (nowExpanded) _assetTmplExpandedGroups.add(groupName);
            else _assetTmplExpandedGroups.delete(groupName);
            header.classList.toggle('collapsed', !nowExpanded);
            header.querySelector('.asset-folder-icon').textContent = nowExpanded ? '▼' : '▶';
            list.classList.toggle('collapsed', !nowExpanded);
        });

        grid.appendChild(header);
        grid.appendChild(list);
    });

    ungrouped.forEach(template => grid.appendChild(makeCard(template)));
}

/** テンプレートを作品サイズにリサイズして新規ページとして追加し、レイアウトに展開する */
async function insertTemplatePageToWork(templateName) {
    const tmplName = templateName || _assetTmplSelected;
    if (!tmplName) { alert(t('tmpl.selectTemplate')); return; }
    const templateRecord = await dbGet('templates', tmplName);
    if (!templateRecord) { alert(t('tmpl.notFound')); return; }

    try {
        const work = state.activeWork;
        const targetW = work?.width || templateRecord.width;
        const targetH = work?.height || templateRecord.height;
        const sx = targetW / templateRecord.width;
        const sy = targetH / templateRecord.height;
        const needScale = Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9;

        const { svgDoc } = _prepareTemplateSvgDocForPage(_tmplResolveTemplateSvgForPage(templateRecord));
        const svgEl = svgDoc.querySelector('svg');
        if (needScale && svgEl) {
            Array.from(svgEl.children).forEach(child => _scaleSvgElementTree(child, sx, sy));
            svgEl.setAttribute('viewBox', `0 0 ${targetW} ${targetH}`);
            svgEl.removeAttribute('width');
            svgEl.removeAttribute('height');
        }
        const cleanSvgContent = new XMLSerializer().serializeToString(svgDoc.documentElement);

        const timestamp = Date.now();
        const pageName = `${work ? work.name : templateRecord.name}_${timestamp}`;
        const panels = JSON.parse(JSON.stringify(templateRecord.panels || [])).map(p => {
            const panel = { ...p, panelSvgContent: p.panelSvgContent || '' };
            if (needScale) {
                panel.points = _scalePointsStr(panel.points, sx, sy);
                if (typeof panel.x === 'number') panel.x = _round2(panel.x * sx);
                if (typeof panel.y === 'number') panel.y = _round2(panel.y * sy);
                if (typeof panel.width === 'number') panel.width = _round2(panel.width * sx);
                if (typeof panel.height === 'number') panel.height = _round2(panel.height * sy);
                if (panel.panelSvgContent) {
                    panel.panelSvgContent = _scaleSvgContentByWrap(panel.panelSvgContent, sx, sy, targetW, targetH);
                }
            }
            return panel;
        });

        const pageRecord = {
            name: pageName,
            id: `page_${timestamp}`,
            originalTemplate: templateRecord.name,
            width: targetW,
            height: targetH,
            panels,
            svgContent: cleanSvgContent,
            basePanelPoints: needScale
                ? _scalePointsStr(templateRecord.basePanelPoints || '', sx, sy)
                : (templateRecord.basePanelPoints || ''),
            overlaySvgContent: needScale
                ? _scaleSvgContentByWrap(templateRecord.overlaySvgContent || '', sx, sy, targetW, targetH)
                : (templateRecord.overlaySvgContent || ''),
        };

        await dbPut('pages', pageRecord);
        // ページは必ず作品・stock・任意グループのいずれかに属する運用（_adoptOrphanPagesToStock参照）。
        // 作品を開いていない状態でここを通ると work が null のままグループ未割り当てになり、
        // 次回起動時のマイグレーションが走るまで作品一覧にもstockにも表示されない「幽霊ページ」に
        // なってしまうため、その場でstockへ収容する
        _pageMgrGroups.assign(pageName, work ? work.name : STOCK_GROUP);
        await loadPages();

        state.activePage = pageRecord;
        selectInitialLayer();
        state.history = [];

        renderPageSelector();
        await renderLayoutTab();
        updatePanelSelectDropdown();
    } catch (e) {
        console.error('Template page insert error:', e);
        alert(t('page.msgAddPageFailed', e.message));
    }
}

// ------------------------------
// SVGスケーリングユーティリティ（テンプレート→作品サイズ変換）
// ------------------------------

/** "x1,y1 x2,y2 ..." 形式の座標列を sx/sy 倍する */
function _scalePointsStr(points, sx, sy) {
    const nums = String(points || '').trim().split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n));
    const pairs = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
        pairs.push(`${_round2(nums[i] * sx)},${_round2(nums[i + 1] * sy)}`);
    }
    return pairs.join(' ');
}

/**
 * SVG要素ツリーの座標属性を数値スケールする。
 * transform を持つ要素と path は数値変換せず scale() を前置して座標系ごと変換する
 * （その場合、子孫は座標系ごとスケールされるため再帰しない）。
 */
function _scaleSvgElementTree(el, sx, sy) {
    if (el.nodeType !== 1) return;
    const avg = (sx + sy) / 2;
    const scaleAttr = (attr, s) => {
        const v = parseFloat(el.getAttribute(attr));
        if (Number.isFinite(v)) el.setAttribute(attr, String(_round2(v * s)));
    };

    const existingTransform = el.getAttribute('transform');
    if (existingTransform) {
        el.setAttribute('transform', `scale(${sx} ${sy}) ${existingTransform}`);
        return;
    }

    const tag = el.tagName.toLowerCase();
    switch (tag) {
        case 'polygon': case 'polyline':
            if (el.getAttribute('points')) {
                el.setAttribute('points', _scalePointsStr(el.getAttribute('points'), sx, sy));
            }
            break;
        case 'rect': case 'image': case 'foreignobject': case 'use':
            scaleAttr('x', sx); scaleAttr('y', sy);
            scaleAttr('width', sx); scaleAttr('height', sy);
            scaleAttr('rx', sx); scaleAttr('ry', sy);
            break;
        case 'line':
            scaleAttr('x1', sx); scaleAttr('y1', sy);
            scaleAttr('x2', sx); scaleAttr('y2', sy);
            break;
        case 'circle':
            scaleAttr('cx', sx); scaleAttr('cy', sy); scaleAttr('r', avg);
            break;
        case 'ellipse':
            scaleAttr('cx', sx); scaleAttr('cy', sy);
            scaleAttr('rx', sx); scaleAttr('ry', sy);
            break;
        case 'text': case 'tspan':
            scaleAttr('x', sx); scaleAttr('y', sy); scaleAttr('font-size', avg);
            break;
        case 'path':
            el.setAttribute('transform', `scale(${sx} ${sy})`);
            return;
    }

    // 線幅は縦横の平均倍率でスケール
    scaleAttr('stroke-width', avg);
    const style = el.getAttribute('style');
    if (style && style.includes('stroke-width')) {
        el.setAttribute('style', style.replace(/stroke-width\s*:\s*([\d.]+)/g,
            (_, v) => `stroke-width:${_round2(parseFloat(v) * avg)}`));
    }

    Array.from(el.children).forEach(child => _scaleSvgElementTree(child, sx, sy));
}

/**
 * コンテンツSVG（panelSvgContent / overlaySvgContent）を scale() でラップして作品サイズに変換する。
 * defs（clipPath等）はラップ対象要素のユーザー座標系（=旧座標系）で解決されるためそのまま残す。
 */
function _scaleSvgContentByWrap(svgText, sx, sy, targetW, targetH) {
    if (!svgText) return svgText || '';
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl) return svgText;

    const g = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `scale(${sx} ${sy})`);
    Array.from(svgEl.children).forEach(child => {
        if (child.tagName && child.tagName.toLowerCase() === 'defs') return;
        g.appendChild(child);
    });
    svgEl.appendChild(g);
    svgEl.setAttribute('viewBox', `0 0 ${targetW} ${targetH}`);
    svgEl.removeAttribute('width');
    svgEl.removeAttribute('height');
    return new XMLSerializer().serializeToString(svgEl);
}

export {
    STOCK_GROUP, TRASH_GROUP, _BACKUP_DB_STORES, _BACKUP_FORMAT, _BACKUP_LS_KEYS,
    _adoptOrphanPagesToStock, _assetTmplExpandedGroups, _assetTmplSelected, _closeWorkCreateDialog,
    _getOrBuildPageThumb, _initWorkCreateDialog, _initWorkMgr, _openWorkCreateDialog, _renderGroupList,
    _reservedGroupNames, _scalePointsStr, _scaleSvgContentByWrap, _scaleSvgElementTree, _setWorkSelected,
    _trashGroupLabel, _workBackupExport, _workBackupImport, _workCreate, _workDlgApplyPreset,
    _workDlgGetPreset, _workDlgRebuildPresetSelect, _workListTab, _workMeta, _workSelected,
    _workSetActive, _workSetListTab, _workSizePresetList, _workSizePresets, _workTimestampStr,
    _workUpdateActiveLabel, _workUpdateOpenBtn, closeActiveWork, insertTemplatePageToWork, openWork,
    renderAssetTemplateGrid, renderWorkList,
};

// まだESM化されていない main/以下の classic <script> から呼べるよう、windowにも公開する
// （ESモジュール化移行中の一時ブリッジ）。
window._initWorkMgr = _initWorkMgr;
window._workMeta = _workMeta;
window.renderAssetTemplateGrid = renderAssetTemplateGrid;

