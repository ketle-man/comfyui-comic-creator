// ============================================================
// 半自動マンガ作成 Phase 1/2/3: スクリプト⇄コマ対応付け・フキダシ自動生成・
// Workflow Studio連携バッチ画像生成（T2I/I2I）ブリッジ
// スクリプトタブ「プロット」に設置したボタンから、レイアウトタブで選択中の
// ページ（テンプレート適用済み）のパネルと、表示中のスクリプトページのコマ・セリフ・
// 画像プロンプトを auto-comic-core.js の mapScriptPageToPanels() でパネル番号順に
// 対応付ける。
// - 「このページをレイアウトに流し込む」(Phase 1): 対応付け結果を一覧表示するのみ。
// - 「フキダシを自動生成」(Phase 2): 対応付け結果をもとに、各コマへセリフ件数分の
//   フキダシ（配置・大きさは09g-balloon-autofit.js）を自動生成しテキストを流し込む。形状はセリフごとの
//   「フキダシ形状」列指定を優先し、未指定（空）の場合は角丸矩形にフォールバックする。
// - 「画像を一括生成」(Phase 3, T2I): I2Iモーダルと同じ構成の専用モーダルを開く。モーダルの
//   全体Positive/NegativeとコマごとのT2Iプロンプトを結合し、コマのbboxアスペクト比に応じた
//   SDXL標準解像度でWorkflow Studio経由の画像生成を順次リクエストし、結果を該当コマへ挿入する
//   （sloppy-comicの逐次forループと同じ設計）。「コマの画像プロンプトが空の場合はスルーする」
//   チェックとT2I用デフォルトワークフロー指定（I2I設定とは独立）を持つ。
// - 「画像を一括生成（I2I）」(Phase 3追加分): 対応付け済みの各コマの現在の画像を入力に、
//   モーダルの全体指示（Positive/Negative）＋コマごとの画像プロンプトを組み合わせて
//   Workflow StudioのI2I（15-pixifx-bridge.jsのレイアウトタブI2Iモーダルと同じ
//   sendI2IRunToWorkflowStudio()経路）を順次リクエストし、結果で該当コマの画像を置き換える。
// - 「画像を一括生成（Nanobanana）」: 上記I2Iモーダルと対の実装。生成バックエンドがWorkflow
//   StudioではなくCC自身のNanobanana連携（Gemini画像生成API、nanobanana.js）である点、
//   モデル選択・I2I強度を持つ点、解像度プリセットがNanobanana用（pickNanobananaResolution）
//   である点が異なる。まずは別ボタン・別モーダルとして実装し、将来的にバックエンド選択式の
//   1モーダルへ統合することも検討している。
// type="module" として読み込まれる。initProjectTab()と同様、'project'タブへの
// 切替時に01-state.jsから初期化される。
// ============================================================

import { t } from '../i18n.js';
import { state, switchTab } from './01-state.js';
import { _script, _scriptIsMangaLikeType } from './21-script-tab.js';
import { _scriptManga, _scriptMangaData } from './21a-script-manga.js';
import { mapScriptPageToPanels, pickSdxlResolution, pickNanobananaResolution } from '../auto-comic-core.js';
import { getBoundingBoxFromPoints, insertImage } from './08-panels-images.js';
import { getPanelLayerSvg } from './04b-layer-panel-render.js';
import { pushHistory } from './07-pages.js';
import { placePanelBalloons } from './09g-balloon-autofit.js';
import { loadAiSettings } from '../auto-ai-client.js';
import { requestPanelImageFromWorkflowStudio, sendI2IRunToWorkflowStudio, getI2ISettingsState, saveI2ISettingsState, getT2ISettingsState, saveT2ISettingsState } from './14-integrations.js';
import { requestNanobananaGenerate, saveNanobananaImageAndMaybeEagle, checkNanobananaKeyStatus } from '../nanobanana.js';
import { _getPanelImageBlob, _composeOverallPrompt } from './15-pixifx-bridge.js';
import { attachTranslateButton, autoTranslateTexts } from '../prompt-translate.js';

// フキダシ形状が未指定（プロット「フキダシ形状」列が空）の場合のフォールバック値
const AUTO_BALLOON_TYPE = 'rect';

// Workflow Studioの生成結果URL（blob: URL等、ページリロード後は無効になる一時参照のことがある）を
// fetchしてbase64データURLへ変換する。insertImage()はhrefへ渡された文字列をそのままSVGに永続化する
// ため、blob: URLを直接渡すと保存→再読込後に画像が壊れる（insertImageFromUrl()と同じ変換パターン）。
function _blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

async function _urlToDataUrl(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
    const blob = await res.blob();
    return _blobToDataUrl(blob);
}

// スクリプトの表示中ページと、レイアウトタブで選択中のページの実パネルを対応付ける。
// 戻り値: null（メディア種別が対象外）| { error: 'noActivePage' } | { mapped, warning }
function _computeMapping() {
    if (!_script.data || !_scriptIsMangaLikeType(_script.data.mediaType)) return null;
    const panels = state.activePage?.panels;
    if (!panels || panels.length === 0) return { error: 'noActivePage' };
    const scriptPage = _scriptMangaData()?.pages?.[_scriptManga.pageIdx];
    const { mapped, warning } = mapScriptPageToPanels(scriptPage, panels);
    return { mapped, warning, error: null };
}

