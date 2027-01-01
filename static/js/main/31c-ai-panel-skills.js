// ============================================================
// main.js 分割ファイル (追加): AIチャットの自作スキル（一覧・編集・取り込み・書き出し）
// 主なトップレベル定義: initSkillDialog, openSkillManager, openSkillDraft
//
// 読み書きと保存は ../chat-skills.js。ここは画面だけを受け持つ。
// 取り込んだスキルもAIが書いたスキルも、編集画面で中身を見てから保存する（知らない指示を黙って登録しないため）。
// ============================================================

import { t, getLang } from '../i18n.js';
import {
    skillText, customSkills, saveCustomSkill, deleteCustomSkill, serializeSkill, draftSkill, readSkillFile,
} from '../chat-skills.js';
import { TAB_TOOLS, CHANGE_TOOLS } from './31a-ai-panel-tools.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TABS = {
    layout: 'nav.layout', auto: 'nav.auto', image: 'nav.image', moss: 'nav.moss', nanobanana: 'nav.nanobanana', ocr: 'nav.ocr',
    project: 'nav.script', output: 'nav.page', fontmgr: 'nav.font', wfmgallery: 'nav.wfmgallery', settings: 'nav.settings', help: 'nav.help',
};
const CONTEXTS = ['script', 'engine', 'empty-panels', 'lines', 'work', 'help'];

let host = null;       // { commonTools, builtins(), changed(id), create() }
let edit = null;       // 編集中のスキル { id, keep: { temperature, maxRounds, otherContext }, saved: 開いたときの内容 }

// 同じ仕事をする、レイアウトタブのツールと Autoタブのツール
const TWINS = [['get_page', 'get_story'], ['edit_balloon', 'edit_dialogue']];

// 選んだタブのどこかで使えるツールか
const usable = (name, tabs) => tabs.includes('all') || host.commonTools.includes(name) || tabs.some((tab) => TAB_TOOLS[tab]?.includes(name));

const toolNames = () => [...new Set([...host.commonTools, ...Object.values(TAB_TOOLS).flat()])];

function setNote(kind, text) {
    const el = $('ai-skill-status');
    el.className = 'auto-status' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
}

function show(view) {
    $('ai-skill-dialog').style.display = '';
    $('ai-skill-list-view').style.display = view === 'list' ? '' : 'none';
    for (const id of ['ai-skill-edit-view', 'ai-skill-save-btn', 'ai-skill-back-btn']) $(id).style.display = view === 'edit' ? '' : 'none';
    setNote('', '');
}

// ============================================================
// 一覧
// ============================================================

function renderList() {
    const lang = getLang();
    const row = (s) => `<div class="ai-skill-item" data-id="${esc(s.id)}">
        <div class="ai-skill-item-text"><b>${esc(skillText(s, 'name', lang))}</b><span>${esc(skillText(s, 'description', lang))}</span></div>
        <div class="ai-skill-item-buttons">${(s.custom ? ['edit', 'copy', 'export', 'delete'] : ['copy', 'export'])
        .map((a) => `<button type="button" class="auto-mini-btn" data-skill-act="${a}">${esc(t(`aiSkill.${a}`))}</button>`).join('')}</div></div>`;
    const mine = customSkills();
    $('ai-skill-list').innerHTML = `<div class="auto-set-title">${esc(t('aiSkill.mine'))}</div>`
        + (mine.map(row).join('') || `<p class="auto-hint">${esc(t('aiSkill.empty'))}</p>`)
        + `<div class="auto-set-title">${esc(t('aiSkill.builtin'))}</div>${host.builtins().map(row).join('')}`;
}

export function openSkillManager() {
    edit = null;
    show('list');
    renderList();
}

