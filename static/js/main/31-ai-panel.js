// ============================================================
// main.js 分割ファイル (追加): AIチャットパネル（右側）
// 主なトップレベル定義: initAiPanel, refreshAiPanel
//
// どのタブからも開ける1つのパネルで、タブごとに形（置き場所・幅・ツール・クイック操作・文脈）が変わる。
//   - Autoタブの「ストーリー・脚本」… 右ペインの Chat の位置に固定表示。会話は作品ごと（28-auto-tab.js の autoChat）
//   - それ以外 … 画面の右端に並べる（幅が狭いときは重ねる）。会話は全タブ共通
// LLMの接続設定は Auto タブの設定（ccc_auto_ai_settings）を使う。ツールの往復は ../chat-tools.js。
// 計画: PLAN_ai_chat_tools.md
// ============================================================

import { t, getLang } from '../i18n.js';
import { loadAiSettings, validateAiSettings, aiChat, getBackendDefaultUrl } from '../auto-ai-client.js';
import {
    loadServerTools, callServerTool, toFunctionTool, detectLanguage, buildToolRules, stepsToMessages, trimStep, runToolLoop,
} from '../chat-tools.js';
import { autoChat, openAutoAiSettings, settingsProblemMessage, withHostHint } from './28-auto-tab.js';
import { switchTab } from './01-state.js';

const PREFS_KEY = 'ccc_ai_panel';        // { open: {tab: bool}, width: {tab: px}, tools: bool }
const CHAT_KEY = 'ccc_ai_panel_chat';    // Auto以外の会話
const CHAT_MAX = 60;
const WIDTH_MIN = 280;
const WIDTH_MAX = 720;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TABS = ['output', 'layout', 'image', 'fontmgr', 'wfmgallery', 'nanobanana', 'moss', 'ocr', 'auto', 'project', 'settings', 'help'];

// タブごとの違い。width: 初期の幅、tools: 共通に足すツール、quick: クイック操作（aiPanel.quick.<id> / aiPanel.quickPrompt.<id>）
const COMMON_TOOLS = ['get_status', 'get_queue_status', 'list_assets', 'open_tab'];
const TAB_MODES = {
    layout: { width: 320, quick: ['assets', 'vram'] },
    image: { quick: ['assets', 'vram'] },
    moss: { tools: ['list_moss_models'], quick: ['mossModels', 'vram', 'queue'] },
    nanobanana: { quick: ['queue', 'status'] },
};
const modeOf = (tab) => ({ width: 380, tools: [], quick: ['vram', 'queue'], ...TAB_MODES[tab] });

// どのタブでも足す規則
const TAB_RULES = [
    'When the user asks to open, show or go to a screen or tab, call open_tab at once ("設定" / "settings" is the settings tab).',
];

// 画面側で動くツール
const CLIENT_TOOLS = {
    open_tab: {
        def: {
            name: 'open_tab',
            description: 'Switch the app to another tab. output = pages and works, layout = page editor, project = script, fontmgr = fonts, wfmgallery = Workflow Studio.',
            inputSchema: { type: 'object', properties: { tab: { type: 'string', enum: TABS, description: 'Tab to open' } }, required: ['tab'] },
        },
        async run({ tab }) {
            if (!TABS.includes(tab)) return { ok: false, text: `Unknown tab: ${tab}` };
            await switchTab(tab);
            return { ok: true, text: JSON.stringify({ ok: true, tab }) };
        },
    },
};

const panel = { tab: 'output', docked: false, busy: null, live: null };   // busy: AbortController、live: 応答待ちの表示 { chat, steps }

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

// 会話の置き場所。messages は追加のたびに新しい配列へ差し替える
const commonChat = {
    messages: () => { const m = readJson(CHAT_KEY, []); return Array.isArray(m) ? m : []; },
    save: (list) => writeJson(CHAT_KEY, list.slice(-CHAT_MAX)),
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

// ``` で囲まれたコードブロック（脚本JSON等）は長くなりがちなので折りたたむ
function bodyHtml(content) {
    const fence = /```[A-Za-z]*\s*([\s\S]*?)```/g;
    let html = '';
    let last = 0;
    let m;
    while ((m = fence.exec(content)) !== null) {
        html += inlineHtml(content.slice(last, m.index));
        html += `<details class="auto-chat-code"><summary>${esc(t('auto.chatCodeBlock'))}</summary><pre>${esc(m[1].trim())}</pre></details>`;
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
        return `<details class="auto-chat-code ai-step${s.ok ? '' : ' failed'}"><summary>🔧 ${esc(s.name)}${note ? ` — ${esc(note)}` : ''}</summary><pre>${esc(JSON.stringify(s.args))}\n\n${esc(s.text)}</pre></details>`;
    }).join('');
}

function messageHtml(m, i, actions) {
    const isAi = m.role === 'assistant';
    const buttons = isAi && m.content ? [...actions, { act: 'copy', label: t('auto.chatCopy') }] : [];
    return `
        <div class="auto-chat-msg ${isAi ? 'assistant' : 'user'}" data-i="${i}">
            <div class="auto-chat-role">${esc(t(isAi ? 'auto.chatRoleAssistant' : 'auto.chatRoleUser'))}</div>
            ${stepsHtml(m.steps)}${m.content ? `<div class="auto-chat-body">${bodyHtml(m.content)}</div>` : ''}
            ${buttons.length ? `<div class="auto-chat-actions">${buttons.map((b) => `<button class="auto-mini-btn" data-act="${b.act}">${esc(b.label)}</button>`).join('')}</div>` : ''}
        </div>`;
}

