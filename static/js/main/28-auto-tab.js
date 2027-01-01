// ============================================================
// main.js 分割ファイル (追加): Autoタブ（AIマンガ自動作成）
// type="module" として読み込まれる。
// 主なトップレベル定義: initAutoTab
//
// 構成: サブタブ「ストーリー・脚本」（3ペイン: 左=お題/作成、中央=ストーリー・脚本・メモ、右=Chat・設定）と
//       サブタブ「レイアウト」（ストーリー・脚本の完成後に実装）。
// 作品データは既存のスクリプトタブとは独立（localStorage の別キー）。連携は行わない。
// LLM呼び出しは ../auto-ai-client.js、プロンプト/パースは ../auto-story-core.js（どちらもDOM非依存）。
// ============================================================

import { t, getLang } from '../i18n.js';
import {
    getBackendDefaultUrl, isValidBackendUrl, loadAiSettings, saveAiSettings, validateAiSettings, aiChat,
    fetchModels, testConnection, unloadModel, getGeminiKeyStatus, fetchGeminiTextModels, suggestHostMatchedUrl,
    geminiThinkingLevels, geminiThinkingOptions,
} from '../auto-ai-client.js';
import { requestVramPrepare, describeVramResult, isLoopbackUrl } from '../vram-prepare.js';
import {
    IMPORTANCE_LEVELS, BUBBLE_TYPES, blankScript, blankPanel, blankDialogue, normalizeScript, parseScriptResponse,
    buildStoryMessages, pastStoryEndings, buildScriptMessages, cloneSampleScript, getSampleTheme, getSampleStory,
    AUTO_TOOLS, getToolPrompt, buildChatSystemMessage, buildImagePromptMessages, scriptToJson, parseScriptJson,
} from '../auto-story-core.js';
import { generateAutoImage, listWorkflowFilenames } from './28a-auto-image.js';
import { attachTranslateButton, refreshTranslateButtons } from '../prompt-translate.js';
import { LAYOUT_STYLES, READING_ORDERS } from '../auto-layout-core.js';
import { initAutoLayoutSubtab, forgetAutoLayout, transferAllPages, isAutoLayoutReady } from './28b-auto-layout-tab.js';
import { refreshAiPanel, syncAiPanelControls, showAiPanelSettings } from './31-ai-panel.js';
import { estimateScript } from '../auto-decision.js';
import { getDecisionSettings, testDecisionConnection } from '../decision-client.js';
import { copyText } from '../mcp-settings.js';

const CURRENT_KEY = 'ccc_auto_current';   // 作業中の作品（オートセーブ）
const WORKS_KEY = 'ccc_auto_works';       // 保存済みの作品一覧（スクリプトタブの作品とは別キー）

const $ = (id) => document.getElementById(id);
const CHAT_MAX_MESSAGES = 60;             // 作品に保存するチャット履歴の上限（古いものから捨てる）
const UNDO_MAX = 10;                      // 「Chatの返答を反映」の取り消し履歴の上限
const IMAGES_MAX = 30;                    // 作品に記録する生成画像の上限（ファイル自体は output/cc_auto/ に残る）

const auto = { work: null, inited: false, busy: false, undo: [] };

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ============================================================
// 作品データ（localStorage）
// ============================================================

function newId() {
    return 'auto-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// pageWidth/pageHeight/margin*/gapPx/strokeWidthは、このアプリの「作品」（11a-work-manager.js）
// と同じ単位系（1ユーザー単位=0.01mm。テンプレートウィザードと同じ規約）。既定値はB5縦（18200×25700）。
function blankLayoutSettings() {
    return {
        style: 'balanced', readingOrder: 'rtl', pageWidth: 18200, pageHeight: 25700, gapPx: 200,
        marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
        strokeWidth: 60, fontFamily: '', fontSizePt: 80,
    };
}

function blankWork() {
    return { id: newId(), name: '', theme: '', pageCount: 2, story: '', script: blankScript(), memo: '', chat: [], images: [], layout: blankLayoutSettings(), updatedAt: Date.now() };
}

function clampPageCount(v) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(50, Math.max(1, n)) : 2;
}

function normalizeLayoutSettings(data) {
    const base = blankLayoutSettings();
    if (!data || typeof data !== 'object') return base;
    const pageWidth = Math.max(200, parseInt(data.pageWidth, 10) || base.pageWidth);
    const pageHeight = Math.max(200, parseInt(data.pageHeight, 10) || base.pageHeight);
    // 余白の入力ミス（桁が飛んだ大きすぎる値等）でコマ配置領域がページ外に出ないよう、
    // ページ幅・高さ自体を上限としてクランプする（実際の下限クランプはauto-layout-core.js
    // のcontentAreaFromMargins()がさらに厳密に行うが、保存データ自体も常識的な値に保つ）
    const clampMargin = (v, max) => Math.max(0, Math.min(parseInt(v, 10) || 0, max));
    return {
        style: LAYOUT_STYLES.includes(data.style) ? data.style : base.style,
        readingOrder: READING_ORDERS.includes(data.readingOrder) ? data.readingOrder : base.readingOrder,
        pageWidth,
        pageHeight,
        gapPx: Math.max(0, parseInt(data.gapPx, 10) || 0),
        marginTop: clampMargin(data.marginTop, pageHeight),
        marginBottom: clampMargin(data.marginBottom, pageHeight),
        marginLeft: clampMargin(data.marginLeft, pageWidth),
        marginRight: clampMargin(data.marginRight, pageWidth),
        strokeWidth: Math.max(0, parseInt(data.strokeWidth, 10) || base.strokeWidth),
        fontFamily: typeof data.fontFamily === 'string' ? data.fontFamily : base.fontFamily,
        fontSizePt: Math.max(6, parseInt(data.fontSizePt, 10) || base.fontSizePt),
    };
}

function normalizeWork(data) {
    const base = blankWork();
    if (!data || typeof data !== 'object') return base;
    return {
        id: typeof data.id === 'string' && data.id ? data.id : base.id,
        name: typeof data.name === 'string' ? data.name : '',
        theme: typeof data.theme === 'string' ? data.theme : '',
        pageCount: clampPageCount(data.pageCount),
        story: typeof data.story === 'string' ? data.story : '',
        script: normalizeScript(data.script) || blankScript(),
        memo: typeof data.memo === 'string' ? data.memo : '',
        chat: Array.isArray(data.chat)
            ? data.chat.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-CHAT_MAX_MESSAGES)
            : [],
        images: Array.isArray(data.images)
            ? data.images.filter((im) => im && typeof im.url === 'string' && im.url.startsWith('/ccc_auto_output/')).slice(-IMAGES_MAX)
            : [],
        layout: normalizeLayoutSettings(data.layout),
        updatedAt: Number(data.updatedAt) || Date.now(),
    };
}

function readJson(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}

function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 容量超過等でも画面操作は継続する */ }
}

function getWorks() {
    const list = readJson(WORKS_KEY, []);
    return Array.isArray(list) ? list.map(normalizeWork) : [];
}

function saveCurrent() {
    auto.work.updatedAt = Date.now();
    writeJson(CURRENT_KEY, auto.work);
    renderSteps();
}

// 保存済みの内容（更新時刻は除く）と現在の内容が異なるか。未保存の作品は、何か入力があれば「変更あり」。
function serializeForCompare(work) {
    return JSON.stringify({ ...work, updatedAt: 0 });
}

function isDirty() {
    const saved = getWorks().find((w) => w.id === auto.work.id);
    if (saved) return serializeForCompare(saved) !== serializeForCompare(auto.work);
    const w = auto.work;
    return !!(w.name || w.theme || w.story || w.memo || w.script.pages.length || w.chat.length || w.images.length);
}

// ============================================================
// 表示の共通処理
// ============================================================

function setStatus(id, kind, text) {
    const el = $(id);
    if (!el) return;
    el.className = 'auto-status' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
}