function _autoComicRenderResult(mapped, warning) {
    const container = document.getElementById('script-autocomic-map-result');
    const statusEl = document.getElementById('script-autocomic-map-status');
    if (!container) return;

    container.innerHTML = '';

    if (warning) {
        const warnEl = document.createElement('p');
        warnEl.className = 'script-autocomic-warning';
        warnEl.textContent = t('script.autoComicMapCountMismatch', warning.templateCount, warning.scriptCount);
        container.appendChild(warnEl);
    }

    if (mapped.length === 0) {
        if (statusEl) statusEl.textContent = '';
        return;
    }

    const header = document.createElement('div');
    header.className = 'project-section-label';
    header.textContent = t('script.autoComicMapResultHeader');
    container.appendChild(header);

    const list = document.createElement('ul');
    list.className = 'script-autocomic-result-list';
    mapped.forEach(item => {
        const li = document.createElement('li');
        li.textContent = t('script.autoComicMapResultRow', item.panelNumber, item.dialogues.length);
        list.appendChild(li);
    });
    container.appendChild(list);

    if (statusEl) statusEl.textContent = t('script.autoComicMapSuccess', mapped.length);
}

function _handleAutoComicMapClick() {
    const result = _computeMapping();
    if (!result) return;
    if (result.error === 'noActivePage') { alert(t('script.autoComicMapNoActivePage')); return; }
    _autoComicRenderResult(result.mapped, result.warning);
}

// 対応付け済みの各コマについて、セリフ（空文字は除く）の件数分フキダシを生成する。
// 配置・大きさは09g-balloon-autofit.js（Autoタブ設定の自動調整ON=セリフの量に合わせる、
// OFF=コマを上から均等分割）。文字サイズはレイアウトタブの現在のフキダシ既定値を上限とする。
async function _handleAutoBalloonGenerateClick() {
    const result = _computeMapping();
    if (!result) return;
    if (result.error === 'noActivePage') { alert(t('script.autoComicMapNoActivePage')); return; }

    const { mapped, warning } = result;
    _autoComicRenderResult(mapped, warning);
    if (mapped.length === 0) { alert(t('script.autoComicBalloonNoDialogue')); return; }

    const overlaySvgEl = getPanelLayerSvg();
    if (!overlaySvgEl) { alert(t('script.autoComicMapNoActivePage')); return; }

    pushHistory();

    let createdCount = 0;
    let overflowCount = 0;
    for (const item of mapped) {
        const dialogues = (item.dialogues || []).filter(d => d.text && d.text.trim());
        if (dialogues.length === 0) continue;

        const panel = state.activePage.panels.find(p => p.id === item.panelId);
        if (!panel || !panel.points) continue;
        const bbox = getBoundingBoxFromPoints(panel.points);
        if (!bbox) continue;

        state.selectedPanelId = item.panelId;
        state.selectedOverlay = false;

        // セリフごとのフキダシ形状指定（プロットの「フキダシ形状」列）を優先し、
        // 未指定（空文字）の場合は既定の角丸矩形にフォールバックする。
        // 文字サイズはレイアウトタブの現在のフキダシ既定値を上限とする
        const res = await placePanelBalloons(overlaySvgEl, bbox,
            dialogues.map(d => ({ text: d.text, shapeType: d.shape || AUTO_BALLOON_TYPE })), {
                autoFit: loadAiSettings().balloonAutoFit,
                maxFontPt: state.balloon.fontSize,
                fontFamily: state.balloon.fontFamily,
                vertical: state.balloon.isVertical,
                textColor: state.balloon.textColor,
                readingOrder: state.balloon.isVertical ? 'rtl' : 'ltr',
            });
        createdCount += res.created;
        overflowCount += res.overflow;
    }

    if (createdCount === 0) { alert(t('script.autoComicBalloonNoDialogue')); return; }

    await switchTab('layout');
    alert(t('script.autoComicBalloonSuccess', createdCount) + (overflowCount ? '\n' + t('balloonFit.overflowWarn', overflowCount) : ''));
}

// ============================================================
// 「画像を一括生成」モーダル（T2I）
// I2I一括生成モーダル（_openAutoComicI2IModal）と同じ構成。既存I2Iモーダルと異なり
// 対象コマの現在の画像は使わず（txt2img）、Denoiseも持たない。全体Positive/Negative、
// 「コマの画像プロンプトが空の場合はスルーする」チェック、T2I用デフォルトワークフロー指定
// （I2I設定とは独立の_t2iSettings、14-integrations.js）を持つ。
// ============================================================

