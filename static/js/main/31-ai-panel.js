// ============================================================
// main.js 分割ファイル (追加): AIチャットパネル（右側）
// 主なトップレベル定義: initAiPanel, refreshAiPanel
//
// どのタブからも開ける1つのパネルで、タブごとに形（置き場所・幅・ツール・クイック操作・文脈）が変わる。
//   - Autoタブの「ストーリー・脚本」… 右ペインの Chat の位置に固定表示。会話は作品ごと（28-auto-tab.js の autoChat）
//   - それ以外 … 画面の右端に並べる（幅が狭いときは重ねる）。会話は全タブ共通
// AIの設定（⚙）もこのパネルの中で開く（処理は 28-auto-tab.js の initAiSettings、保存先は ccc_auto_ai_settings）。
// ツールの往復は ../chat-tools.js、画面側のツールは 31a-ai-panel-tools.js。
// 計画: PLAN_ai_chat_tools.md
// ============================================================

import { t, getLang } from '../i18n.js';
import { loadAiSettings, validateAiSettings, aiChat, supportsVision, getBackendDefaultUrl } from '../auto-ai-client.js';
import {
    loadServerTools, callServerTool, toFunctionTool, detectLanguage, buildToolRules, stepsToMessages, trimStep, runToolLoop,
} from '../chat-tools.js';
import { isSvgCode, svgToDataUrls } from '../chat-svg.js';
import { insertSvgToPanel } from '../nanobanana.js';
import { autoChat, initAiSettings, onAiSettingsShown, settingsProblemMessage, withHostHint } from './28-auto-tab.js';
import { pagePanels, initPictures, renderPictureTray, takePictures, hasPictures, messagePictures } from './31b-ai-panel-pictures.js';
import { CLIENT_TOOLS, TAB_TOOLS, VISION_TOOLS, tabRules, pageContext } from './31a-ai-panel-tools.js';
import { state } from './01-state.js';
import { undo } from './07-pages.js';

const PREFS_KEY = 'ccc_ai_panel';        // { open: {tab: bool}, width: {tab: px}, tools: bool }
const CHAT_KEY = 'ccc_ai_panel_chat';    // Auto以外の会話
const CHAT_MAX = 60;
const THUMBS_MAX = 20;                   // 縮小画像を残す発言の数（localStorage の容量のため）
const WIDTH_MIN = 280;
const WIDTH_MAX = 720;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// タブごとの違い。width: 初期の幅、quick: クイック操作（aiPanel.quick.<id> / aiPanel.quickPrompt.<id>）
const COMMON_TOOLS = ['get_status', 'get_queue_status', 'list_assets', 'open_tab', 'generate_image'];
const TAB_MODES = {
    layout: { width: 320, quick: ['pageCheck', 'emptyPanels', 'assets'] },
    image: { quick: ['assets', 'vram'] },
    moss: { quick: ['mossModels', 'vram', 'queue'] },
    nanobanana: { quick: ['queue', 'status'] },
};
const modeOf = (tab) => ({ width: 380, quick: ['vram', 'queue'], ...TAB_MODES[tab] });

const panel = { tab: 'output', docked: false, busy: null, live: null, confirm: null, settings: false };
// busy: AbortController、live: 応答待ちの表示 { key, steps }、confirm: 確認カード { key, text, resolve }、settings: 設定を表示中か

// ============================================================
// 設定と会話の保存
// ============================================================

function readJson(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できなくても動作は続ける */ }
}

function prefs() {
    const p = readJson(PREFS_KEY, {});
    return { open: p.open || {}, width: p.width || {}, tools: p.tools !== false };
}

// 古い発言から縮小画像（data URL）だけを外す
function dropOldThumbs(list) {
    return list.map((m, i) => (i >= list.length - THUMBS_MAX ? m : {
        ...m,
        ...(m.images ? { images: m.images.map((p) => ({ ...p, thumb: '' })) } : {}),
        ...(m.steps ? { steps: m.steps.map((s) => (s.image?.startsWith('data:') ? { ...s, image: '' } : s)) } : {}),
    }));
}

// 会話の置き場所。messages は追加のたびに新しい配列へ差し替える
const commonChat = {
    messages: () => { const m = readJson(CHAT_KEY, []); return Array.isArray(m) ? m : []; },
    save: (list) => writeJson(CHAT_KEY, dropOldThumbs(list.slice(-CHAT_MAX))),
    alive: () => true,
};