// 接続失敗時、ページのホスト名（127.0.0.1/localhost）と接続先が食い違っていれば対処のヒントを付ける
export function withHostHint(message, url) {
    const suggest = message === 'Failed to fetch' ? suggestHostMatchedUrl(url) : '';
    return suggest ? `${message}\n${t('auto.msgHostHint', location.hostname, suggest)}` : message;
}

export function settingsProblemMessage(code) {
    return { noModel: t('auto.errNoModel'), invalidUrl: t('auto.errInvalidUrl'), noGeminiModel: t('auto.errNoGeminiModel') }[code] || code;
}

function updateButtons() {
    const hasStory = !!auto.work.story.trim();
    const create = $('auto-create-btn');
    const sample = $('auto-sample-btn');
    const script = $('auto-script-create-btn');
    if (create) create.disabled = auto.busy;
    if (sample) sample.disabled = auto.busy;
    if (script) script.disabled = auto.busy || !hasStory;   // ストーリーが空の間は脚本を作成できない（2段階の徹底）
    ['auto-img-make-prompt-btn', 'auto-img-generate-btn', 'auto-script-decide-btn'].forEach((id) => { const b = $(id); if (b) b.disabled = auto.busy; });
    syncAiPanelControls();
}

async function runBusy(statusId, busyText, fn) {
    if (auto.busy) return;
    auto.busy = true;
    updateButtons();
    setStatus(statusId, 'busy', busyText);
    try {
        await fn();
    } catch (e) {
        console.error('[Auto]', e);
        const s = loadAiSettings();
        const url = s.engine === 'local' ? (s.backendUrl || getBackendDefaultUrl(s.backend)) : '';
        setStatus(statusId, 'error', t('auto.statusError', withHostHint(e?.message || String(e), url)));
    } finally {
        auto.busy = false;
        updateButtons();
    }
}

// ============================================================
// 工程バー（ストーリー → 脚本 → コマ割り → 画像 → 仕上げ・出力）: 済んだ工程に✓を付け、押すとその画面を開く
// ============================================================

export function renderSteps() {
    if (!auto.work) return;
    const panels = auto.work.script.pages.flatMap((p) => p.panels);
    const drawn = panels.filter((p) => p.imageUrl).length;
    const done = {
        story: !!auto.work.story.trim(),
        script: panels.length > 0,
        layout: panels.length > 0 && isAutoLayoutReady(),
        images: panels.length > 0 && drawn === panels.length,
    };
    document.querySelectorAll('[data-auto-step]').forEach((b) => b.classList.toggle('done', !!done[b.dataset.autoStep]));
    const count = $('auto-step-image-count');
    if (count) count.textContent = panels.length ? ` ${drawn}/${panels.length}` : '';
}

function onStepClick(e) {
    const step = e.target.closest('[data-auto-step]')?.dataset.autoStep;
    if (!step) return;
    if (step === 'story' || step === 'script') {
        showStorySubtab();
        switchCenterTab(step);
        return;
    }
    document.querySelector('[data-auto-subtab="layout"]').click();
    if (step === 'finish') transferAllPages();
}

// ============================================================
// 作品バー（作品名・保存・読込・削除）
// ============================================================

function renderWorkBar() {
    $('auto-work-name').value = auto.work.name;
    const select = $('auto-work-select');
    const works = getWorks().sort((a, b) => b.updatedAt - a.updatedAt);
    select.innerHTML = `<option value="">${esc(t('auto.workSelectPlaceholder'))}</option>` +
        works.map((w) => `<option value="${esc(w.id)}">${esc(w.name || t('auto.workUntitled'))}</option>`).join('');
    select.value = works.some((w) => w.id === auto.work.id) ? auto.work.id : '';
}

function loadWork(work) {
    auto.work = normalizeWork(work);
    auto.undo = [];
    saveCurrent();
    renderAll();
}

function onWorkNew() {
    if (isDirty() && !confirm(t('auto.confirmNewWork'))) return;
    loadWork(blankWork());
}

function onWorkSave() {
    if (!auto.work.name.trim()) auto.work.name = t('auto.workUntitled');
    saveCurrent();
    const works = getWorks().filter((w) => w.id !== auto.work.id);
    works.push(normalizeWork(auto.work));
    writeJson(WORKS_KEY, works);
    renderWorkBar();
    setStatus('auto-status', 'ok', t('auto.workSaved'));
}

function onWorkSelect() {
    const id = $('auto-work-select').value;
    if (!id) return;
    const target = getWorks().find((w) => w.id === id);
    if (!target || id === auto.work.id) return;
    if (isDirty() && !confirm(t('auto.confirmNewWork'))) {
        renderWorkBar();
        return;
    }
    loadWork(target);
}

function onWorkDelete() {
    const name = auto.work.name || t('auto.workUntitled');
    if (!confirm(t('auto.confirmDeleteWork', name))) return;
    writeJson(WORKS_KEY, getWorks().filter((w) => w.id !== auto.work.id));
    loadWork(blankWork());
}

// ============================================================
// 左ペイン・ストーリー・メモ
// ============================================================

function renderLeftAndStory() {
    $('auto-theme').value = auto.work.theme;
    $('auto-page-count').value = auto.work.pageCount;
    $('auto-story').value = auto.work.story;
    $('auto-memo').value = auto.work.memo;
}

function switchCenterTab(name) {
    document.querySelectorAll('[data-auto-center]').forEach((btn) => btn.classList.toggle('active', btn.dataset.autoCenter === name));
    ['story', 'script', 'preview-h', 'preview-v', 'memo'].forEach((key) => { $('auto-center-' + key).style.display = key === name ? '' : 'none'; });
    // プレビューは常に最新の脚本内容で再生成する読み取り専用表示（開くたびに作り直す）
    if (name === 'preview-h') renderAutoPreview('h');
    else if (name === 'preview-v') renderAutoPreview('v');
}

// ============================================================
// 脚本プレビュー（横・縦）: 全ページの脚本を「背景描写・演技指示（任意でON/OFF）」＋
// 「話者：セリフ」の形式でページ横断のテキストとして表示する読み取り専用タブ。
// スクリプトタブのプレビュー横／縦（21a-script-manga.js）と同じ考え方だが、あちらの
// page.sceneに相当するもの（ページ単位の見出し）はAutoの脚本データに無く、代わりに
// panel.action（背景描写・演技指示）を持つため、その表示要否をチェックボックスで切り替える。
// ============================================================

const AUTO_PREVIEW_SHOW_ACTION_KEY = 'ccc_auto_preview_show_action';

function getPreviewShowAction() {
    try { return localStorage.getItem(AUTO_PREVIEW_SHOW_ACTION_KEY) !== '0'; } catch { return true; }
}
function setPreviewShowAction(v) {
    try { localStorage.setItem(AUTO_PREVIEW_SHOW_ACTION_KEY, v ? '1' : '0'); } catch { /* ignore */ }
}

function renderAutoPreview(axis) {
    const showAction = getPreviewShowAction();
    const cbH = $('auto-preview-show-action-h');
    const cbV = $('auto-preview-show-action-v');
    if (cbH) cbH.checked = showAction;
    if (cbV) cbV.checked = showAction;

    const container = $(axis === 'h' ? 'auto-preview-h-container' : 'auto-preview-v-container');
    if (!container) return;
    const lineClass = axis === 'h' ? 'auto-preview-h-line' : 'auto-preview-v-line';
    const pageStartClass = axis === 'h' ? 'auto-preview-h-page-start' : 'auto-preview-v-page-start';
    const actionClass = axis === 'h' ? 'auto-preview-h-action' : 'auto-preview-v-action';
    const dialogueClass = axis === 'h' ? 'auto-preview-h-dialogue' : 'auto-preview-v-dialogue';

    const parts = [];
    auto.work.script.pages.forEach((page, pageIdx) => {
        let isFirstLineOfPage = true;
        const lineClasses = (cls) => {
            const withStart = (isFirstLineOfPage && pageIdx > 0) ? `${lineClass} ${cls} ${pageStartClass}` : `${lineClass} ${cls}`;
            isFirstLineOfPage = false;
            return withStart;
        };
        page.panels.forEach((panel) => {
            if (showAction && panel.action && panel.action.trim()) {
                parts.push(`<div class="${lineClasses(actionClass)}">${esc(panel.action.trim())}</div>`);
            }
            panel.dialogues.filter((d) => d.text && d.text.trim()).forEach((d) => {
                const prefix = d.character ? `${d.character}：` : '';
                parts.push(`<div class="${lineClasses(dialogueClass)}">${esc(prefix + d.text)}</div>`);
            });
        });
    });
    container.innerHTML = parts.length ? parts.join('') : `<div class="auto-empty">${esc(t('auto.scriptEmpty'))}</div>`;
}