// 設定タブ「プロンプト翻訳」で自動翻訳がオンなら、生成を始める前に全コマ分（全体＋コマの画像プロンプト）と
// Negative をまとめて英語に訳す（送る文だけ。途中で失敗して一部のコマだけ生成されないように）。失敗したら throw。
// Workflow Studio 経由の T2I / I2I だけで使う（Nanobanana＝Gemini は日本語のまま理解するので訳さない）。
// 失敗したら通知して null を返す（呼び出し側は何も生成せずに終わる。Run ボタンのハンドラは例外を受けないため）
async function _autoComicTranslate(positive, negative, targets, statusEl) {
    try {
        const [negativeTr, ...translated] = await autoTranslateTexts(
            [negative || '', ...targets.map(item => _composeOverallPrompt(positive, item.imagePrompt)), ...targets.map(item => item.imageNegative)],
            { onStart: () => { if (statusEl) statusEl.textContent = t('pt.running'); } });
        return {
            positivesTr: translated.slice(0, targets.length),
            negativesTr: translated.slice(targets.length).map(own => _composeOverallPrompt(negativeTr, own)),
        };
    } catch (e) {
        if (statusEl) statusEl.textContent = '';
        alert(e.message || String(e));
        return null;
    }
}

let _autoT2IPositive = '';
let _autoT2INegative = '';
let _autoT2ISkipEmptyPrompt = false;

// 対応付け済みの各コマについて、コマのbboxアスペクト比に応じたSDXL標準解像度でWorkflow Studio
// 経由のtxt2img生成を順次リクエストし、結果を該当コマへ挿入する。skipEmptyPromptがtrueの場合、
// コマの画像プロンプトが空のコマはスルーする（I2Iと同じ絞り込み）。falseの場合は全対応付け済み
// コマが対象（モーダルの全体Positive/Negativeのみでも処理される）。
async function _runAutoImageGenerateT2I({ positive, negative, skipEmptyPrompt, wfEnabled, wfFile }, statusEl) {
    const mapping = _computeMapping();
    if (!mapping) return { ok: false };
    if (mapping.error === 'noActivePage') { alert(t('script.autoComicMapNoActivePage')); return { ok: false }; }

    const { mapped, warning } = mapping;
    _autoComicRenderResult(mapped, warning);

    const targets = skipEmptyPrompt
        ? mapped.filter(item => item.imagePrompt && item.imagePrompt.trim())
        : mapped;
    if (targets.length === 0) { alert(t('script.autoComicGenerateNoPrompt')); return { ok: false }; }

    const tr = await _autoComicTranslate(positive, negative, targets, statusEl);
    if (!tr) return { ok: false };
    const { positivesTr, negativesTr } = tr;

    pushHistory();

    let successCount = 0;
    let failCount = 0;
    for (let i = 0; i < targets.length; i++) {
        const item = targets[i];
        if (statusEl) statusEl.textContent = t('script.autoComicGenerateProgress', i + 1, targets.length);

        const panel = state.activePage.panels.find(p => p.id === item.panelId);
        const bbox = panel?.points ? getBoundingBoxFromPoints(panel.points) : null;
        if (!bbox || !bbox.width || !bbox.height) { failCount++; continue; }

        const { width, height } = pickSdxlResolution(bbox.width / bbox.height);
        const genResult = await requestPanelImageFromWorkflowStudio(
            positivesTr[i], width, height, negativesTr[i],
            { enabled: wfEnabled, file: wfFile },
        );
        if (!genResult?.ok || !genResult.url) {
            console.warn('[AutoComic] generate failed for panel', item.panelId, genResult?.message);
            failCount++;
            continue;
        }

        try {
            const dataUrl = await _urlToDataUrl(genResult.url);
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = dataUrl;
            });
            state.selectedPanelId = item.panelId;
            state.selectedOverlay = false;
            // アスペクト比を保ったまま幅だけ揃える既定挙動だと、SDXL標準解像度とコマの
            // アスペクト比がズレた場合にコマ内に余白ができてしまうため、bboxへストレッチする
            // 明示的なplacementを渡す（15-pixifx-bridge.jsのページ全体I2Iと同じ方式）。
            // <image>要素自体もpreserveAspectRatio未指定だとplacementの箱の中でさらに
            // アスペクト比維持フィットされてしまうため、'none'を明示してbbox全面に伸縮させる。
            await insertImage(
                dataUrl, img.width, img.height,
                { preserveAspectRatio: 'none' },
                { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height },
            );
            successCount++;
        } catch (e) {
            console.error('[AutoComic] image insert error:', e);
            failCount++;
        }
    }

    if (statusEl) statusEl.textContent = '';
    return { ok: true, successCount, failCount };
}