function renderChat() {
    const box = $('ai-panel-messages');
    const msgs = currentChat().messages();
    const actions = isAuto() ? autoChat.actions() : [];
    let html = msgs.map((m, i) => messageHtml(m, i, actions)).join('');
    if (panel.live?.steps.length && panel.live.key === chatKey()) html += messageHtml({ role: 'assistant', steps: panel.live.steps }, -1, []);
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
    $('ai-panel-undo-btn').style.display = isAuto() ? '' : 'none';
    $('ai-panel-undo-btn').disabled = !!panel.busy || !autoChat.canUndo();
    $('ai-panel-tools').checked = prefs().tools && !gemini;
    $('ai-panel-tools').disabled = gemini;
    $('ai-panel-tools-row').title = t(gemini ? 'aiPanel.toolsGemini' : 'aiPanel.toolsTitle');
    const send = $('ai-panel-send-btn');
    send.textContent = t(panel.busy ? 'aiPanel.stop' : 'auto.chatSend');
    send.classList.toggle('danger', !!panel.busy);
    send.classList.toggle('primary', !panel.busy);
    send.disabled = blocked;
    $('ai-panel-clear-btn').disabled = !!panel.busy;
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

async function buildTools(tab) {
    const names = [...COMMON_TOOLS, ...modeOf(tab).tools];
    const server = (await loadServerTools()).filter((d) => names.includes(d.name));
    const handlers = {};
    server.forEach((d) => { handlers[d.name] = { run: (args, signal) => callServerTool(d.name, args, signal) }; });
    const client = names.filter((n) => CLIENT_TOOLS[n]).map((n) => { handlers[n] = CLIENT_TOOLS[n]; return CLIENT_TOOLS[n].def; });
    return { tools: [...server, ...client].map(toFunctionTool), handlers };
}

function errorMessage(e, settings, usedTools) {
    if (usedTools && /tool/i.test(e?.detail || '')) return t('aiPanel.toolsUnsupported');
    const url = settings.engine === 'local' ? (settings.backendUrl || getBackendDefaultUrl(settings.backend)) : '';
    return t('auto.statusError', withHostHint(e?.message || String(e), url));
}

async function send(text, { forceContext = false } = {}) {
    const content = (text || '').trim();
    const auto = isAuto();
    if (!content || panel.busy || (auto && autoChat.busy())) return;
    const settings = loadAiSettings();
    const problem = validateAiSettings(settings);
    if (problem) { setStatus('error', settingsProblemMessage(problem)); return; }

    const tab = panel.tab;
    const chat = currentChat();   // 応答待ちの間にタブや作品が変わっても、送った会話へ返す
    const add = (m) => chat.save([...chat.messages(), m]);
    add({ role: 'user', content });
    $('ai-panel-input').value = '';

    const abort = new AbortController();
    const steps = [];
    const useTools = prefs().tools && settings.engine !== 'gemini';
    panel.busy = abort;
    panel.live = { key: chatKey(), steps };
    if (auto) autoChat.setBusy(true);
    setStatus('busy', t('auto.chatThinking'));
    renderControls();
    renderChat();

    try {
        const { tools, handlers } = useTools ? await buildTools(tab) : { tools: undefined, handlers: {} };
        const system = [
            auto ? autoChat.system(forceContext || $('ai-panel-context').checked) : '',
            useTools ? buildToolRules(tab, TAB_RULES, detectLanguage(content, getLang()))
                : (auto ? '' : t('aiPanel.systemNoTools')),
        ].filter(Boolean).join('\n\n');
        const base = [{ role: 'system', content: system }, ...stepsToMessages(chat.messages(), settings.backend, useTools)];
        const reply = await runToolLoop({
            backend: settings.backend,
            handlers,
            signal: abort.signal,
            ask: (extra, withTools) => aiChat(settings, [...base, ...extra], { tools: withTools ? tools : undefined, signal: abort.signal }),
            onStart: (name) => setStatus('busy', t('aiPanel.running', name)),
            onStep: (step) => { steps.push(trimStep(step)); setStatus('busy', t('auto.chatThinking')); renderChat(); },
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
        if (abort.signal.aborted) setStatus('', t('aiPanel.stopped'));
        else {
            console.error('[AI panel]', e);
            setStatus('error', errorMessage(e, settings, useTools));
        }
    } finally {
        panel.busy = null;
        panel.live = null;
        if (auto) autoChat.setBusy(false);
        renderControls();
        renderChat();
    }
}

function onMessagesClick(e) {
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
    $('ai-panel-settings-btn').addEventListener('click', openAutoAiSettings);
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
        else send(item.prompt, { forceContext: true });   // Autoのクイック操作は今のストーリー・脚本が前提
    });
    $('ai-panel-undo-btn').addEventListener('click', () => { if (autoChat.undo()) setStatus('ok', t('auto.chatUndone')); });
    $('ai-panel-clear-btn').addEventListener('click', () => {
        const chat = currentChat();
        if (chat.messages().length && !confirm(t('auto.chatConfirmClear'))) return;
        chat.save([]);
        setStatus('', '');
        renderChat();
    });
    $('ai-panel-messages').addEventListener('click', onMessagesClick);
    bindResize();
    refreshAiPanel(document.querySelector('.tab-btn.active')?.dataset.tab || 'output');
}

// ボタン類だけを更新する（ストーリーの入力のたびに呼ばれるため、会話は描き直さない）
function syncAiPanelControls() {
    if (isAuto()) renderControls();
}

export { initAiPanel, refreshAiPanel, syncAiPanelControls };