// お題・プロンプト入力ダイアログ（左ペインをモーダル化したもの）
// 過去作（保存した作品のうち、いま開いていないもの）の題名と結末。似た結末を避けるよう、ストーリー生成に渡す
const AVOID_KEY = 'ccc_auto_avoid_past';
const pastEndings = () => pastStoryEndings(getWorks().filter((w) => w.id !== auto.work.id));
const avoidPast = () => $('auto-avoid-past').checked;

function openThemeDialog() {
    const dlg = $('auto-theme-dialog');
    if (!dlg) return;
    const past = pastEndings().length;
    $('auto-avoid-past').disabled = !past;
    $('auto-avoid-past').checked = past > 0 && localStorage.getItem(AVOID_KEY) === '1';
    $('auto-avoid-past-label').textContent = past ? t('auto.avoidPast', past) : t('auto.avoidPastNone');
    dlg.style.display = 'flex';
    $('auto-theme').focus();
}

function closeThemeDialog() {
    const dlg = $('auto-theme-dialog');
    if (dlg) dlg.style.display = 'none';
}

// ストーリー生成（1段階目）
async function onCreateStory() {
    const theme = $('auto-theme').value.trim();
    if (!theme) { setStatus('auto-theme-status', 'error', t('auto.errThemeEmpty')); return; }
    const settings = loadAiSettings();
    const problem = validateAiSettings(settings);
    if (problem) { setStatus('auto-theme-status', 'error', settingsProblemMessage(problem)); return; }
    if (auto.work.story.trim() && !confirm(t('auto.confirmOverwriteStory'))) return;

    const pageCount = clampPageCount($('auto-page-count').value);
    await runBusy('auto-theme-status', t('auto.statusGeneratingStory'), async () => {
        const avoid = avoidPast() ? pastEndings() : [];
        const { content } = await aiChat(settings, buildStoryMessages({ theme, pageCount, lang: getLang(), avoid }));
        const story = (content || '').trim();
        if (!story) throw new Error(t('auto.errEmptyResponse'));
        auto.work.theme = theme;
        auto.work.pageCount = pageCount;
        auto.work.story = story;
        saveCurrent();
        renderLeftAndStory();
        switchCenterTab('story');
        setStatus('auto-theme-status', 'ok', t('auto.statusStoryDone'));
        closeThemeDialog();
    });
}

function onSample() {
    const w = auto.work;
    if ((w.story.trim() || w.script.pages.length) && !confirm(t('auto.confirmOverwriteSample'))) return;
    const lang = getLang();
    w.theme = getSampleTheme(lang);
    w.pageCount = 2;
    w.story = getSampleStory(lang);
    w.script = cloneSampleScript(lang);
    saveCurrent();
    renderAll();
    switchCenterTab('story');
    setStatus('auto-theme-status', 'ok', t('auto.statusSampleLoaded'));
    closeThemeDialog();
}

// ============================================================
// 脚本（2段階目の生成と、構造化された編集）
// ============================================================

function showRawOutput(raw) {
    const box = $('auto-raw-output');
    $('auto-raw-output-text').textContent = raw || '';
    box.style.display = raw ? '' : 'none';
    box.open = false;
}

// ストーリーから脚本を作って反映する。戻り値: { ok, kind, message, pages }。busy管理・上書きの確認は呼び出し側
// retry: 出力が崩れて読み取れなかったとき、もう1回だけ作り直す（チャットから使うとき。小型モデルは壊れたJSONを返すことがある）
async function createScriptFromStory(settings, { statusId, signal, retry = false } = {}) {
    const work = auto.work;
    showRawOutput('');
    const { content } = await aiChat(settings, buildScriptMessages({ story: work.story.trim(), theme: work.theme, pageCount: work.pageCount, lang: getLang() }), { json: true, signal });
    const raw = (content || '').trim();
    if (!raw) throw new Error(t('auto.errEmptyResponse'));
    if (auto.work !== work) return { ok: false, kind: 'error', message: t('aiPanel.workChanged') };
    const parsed = parseScriptResponse(raw);
    if (!parsed && retry) return createScriptFromStory(settings, { statusId, signal });
    if (!parsed) {
        showRawOutput(raw);
        return { ok: false, kind: 'error', message: t('auto.errParseFailed') };
    }
    pushUndo();
    work.script = parsed.script;
    saveCurrent();
    renderScript();
    // 'json-repaired'（末尾の閉じ括弧を補って復元）・'lines'（行ベース復元）は
    // どちらもLLM出力が崩れていた復元経路なので、内容確認を促し生出力も表示する
    if (parsed.method !== 'json') showRawOutput(raw);
    const pages = parsed.script.pages.length;
    const message = parsed.method !== 'json' ? t('auto.statusScriptRecovered', pages) : t('auto.statusScriptDone', pages);
    setStatus(statusId, 'ok', message);
    // 設定で意思決定モデルの推定がONなら、続けてフキダシの形・重要度を推定する
    const decision = await estimateWithDecisionModel(statusId);
    return { ok: true, kind: decision?.kind || 'ok', message: decision ? `${message}\n${decision.text}` : message, pages };
}

async function onCreateScript() {
    if (!auto.work.story.trim()) { setStatus('auto-script-status', 'error', t('auto.errStoryEmpty')); return; }
    const settings = loadAiSettings();
    const problem = validateAiSettings(settings);
    if (problem) { setStatus('auto-script-status', 'error', settingsProblemMessage(problem)); return; }
    if (auto.work.script.pages.length && !confirm(t('auto.confirmOverwriteScript'))) return;

    await runBusy('auto-script-status', t('auto.statusGeneratingScript'), async () => {
        const res = await createScriptFromStory(settings, { statusId: 'auto-script-status' });
        setStatus('auto-script-status', res.kind, res.message);
    });
}