const isAuto = () => panel.tab === 'auto';
const currentChat = () => (isAuto() ? autoChat.session() : commonChat);

// ============================================================
// 表示
// ============================================================

function setStatus(kind, text) {
    const el = $('ai-panel-status');
    el.className = 'auto-status' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
}

// SVGのコードは絵にして見せる。壊れていて描けないときは、その旨だけを出す（コードは下に残る）
function svgHtml(code) {
    const urls = svgToDataUrls(code);
    if (!urls) return `<div class="ai-svg-broken">${esc(t('aiPanel.svgBroken'))}</div>`;
    return `<img class="ai-svg-image" src="${esc(urls.view)}" alt="SVG" />`
        + `<div class="auto-chat-actions"><a class="auto-mini-btn ai-svg-save" href="${esc(urls.file)}" download="ai-chat.svg">${esc(t('aiPanel.svgSave'))}</a>`
        + (panel.tab === 'layout' ? `<button class="auto-mini-btn" data-svg-insert title="${esc(t('aiPanel.svgInsertTitle'))}">${esc(t('aiPanel.svgInsert'))}</button>` : '')
        + '</div>';
}

// 選択中のコマへ入れる。ページを開いた直後はオーバーレイが選ばれているので、コマを選ぶよう案内する。
// 入れるのは保存用と同じ、無害化済みのSVG
async function insertChatSvg(btn) {
    if (panel.busy) return;
    const target = pagePanels().find((p) => p.panel.id === state.selectedPanelId);
    if (!target || state.selectedOverlay || state.selectedDraft) { setStatus('error', t('nb.selectTargetPanel')); return; }
    const href = btn.parentElement.querySelector('.ai-svg-save').getAttribute('href');
    btn.disabled = true;
    try {
        const kind = await insertSvgToPanel(decodeURIComponent(href.slice(href.indexOf(',') + 1)), 'AI Chat SVG');
        setStatus('ok', t(kind === 'image' ? 'aiPanel.svgInsertedImage' : 'aiPanel.svgInserted', target.number));
    } catch (e) {
        console.error('[AI panel] SVG insert', e);
        setStatus('error', t('auto.statusError', e?.message || String(e)));
    } finally {
        btn.disabled = false;
    }
}

// ``` で囲まれたコードブロック（脚本JSON等）は長くなりがちなので折りたたむ。囲まずに書かれたSVGも同じ扱いにする
function bodyHtml(content) {
    const fence = /```[A-Za-z]*\s*([\s\S]*?)```|<svg[\s>][\s\S]*?<\/svg>/gi;
    let html = '';
    let last = 0;
    let m;
    while ((m = fence.exec(content)) !== null) {
        html += inlineHtml(content.slice(last, m.index));
        const code = (m[1] ?? m[0]).trim();
        if (isSvgCode(code)) html += svgHtml(code);
        html += `<details class="auto-chat-code"><summary>${esc(t('auto.chatCodeBlock'))}</summary><pre>${esc(code)}</pre></details>`;
        last = fence.lastIndex;
    }
    return html + inlineHtml(content.slice(last));
}