function exportSkill(skill) {
    // 同梱のスキルも、今の言語の名前と説明で書き出す
    const url = URL.createObjectURL(new Blob([serializeSkill(fieldsOf(skill))], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${skillText(skill, 'name', getLang()).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'skill'}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function onListClick(e) {
    const act = e.target.closest('[data-skill-act]')?.dataset.skillAct;
    const id = e.target.closest('[data-id]')?.dataset.id;
    const skill = [...customSkills(), ...host.builtins()].find((s) => s.id === id);
    if (!act || !skill) return;
    if (act === 'edit') openEditor(skill, id);
    else if (act === 'copy') openEditor(skill, null, { copy: true });
    else if (act === 'export') exportSkill(skill);
    else if (confirm(t('aiSkill.confirmDelete', skillText(skill, 'name', getLang())))) {
        deleteCustomSkill(id);
        host.changed('');
        renderList();
    }
}

// ============================================================
// 編集
// ============================================================

// 画面で扱う内容にする。言語ごとの名前と説明は、今の言語のものだけを残す
function fieldsOf(skill) {
    const text = (key) => skillText(skill, key, getLang());
    return {
        name: text('name'), description: text('description'), start: text('start'), tabs: skill.tabs, tools: skill.tools, context: skill.context,
        askFirst: skill.askFirst, vision: skill.vision, temperature: skill.temperature, maxRounds: skill.maxRounds, prompt: skill.prompt,
    };
}

const checked = (name) => [...document.querySelectorAll(`#ai-skill-edit-view input[name="${name}"]:checked`)].map((x) => x.value);
const boxes = (name, items) => items.map(([value, label, on]) => `<label class="auto-check"><input type="checkbox" name="${name}" value="${esc(value)}"${on ? ' checked' : ''} /> <span>${esc(label)}</span></label>`).join('');

function openEditor(skill, id, { copy = false, notes = [] } = {}) {
    const f = fieldsOf(skill);
    const known = f.tabs.filter((x) => TABS[x]);
    const allTabs = f.tabs.includes('all') || !known.length;
    show('edit');
    $('ai-skill-name').value = copy ? t('aiSkill.copyName', f.name) : f.name;
    $('ai-skill-desc').value = f.description;
    $('ai-skill-start').value = f.start;
    $('ai-skill-prompt').value = f.prompt;
    $('ai-skill-all-tabs').checked = allTabs;
    $('ai-skill-tabs').innerHTML = boxes('ai-skill-tab', Object.entries(TABS).map(([k, label]) => [k, t(label), known.includes(k)]));
    $('ai-skill-tools-mode').value = !f.tools ? 'all' : f.tools.some((x) => toolNames().includes(x)) ? 'pick' : 'none';
    $('ai-skill-tools').innerHTML = boxes('ai-skill-tool', toolNames().map((n) => [n, t(`aiSkill.tool.${n}`), !!f.tools?.includes(n)]));
    $('ai-skill-contexts').innerHTML = boxes('ai-skill-context', CONTEXTS.map((c) => [c, t(`aiSkill.context.${c}`), f.context.includes(c)]));
    $('ai-skill-ask-first').checked = f.askFirst;
    $('ai-skill-vision').checked = f.vision;
    edit = { id, keep: { temperature: f.temperature, maxRounds: f.maxRounds } };
    edit.saved = id ? JSON.stringify(collect()) : '';   // 新しいものは、閉じるときに必ず確かめる
    syncEditor();
    if (notes.length) setNote('', notes.join(' '));
    $('ai-skill-edit-view').scrollTop = 0;
    $('ai-skill-name').focus();
}

function syncEditor() {
    $('ai-skill-tabs').style.display = $('ai-skill-all-tabs').checked ? 'none' : '';
    const mode = $('ai-skill-tools-mode').value;
    $('ai-skill-tools').style.display = mode === 'pick' ? '' : 'none';
    const { tabs, tools } = collect();
    const useless = tabs.length ? (tools || []).filter((n) => !usable(n, tabs)) : [];
    $('ai-skill-tools-warn').textContent = useless.length ? t('aiSkill.uselessTools', useless.map((n) => t(`aiSkill.tool.${n}`)).join(', ')) : '';
    // 変更する道具が無ければ「先に提案」は意味がない
    $('ai-skill-ask-first').disabled = !(mode === 'all' || (mode === 'pick' && checked('ai-skill-tool').some((n) => CHANGE_TOOLS.includes(n))));
}

function collect() {
    const mode = $('ai-skill-tools-mode').value;
    return {
        name: $('ai-skill-name').value.trim(),
        description: $('ai-skill-desc').value.trim(),
        start: $('ai-skill-start').value.trim(),
        tabs: $('ai-skill-all-tabs').checked ? ['all'] : checked('ai-skill-tab'),
        tools: mode === 'all' ? null : mode === 'none' ? [] : checked('ai-skill-tool'),
        context: checked('ai-skill-context'),
        askFirst: $('ai-skill-ask-first').checked && !$('ai-skill-ask-first').disabled,
        vision: $('ai-skill-vision').checked,
        ...edit.keep,
        prompt: $('ai-skill-prompt').value.trim(),
    };
}

function save() {
    const f = collect();
    const problem = !f.name ? 'needName' : !f.prompt ? 'needPrompt' : !f.tabs.length ? 'needTab' : '';
    if (problem) { setNote('error', t(`aiSkill.${problem}`)); return; }
    try {
        const text = serializeSkill(f);
        draftSkill(text);
        host.changed(saveCustomSkill(edit.id, text));
    } catch (e) {
        console.error('[AI panel] skill save', e);
        setNote('error', t(e.code === 'long' ? 'aiSkill.tooLong' : 'aiSkill.saveFailed'));
        return;
    }
    openSkillManager();
    setNote('ok', t('aiSkill.saved', f.name));
}

const mayLeave = () => !edit || JSON.stringify(collect()) === edit.saved || confirm(t('aiSkill.confirmLeave'));

function close() {
    if (!mayLeave()) return;
    edit = null;
    $('ai-skill-dialog').style.display = 'none';
}

// ============================================================
// 取り込み
// ============================================================

// CCに無い道具は外れる。道具の指定が無いスキルは、ほかのアプリ用の文章だけのものが多いので「使わない」から始める
function openDraft(skill, extra = 0, fixes = []) {
    const unknown = (skill.tools || []).filter((n) => !toolNames().includes(n));
    if (!skill.toolsGiven) skill.tools = [];
    openEditor(skill, null, { notes: [
        t('aiSkill.review'),
        skill.toolsGiven ? '' : t('aiSkill.noToolsGiven'),
        unknown.length ? t('aiSkill.unknownTools', unknown.join(', ')) : '',
        extra ? t('aiSkill.extraFiles', extra) : '',
        ...fixes,
    ].filter(Boolean) });
}

const failText = (e) => t({ empty: 'aiSkill.badEmpty', long: 'aiSkill.tooLong', type: 'aiSkill.badType', zip: 'aiSkill.badZip' }[e.code] || 'aiSkill.badType');

async function importFile(file) {
    try {
        const { skill, extra } = await readSkillFile(file);
        openDraft(skill, extra);
    } catch (e) {
        console.warn('[AI panel] skill import', e);
        setNote('error', failText(e));
    }
}

// 小型モデルが書いたスキルによくある抜けを補う（指示文での注意だけでは守れないため）。戻り値: 直した内容の説明
function repairDraft(skill) {
    const fixes = [];
    // 前書きに書くはずの設定が、本文の行になっている
    skill.prompt = skill.prompt.replace(/^[ \t]*(?:- )?(?:metadata:|(?:tabs|tools|ask-first):[ \t]*(\S.*)?)$\n?/gm, (line) => {
        if (/ask-first:\s*true/.test(line)) skill.askFirst = true;
        return '';
    }).trim();
    // 仕事に要るのに、使えるツールに入っていない（指示文で使うと書いているもの）
    // レイアウトのスキルは、ページを読めないとフキダシの文字も分からない
    const both = skill.tabs.includes('all') || (skill.tabs.includes('layout') && skill.tabs.includes('auto'));
    const needed = (n) => new RegExp(`\\b${n}\\b`).test(skill.prompt) || (n === 'get_page' && skill.tabs.includes('layout'))
        || (both && TWINS.some((pair) => pair.includes(n) && pair.some((m) => skill.tools.includes(m))));   // 両方のタブで使うなら両方要る
    const missing = skill.tools ? toolNames().filter((n) => !skill.tools.includes(n) && needed(n)) : [];
    if (missing.length) {
        skill.tools = [...skill.tools, ...missing];
        skill.toolsGiven = true;
        fixes.push(t('aiSkill.addedTools', missing.map((n) => t(`aiSkill.tool.${n}`)).join(', ')));
    }
    // 選んだタブに無いツール（Auto用なのに edit_balloon など）は、同じ仕事をするそのタブのツールに替える
    for (const pair of TWINS) {
        for (const [from, to] of [pair, [...pair].reverse()]) {
            if (!skill.tools?.includes(from) || usable(from, skill.tabs) || !usable(to, skill.tabs)) continue;
            skill.tools = [...new Set(skill.tools.map((n) => (n === from ? to : n)))];
            skill.prompt = skill.prompt.replace(new RegExp(`\\b${from}\\b`, 'g'), to);
            fixes.push(t('aiSkill.swappedTool', t(`aiSkill.tool.${from}`), t(`aiSkill.tool.${to}`)));
        }
    }
    // 今ある文章を書き換えるスキルは、先に案を見せる形から始める
    if (!skill.askFirst && skill.tools?.some((n) => ['set_story', 'edit_dialogue', 'edit_balloon'].includes(n))) {
        skill.askFirst = true;
        fixes.push(t('aiSkill.addedAskFirst'));
    }
    return fixes;
}

// AIが会話に書いたスキルを、編集画面で開く
export function openSkillDraft(text) {
    if (edit && !mayLeave()) return;
    try {
        const skill = draftSkill(text, t('aiSkill.untitled'));
        const fixes = repairDraft(skill);
        openDraft(skill, 0, fixes);
    } catch (e) {
        openSkillManager();
        setNote('error', failText(e));
    }
}

export function initSkillDialog(options) {
    host = options;
    $('ai-skill-list').addEventListener('click', onListClick);
    $('ai-skill-new-btn').addEventListener('click', () => openEditor({ ...draftSkill('---\nname: new\nmetadata:\n  tools: []\n---\nnew'), texts: {}, prompt: '' }, null));
    $('ai-skill-ai-btn').addEventListener('click', () => { close(); host.create(); });
    $('ai-skill-import-btn').addEventListener('click', () => $('ai-skill-file').click());
    $('ai-skill-file').addEventListener('change', (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (file) importFile(file);
    });
    $('ai-skill-close-btn').addEventListener('click', close);
    $('ai-skill-back-btn').addEventListener('click', () => { if (mayLeave()) openSkillManager(); });
    $('ai-skill-save-btn').addEventListener('click', save);
    $('ai-skill-edit-view').addEventListener('change', syncEditor);
    $('ai-skill-dialog').addEventListener('keydown', (e) => {
        e.stopPropagation();   // 文字の入力が、後ろの画面のショートカットに届かないようにする
        if (e.key === 'Escape' && !e.isComposing) close();
    });
}
