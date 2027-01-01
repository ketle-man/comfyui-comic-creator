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
import { promptFor, loadSkills, customSkills, findSkillBlock, skillText, skillFitsTab, CUSTOM_KEY } from '../chat-skills.js';
import { insertSvgToPanel } from '../nanobanana.js';
import { autoChat, initAiSettings, onAiSettingsShown, settingsProblemMessage, withHostHint } from './28-auto-tab.js';
import { pagePanels, initPictures, renderPictureTray, takePictures, hasPictures, messagePictures } from './31b-ai-panel-pictures.js';
import { mentionedPage, requestedMangaTool, drawnPagesContext } from './31d-ai-panel-manga.js';
import { CLIENT_TOOLS, TAB_TOOLS, VISION_TOOLS, CHANGE_TOOLS, tabRules, pageContext, scriptContext, engineContext, emptyPanelsContext, linesContext, workContext, helpContext, unfinishedWork, asksTranslation, SKILL_ONLY_TOOLS } from './31a-ai-panel-tools.js';
import { initSkillDialog, openSkillManager, openSkillDraft } from './31c-ai-panel-skills.js';
import { state } from './01-state.js';
import { undo } from './07-pages.js';

const PREFS_KEY = 'ccc_ai_panel';        // { open: {tab: bool}, width: {tab: px}, tools: bool, skill: {tab: id} }
const CHAT_KEY = 'ccc_ai_panel_chat';    // Auto以外の会話
const CHAT_MAX = 60;
const THUMBS_MAX = 20;                   // 縮小画像を残す発言の数（localStorage の容量のため）
const WIDTH_MIN = 280;
const WIDTH_MAX = 720;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// タブごとの違い。width: 初期の幅、quick: クイック操作（aiPanel.quick.<id> / aiPanel.quickPrompt.<id>）
const COMMON_TOOLS = ['get_status', 'get_queue_status', 'list_assets', 'open_tab', 'generate_image', 'search_help'];
const DRAWING_TOOLS = ['generate_image', 'draw_manga_pages', 'redraw_page_panel'];   // 停止しても、描いている1枚は続くもの
const TAB_MODES = {
    layout: { width: 320, quick: ['pageCheck', 'emptyPanels', 'assets'] },
    image: { quick: ['assets', 'vram'] },
    moss: { quick: ['mossModels', 'vram', 'queue'] },
    nanobanana: { quick: ['queue', 'status'] },
};
const modeOf = (tab) => ({ width: 380, quick: ['vram', 'queue'], ...TAB_MODES[tab] });

const panel = { tab: 'output', docked: false, busy: null, live: null, confirm: null, settings: false, builtins: [], skills: [] };
// busy: AbortController、live: 応答待ちの表示 { key, steps }、confirm: 確認カード { key, text, resolve }、settings: 設定を表示中か、builtins: 同梱のスキル、skills: 同梱と自作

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
    return { open: p.open || {}, width: p.width || {}, tools: p.tools !== false, skill: p.skill || {} };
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
    const skill = findSkillBlock(content);
    return skill ? codeHtml(content.slice(0, skill.start)) + skillHtml(skill.code) + codeHtml(content.slice(skill.end)) : codeHtml(content);
}

// AIが書いたスキル。保存の前に編集画面で確かめる
function skillHtml(code) {
    return `<div class="ai-prompt"><pre>${esc(code)}</pre><button class="auto-mini-btn" data-skill-save>${esc(t('aiSkill.saveFromChat'))}</button></div>`;
}