function renderScript() {
    const list = $('auto-script-list');
    const pages = auto.work.script.pages;
    if (!pages.length) {
        list.innerHTML = `<div class="auto-empty">${esc(t('auto.scriptEmpty'))}</div>`;
        return;
    }
    const importanceOpts = (cur) => IMPORTANCE_LEVELS.map((v) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(t('auto.importance.' + v))}</option>`).join('');
    const bubbleOpts = (cur) => BUBBLE_TYPES.map((v) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(t('auto.bubble.' + v))}</option>`).join('');

    list.innerHTML = pages.map((page, pi) => {
        const panelsHtml = page.panels.map((panel, ci) => {
            const dialoguesHtml = panel.dialogues.map((d, di) => `
                <div class="auto-dialogue-row" data-d="${di}">
                    <input type="text" data-field="character" value="${esc(d.character)}" placeholder="${esc(t('auto.characterPlaceholder'))}" />
                    <input type="text" data-field="text" value="${esc(d.text)}" placeholder="${esc(t('auto.dialoguePlaceholder'))}" />
                    <select data-field="bubbleType">${bubbleOpts(d.bubbleType)}</select>
                    <button class="auto-mini-btn danger" data-act="del-dialogue" title="${esc(t('auto.deleteDialogue'))}" data-ic="x"></button>
                </div>`).join('');
            return `
                <div class="auto-panel" data-c="${ci}">
                    <div class="auto-panel-head">
                        <span class="auto-panel-title">${esc(t('auto.panelTitle', ci + 1))}</span>
                        <span>
                            <select data-field="importance">${importanceOpts(panel.importance)}</select>
                            <button class="auto-mini-btn danger" data-act="del-panel" title="${esc(t('auto.deletePanel'))}" data-ic="x"></button>
                        </span>
                    </div>
                    <div class="auto-field-label">${esc(t('auto.actionLabel'))}</div>
                    <textarea data-field="action" rows="2">${esc(panel.action)}</textarea>
                    ${dialoguesHtml}
                    <div>
                        <button class="auto-mini-btn" data-act="add-dialogue">${esc(t('auto.addDialogue'))}</button>
                        <button class="auto-mini-btn" data-act="send-chat-image" title="${esc(t('auto.sendChatImageTitle'))}">${esc(t('auto.sendChatImage'))}</button>
                    </div>
                </div>`;
        }).join('');
        return `
            <div class="auto-page" data-p="${pi}">
                <div class="auto-page-head">
                    <span class="auto-page-title">${esc(t('auto.pageTitle', pi + 1))}</span>
                    <button class="auto-mini-btn danger" data-act="del-page" title="${esc(t('auto.deletePage'))}" data-ic="x"></button>
                </div>
                ${panelsHtml}
                <div><button class="auto-mini-btn" data-act="add-panel">${esc(t('auto.addPanel'))}</button></div>
            </div>`;
    }).join('');
}

// 入力欄・セレクトの変更を脚本データへ反映する（再描画せず、フォーカスを保つ）
function onScriptFieldChange(e) {
    const el = e.target;
    const field = el.dataset?.field;
    if (!field) return;
    const pi = Number(el.closest('.auto-page')?.dataset.p);
    const ci = Number(el.closest('.auto-panel')?.dataset.c);
    const panel = auto.work.script.pages[pi]?.panels[ci];
    if (!panel) return;
    if (field === 'action') panel.action = el.value;
    else if (field === 'importance') panel.importance = el.value;
    else {
        const dlg = panel.dialogues[Number(el.closest('.auto-dialogue-row')?.dataset.d)];
        if (!dlg) return;
        dlg[field] = el.value;
    }
    saveCurrent();
}

// 追加・削除などの構造変更（再描画する）
function onScriptClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const pages = auto.work.script.pages;
    const pi = Number(btn.closest('.auto-page')?.dataset.p);
    const ci = Number(btn.closest('.auto-panel')?.dataset.c);
    const di = Number(btn.closest('.auto-dialogue-row')?.dataset.d);
    const act = btn.dataset.act;
    if (act === 'send-chat-image') {
        // このコマの背景描写・演技指示を、Chatの画像生成プロンプトへ送る（既存入力は上書き）
        const panel = pages[pi]?.panels[ci];
        if (!panel) return;
        switchRightTab('image');
        $('auto-img-prompt').value = (panel.action || '').trim();
        $('auto-img-prompt').focus();
        return;
    }
    if (act === 'del-page') pages.splice(pi, 1);
    else if (act === 'add-panel') pages[pi]?.panels.push(blankPanel());
    else if (act === 'del-panel') pages[pi]?.panels.splice(ci, 1);
    else if (act === 'add-dialogue') pages[pi]?.panels[ci]?.dialogues.push(blankDialogue());
    else if (act === 'del-dialogue') pages[pi]?.panels[ci]?.dialogues.splice(di, 1);
    else return;
    saveCurrent();
    renderScript();
}

// ------------------------------------------------------------
// 脚本のJSON: ファイル・貼り付けから取り込む／ファイル・クリップボードへ書き出す（LLMは使わない）
// ------------------------------------------------------------

const SCRIPT_JSON_MAX_BYTES = 5 * 1024 * 1024;

// 戻り値: エラー文。取り込めたとき・上書きの確認で取り消したときは ''
function importScriptJson(raw) {
    const { script, error, detail } = parseScriptJson(raw);
    if (error) return t(error === 'syntax' ? 'auto.jsonErrSyntax' : 'auto.jsonErrNoPanels', detail);
    if (auto.work.script.pages.length && !confirm(t('auto.confirmOverwriteScript'))) return '';
    pushUndo();
    auto.work.script = script;
    forgetAutoLayout();   // 前の脚本のコマ割りを使い回さない
    saveCurrent();
    showRawOutput('');
    renderScript();
    closeJsonDialog();
    setStatus('auto-script-status', 'ok', t('auto.jsonImported', script.pages.length, script.pages.reduce((n, p) => n + p.panels.length, 0)));
    return '';
}

async function onScriptJsonFile(e) {
    const file = e.target.files[0];
    e.target.value = '';   // 同じファイルを続けて選べるようにする
    if (!file) return;
    const problem = file.size > SCRIPT_JSON_MAX_BYTES ? t('auto.jsonErrTooLarge') : importScriptJson(await file.text());
    if (problem) setStatus('auto-script-status', 'error', problem);
}

function openJsonDialog() {
    $('auto-json-text').value = '';
    setStatus('auto-json-status', '', '');
    $('auto-json-dialog').style.display = 'flex';
    $('auto-json-text').focus();
}

function closeJsonDialog() {
    $('auto-json-dialog').style.display = 'none';
}