function _openAutoComicT2IModal() {
    const overlay = document.createElement('div');
    overlay.className = 'tsm-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'tsm-dialog li2i-dialog';
    dialog.innerHTML = `
        <div class="tsm-header">
            <h3>${t('script.autoT2IModalHeading')}</h3>
            <button type="button" id="at2i-close-btn" class="tsm-close-btn" title="${t('common.close')}">×</button>
        </div>
        <div class="tsm-body li2i-body">
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('script.autoI2IPositiveLabel')}</label>
                <textarea id="at2i-positive" rows="5"></textarea>
                <span style="font-size:11px; color:var(--text-secondary);">${t('script.autoI2IPositiveHint')}</span>
            </div>
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('script.autoI2INegativeLabel')}</label>
                <textarea id="at2i-negative" rows="5"></textarea>
            </div>
            <div class="fontmgr-style-group">
                <label style="cursor:pointer; display:flex; align-items:center; gap:4px;">
                    <input type="checkbox" id="at2i-skip-empty-prompt"> ${t('script.autoI2ISkipEmptyPromptLabel')}
                </label>
            </div>
            <div class="fontmgr-style-group">
                <span id="at2i-status" style="font-size:12px; color:var(--text-secondary);"></span>
                <button type="button" id="at2i-run-btn" class="btn primary" style="margin-left:auto;">${t('layout.i2iRunBtn')}</button>
            </div>
            <div style="margin:8px 0 4px; border-top:1px solid var(--border-color); padding-top:8px; font-size:11px; color:var(--text-secondary); letter-spacing:0.05em;">
                ${t('script.autoT2ISettingsHeading')}
            </div>
            <div class="fontmgr-style-group">
                <label style="cursor:pointer; display:flex; align-items:center; gap:4px;">
                    <input type="checkbox" id="at2i-default-wf-enabled"> ${t('layout.i2iUseDefaultWf')}
                </label>
            </div>
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('layout.i2iWfFileLabel')}</label>
                <input type="text" id="at2i-default-wf-name" placeholder="cc_t2i_default.json">
            </div>
            <div class="fontmgr-style-group">
                <button type="button" id="at2i-settings-save-btn" class="btn small secondary">${t('common.save')}</button>
                <span id="at2i-settings-status" style="font-size:11px; color:var(--text-secondary); margin-left:8px;"></span>
            </div>
        </div>
    `;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const $ = id => dialog.querySelector('#' + id);

    $('at2i-positive').value = _autoT2IPositive;
    $('at2i-negative').value = _autoT2INegative;
    $('at2i-skip-empty-prompt').checked = _autoT2ISkipEmptyPrompt;

    $('at2i-positive').addEventListener('input', e => { _autoT2IPositive = e.target.value; });
    $('at2i-negative').addEventListener('input', e => { _autoT2INegative = e.target.value; });
    attachTranslateButton($('at2i-positive'));
    attachTranslateButton($('at2i-negative'));
    $('at2i-skip-empty-prompt').addEventListener('change', e => { _autoT2ISkipEmptyPrompt = e.target.checked; });

    // T2I設定（I2I設定とは独立のデフォルトワークフロー、14-integrations.js）
    const curWf = getT2ISettingsState();
    $('at2i-default-wf-enabled').checked = curWf.enabled;
    $('at2i-default-wf-name').value = curWf.file;
    $('at2i-settings-save-btn').addEventListener('click', () => {
        saveT2ISettingsState($('at2i-default-wf-enabled').checked, $('at2i-default-wf-name').value);
        const wfStatusEl = $('at2i-settings-status');
        wfStatusEl.textContent = t('layout.i2iSettingsSaved');
        setTimeout(() => { wfStatusEl.textContent = ''; }, 2000);
    });

    const close = () => document.body.removeChild(overlay);
    const onKeydown = (e) => { if (e.key === 'Escape') closeAndCleanup(); };
    document.addEventListener('keydown', onKeydown);
    const closeAndCleanup = () => { document.removeEventListener('keydown', onKeydown); close(); };

    $('at2i-close-btn').addEventListener('click', closeAndCleanup);
    overlay.addEventListener('click', e => { if (e.target === overlay) closeAndCleanup(); });

    $('at2i-run-btn').addEventListener('click', async () => {
        const runBtn = $('at2i-run-btn');
        const statusEl = $('at2i-status');

        runBtn.disabled = true;
        runBtn.textContent = t('layout.i2iRunningBtn');

        const result = await _runAutoImageGenerateT2I({
            positive: _autoT2IPositive,
            negative: _autoT2INegative,
            skipEmptyPrompt: _autoT2ISkipEmptyPrompt,
            // Runは常にモーダルに今表示されているチェックボックス/ファイル名の値を使う
            // （「保存」ボタンは次回モーダルを開いたときの初期値を保存するだけで、Run自体には影響しない）
            wfEnabled: $('at2i-default-wf-enabled').checked,
            wfFile: $('at2i-default-wf-name').value,
        }, statusEl);

        runBtn.disabled = false;
        runBtn.textContent = t('layout.i2iRunBtn');

        if (!result.ok) return;
        if (result.successCount === 0) {
            alert(t('script.autoComicGenerateAllFailed'));
            return;
        }

        closeAndCleanup();
        await switchTab('layout');
        alert(result.failCount > 0
            ? t('script.autoComicGenerateFailedSome', result.successCount, result.failCount)
            : t('script.autoComicGenerateSuccess', result.successCount));
    });
}