function codeHtml(content) {
    const fence = /```([A-Za-z]*)\s*([\s\S]*?)```|<svg[\s>][\s\S]*?<\/svg>/gi;
    let html = '';
    let last = 0;
    let m;
    while ((m = fence.exec(content)) !== null) {
        html += inlineHtml(content.slice(last, m.index));
        const code = (m[2] ?? m[0]).trim();
        if (isSvgCode(code)) html += svgHtml(code);
        // 画像プロンプトは、読んで使うものなので折りたたまない
        html += m[1]?.toLowerCase() === 'prompt'
            ? `<div class="ai-prompt"><pre>${esc(code)}</pre><button class="auto-mini-btn" data-copy-prompt>${esc(t('aiPanel.copyPrompt'))}</button></div>`
            : `<details class="auto-chat-code"><summary>${esc(t('auto.chatCodeBlock'))}</summary><pre>${esc(code)}</pre></details>`;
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

// 完成ページの画像と、PSD・ZIP のダウンロード
function pageImagesHtml({ images, links }) {
    const pics = (images || []).map((p) => `<a class="ai-page" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(t('auto.imgOpen'))}"><img src="${esc(p.url)}" alt="${esc(p.label)}" /><span>${esc(p.label)}</span></a>`).join('');
    const files = (links || []).map((l) => `<a class="btn small secondary" href="${esc(l.url)}" download>⬇ ${esc(l.label)}</a>`).join('');
    return `${pics ? `<div class="ai-page-row">${pics}</div>` : ''}${files ? `<div class="auto-chat-actions">${files}</div>` : ''}`;
}

function stepsHtml(steps) {
    return (steps || []).map((s) => {
        const note = !s.ok ? t('aiPanel.stepFailed') : (s.count != null ? t('aiPanel.stepCount', s.count) : '');
        return `<details class="auto-chat-code ai-step${s.ok ? '' : ' failed'}"><summary>🔧 ${esc(s.name)}${note ? ` — ${esc(note)}` : ''}</summary><pre>${esc(JSON.stringify(s.args))}\n\n${esc(s.text)}</pre></details>`
            + (s.image?.startsWith('data:') ? `<img class="ai-step-image" src="${esc(s.image)}" alt="" />` : s.image ? `<a href="${esc(s.image)}" target="_blank" rel="noopener"><img class="ai-step-image" src="${esc(s.image)}" alt="${esc(t('auto.imgOpen'))}" /></a>` : '')
            + pageImagesHtml(s);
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
            ${picturesHtml(m.images)}${stepsHtml(m.steps)}${m.content ? `<div class="auto-chat-body">${bodyHtml(m.content)}</div>` : ''}${m.note ? `<p class="auto-hint">${esc(m.note)}</p>` : ''}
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

// ============================================================
// スキル（AIへの指示書。../chat-skills.js）。選択はタブごとに覚える
// ============================================================

const tabSkills = () => panel.skills.filter((s) => skillFitsTab(s, panel.tab));
const activeSkill = () => tabSkills().find((s) => s.id === prefs().skill[panel.tab]) || null;

function renderSkills() {
    const list = tabSkills();
    const skill = activeSkill();
    const sel = $('ai-panel-skill');
    const options = (items, label) => {
        const html = items.map((s) => `<option value="${esc(s.id)}" title="${esc(skillText(s, 'description', getLang()))}">${esc(skillText(s, 'name', getLang()))}</option>`).join('');
        return items.length && items.length < list.length ? `<optgroup label="${esc(t(label))}">${html}</optgroup>` : html;   // 片方だけなら見出しは要らない
    };
    sel.innerHTML = `<option value="">${esc(t('aiPanel.skillNone'))}</option>`
        + options(list.filter((s) => s.custom), 'aiSkill.mine') + options(list.filter((s) => !s.custom), 'aiSkill.builtin');
    sel.value = skill?.id || '';
    sel.disabled = !!panel.busy;
    sel.title = skill ? skillText(skill, 'description', getLang()) : t('aiPanel.skillTitle');
}

// 自作のスキルが変わった。id: 保存したスキル（このタブで使えるなら選ぶ）
function reloadSkills(id = '') {
    panel.skills = [...customSkills(), ...panel.builtins];
    const saved = panel.skills.find((s) => s.id === id);
    if (saved && skillFitsTab(saved, panel.tab) && !panel.busy) selectSkill(id);
    else renderControls();
}

function selectSkill(id) {
    const p = prefs();
    p.skill[panel.tab] = id;
    writeJson(PREFS_KEY, p);
    const skill = activeSkill();
    setStatus('', skill ? skillText(skill, 'description', getLang()) : '');
    renderControls();
}

// 先に相談するスキルで、変更してよい段階か。直前の返答がこのスキルのものなら、提案は済んでいる
function hasProposed(messages, skill) {
    const last = messages.filter((m) => m.role === 'assistant').at(-1);
    return !!last?.content && last.skill === skill.id;
}

// 変更を認めた・頼んだと、はっきり分かる発言か（日英中）。分からなければ、AIの判断に任せる
const AGREED = /直して|(書き|かき)(換え|直し|かえ|なおし)て|(適用|反映|変更|修正)して|^(はい|うん|ええ|お願い|おねがい|それで|ok|yes|sure|好|是|可以)|\b(apply|rewrite|go ahead|fix (it|them|all))\b|(应用|修改|改写|改吧)/i;
const REFUSED = /ないで|しない|まだ|やめ|\b(don't|do not|not yet|no)\b|不要|不用|别|先不/i;
const agreed = (text) => AGREED.test(text) && !REFUSED.test(text) && !/[?？]\s*$/.test(text);

// said: { text: 今回の発言, before: その前の発言 }
async function skillPrompt(skill, useTools, ctx, said) {
    const context = [
        skill.context.includes('script') ? scriptContext() : '',
        skill.context.includes('engine') ? engineContext() : '',
        skill.context.includes('empty-panels') ? emptyPanelsContext() : '',
        skill.context.includes('lines') ? linesContext(ctx) : '',
        skill.context.includes('work') ? await workContext(ctx) : '',
        skill.context.includes('help') ? helpContext(ctx.tab, said.text, said.before) : '',
        !useTools && skill.tools?.length ? `Your tools are switched off, so you can only talk. If the work needs them, tell the user to turn on "${t('aiPanel.tools')}".` : '',
    ].filter(Boolean);
    return [...context, `The user chose the skill "${skill.texts.name}". Follow its instructions; they come before the rules above.\n\n${promptFor(skill.prompt, detectLanguage(said.text, getLang()))}`].join('\n\n');
}

// skill: このボタンで使うスキル（省略時はスキルなし）
function quickItems() {
    const skill = activeSkill();
    const start = skill ? skillText(skill, 'start', getLang()) : '';
    return [...(start ? [{ id: 'skill-start', label: `▶ ${start}`, prompt: start, skill }] : []), ...tabQuickItems()];
}

function tabQuickItems() {
    return isAuto() ? [...autoChat.quick(), { id: 'draw-manga', label: t('aiPanel.quick.drawManga'), prompt: t('aiPanel.quickPrompt.drawManga'), expect: 'draw_manga_pages' }]
        : modeOf(panel.tab).quick.map((id) => ({ id, label: t(`aiPanel.quick.${id}`), prompt: t(`aiPanel.quickPrompt.${id}`) }));
}

function renderControls() {
    const settings = loadAiSettings();
    const gemini = settings.engine === 'gemini';
    const blocked = !panel.busy && isAuto() && autoChat.busy();   // 脚本の作成中などは送信できない
    renderSkills();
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

async function buildTools(tab, ctx, canSee, allow = () => true) {
    const names = [...COMMON_TOOLS, ...(TAB_TOOLS[tab] || [])].filter((n) => (canSee || !VISION_TOOLS.includes(n)) && allow(n) && CLIENT_TOOLS[n]?.available?.(ctx) !== false);
    const server = (await loadServerTools()).filter((d) => names.includes(d.name));
    const handlers = {};
    server.forEach((d) => { handlers[d.name] = { run: (args, signal) => callServerTool(d.name, args, signal) }; });
    // 「全部直して」でも1件で終わることがあるため、認められた変更が残っていれば続けるよう、結果に添える
    const more = (out) => (ctx.askFirst && out.ok ? { ...out, text: `${out.text}\nIf other changes the user accepted are left, make them now.` } : out);
    const client = names.filter((n) => CLIENT_TOOLS[n]).map((n) => {
        const tool = CLIENT_TOOLS[n];
        handlers[n] = { ...tool, run: async (args, signal) => { const out = await tool.run(args, signal, ctx); return CHANGE_TOOLS.includes(n) ? more(out) : out; } };
        return tool.def;
    });
    return { tools: [...server, ...client].map(toFunctionTool), handlers };
}

function errorMessage(e, settings, usedTools) {
    if (/image|vision|multimodal|mmproj/i.test(e?.detail || '')) return t('aiPanel.picUnsupported');
    if (usedTools && /support\w*[^.]*\btools?\b|\btools?\b[^.]*support/i.test(e?.detail || '')) return t('aiPanel.toolsUnsupported');
    const url = settings.engine === 'local' ? (settings.backendUrl || getBackendDefaultUrl(settings.backend)) : '';
    return t('auto.statusError', withHostHint(e?.message || String(e), url));
}

// 小型モデルは「SVGは作れない」と断ることがある。SVGの話のときだけ伝える（ほかの依頼でのツールの選び方を変えないため）
const SVG_RULE = 'You can draw in SVG: SVG is plain text that you write yourself. When the user asks for an SVG, write the complete code '
    + '(with xmlns and viewBox) in one ```svg code block right away, without tools and without asking for details. '
    + 'The chat shows it as a picture with a save button, so do not explain how to save it.';
// 通し査読で、ページを（もう一度）見る必要がある頼み方か
const ASKS_REVIEW = /査読|通し|見直|チェック|確認して|続き|続け|\b(review|read through|check|continue)\b|审阅|通读|检查|继续/i;
const talksAboutSvg = (messages) => messages.slice(-4).some((m) => /svg/i.test(m.content || ''));

// expect: このボタンが使うツール（ツールを切っていても使い、呼ばずに答えたら促す）。skill: null ならスキルなし。fresh: スキルの最初の依頼（前の提案の続きとして扱わない）
async function send(text, { forceContext = false, noTools = false, skill = activeSkill(), fresh = false, expect = '' } = {}) {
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
    if ((hasPictures() || skill?.vision) && !canSee) { setStatus('error', t('aiPanel.picUnsupported')); return; }

    const tab = panel.tab;
    const chat = currentChat();   // 応答待ちの間にタブや作品が変わっても、送った会話へ返す
    const add = (m) => chat.save([...chat.messages(), m]);
    const images = takePictures();
    // 先に相談するスキルは、一度提案するまで、変更するツールを渡さない（小型モデルは指示だけでは待てないため）
    const askFirst = !!skill?.askFirst;
    const mayChange = !askFirst || (!fresh && hasProposed(chat.messages(), skill));
    const before = chat.messages().filter((m) => m.role === 'user').at(-1)?.content || '';
    const skillMark = skill ? { skill: skill.id } : {};
    add({ role: 'user', content, ...(images.length ? { images } : {}) });
    $('ai-panel-input').value = '';

    const abort = new AbortController();
    const steps = [];
    const key = chatKey();
    const useTools = !!expect || (!noTools && prefs().tools);
    const gemini = settings.engine === 'gemini';
    const backend = gemini ? 'gemini' : settings.backend;
    panel.busy = abort;
    panel.live = { key, steps };
    if (auto) autoChat.setBusy(true);
    setStatus('busy', t('auto.chatThinking'));
    renderControls();
    renderChat();

    try {
        const ctx = {
            tab,
            askFirst,
            userText: content,
            emptyOnly: !!skill?.context.includes('empty-panels'),
            alive: chat.alive,
            confirm: (message) => askConfirm(key, message),
            status: (message) => setStatus('busy', message),
        };
        const { tools, handlers } = useTools ? await buildTools(tab, ctx, canSee, (n) => (skill?.tools ? skill.tools.includes(n) : !SKILL_ONLY_TOOLS.includes(n)) && (mayChange || !CHANGE_TOOLS.includes(n))) : { tools: undefined, handlers: {} };
        const drawn = handlers.edit_page_text ? drawnPagesContext(tab) : '';
        const system = [
            useTools ? buildToolRules(tab, tabRules(tab, canSee, askFirst, !!drawn), detectLanguage(content, getLang()), askFirst)
                : (auto ? '' : t('aiPanel.systemNoTools')),
            auto ? autoChat.system(forceContext || askFirst || $('ai-panel-context').checked, useTools) : '',
            tab === 'layout' ? pageContext() : '',
            drawn,
            talksAboutSvg(chat.messages()) ? SVG_RULE : '',
            skill ? await skillPrompt(skill, useTools, ctx, { text: content, before }) : '',
            skill?.context.includes('work') && !handlers.look_at_work_page ? promptFor('You cannot see any picture of this work now, only its text. Leave out the part {{"Seen" | Chinese: "看到的内容"}}, say nothing about what the pictures show, and write under {{"Not checked" | Chinese: "未确认"}} that no picture was checked.', detectLanguage(content, getLang())) : '',
            skill && detectLanguage(content, getLang()) ? `Write your whole reply in ${detectLanguage(content, getLang())}, including the headings and lists.` : '',
            askFirst && useTools ? (mayChange ? 'If the latest message accepts a proposal, call the tool now. Do not ask for the same agreement twice.'
                : 'You cannot change anything yet: only propose now. You can change things after the user answers.') : '',
        ].filter(Boolean).join('\n\n');
        // 作品全体を読むスキルを始めるときは、前の会話を渡さない（前の査読を写して、読み直さずに答えるモデルがあるため）
        const review = !!skill?.context.includes('work') && (fresh || ASKS_REVIEW.test(content));
        const talk = review && fresh ? chat.messages().slice(-1) : chat.messages();
        const base = [{ role: 'system', content: system }, ...stepsToMessages(messagePictures(talk, canSee), backend, useTools)];
        const requested = expect || (skill ? '' : requestedMangaTool(content, handlers));
        const pageId = requested && requested !== 'draw_manga_pages' ? mentionedPage(content, tab) : '';
        const reply = await runToolLoop({
            backend,
            handlers,
            signal: abort.signal,
            language: detectLanguage(content, getLang()),
            maxRounds: skill?.maxRounds,
            expected: askFirst && mayChange && agreed(content) ? CHANGE_TOOLS : skill?.context.includes('lines') && asksTranslation(content) ? ['replace_lines'] : review && handlers.look_at_work_page ? ['look_at_work_page'] : requested ? [requested] : [],
            nudge: review ? 'You have not looked at the pages in this turn. Call look_at_work_page now for the pages you review, then answer from what you see.' : requested ? `Yes, do it. Call ${requested} now${pageId ? ` with page_id ${pageId}` : ''}. ${requested === 'redraw_page_panel' ? 'If my message says what the panel should show, describe that in English in picture. ' : ''}Leave out every argument I did not mention. Do not ask again.` : '',
            unfinished: () => (useTools ? unfinishedWork(ctx) : ''),
            // Gemini は、ツールを使わせない往復でも定義を送る（会話に呼び出しの記録が入っているため）
            ask: (extra, withTools) => aiChat(skill?.temperature == null ? settings : { ...settings, temperature: skill.temperature }, [...base, ...extra], {
                tools: withTools || gemini ? tools : undefined,
                toolChoice: withTools ? undefined : 'none',
                signal: abort.signal,
            }),
            onStart: (name) => { panel.running = name; setStatus('busy', t('aiPanel.running', name)); },
            onStep: (step) => { panel.running = null; steps.push(trimStep(step)); setStatus('busy', t('auto.chatThinking')); renderChat(); },
        });
        const answer = (reply.content || '').trim();
        // 見ていない絵まで確かめたように答えるモデルがあるため、実際に見せたページをアプリが書き添える。
        // 本文に足すと次の返答でまねをするので、LLMには送らない欄（note）に入れる
        const seen = [...(ctx.seenPages || [])].sort((a, b) => a - b).join(', ');
        const note = answer && ctx.workPages ? (seen ? t('aiPanel.workSeen', seen, ctx.workPages) : t('aiPanel.workNotSeen', ctx.workPages)) : '';
        // 小型モデルは操作の後に何も返さないことがある。操作が全部成功していればエラーにしない
        const done = !answer && steps.length > 0 && steps.every((s) => s.ok);
        if (!answer && !done) throw new Error(t('auto.errEmptyResponse'));
        if (chat.alive()) add({ role: 'assistant', content: answer, ...(note ? { note } : {}), ...skillMark, ...(steps.length ? { steps } : {}) });
        setStatus(done ? 'ok' : '', done ? t('aiPanel.done') : '');
    } catch (e) {
        // 実行済みのツールは、返答がなくても会話に残す
        if (steps.length && chat.alive()) add({ role: 'assistant', content: '', steps });
        if (abort.signal.aborted) setStatus('', t(DRAWING_TOOLS.includes(panel.running) ? 'aiPanel.stoppedGenerating' : 'aiPanel.stopped'));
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
    const promptBtn = e.target.closest('[data-copy-prompt]');
    if (promptBtn) {
        navigator.clipboard?.writeText(promptBtn.previousElementSibling.textContent).then(() => setStatus('ok', t('auto.chatCopied'))).catch(() => {});
        return;
    }
    const skillBtn = e.target.closest('[data-skill-save]');
    if (skillBtn) { openSkillDraft(skillBtn.previousElementSibling.textContent); return; }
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
    $('ai-panel-skill').addEventListener('change', (e) => selectSkill(e.target.value));
    $('ai-panel-quick').addEventListener('click', (e) => {
        const id = e.target.closest('[data-quick]')?.dataset.quick;
        const item = quickItems().find((q) => q.id === id);
        if (!item) return;
        if (item.skill) { send(item.prompt, { fresh: true }); return; }
        const problem = isAuto() ? autoChat.quickProblem(id) : '';
        if (problem) setStatus('error', problem);
        else if (item.expect) send(item.prompt, { skill: null, expect: item.expect });
        // Autoのクイック操作は今のストーリー・脚本が前提。結果は返答の下のボタンで確かめてから反映するので、ツールは使わない
        else send(item.prompt, { forceContext: true, noTools: isAuto(), skill: null });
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
    initSkillDialog({
        commonTools: COMMON_TOOLS,
        builtins: () => panel.builtins,
        changed: reloadSkills,
        create: () => { if (panel.busy) setStatus('error', t('aiSkill.busy')); else { selectSkill('skill-creator'); send(skillText(activeSkill(), 'start', getLang()), { fresh: true }); } },
    });
    $('ai-panel-skill-btn').addEventListener('click', openSkillManager);
    window.addEventListener('storage', (e) => { if (e.key === CUSTOM_KEY) reloadSkills(); });   // 別のタブで変えたとき
    loadSkills().then((list) => { panel.builtins = list; reloadSkills(); });
}

// ボタン類だけを更新する（ストーリーの入力のたびに呼ばれるため、会話は描き直さない）
function syncAiPanelControls() {
    if (isAuto()) renderControls();
}

export { initAiPanel, refreshAiPanel, showAiPanelSettings, syncAiPanelControls };