// 太字・コード・見出し・箇条書きの記号だけを整える（先にエスケープするので、返答中のHTMLは文字のまま出る）
function inlineHtml(text) {
    return esc(text)
        .replace(/^#{1,6} +(.+)$/gm, '<b>$1</b>')
        .replace(/^( *)[*-] +/gm, '$1・')
        .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
        .replace(/`([^`\n]+)`/g, '<code>$1</code>');
}

function stepsHtml(steps) {
    return (steps || []).map((s) => {
        const note = !s.ok ? t('aiPanel.stepFailed') : (s.count != null ? t('aiPanel.stepCount', s.count) : '');
        return `<details class="auto-chat-code ai-step${s.ok ? '' : ' failed'}"><summary>🔧 ${esc(s.name)}${note ? ` — ${esc(note)}` : ''}</summary><pre>${esc(JSON.stringify(s.args))}\n\n${esc(s.text)}</pre></details>`
            + (s.image?.startsWith('data:') ? `<img class="ai-step-image" src="${esc(s.image)}" alt="" />` : s.image ? `<a href="${esc(s.image)}" target="_blank" rel="noopener"><img class="ai-step-image" src="${esc(s.image)}" alt="${esc(t('auto.imgOpen'))}" /></a>` : '');
    }).join('');
}

// 利用者が添付した絵
function picturesHtml(images) {
    if (!images?.length) return '';
    return `<div class="ai-pic-row">${images.map((p) => `<span class="ai-pic" title="${esc(p.label)}">${p.thumb ? `<img src="${esc(p.thumb)}" alt="" />` : ''}<span>${esc(p.label)}</span></span>`).join('')}</div>`;
}

function messageHtml(m, i, actions) {
    const isAi = m.role === 'assistant';
    const buttons = isAi && m.content ? [...actions, { act: 'copy', label: t('auto.chatCopy') }] : [];
    return `
        <div class="auto-chat-msg ${isAi ? 'assistant' : 'user'}" data-i="${i}">
            <div class="auto-chat-role">${esc(t(isAi ? 'auto.chatRoleAssistant' : 'auto.chatRoleUser'))}</div>
            ${picturesHtml(m.images)}${stepsHtml(m.steps)}${m.content ? `<div class="auto-chat-body">${bodyHtml(m.content)}</div>` : ''}
            ${buttons.length ? `<div class="auto-chat-actions">${buttons.map((b) => `<button class="auto-mini-btn" data-act="${b.act}">${esc(b.label)}</button>`).join('')}</div>` : ''}
        </div>`;
}

function renderChat() {
    const box = $('ai-panel-messages');
    const msgs = currentChat().messages();
    const actions = isAuto() ? autoChat.actions() : [];
    let html = msgs.map((m, i) => messageHtml(m, i, actions)).join('');
    if (panel.live?.steps.length && panel.live.key === chatKey()) html += messageHtml({ role: 'assistant', steps: panel.live.steps }, -1, []);
    if (panel.confirm && panel.confirm.key === chatKey()) {
        html += `<div class="ai-confirm"><div class="auto-chat-body">${esc(panel.confirm.text)}</div><div class="auto-chat-actions">
            <button class="btn small primary" data-confirm="yes">${esc(t('aiPanel.confirmYes'))}</button>
            <button class="btn small secondary" data-confirm="no">${esc(t('aiPanel.confirmNo'))}</button></div></div>`;
    }
    box.innerHTML = html || `<div class="auto-empty">${esc(t(isAuto() ? 'auto.chatEmpty' : 'aiPanel.empty'))}</div>`;
    box.scrollTop = box.scrollHeight;
}

const chatKey = () => (isAuto() ? autoChat.key() : 'common');

function quickItems() {
    return isAuto() ? autoChat.quick()
        : modeOf(panel.tab).quick.map((id) => ({ id, label: t(`aiPanel.quick.${id}`), prompt: t(`aiPanel.quickPrompt.${id}`) }));
}

function renderControls() {
    const settings = loadAiSettings();
    const gemini = settings.engine === 'gemini';
    const blocked = !panel.busy && isAuto() && autoChat.busy();   // 脚本の作成中などは送信できない
    $('ai-panel-quick').innerHTML = quickItems().map((q) => `<button class="auto-mini-btn" data-quick="${esc(q.id)}">${esc(q.label)}</button>`).join('');
    $('ai-panel-quick').querySelectorAll('button').forEach((b) => { b.disabled = !!panel.busy || blocked; });
    $('ai-panel-context-row').style.display = isAuto() ? '' : 'none';
    // Autoは脚本・ストーリーの反映、レイアウトはページの「元に戻す」
    const undoBtn = $('ai-panel-undo-btn');
    undoBtn.style.display = isAuto() || panel.tab === 'layout' ? '' : 'none';
    undoBtn.textContent = t(isAuto() ? 'auto.chatUndo' : 'aiPanel.undoPage');
    undoBtn.disabled = !!panel.busy || (isAuto() && !autoChat.canUndo());
    $('ai-panel-tools').checked = prefs().tools;
    $('ai-panel-tools-row').title = t(gemini ? 'aiPanel.toolsGemini' : 'aiPanel.toolsTitle');
    const send = $('ai-panel-send-btn');
    send.textContent = t(panel.busy ? 'aiPanel.stop' : 'auto.chatSend');
    send.classList.toggle('danger', !!panel.busy);
    send.classList.toggle('primary', !panel.busy);
    send.disabled = blocked;
    $('ai-panel-clear-btn').disabled = !!panel.busy;
    renderPictureTray(panel.tab, !!panel.busy);
}

// 置き場所・幅・開閉を今のタブに合わせる。tabId を省略すると、今のタブのまま更新する
function refreshAiPanel(tabId) {
    const root = $('ai-panel');
    if (!root) return;
    const tabChanged = tabId && tabId !== panel.tab;
    if (tabId) panel.tab = tabId;
    const tab = panel.tab;
    const p = prefs();
    const docked = tab === 'auto' && document.querySelector('[data-auto-subtab].active')?.dataset.autoSubtab === 'story';
    const parent = docked ? $('auto-right-chat') : document.querySelector('.main-with-sidebar');
    if (root.parentElement !== parent) parent.appendChild(root);
    const open = docked || !!p.open[tab];
    const moved = panel.docked !== docked || (root.style.display !== 'none') !== open;
    panel.docked = docked;
    root.classList.toggle('docked', docked);
    root.style.display = open ? '' : 'none';
    root.style.width = docked ? '' : `${p.width[tab] || modeOf(tab).width}px`;
    const btn = $('ai-panel-toggle');
    btn.classList.toggle('active', open);
    btn.disabled = docked;
    $('ai-panel-main').style.display = panel.settings ? 'none' : '';
    $('ai-panel-settings').style.display = panel.settings ? '' : 'none';
    $('ai-panel-settings-btn').classList.toggle('active', panel.settings);
    if (!open) return notifyResize(moved || tabChanged);
    if (tabChanged && !panel.busy) setStatus('', '');
    renderControls();
    renderChat();
    notifyResize(moved || tabChanged);
}

// 作業領域の幅が変わるので、キャンバスを合わせ直してもらう（各タブは resize イベントで再描画する）
function notifyResize(needed) {
    if (needed) requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}

function toggleSettings(show) {
    panel.settings = show;
    refreshAiPanel();
    if (show) onAiSettingsShown();
}

// 設定を開く（パネルが閉じていれば開く）
function showAiPanelSettings() {
    if (!panel.docked) setOpen(true);
    toggleSettings(true);
}

// 会話の中に確認カードを出し、押されるまで待つ。パネルを閉じていても気付けるように開く
function askConfirm(key, text) {
    return new Promise((resolve) => {
        panel.confirm = { key, text, resolve };
        if (!panel.docked && !prefs().open[panel.tab]) setOpen(true);
        setStatus('busy', t('aiPanel.waitingConfirm'));
        renderChat();
    });
}

function answerConfirm(yes) {
    const c = panel.confirm;
    if (!c) return;
    panel.confirm = null;
    setStatus('busy', t('auto.chatThinking'));
    renderChat();
    c.resolve(yes);
}

function setOpen(open) {
    const p = prefs();
    p.open[panel.tab] = open;
    writeJson(PREFS_KEY, p);
    refreshAiPanel();
    if (open) $('ai-panel-input').focus();
}

// ============================================================
// 送信
// ============================================================

async function buildTools(tab, ctx, canSee) {
    const names = [...COMMON_TOOLS, ...(TAB_TOOLS[tab] || [])].filter((n) => canSee || !VISION_TOOLS.includes(n));
    const server = (await loadServerTools()).filter((d) => names.includes(d.name));
    const handlers = {};
    server.forEach((d) => { handlers[d.name] = { run: (args, signal) => callServerTool(d.name, args, signal) }; });
    const client = names.filter((n) => CLIENT_TOOLS[n]).map((n) => {
        const tool = CLIENT_TOOLS[n];
        handlers[n] = { ...tool, run: (args, signal) => tool.run(args, signal, ctx) };
        return tool.def;
    });
    return { tools: [...server, ...client].map(toFunctionTool), handlers };
}

function errorMessage(e, settings, usedTools) {
    if (/image|vision|multimodal|mmproj/i.test(e?.detail || '')) return t('aiPanel.picUnsupported');
    if (usedTools && /tool/i.test(e?.detail || '')) return t('aiPanel.toolsUnsupported');
    const url = settings.engine === 'local' ? (settings.backendUrl || getBackendDefaultUrl(settings.backend)) : '';
    return t('auto.statusError', withHostHint(e?.message || String(e), url));
}

// 小型モデルは「SVGは作れない」と断ることがある。SVGの話のときだけ伝える（ほかの依頼でのツールの選び方を変えないため）
const SVG_RULE = 'You can draw in SVG: SVG is plain text that you write yourself. When the user asks for an SVG, write the complete code '
    + '(with xmlns and viewBox) in one ```svg code block right away, without tools and without asking for details. '
    + 'The chat shows it as a picture with a save button, so do not explain how to save it.';
const talksAboutSvg = (messages) => messages.slice(-4).some((m) => /svg/i.test(m.content || ''));

async function send(text, { forceContext = false, noTools = false } = {}) {
    const content = (text || '').trim() || (hasPictures() ? t('aiPanel.picDefaultPrompt') : '');
    const auto = isAuto();
    if (!content || panel.busy || (auto && autoChat.busy())) return;
    const settings = loadAiSettings();
    const problem = validateAiSettings(settings);
    if (problem) {
        showAiPanelSettings();
        setStatus('error', settingsProblemMessage(problem));
        return;
    }

    const canSee = (await supportsVision(settings)) !== false;
    if (panel.busy) return;       // 調べている間に、もう一度押された
    if (hasPictures() && !canSee) { setStatus('error', t('aiPanel.picUnsupported')); return; }

    const tab = panel.tab;
    const chat = currentChat();   // 応答待ちの間にタブや作品が変わっても、送った会話へ返す
    const add = (m) => chat.save([...chat.messages(), m]);
    const images = takePictures();
    add({ role: 'user', content, ...(images.length ? { images } : {}) });
    $('ai-panel-input').value = '';

    const abort = new AbortController();
    const steps = [];
    const key = chatKey();
    const useTools = !noTools && prefs().tools;
    const gemini = settings.engine === 'gemini';
    const backend = gemini ? 'gemini' : settings.backend;
    panel.busy = abort;
    panel.live = { key, steps };
    if (auto) autoChat.setBusy(true);
    setStatus('busy', t('auto.chatThinking'));
    renderControls();
    renderChat();

    try {
        const { tools, handlers } = useTools ? await buildTools(tab, {
            tab,
            userText: content,
            alive: chat.alive,
            confirm: (message) => askConfirm(key, message),
            status: (message) => setStatus('busy', message),
        }, canSee) : { tools: undefined, handlers: {} };
        const system = [
            useTools ? buildToolRules(tab, tabRules(tab, canSee), detectLanguage(content, getLang()))
                : (auto ? '' : t('aiPanel.systemNoTools')),
            auto ? autoChat.system(forceContext || $('ai-panel-context').checked, useTools) : '',
            tab === 'layout' ? pageContext() : '',
            talksAboutSvg(chat.messages()) ? SVG_RULE : '',
        ].filter(Boolean).join('\n\n');
        const base = [{ role: 'system', content: system }, ...stepsToMessages(messagePictures(chat.messages(), canSee), backend, useTools)];
        const reply = await runToolLoop({
            backend,
            handlers,
            signal: abort.signal,
            language: detectLanguage(content, getLang()),
            // Gemini は、ツールを使わせない往復でも定義を送る（会話に呼び出しの記録が入っているため）
            ask: (extra, withTools) => aiChat(settings, [...base, ...extra], {
                tools: withTools || gemini ? tools : undefined,
                toolChoice: withTools ? undefined : 'none',
                signal: abort.signal,
            }),
            onStart: (name) => { panel.running = name; setStatus('busy', t('aiPanel.running', name)); },
            onStep: (step) => { panel.running = null; steps.push(trimStep(step)); setStatus('busy', t('auto.chatThinking')); renderChat(); },
        });
        const answer = (reply.content || '').trim();
        // 小型モデルは操作の後に何も返さないことがある。操作が全部成功していればエラーにしない
        const done = !answer && steps.length > 0 && steps.every((s) => s.ok);
        if (!answer && !done) throw new Error(t('auto.errEmptyResponse'));
        if (chat.alive()) add({ role: 'assistant', content: answer, ...(steps.length ? { steps } : {}) });
        setStatus(done ? 'ok' : '', done ? t('aiPanel.done') : '');
    } catch (e) {
        // 実行済みのツールは、返答がなくても会話に残す
        if (steps.length && chat.alive()) add({ role: 'assistant', content: '', steps });
        if (abort.signal.aborted) setStatus('', t(panel.running === 'generate_image' ? 'aiPanel.stoppedGenerating' : 'aiPanel.stopped'));
        else {
            console.error('[AI panel]', e);
            setStatus('error', errorMessage(e, settings, useTools));
        }
    } finally {
        panel.busy = null;
        panel.live = null;
        panel.running = null;
        panel.confirm = null;
        if (auto) autoChat.setBusy(false);
        renderControls();
        renderChat();
    }
}

function onMessagesClick(e) {
    const answer = e.target.closest('[data-confirm]')?.dataset.confirm;
    if (answer) { answerConfirm(answer === 'yes'); return; }
    const svgBtn = e.target.closest('[data-svg-insert]');
    if (svgBtn) { insertChatSvg(svgBtn); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const msg = currentChat().messages()[Number(e.target.closest('.auto-chat-msg')?.dataset.i)];
    if (!msg) return;
    if (act === 'copy') navigator.clipboard?.writeText(msg.content).then(() => setStatus('ok', t('auto.chatCopied'))).catch(() => {});
    else autoChat.onAction(act, msg, setStatus);
}

// ============================================================
// 初期化
// ============================================================

function bindResize() {
    const handle = $('ai-panel-resize');
    handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const right = $('ai-panel').getBoundingClientRect().right;
        const move = (ev) => { $('ai-panel').style.width = `${Math.round(Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, right - ev.clientX)))}px`; };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('lostpointercapture', () => {
            handle.removeEventListener('pointermove', move);
            const p = prefs();
            p.width[panel.tab] = parseInt($('ai-panel').style.width, 10);
            writeJson(PREFS_KEY, p);
            notifyResize(true);
        }, { once: true });
    });
}