// ============================================================
// 「画像を一括生成（I2I）」モーダル
// レイアウトタブのI2Iモーダル（15-pixifx-bridge.js openLayoutI2IModal）をベースにした
// スクリプトタブ版。既存I2Iモーダルと異なり対象選択（選択画像/ページ全体）は無く、
// 常に対応付け済みの全コマが対象。Positiveはモーダルの全体指示＋コマごとの画像プロンプトを
// 結合、Negativeはモーダルの全体指示のみを使う。状態はモジュールスコープに保持し、
// モーダルを開き直しても入力値を引き継ぐ（openLayoutI2IModalと同じ設計）。
// ============================================================

let _autoI2IPositive = '';
let _autoI2INegative = '';
let _autoI2IDenoise = 1.0;
let _autoI2ISkipEmptyPrompt = false;

// 対応付け済みの各コマについて、コマの現在の画像を入力にI2Iを順次リクエストし、結果で置き換える。
// skipEmptyPromptがtrueの場合、コマの画像プロンプトが空のコマはスルーする（T2Iと同じ絞り込み）。
// falseの場合は全対応付け済みコマが対象（モーダルの全体Positive/Negativeのみでも処理される）。
async function _runAutoImageGenerateI2I({ positive, negative, denoise, skipEmptyPrompt, wfEnabled, wfFile }, statusEl) {
    const mapping = _computeMapping();
    if (!mapping) return { ok: false };
    if (mapping.error === 'noActivePage') { alert(t('script.autoComicMapNoActivePage')); return { ok: false }; }

    const { mapped, warning } = mapping;
    _autoComicRenderResult(mapped, warning);

    const targets = skipEmptyPrompt
        ? mapped.filter(item => item.imagePrompt && item.imagePrompt.trim())
        : mapped;
    if (targets.length === 0) { alert(t('script.autoComicGenerateNoPrompt')); return { ok: false }; }

    const tr = await _autoComicTranslate(positive, negative, targets, statusEl);
    if (!tr) return { ok: false };
    const { positivesTr, negativesTr } = tr;

    pushHistory();

    let successCount = 0;
    let failCount = 0;
    for (let i = 0; i < targets.length; i++) {
        const item = targets[i];
        if (statusEl) statusEl.textContent = t('script.autoComicGenerateProgress', i + 1, targets.length);

        const panel = state.activePage.panels.find(p => p.id === item.panelId);
        const bbox = panel?.points ? getBoundingBoxFromPoints(panel.points) : null;
        if (!bbox || !bbox.width || !bbox.height) { failCount++; continue; }

        try {
            const { width, height } = pickSdxlResolution(bbox.width / bbox.height);
            const blob = await _getPanelImageBlob(panel, bbox, width, height);
            if (!blob) { failCount++; continue; }

            const genResult = await sendI2IRunToWorkflowStudio(blob, {
                positive: positivesTr[i],
                negative: negativesTr[i],
                denoise,
            }, { enabled: wfEnabled, file: wfFile });
            if (!genResult?.ok || !genResult.url) {
                console.warn('[AutoComic I2I] generate failed for panel', item.panelId, genResult?.message);
                failCount++;
                continue;
            }

            const dataUrl = await _urlToDataUrl(genResult.url);
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = dataUrl;
            });
            state.selectedPanelId = item.panelId;
            state.selectedOverlay = false;
            // T2Iバッチと同じ理由で、bboxへストレッチする明示的なplacement＋preserveAspectRatio="none"を渡す
            await insertImage(
                dataUrl, img.width, img.height,
                { preserveAspectRatio: 'none' },
                { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height },
            );
            successCount++;
        } catch (e) {
            console.error('[AutoComic I2I] image insert error:', e);
            failCount++;
        }
    }

    if (statusEl) statusEl.textContent = '';
    return { ok: true, successCount, failCount };
}