function onScriptJsonExport() {
    if (!auto.work.script.pages.length) { setStatus('auto-script-status', 'error', t('auto.jsonErrEmpty')); return; }
    const url = URL.createObjectURL(new Blob([scriptToJson(auto.work.script)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(auto.work.name.trim() || 'script').replace(/[\\/:*?"<>|]+/g, '_')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus('auto-script-status', 'ok', t('auto.jsonExported', a.download));
}

async function onScriptJsonCopy() {
    if (!auto.work.script.pages.length) { setStatus('auto-script-status', 'error', t('auto.jsonErrEmpty')); return; }
    try {
        await copyText(scriptToJson(auto.work.script));
        setStatus('auto-script-status', 'ok', t('auto.jsonCopied'));
    } catch {
        setStatus('auto-script-status', 'error', t('auto.jsonCopyFailed'));
    }
}

function onAddPage() {
    auto.work.script.pages.push({ panels: [blankPanel()] });
    saveCurrent();
    renderScript();
    const list = $('auto-script-list');
    list.scrollTop = list.scrollHeight;
}

// ============================================================
// AIの設定（WFS AI TOOL の設定と同じ項目。CC側に保存）。画面はAIチャットパネルの中にある（⚙ボタン）
// ============================================================

function checkedValue(name) {
    return document.querySelector(`input[name="${name}"]:checked`)?.value || '';
}

function setRadio(name, value) {
    document.querySelectorAll(`input[name="${name}"]`).forEach((r) => { r.checked = r.value === value; });
}

function fillSelect(id, names, selected) {
    const sel = $(id);
    const list = selected && !names.includes(selected) ? [selected, ...names] : names;
    sel.innerHTML = `<option value=""></option>` + list.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    sel.value = selected || '';
}

function fillThinkingLevelSelect(sel, model, value) {
    sel.replaceChildren(...geminiThinkingOptions(model).map((o) => new Option(o.label, o.value)));
    sel.value = value || '';
}

// 画像生成の設定は、選んでいるエンジンの欄だけ開く（ほかは見出しを押すと開く）
function openEngineFold(engine) {
    document.querySelectorAll('[data-img-engine]').forEach((d) => { d.open = d.dataset.imgEngine === engine; });
}

function updateEngineSections() {
    const engine = checkedValue('auto-engine');
    $('auto-set-local').style.display = engine === 'local' ? '' : 'none';
    $('auto-set-gemini').style.display = engine === 'gemini' ? '' : 'none';
}

function renderSettings() {
    const s = loadAiSettings();
    setRadio('auto-engine', s.engine);
    setRadio('auto-backend', s.backend);
    $('auto-backend-url').value = s.backendUrl || getBackendDefaultUrl(s.backend);
    fillSelect('auto-model-select', [], s.model);
    $('auto-thinking').checked = !!s.thinkingMode;
    $('auto-max-tokens').value = s.maxTokens || 0;
    $('auto-release-llm').checked = s.releaseLlm !== false;
    fillSelect('auto-gemini-model-select', [], s.geminiModel);
    renderGeminiThinking(s.geminiThinkingLevel);
    updateEngineSections();
    // 画像生成: エンジンの選択（Chat側）と、各エンジンの設定
    setRadio('auto-imggen-engine', s.imageEngine);
    $('auto-img-wf-enabled').checked = !!s.imgLocalWfEnabled;
    fillSelect('auto-img-wf-select', [], s.imgLocalWfFile);
    $('auto-img-width').value = s.imgLocalWidth;
    $('auto-img-height').value = s.imgLocalHeight;
    $('auto-img-negative').value = s.imgLocalNegative;
    $('auto-img-gemini-model').value = s.imgGeminiModel;
    $('auto-img-gemini-res').value = s.imgGeminiResolution;
    $('auto-img-gemini-image-size').value = s.imgGeminiImageSize || '';
    $('auto-img-moss-width').value = s.imgMossWidth;
    $('auto-img-moss-height').value = s.imgMossHeight;
    openEngineFold(s.imageEngine);
    // フキダシ・意思決定モデル
    $('auto-balloon-autofit').checked = !!s.balloonAutoFit;
    $('auto-decision-bubble').checked = !!s.decisionBubbleType;
    $('auto-decision-importance').checked = !!s.decisionImportance;
    renderDecisionInfo();
    updateDecideButton();
}

async function refreshWorkflowList(silent) {
    const names = await listWorkflowFilenames();
    fillSelect('auto-img-wf-select', names, $('auto-img-wf-select').value);
    if (silent) return;
    if (names.length) setStatus('auto-settings-status', 'ok', t('auto.msgWorkflowsLoaded', names.length));
    else setStatus('auto-settings-status', 'error', t('auto.msgWorkflowsFailed'));
}

function currentUrlAndBackend() {
    const backend = checkedValue('auto-backend') || 'ollama';
    const url = ($('auto-backend-url').value.trim() || getBackendDefaultUrl(backend)).replace(/\/+$/, '');
    return { backend, url };
}

async function refreshLocalModels(silent) {
    const { backend, url } = currentUrlAndBackend();
    if (!isValidBackendUrl(url)) { if (!silent) setStatus('auto-settings-status', 'error', t('auto.msgInvalidUrl')); return; }
    try {
        const models = await fetchModels(url, backend);
        fillSelect('auto-model-select', models, $('auto-model-select').value);
        if (!silent) setStatus('auto-settings-status', 'ok', t('auto.msgModelsLoaded', models.length));
    } catch (e) {
        if (!silent) setStatus('auto-settings-status', 'error', t('auto.msgModelsFailed', withHostHint(e.message, url)));
    }
}

async function refreshGeminiStatus() {
    const { hasKey } = await getGeminiKeyStatus();
    const el = $('auto-gemini-key-status');
    el.textContent = hasKey ? t('auto.geminiKeyOk') : t('auto.geminiKeyMissing');
    el.style.color = hasKey ? '' : 'var(--err-text)';
    return hasKey;
}

async function refreshGeminiModels(silent) {
    if (!(await refreshGeminiStatus())) return;
    try {
        const models = await fetchGeminiTextModels();
        fillSelect('auto-gemini-model-select', models, $('auto-gemini-model-select').value);
        renderGeminiThinking($('auto-gemini-thinking').value || loadAiSettings().geminiThinkingLevel);
        if (!silent) setStatus('auto-settings-status', 'ok', t('auto.msgModelsLoaded', models.length));
    } catch (e) {
        if (!silent) setStatus('auto-settings-status', 'error', t('auto.msgModelsFailed', e.message));
    }
}

// Gemini 4 の思考レベル（Gemini 4 以外のモデルでは行ごと隠す。選んだ値がそのモデルに無ければ既定に戻す）
function renderGeminiThinking(value) {
    const model = $('auto-gemini-model-select').value;
    const levels = geminiThinkingLevels(model);
    $('auto-gemini-thinking-row').style.display = levels.length ? '' : 'none';
    fillThinkingLevelSelect($('auto-gemini-thinking'), model, levels.includes(value) ? value : '');
}

async function onTestConnection() {
    const { backend, url } = currentUrlAndBackend();
    if (!isValidBackendUrl(url)) { setStatus('auto-settings-status', 'error', t('auto.msgInvalidUrl')); return; }
    setStatus('auto-settings-status', 'busy', '…');
    try {
        const n = await testConnection(url, backend);
        setStatus('auto-settings-status', 'ok', t('auto.msgConnected', n));
        refreshLocalModels(true);
    } catch (e) {
        setStatus('auto-settings-status', 'error', t('auto.msgConnectFailed', withHostHint(e.message, url)));
    }
}

async function onUnloadModel() {
    const { backend, url } = currentUrlAndBackend();
    try {
        if (backend === 'ollama' && isLoopbackUrl(url)) {
            // Ollamaはロード中の全モデル（意思決定モデルを含む）をアンロード（設定タブ「VRAM調整」と同じサーバー処理）
            const d = await requestVramPrepare('all', undefined, [url]);
            setStatus('auto-settings-status', d.failed.length ? 'error' : 'ok', describeVramResult(d));
            return;
        }
        await unloadModel(url, backend, $('auto-model-select').value);
        setStatus('auto-settings-status', 'ok', t('auto.msgUnloaded'));
    } catch (e) {
        setStatus('auto-settings-status', 'error', e.message === 'UNSUPPORTED' ? t('auto.msgUnloadUnsupported') : t('auto.msgUnloadFailed', e.message));
    }
}

function onSaveSettings() {
    const engine = checkedValue('auto-engine') || 'local';
    const { backend } = currentUrlAndBackend();
    const url = $('auto-backend-url').value.trim();
    if (url && !isValidBackendUrl(url)) { setStatus('auto-settings-status', 'error', t('auto.msgInvalidUrl')); return; }
    saveAiSettings({
        engine,
        backend,
        backendUrl: url,
        model: $('auto-model-select').value,
        thinkingMode: $('auto-thinking').checked,
        maxTokens: Math.max(0, parseInt($('auto-max-tokens').value, 10) || 0),
        releaseLlm: $('auto-release-llm').checked,
        geminiModel: $('auto-gemini-model-select').value,
        geminiThinkingLevel: geminiThinkingLevels($('auto-gemini-model-select').value).length ? $('auto-gemini-thinking').value : '',
        imgLocalWfEnabled: $('auto-img-wf-enabled').checked,
        imgLocalWfFile: $('auto-img-wf-select').value,
        imgLocalWidth: Math.max(64, parseInt($('auto-img-width').value, 10) || 1024),
        imgLocalHeight: Math.max(64, parseInt($('auto-img-height').value, 10) || 1024),
        imgLocalNegative: $('auto-img-negative').value,
        imgGeminiModel: $('auto-img-gemini-model').value,
        imgGeminiResolution: $('auto-img-gemini-res').value,
        imgGeminiImageSize: $('auto-img-gemini-image-size').value,
        imgMossWidth: Math.min(4096, Math.max(256, parseInt($('auto-img-moss-width').value, 10) || 1024)),
        imgMossHeight: Math.min(4096, Math.max(256, parseInt($('auto-img-moss-height').value, 10) || 1024)),
        balloonAutoFit: $('auto-balloon-autofit').checked,
        decisionBubbleType: $('auto-decision-bubble').checked,
        decisionImportance: $('auto-decision-importance').checked,
    });
    updateDecideButton();
    refreshAiPanel();
    setStatus('auto-settings-status', 'ok', t('auto.msgSettingsSaved'));
}

// ------------------------------------------------------------
// 意思決定モデル（接続先・モデル・しきい値はWorkflow Studioの設定を読むだけ、decision-client.js）
// フキダシの形・コマの重要度を推定し、確率がしきい値以上のものだけ脚本へ書き込む（auto-decision.js）。
// ------------------------------------------------------------

function decisionEnabled() {
    const s = loadAiSettings();
    return !!(s.decisionBubbleType || s.decisionImportance);
}

// WFS側で設定が変わっている可能性があるため、設定タブを開くたび・テスト時に読み直して表示する
function renderDecisionInfo() {
    const d = getDecisionSettings();
    const el = $('auto-decision-info');
    el.textContent = d.configured ? t('auto.decisionInfo', d.backendLabel, d.model, d.threshold) : t('auto.decisionNotConfigured');
    el.style.color = d.configured ? '' : 'var(--err-text)';
}

function updateDecideButton() {
    const btn = $('auto-script-decide-btn');
    if (btn) btn.style.display = decisionEnabled() ? '' : 'none';
}

async function onDecisionTest() {
    renderDecisionInfo();
    setStatus('auto-settings-status', 'busy', '…');
    try {
        const { ms, yes } = await testDecisionConnection();
        setStatus('auto-settings-status', 'ok', t('auto.decisionTestOk', ms, typeof yes === 'number' ? yes.toFixed(3) : '?'));
    } catch (e) {
        setStatus('auto-settings-status', 'error', t('auto.decisionTestFailed', e?.message || String(e)));
    }
}

// 設定でONの項目を推定して脚本へ書き込み、結果の文言を返す（無効なら null）。busy管理は呼び出し側
async function estimateWithDecisionModel(statusId) {
    const s = loadAiSettings();
    const opts = { bubble: !!s.decisionBubbleType, importance: !!s.decisionImportance };
    if (!opts.bubble && !opts.importance) return null;
    const work = auto.work;
    const stats = await estimateScript(work.script, {
        ...opts,
        onProgress: (done, total) => setStatus(statusId, 'busy', t('auto.decisionRunning', done, total)),
    });
    if (auto.work !== work) return null;   // 推定中に別の作品へ切り替えた場合は書き込まない
    saveCurrent();
    renderScript();
    const parts = [];
    if (opts.bubble) parts.push(t('auto.decisionResultBubble', stats.bubble));
    if (opts.importance) parts.push(t('auto.decisionResultImportance', stats.importance));
    if (stats.failed) parts.push(t('auto.decisionResultFailed', stats.failed, stats.error));
    return { kind: stats.total && stats.failed === stats.total ? 'error' : 'ok', text: parts.join('\n') };
}

function onScriptDecide() {
    if (!auto.work.script.pages.length) { setStatus('auto-script-status', 'error', t('auto.scriptEmpty')); return; }
    runBusy('auto-script-status', t('auto.decisionRunning', 0, '…'), async () => {
        pushUndo();   // Chatの「反映を元に戻す」で推定前へ戻せるようにする
        const decision = await estimateWithDecisionModel('auto-script-status');
        if (decision) setStatus('auto-script-status', decision.kind, decision.text);
    });
}

function switchRightTab(name) {
    document.querySelectorAll('[data-auto-right]').forEach((btn) => btn.classList.toggle('active', btn.dataset.autoRight === name));
    ['chat', 'image'].forEach((key) => { $('auto-right-' + key).style.display = key === name ? '' : 'none'; });
}

// ============================================================
// Chat（ストーリー・脚本の相談と編集）
// 画面と送信は共通のAIチャットパネル（31-ai-panel.js）が受け持ち、ここは作品に関わる部分だけを autoChat として渡す。
// 返答は自動では反映せず、返答の下の「ストーリーに反映」「脚本に反映」ボタンで中央ペインへ反映する
// （反映前に確認でき、直前の状態へ戻せる）。
// ============================================================

function pushUndo() {
    auto.undo.push({ story: auto.work.story, layoutStyle: auto.work.layout.style, script: JSON.parse(JSON.stringify(auto.work.script)) });
    if (auto.undo.length > UNDO_MAX) auto.undo.shift();
    refreshAiPanel();
}

function undoApply() {
    const snap = auto.undo.pop();
    if (!snap) return false;
    auto.work.story = snap.story;
    auto.work.script = snap.script;
    auto.work.layout.style = snap.layoutStyle;
    saveCurrent();
    renderLeftAndStory();
    renderScript();
    updateButtons();
    refreshAiPanel();
    return true;
}

// 返答の下のボタン。status(kind, text) はパネルの状態表示
function onChatAction(act, msg, status) {
    if (act === 'to-image') {
        // 返答（場面の説明など）を画像プロンプト欄へ移す。「プロンプトを作成」で画像向けに書き直せる
        // 画像プロンプト職人の返答なら、プロンプトの部分だけを使う
        const written = msg.content.match(/```prompt\s*([\s\S]*?)```/i);
        $('auto-img-prompt').value = written ? written[1].trim() : msg.content.replace(/```[A-Za-z]*\s*[\s\S]*?```/g, '').trim();
        showStorySubtab();
        switchRightTab('image');
        $('auto-img-prompt').focus();
    } else if (act === 'apply-story') {
        if (auto.work.story.trim() && !confirm(t('auto.confirmOverwriteStory'))) return;
        pushUndo();
        auto.work.story = msg.content.trim();
        saveCurrent();
        renderLeftAndStory();
        updateButtons();
        switchCenterTab('story');
        status('ok', t('auto.chatAppliedStory'));
    } else if (act === 'apply-script') {
        const parsed = parseScriptResponse(msg.content);
        if (!parsed) { status('error', t('auto.chatApplyScriptFailed')); return; }
        if (auto.work.script.pages.length && !confirm(t('auto.confirmOverwriteScript'))) return;
        pushUndo();
        auto.work.script = parsed.script;
        saveCurrent();
        renderScript();
        switchCenterTab('script');
        const doneMsg = t('auto.chatAppliedScript', parsed.script.pages.length);
        status('ok', doneMsg);
        if (!decisionEnabled()) return;
        // 反映前の状態はpushUndo済みなので、「反映を元に戻す」で推定結果ごと戻せる
        runBusy('ai-panel-status', t('auto.decisionRunning', 0, '…'), async () => {
            const decision = await estimateWithDecisionModel('ai-panel-status');
            if (decision) status(decision.kind, `${doneMsg}\n${decision.text}`);
        });
    }
}

export const autoChat = {
    key: () => getAutoWork().id,
    // 送信時の作品に結び付いた会話。応答待ちの間に別の作品へ切り替えた場合は alive() が false になり、返答を捨てる
    session() {
        const work = getAutoWork();
        return {
            messages: () => work.chat,
            save(list) { work.chat = list.slice(-CHAT_MAX_MESSAGES); if (auto.work === work) saveCurrent(); },
            alive: () => auto.work === work,
        };
    },
    actions: () => [
        { act: 'apply-story', label: t('auto.chatApplyStory') },
        { act: 'apply-script', label: t('auto.chatApplyScript') },
        { act: 'to-image', label: t('auto.imgToPrompt') },
    ],
    onAction: onChatAction,
    quick: () => AUTO_TOOLS.map((tool) => ({ id: tool.id, label: t(tool.labelKey), prompt: getToolPrompt(tool.id, getLang()) })),
    quickProblem(id) {
        if (id === 'dialogue-polish' || id === 'draw-manga') return auto.work.script.pages.length ? '' : t('auto.errScriptEmpty');
        return auto.work.story.trim() ? '' : t('auto.errStoryEmpty');
    },
    system(includeContext, useTools) {
        const { theme, pageCount, story, script } = getAutoWork();
        return buildChatSystemMessage({ theme, pageCount, story, script, includeContext, lang: getLang(), useTools }).content;
    },
    busy: () => auto.busy,
    setBusy(busy) { auto.busy = busy; updateButtons(); },
    canUndo: () => auto.undo.length > 0,
    undo: undoApply,
};

function showStorySubtab() {
    document.querySelector('[data-auto-subtab="story"]').click();
}

// ============================================================
// AIチャットのツールから使う処理（31a-ai-panel-tools.js）。どれも「反映を元に戻す」で戻せる
// ============================================================

export const autoTools = {
    getStory() {
        const { theme, pageCount, story, script } = getAutoWork();
        return { theme, page_count: pageCount, story, script: { pages: script.pages } };
    },
    setStory(story) {
        pushUndo();
        auto.work.story = story.trim();
        saveCurrent();
        renderLeftAndStory();
        updateButtons();
        switchCenterTab('story');
    },
    async createScript(signal) {
        const res = await createScriptFromStory(loadAiSettings(), { statusId: 'auto-script-status', signal, retry: true });
        setStatus('auto-script-status', res.kind, res.message);
        if (res.ok) switchCenterTab('script');
        return res;
    },
    // 番号は1始まり。戻り値: エラー文（英語、LLM向け）。成功なら ''
    editDialogue(page, panel, line, text) {
        const pages = auto.work.script.pages;
        if (!pages.length) return 'The script is empty. Create it with create_script first.';
        const panels = pages[page - 1]?.panels;
        if (!panels) return `There is no page ${page}. The script has ${pages.length} pages.`;
        if (!panels[panel - 1]) return `There is no panel ${panel} on page ${page}. It has ${panels.length} panels.`;
        const lines = panels[panel - 1].dialogues;
        // セリフが1つだけのコマで、行番号がコマ番号と同じなら、1行目のこととみなす（小型モデルはコマ番号を行番号にしがち）。
        // それ以外のずれは、コマ番号のほうが違う（3コマ目の1行目を「1コマ目の3行目」と数える）ことがあるので、書き換えずに聞き直す
        if (lines.length === 1 && line === panel) line = 1;
        if (!lines[line - 1]) {
            const all = panels.flatMap((p, i) => p.dialogues.map((d, j) => ({ panel: i + 1, line: j + 1, text: d.text })));
            return `Nothing was changed: panel ${panel} has no line ${line}. Line numbers start again at 1 in every panel. Find the line you mean and call again with its numbers. Lines of page ${page}: ${JSON.stringify(all)}`;
        }
        pushUndo();
        lines[line - 1].text = text;
        saveCurrent();
        renderScript();
        switchCenterTab('script');
        return '';
    },
    // 空でないセリフを、番号（ページ-コマ-行）つきで返す
    lines() {
        return auto.work.script.pages.flatMap((p, i) => p.panels.flatMap((q, j) => q.dialogues
            .map((d, k) => ({ id: `${i + 1}-${j + 1}-${k + 1}`, character: d.character, text: d.text }))).filter((l) => l.text.trim()));
    },
    // list: [{ id, text }]。undo: 元に戻す位置を作るか（1回の依頼を何度かに分けて書き換えるときは、最初だけ）
    replaceLines(list, { undo = true } = {}) {
        if (undo) pushUndo();
        for (const { id, text } of list) {
            const [p, q, d] = id.split('-').map((n) => n - 1);
            auto.work.script.pages[p].panels[q].dialogues[d].text = text;
        }
        saveCurrent();
        renderScript();
        switchCenterTab('script');
    },
    // 4コマ漫画を1ページにする。append: 今の脚本の後ろに足す（false なら置き換える）
    writeFourPanels({ title, panels, append }) {
        pushUndo();
        const { work } = auto;
        const heads = t('auto.fourPanelHeads').split('|');
        const say = (p) => p.dialogues.map((d) => `${d.character ? `${d.character}: ` : ''}${d.text}`).join(' / ');
        const story = `【${title}】\n${panels.map((p, i) => `${heads[i]}: ${p.action}${say(p) ? ` — ${say(p)}` : ''}`).join('\n')}`;
        const { pages } = normalizeScript({ pages: [{ panels: panels.map((p) => ({ ...p, importance: 'Medium' })) }] });
        work.story = append && work.story.trim() ? `${work.story.trim()}\n\n${story}` : story;
        work.script = { ...work.script, pages: append ? [...work.script.pages, ...pages] : pages };
        // ページにするとき、同じ大きさの4コマが縦に並ぶようにする。ほかのページがあるときは、そのコマ割りを変えない
        if (work.script.pages.every((p) => p.panels.length === 4)) work.layout.style = 'vertical-strip';
        saveCurrent();
        renderLeftAndStory();
        renderScript();
        updateButtons();
        switchCenterTab('script');
        return work.script.pages.length;
    },
    addImage(image, prompt) {
        auto.work.images = [...auto.work.images, { url: image.url, filename: image.filename, prompt, engine: image.engine }].slice(-IMAGES_MAX);
        saveCurrent();
        renderImages();
    },
};

// AIの設定欄の初期化（AIチャットパネルの初期化時に1回。Autoタブを開いていなくても使えるようにする）
export function initAiSettings() {
    renderSettings();
    document.querySelectorAll('input[name="auto-engine"]').forEach((r) => r.addEventListener('change', () => {
        updateEngineSections();
        if (checkedValue('auto-engine') === 'gemini') refreshGeminiModels(true);
    }));
    document.querySelectorAll('input[name="auto-backend"]').forEach((r) => r.addEventListener('change', () => {
        // バックエンドを切り替えたら接続先を既定値へ戻し、モデル一覧を取り直す
        $('auto-backend-url').value = getBackendDefaultUrl(checkedValue('auto-backend'));
        fillSelect('auto-model-select', [], '');
        refreshLocalModels(true);
    }));
    $('auto-test-btn').addEventListener('click', onTestConnection);
    $('auto-unload-btn').addEventListener('click', onUnloadModel);
    $('auto-model-refresh-btn').addEventListener('click', () => refreshLocalModels(false));
    $('auto-gemini-refresh-btn').addEventListener('click', () => refreshGeminiModels(false));
    $('auto-gemini-model-select').addEventListener('change', () => renderGeminiThinking($('auto-gemini-thinking').value));
    $('auto-settings-save-btn').addEventListener('click', onSaveSettings);
    $('auto-decision-test-btn').addEventListener('click', onDecisionTest);
    $('auto-img-wf-refresh-btn').addEventListener('click', () => refreshWorkflowList(false));
}

// 設定欄を開くたび。初回は保存済みの接続先からモデル一覧を静かに更新する
let _settingsShown = false;
export function onAiSettingsShown() {
    renderDecisionInfo();
    if (_settingsShown) return;
    _settingsShown = true;
    if (checkedValue('auto-engine') === 'gemini') refreshGeminiModels(true);
    else refreshLocalModels(true);
    refreshWorkflowList(true);
}

// ------------------------------------------------------------
// Chat内の画像生成（エンジン選択は Chat 側、各エンジンの設定は設定タブ）
// LLMの返答から画像プロンプトを作り、生成ボタンで output/cc_auto/ へ保存する。
// ------------------------------------------------------------

function renderImages() {
    const box = $('auto-img-gallery');
    box.innerHTML = auto.work.images.map((im) =>
        `<a href="${esc(im.url)}" target="_blank" rel="noopener" title="${esc(im.prompt || '')}"><img src="${esc(im.url)}" alt="${esc(t('auto.imgOpen'))}" loading="lazy" /></a>`
    ).join('');
}

// 画像プロンプトの元になる説明: 入力欄 → 直近のAIの返答 → ストーリー の順に採用する
function imagePromptSource() {
    const typed = $('auto-img-prompt').value.trim();
    if (typed) return typed;
    const lastAi = [...auto.work.chat].reverse().find((m) => m.role === 'assistant');
    return (lastAi?.content || auto.work.story || '').replace(/```[A-Za-z]*\s*[\s\S]*?```/g, '').trim();
}

async function onMakeImagePrompt() {
    const description = imagePromptSource();
    if (!description) { setStatus('auto-img-status', 'error', t('auto.errImageNoSource')); return; }
    const settings = loadAiSettings();
    const problem = validateAiSettings(settings);
    if (problem) { setStatus('auto-img-status', 'error', settingsProblemMessage(problem)); return; }
    await runBusy('auto-img-status', t('auto.imgPromptMaking'), async () => {
        const { content } = await aiChat(settings, buildImagePromptMessages({ description, engine: settings.imageEngine }));
        const prompt = (content || '').trim().replace(/^["'`]+|["'`]+$/g, '');
        if (!prompt) throw new Error(t('auto.errEmptyResponse'));
        $('auto-img-prompt').value = prompt;
        setStatus('auto-img-status', 'ok', t('auto.imgPromptDone'));
    });
}

async function onGenerateImage() {
    const prompt = $('auto-img-prompt').value.trim();
    if (!prompt) { setStatus('auto-img-status', 'error', t('auto.errImagePromptEmpty')); return; }
    const settings = loadAiSettings();
    const work = auto.work;
    await runBusy('auto-img-status', t('auto.imgGenerating'), async () => {
        const image = await generateAutoImage(settings, prompt);
        if (auto.work !== work) return;   // 生成待ちの間に別の作品へ切り替えた場合は記録しない（ファイルは保存済み）
        work.images = [...work.images, { url: image.url, filename: image.filename, prompt, engine: image.engine }].slice(-IMAGES_MAX);
        saveCurrent();
        renderImages();
        setStatus('auto-img-status', 'ok', t('auto.imgDone', image.filename));
    });
}

// ============================================================
// 初期化
// ============================================================

function renderAll() {
    renderWorkBar();
    renderLeftAndStory();
    renderScript();
    renderImages();
    showRawOutput('');
    setStatus('auto-status', '', '');
    setStatus('auto-theme-status', '', '');
    setStatus('auto-script-status', '', '');
    setStatus('ai-panel-status', '', '');
    setStatus('auto-img-status', '', '');
    updateButtons();
    renderSteps();
}

function bindEvents() {
    // サブタブ（ストーリー・脚本 / オートレイアウト）
    document.querySelectorAll('[data-auto-subtab]').forEach((btn) => btn.addEventListener('click', () => {
        document.querySelectorAll('[data-auto-subtab]').forEach((b) => b.classList.toggle('active', b === btn));
        ['story', 'layout'].forEach((key) => { $('auto-subtab-' + key).style.display = key === btn.dataset.autoSubtab ? '' : 'none'; });
        refreshAiPanel();   // ストーリー・脚本では右ペインに固定し、オートレイアウトでは画面の右端へ移す
        if (btn.dataset.autoSubtab === 'layout') initAutoLayoutSubtab();
    }));
    $('auto-steps').addEventListener('click', onStepClick);
    document.querySelectorAll('[data-auto-center]').forEach((btn) => btn.addEventListener('click', () => switchCenterTab(btn.dataset.autoCenter)));
    document.querySelectorAll('[data-auto-right]').forEach((btn) => btn.addEventListener('click', () => switchRightTab(btn.dataset.autoRight)));

    // 作品バー
    $('auto-work-name').addEventListener('input', (e) => { auto.work.name = e.target.value; saveCurrent(); });
    $('auto-work-new-btn').addEventListener('click', onWorkNew);
    $('auto-work-save-btn').addEventListener('click', onWorkSave);
    $('auto-work-delete-btn').addEventListener('click', onWorkDelete);
    $('auto-work-select').addEventListener('change', onWorkSelect);

    // お題・プロンプト入力ダイアログ
    $('auto-theme-open-btn').addEventListener('click', openThemeDialog);
    $('auto-theme-close-btn').addEventListener('click', closeThemeDialog);
    $('auto-avoid-past').addEventListener('change', (e) => localStorage.setItem(AVOID_KEY, e.target.checked ? '1' : '0'));
    $('auto-theme-dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeThemeDialog(); });
    $('auto-theme').addEventListener('input', (e) => { auto.work.theme = e.target.value; saveCurrent(); });
    $('auto-page-count').addEventListener('change', (e) => {
        auto.work.pageCount = clampPageCount(e.target.value);
        e.target.value = auto.work.pageCount;
        saveCurrent();
    });
    $('auto-create-btn').addEventListener('click', onCreateStory);
    $('auto-sample-btn').addEventListener('click', onSample);

    // 中央ペイン
    $('auto-story').addEventListener('input', (e) => { auto.work.story = e.target.value; saveCurrent(); updateButtons(); });
    $('auto-memo').addEventListener('input', (e) => { auto.work.memo = e.target.value; saveCurrent(); });
    const onPreviewShowActionChange = (e) => {
        setPreviewShowAction(e.target.checked);
        renderAutoPreview('h');
        renderAutoPreview('v');
    };
    $('auto-preview-show-action-h').addEventListener('change', onPreviewShowActionChange);
    $('auto-preview-show-action-v').addEventListener('change', onPreviewShowActionChange);
    $('auto-script-create-btn').addEventListener('click', onCreateScript);
    $('auto-script-add-page-btn').addEventListener('click', onAddPage);
    $('auto-json-import-btn').addEventListener('click', () => $('auto-json-file').click());
    $('auto-json-file').addEventListener('change', onScriptJsonFile);
    $('auto-json-paste-btn').addEventListener('click', openJsonDialog);
    $('auto-json-export-btn').addEventListener('click', onScriptJsonExport);
    $('auto-json-copy-btn').addEventListener('click', onScriptJsonCopy);
    $('auto-json-close-btn').addEventListener('click', closeJsonDialog);
    $('auto-json-dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeJsonDialog(); });
    $('auto-json-apply-btn').addEventListener('click', () => {
        const problem = importScriptJson($('auto-json-text').value);
        if (problem) setStatus('auto-json-status', 'error', problem);
    });
    $('auto-script-decide-btn').addEventListener('click', onScriptDecide);
    const list = $('auto-script-list');
    list.addEventListener('input', onScriptFieldChange);
    list.addEventListener('change', onScriptFieldChange);
    list.addEventListener('click', onScriptClick);

    // 右ペイン: 画像生成
    document.querySelectorAll('input[name="auto-imggen-engine"]').forEach((r) => r.addEventListener('change', () => {
        saveAiSettings({ imageEngine: checkedValue('auto-imggen-engine') });   // エンジンの選択だけは即時に保存する
        openEngineFold(checkedValue('auto-imggen-engine'));
        refreshTranslateButtons();   // 🌐はローカル（Workflow Studio）のときだけ
    }));
    attachTranslateButton($('auto-img-prompt'), { visible: () => loadAiSettings().imageEngine !== 'gemini' });
    $('auto-img-make-prompt-btn').addEventListener('click', onMakeImagePrompt);
    $('auto-img-generate-btn').addEventListener('click', onGenerateImage);
    $('auto-img-settings-btn').addEventListener('click', () => { switchRightTab('chat'); showAiPanelSettings(); });
}

// ============================================================
// 28b-auto-layout-tab.js（オートレイアウトサブタブ）向けアクセサ
// 作品データ（auto.work）はこのファイル内のプライベート状態のため、循環import
// （28b-auto-layout-tab.js → 本ファイル）で必要最小限の読み書きだけを公開する。
// ============================================================

export function getAutoWork() {
    // Autoタブが一度も開かれていない（auto.workが未初期化の）状態でも、
    // フォントタブ等から既定フォント設定を保存できるよう、必要ならここで読み込む
    if (!auto.work) auto.work = normalizeWork(readJson(CURRENT_KEY, null));
    return auto.work;
}

// 開いている作品と、保存してある作品（ページの元になった脚本を探すため）
export function allAutoWorks() {
    const current = getAutoWork();
    return [current, ...getWorks().filter((w) => w.id !== current.id)];
}

export function saveAutoWork() {
    saveCurrent();
}

export function initAutoTab() {
    if (!auto.inited) {
        auto.inited = true;
        auto.work = normalizeWork(readJson(CURRENT_KEY, null));
        bindEvents();
    }
    renderAll();
}