function initAiPanel() {
    $('ai-panel-toggle').addEventListener('click', () => setOpen(!prefs().open[panel.tab]));
    $('ai-panel-close-btn').addEventListener('click', () => setOpen(false));
    $('ai-panel-settings-btn').addEventListener('click', () => toggleSettings(!panel.settings));
    $('ai-panel-send-btn').addEventListener('click', () => (panel.busy ? panel.busy.abort() : send($('ai-panel-input').value)));
    $('ai-panel-input').addEventListener('keydown', (e) => {
        // 日本語IMEの変換確定のEnterでは送信しない
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            send(e.target.value);
        }
    });
    $('ai-panel-tools').addEventListener('change', (e) => writeJson(PREFS_KEY, { ...prefs(), tools: e.target.checked }));
    $('ai-panel-quick').addEventListener('click', (e) => {
        const id = e.target.closest('[data-quick]')?.dataset.quick;
        const item = quickItems().find((q) => q.id === id);
        if (!item) return;
        const problem = isAuto() ? autoChat.quickProblem(id) : '';
        if (problem) setStatus('error', problem);
        // Autoのクイック操作は今のストーリー・脚本が前提。結果は返答の下のボタンで確かめてから反映するので、ツールは使わない
        else send(item.prompt, { forceContext: true, noTools: isAuto() });
    });
    $('ai-panel-undo-btn').addEventListener('click', async () => {
        if (isAuto()) {
            if (autoChat.undo()) setStatus('ok', t('auto.chatUndone'));
        } else if (!state.history.length) setStatus('', t('page.msgNoHistory'));
        else { await undo(); setStatus('ok', t('auto.chatUndone')); }
    });
    $('ai-panel-clear-btn').addEventListener('click', () => {
        const chat = currentChat();
        if (chat.messages().length && !confirm(t('auto.chatConfirmClear'))) return;
        chat.save([]);
        setStatus('', '');
        renderChat();
    });
    $('ai-panel-messages').addEventListener('click', onMessagesClick);
    bindResize();
    initPictures(setStatus, () => !!panel.busy, () => panel.tab);
    initAiSettings();
    refreshAiPanel(document.querySelector('.tab-btn.active')?.dataset.tab || 'output');
}

// ボタン類だけを更新する（ストーリーの入力のたびに呼ばれるため、会話は描き直さない）
function syncAiPanelControls() {
    if (isAuto()) renderControls();
}

export { initAiPanel, refreshAiPanel, showAiPanelSettings, syncAiPanelControls };