function _openAutoComicI2IModal() {
    const overlay = document.createElement('div');
    overlay.className = 'tsm-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'tsm-dialog li2i-dialog';
    dialog.innerHTML = `
        <div class="tsm-header">
            <h3>${t('script.autoI2IModalHeading')}</h3>
            <button type="button" id="ai2i-close-btn" class="tsm-close-btn" title="${t('common.close')}">×</button>
        </div>
        <div class="tsm-body li2i-body">
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('script.autoI2IPositiveLabel')}</label>
                <textarea id="ai2i-positive" rows="5"></textarea>
                <span style="font-size:11px; color:var(--text-secondary);">${t('script.autoI2IPositiveHint')}</span>
            </div>
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('script.autoI2INegativeLabel')}</label>
                <textarea id="ai2i-negative" rows="5"></textarea>
            </div>
            <div class="fontmgr-style-group">
                <label>${t('layout.i2iDenoiseLabel')}</label>
                <input type="number" id="ai2i-denoise" min="0" max="1" step="0.01" style="width:70px;">
            </div>
            <div class="fontmgr-style-group">
                <label style="cursor:pointer; display:flex; align-items:center; gap:4px;">
                    <input type="checkbox" id="ai2i-skip-empty-prompt"> ${t('script.autoI2ISkipEmptyPromptLabel')}
                </label>
            </div>
            <div class="fontmgr-style-group">
                <span id="ai2i-status" style="font-size:12px; color:var(--text-secondary);"></span>
                <button type="button" id="ai2i-run-btn" class="btn primary" style="margin-left:auto;">${t('layout.i2iRunBtn')}</button>
            </div>
            <div style="margin:8px 0 4px; border-top:1px solid var(--border-color); padding-top:8px; font-size:11px; color:var(--text-secondary); letter-spacing:0.05em;">
                ${t('layout.i2iSettingsHeading')}
            </div>
            <div class="fontmgr-style-group">
                <label style="cursor:pointer; display:flex; align-items:center; gap:4px;">
                    <input type="checkbox" id="ai2i-default-wf-enabled"> ${t('layout.i2iUseDefaultWf')}
                </label>
            </div>
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('layout.i2iWfFileLabel')}</label>
                <input type="text" id="ai2i-default-wf-name" placeholder="cc_i2i_default.json">
            </div>
            <div class="fontmgr-style-group">
                <button type="button" id="ai2i-settings-save-btn" class="btn small secondary">${t('common.save')}</button>
                <span id="ai2i-settings-status" style="font-size:11px; color:var(--text-secondary); margin-left:8px;"></span>
            </div>
        </div>
    `;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const $ = id => dialog.querySelector('#' + id);

    $('ai2i-positive').value = _autoI2IPositive;
    $('ai2i-negative').value = _autoI2INegative;
    $('ai2i-denoise').value  = _autoI2IDenoise;
    $('ai2i-skip-empty-prompt').checked = _autoI2ISkipEmptyPrompt;

    $('ai2i-positive').addEventListener('input', e => { _autoI2IPositive = e.target.value; });
    $('ai2i-negative').addEventListener('input', e => { _autoI2INegative = e.target.value; });
    attachTranslateButton($('ai2i-positive'));
    attachTranslateButton($('ai2i-negative'));
    $('ai2i-denoise').addEventListener('input', e => {
        _autoI2IDenoise = Math.max(0, Math.min(1, parseFloat(e.target.value)));
        if (Number.isNaN(_autoI2IDenoise)) _autoI2IDenoise = 1.0;
    });
    $('ai2i-skip-empty-prompt').addEventListener('change', e => { _autoI2ISkipEmptyPrompt = e.target.checked; });

    // I2I設定（レイアウトタブのI2Iモーダル・ImageタブのSelect I2Iパネルと共有データ、14-integrations.js）
    const curWf = getI2ISettingsState();
    $('ai2i-default-wf-enabled').checked = curWf.enabled;
    $('ai2i-default-wf-name').value = curWf.file;
    $('ai2i-settings-save-btn').addEventListener('click', () => {
        saveI2ISettingsState($('ai2i-default-wf-enabled').checked, $('ai2i-default-wf-name').value);
        const wfStatusEl = $('ai2i-settings-status');
        wfStatusEl.textContent = t('layout.i2iSettingsSaved');
        setTimeout(() => { wfStatusEl.textContent = ''; }, 2000);
    });

    const close = () => document.body.removeChild(overlay);
    const onKeydown = (e) => { if (e.key === 'Escape') closeAndCleanup(); };
    document.addEventListener('keydown', onKeydown);
    const closeAndCleanup = () => { document.removeEventListener('keydown', onKeydown); close(); };

    $('ai2i-close-btn').addEventListener('click', closeAndCleanup);
    overlay.addEventListener('click', e => { if (e.target === overlay) closeAndCleanup(); });

    $('ai2i-run-btn').addEventListener('click', async () => {
        const runBtn = $('ai2i-run-btn');
        const statusEl = $('ai2i-status');

        runBtn.disabled = true;
        runBtn.textContent = t('layout.i2iRunningBtn');

        const result = await _runAutoImageGenerateI2I({
            positive: _autoI2IPositive,
            negative: _autoI2INegative,
            denoise: _autoI2IDenoise,
            skipEmptyPrompt: _autoI2ISkipEmptyPrompt,
            // Runは常にモーダルに今表示されているチェックボックス/ファイル名の値を使う
            // （「保存」ボタンは次回モーダルを開いたときの初期値を保存するだけで、Run自体には影響しない）
            wfEnabled: $('ai2i-default-wf-enabled').checked,
            wfFile: $('ai2i-default-wf-name').value,
        }, statusEl);

        runBtn.disabled = false;
        runBtn.textContent = t('layout.i2iRunBtn');

        if (!result.ok) return;
        if (result.successCount === 0) {
            alert(t('script.autoComicGenerateAllFailed'));
            return;
        }

        closeAndCleanup();
        await switchTab('layout');
        alert(result.failCount > 0
            ? t('script.autoComicGenerateFailedSome', result.successCount, result.failCount)
            : t('script.autoComicGenerateSuccess', result.successCount));
    });
}

// ============================================================
// 「画像を一括生成（Nanobanana）」モーダル
// Workflow Studio版I2Iモーダル（_openAutoComicI2IModal）と対の実装。対象コマの絞り込み・
// Positive結合・pushHistory等の設計は同じだが、生成バックエンドがNanobanana（Gemini画像生成
// API、nanobanana.js）である点、モデル選択・2K生成トグルを持つ点、解像度プリセットが
// pickNanobananaResolution()である点が異なる。Gemini画像生成APIにdenoising strength相当の
// パラメータは存在しない（変化の度合いは自然言語プロンプトのみで制御する仕様）ため、
// I2I強度スライダーは持たない。まずは別モーダルとして実装し、将来的にはバックエンド選択式の
// 1モーダルへ統合することも検討している。
// ============================================================

let _autoNbModel = 'gemini-3.1-flash-lite-image';
let _autoNbPositive = '';
let _autoNbNegative = '';
let _autoNbImageSize = '';
let _autoNbSkipEmptyPrompt = false;

// 対応付け済みの各コマについて、コマの現在の画像を入力にNanobanana I2I生成を順次リクエストし、
// 結果を該当コマへ挿入する。skipEmptyPromptの絞り込みは_runAutoImageGenerateI2Iと同じ。
async function _runAutoImageGenerateNanobanana({ model, positive, negative, imageSize, skipEmptyPrompt }, statusEl) {
    const mapping = _computeMapping();
    if (!mapping) return { ok: false };
    if (mapping.error === 'noActivePage') { alert(t('script.autoComicMapNoActivePage')); return { ok: false }; }

    const { mapped, warning } = mapping;
    _autoComicRenderResult(mapped, warning);

    const targets = skipEmptyPrompt
        ? mapped.filter(item => item.imagePrompt && item.imagePrompt.trim())
        : mapped;
    if (targets.length === 0) { alert(t('script.autoComicGenerateNoPrompt')); return { ok: false }; }

    pushHistory();

    let successCount = 0;
    let failCount = 0;
    for (let i = 0; i < targets.length; i++) {
        const item = targets[i];
        if (statusEl) statusEl.textContent = t('script.autoComicGenerateProgress', i + 1, targets.length);

        const panel = state.activePage.panels.find(p => p.id === item.panelId);
        const bbox = panel?.points ? getBoundingBoxFromPoints(panel.points) : null;
        if (!bbox || !bbox.width || !bbox.height) { failCount++; continue; }

        try {
            const { width, height } = pickNanobananaResolution(bbox.width / bbox.height);
            const blob = await _getPanelImageBlob(panel, bbox, width, height);
            if (!blob) { failCount++; continue; }
            const inputDataUrl = await _blobToDataUrl(blob);

            const genPayload = {
                model,
                prompt: _composeOverallPrompt(positive, item.imagePrompt),
                negative_prompt: _composeOverallPrompt(negative, item.imageNegative),
                width, height,
                num_images: 1,
                seed: Math.floor(Math.random() * 1000000),
                images: [{ data: inputDataUrl, mime: 'image/png' }],
            };
            if (imageSize) genPayload.image_size = imageSize;
            const images = await requestNanobananaGenerate(genPayload);

            const { dataUrl } = await saveNanobananaImageAndMaybeEagle(images[0], 'nanobanana_autocomic');

            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = dataUrl;
            });
            state.selectedPanelId = item.panelId;
            state.selectedOverlay = false;
            // Gemini側が返す実解像度は指定プリセット通りとは限らないため、T2I/I2Iバッチと
            // 同じくbboxへストレッチする明示的なplacement＋preserveAspectRatio="none"を渡す
            await insertImage(
                dataUrl, img.width, img.height,
                { preserveAspectRatio: 'none' },
                { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height },
            );
            successCount++;
        } catch (e) {
            console.error('[AutoComic Nanobanana] generate/insert error for panel', item.panelId, e);
            failCount++;
        }
    }

    if (statusEl) statusEl.textContent = '';
    return { ok: true, successCount, failCount };
}

function _openAutoComicNanobananaModal() {
    const overlay = document.createElement('div');
    overlay.className = 'tsm-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'tsm-dialog li2i-dialog';
    dialog.innerHTML = `
        <div class="tsm-header">
            <h3>${t('script.autoNbModalHeading')}</h3>
            <button type="button" id="anb-close-btn" class="tsm-close-btn" title="${t('common.close')}">×</button>
        </div>
        <div class="tsm-body li2i-body">
            <div class="fontmgr-style-group">
                <span id="anb-connection-status" class="comfyui-status disconnected">${t('script.autoNbCheckingConnection')}</span>
            </div>
            <div class="fontmgr-style-group">
                <label>${t('nb.modelLabel')}</label>
                <select id="anb-model" class="comfyui-select">
                    <option value="gemini-3.1-flash-lite-image">gemini-3.1-flash-lite-image</option>
                    <option value="gemini-3.1-flash-image">gemini-3.1-flash-image</option>
                    <option value="gemini-3-pro-image">gemini-3-pro-image</option>
                    <option value="gemini-nano-banana-2.1">gemini-nano-banana-2.1</option>
                    <option value="gemini-nano-banana-3">gemini-nano-banana-3</option>
                </select>
                <label style="margin-left:8px;">${t('nb.imageSizeLabel')}</label>
                <select id="anb-image-size" class="comfyui-select" title="${t('nb.imageSizeHint')}">
                    <option value="">${t('nb.imageSize1k')}</option>
                    <option value="2K">2K</option>
                    <option value="4K">4K</option>
                </select>
            </div>
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('script.autoI2IPositiveLabel')}</label>
                <textarea id="anb-positive" rows="5"></textarea>
                <span style="font-size:11px; color:var(--text-secondary);">${t('script.autoI2IPositiveHint')}</span>
            </div>
            <div class="fontmgr-style-group" style="flex-direction:column; align-items:stretch;">
                <label class="fontmgr-style-group-label">${t('script.autoI2INegativeLabel')}</label>
                <textarea id="anb-negative" rows="5"></textarea>
            </div>
            <div class="fontmgr-style-group">
                <label style="cursor:pointer; display:flex; align-items:center; gap:4px;">
                    <input type="checkbox" id="anb-skip-empty-prompt"> ${t('script.autoI2ISkipEmptyPromptLabel')}
                </label>
            </div>
            <span style="font-size:11px; color:var(--text-secondary);">${t('script.autoNbResolutionHint')}</span>
            <div class="fontmgr-style-group">
                <span id="anb-status" style="font-size:12px; color:var(--text-secondary);"></span>
                <button type="button" id="anb-run-btn" class="btn primary" style="margin-left:auto;">${t('layout.i2iRunBtn')}</button>
            </div>
        </div>
    `;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const $ = id => dialog.querySelector('#' + id);

    $('anb-model').value = _autoNbModel;
    $('anb-image-size').value = _autoNbImageSize;
    $('anb-positive').value = _autoNbPositive;
    $('anb-negative').value = _autoNbNegative;
    $('anb-skip-empty-prompt').checked = _autoNbSkipEmptyPrompt;

    $('anb-model').addEventListener('change', e => { _autoNbModel = e.target.value; });
    $('anb-image-size').addEventListener('change', e => { _autoNbImageSize = e.target.value; });
    $('anb-positive').addEventListener('input', e => { _autoNbPositive = e.target.value; });
    $('anb-negative').addEventListener('input', e => { _autoNbNegative = e.target.value; });
    $('anb-skip-empty-prompt').addEventListener('change', e => { _autoNbSkipEmptyPrompt = e.target.checked; });

    // 接続状態チェック（未接続ならRun実行をブロックする、nanobanana.jsのrefreshApiKey()と
    // 同じロジックを共有）
    let _connected = false;
    (async () => {
        const { connected, text } = await checkNanobananaKeyStatus();
        _connected = connected;
        const statusEl = $('anb-connection-status');
        statusEl.textContent = text;
        statusEl.className = `comfyui-status ${connected ? 'connected' : 'disconnected'}`;
    })();

    const close = () => document.body.removeChild(overlay);
    const onKeydown = (e) => { if (e.key === 'Escape') closeAndCleanup(); };
    document.addEventListener('keydown', onKeydown);
    const closeAndCleanup = () => { document.removeEventListener('keydown', onKeydown); close(); };

    $('anb-close-btn').addEventListener('click', closeAndCleanup);
    overlay.addEventListener('click', e => { if (e.target === overlay) closeAndCleanup(); });

    $('anb-run-btn').addEventListener('click', async () => {
        if (!_connected) { alert(t('nb.apiKeyMissing')); return; }

        const runBtn = $('anb-run-btn');
        const statusEl = $('anb-status');

        runBtn.disabled = true;
        runBtn.textContent = t('layout.i2iRunningBtn');

        const result = await _runAutoImageGenerateNanobanana({
            model: _autoNbModel,
            positive: _autoNbPositive,
            negative: _autoNbNegative,
            imageSize: _autoNbImageSize,
            skipEmptyPrompt: _autoNbSkipEmptyPrompt,
        }, statusEl);

        runBtn.disabled = false;
        runBtn.textContent = t('layout.i2iRunBtn');

        if (!result.ok) return;
        if (result.successCount === 0) {
            alert(t('script.autoComicGenerateAllFailed'));
            return;
        }

        closeAndCleanup();
        await switchTab('layout');
        alert(result.failCount > 0
            ? t('script.autoComicGenerateFailedSome', result.successCount, result.failCount)
            : t('script.autoComicGenerateSuccess', result.successCount));
    });
}

let _autoComicBridgeInited = false;
function initAutoComicBridge() {
    if (_autoComicBridgeInited) return;
    _autoComicBridgeInited = true;
    document.getElementById('script-autocomic-map-btn')?.addEventListener('click', _handleAutoComicMapClick);
    document.getElementById('script-autocomic-balloon-btn')?.addEventListener('click', _handleAutoBalloonGenerateClick);
    document.getElementById('script-autocomic-generate-btn')?.addEventListener('click', _openAutoComicT2IModal);
    document.getElementById('script-autocomic-generate-i2i-btn')?.addEventListener('click', _openAutoComicI2IModal);
    document.getElementById('script-autocomic-generate-nanobanana-btn')?.addEventListener('click', _openAutoComicNanobananaModal);
}

export { initAutoComicBridge };
