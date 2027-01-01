// ============================================================
// AIチャットのスキル（DOM非依存）
//
// スキル = AIへの指示書。Workflow Studio と同じ .md（name / description ＋ metadata）で、同梱分は static/skills/ に置く。
// 自作・取り込み分は .md の文字列のままブラウザに保存する（localStorage の ccc_ai_skills。バックアップの対象）。
// CC独自の設定はすべて metadata に入れる:
//   name-ja, name-zh, description-ja, description-zh … 画面の表示名と説明
//   start(-ja, -zh) … 選んだときに出す、最初の依頼のボタン
//   tabs       … 選べるタブ（all なら全部）
//   tools      … 使ってよいツール。all か省略でそのタブの全部、[] ならなし
//   context    … 指示に足す情報（script = 開いているページの脚本、engine = 画像エンジン、empty-panels = 絵のないコマの番号。
//                絵のあるコマへの生成と挿入も止める。番号の指定か描き直しの依頼があれば通す。
//                lines = 番号つきのセリフの一覧。replace_lines で全部書き換えるまで続けさせる、help = 質問に合うアプリ内ヘルプ）
//   ask-first  … 先に相談する。そのスキルでAIが一度答えるまで、変更するツールを渡さない
//   vision     … 画像を読めるモデルが必要
//   temperature … 返答のばらつき（0〜2。省略するとモデルの既定）
//   max-rounds … ツールの結果を渡して聞き直す最大回数（既定は chat-tools.js の MAX_TOOL_ROUNDS）
// 本文の {{Findings | Japanese: 指摘 | Chinese: 指出的问题}} は、返答の言語の語だけにしてAIに渡す（無ければ先頭の英語。promptFor）。
// 有料の生成とページ作成の確認は、スキルに関係なくツール側で行う。
// ============================================================

const BUILTIN = ['storyboard-to-art', 'dialogue-proofreader', 'story-editor', 'image-prompt-writer', 'art-critique', 'svg-illustrator', 'continuity-reviewer', 'four-panel-writer', 'dialogue-translator', 'cc-guide', 'skill-creator'];
export const CUSTOM_KEY = 'ccc_ai_skills';   // [{ id, text }]
const TEXT_MAX = 60000;                      // 1つのスキルの文字数（localStorage の容量と、モデルの文脈の長さのため）
const ZIP_MAX = 5 * 1024 * 1024;
const ROUNDS_LIMIT = 16;

function scalar(value) {
    const v = value.trim();
    if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map((x) => scalar(x)).filter((x) => x !== '');
    if (v === 'true' || v === 'false') return v === 'true';
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    if (/^"[\s\S]*"$/.test(v) && v.length > 1) return v.slice(1, -1).replace(/\\(["\\])/g, '$1');
    return v.replace(/^'([\s\S]*)'$/, '$1');
}

// 使うのは「key: value」と metadata の1段だけなので、YAML全体には対応しない。
// ほかのアプリの SKILL.md のために、複数行の文（key: > や key: |）と「- 項目」の並びは読む
export function parseSkill(id, text) {
    const m = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').match(/^\s*---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/);
    if (!m) return null;
    const top = {};
    const meta = {};
    let inMeta = false;
    const lines = m[1].split('\n');
    const indent = (s) => s.length - s.trimStart().length;
    for (let i = 0; i < lines.length; i++) {
        const kv = lines[i].match(/^(\s*)([\w-]+):(.*)$/);
        if (!kv) continue;
        if (!kv[1]) inMeta = kv[2] === 'metadata';
        const target = kv[1] ? (inMeta ? meta : null) : (inMeta ? null : top);
        const head = kv[3].trim();
        const block = /^[>|][+-]?$/.test(head);
        const more = [];
        if (block || (!head && target)) {
            while (i + 1 < lines.length && (!lines[i + 1].trim() || indent(lines[i + 1]) > kv[1].length || (!block && /^\s*- /.test(lines[i + 1])))) more.push(lines[++i].trim());
        }
        if (!target) continue;
        const items = more.filter((x) => x.startsWith('- '));
        target[kv[2]] = block ? more.join(' ').trim() : items.length ? items.map((x) => scalar(x.slice(2))) : more.length ? more.join(' ').trim() : scalar(kv[3]);
    }
    const list = (v) => (Array.isArray(v) ? v.map(String) : v == null || v === '' ? [] : [String(v)]);
    return {
        id,
        prompt: (m[2] || '').trim(),
        texts: { ...meta, name: String(top.name || id), description: String(top.description || '') },
        tabs: list(meta.tabs ?? 'all'),
        tools: 'tools' in meta && meta.tools !== 'all' ? list(meta.tools) : null,
        toolsGiven: 'tools' in meta,
        context: list(meta.context),
        askFirst: meta['ask-first'] === true,
        vision: meta.vision === true,
        temperature: typeof meta.temperature === 'number' ? Math.min(2, Math.max(0, meta.temperature)) : undefined,
        maxRounds: meta['max-rounds'] > 0 ? Math.min(ROUNDS_LIMIT, meta['max-rounds']) : undefined,
    };
}

let _skills = null;

// 読めなかったスキルは飛ばす（会話は続けられる）。1つでも失敗したら次回読み直す
export function loadSkills() {
    _skills ||= Promise.all(BUILTIN.map(async (id) => {
        try {
            const res = await fetch(`/ccc_static/skills/${id}.md`, { cache: 'no-cache' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return parseSkill(id, await res.text());
        } catch (e) {
            console.warn(`[AI panel] skill ${id}:`, e);
            _skills = null;
            return null;
        }
    })).then((list) => list.filter(Boolean));
    return _skills;
}

// ============================================================
// 自作のスキル
// ============================================================

// そのままでは別の意味に読まれる文字列だけを引用符で囲む（Workflow Studio などのYAMLでも読めるように）
function quoted(value) {
    const v = String(value ?? '').replace(/\s+/g, ' ').trim();
    const plain = v && scalar(v) === v && !/^[-?!&*@`%|>#[\]{},"']/.test(v) && !/: |:$| #/.test(v) && !/^(null|yes|no|on|off|~)$/i.test(v);
    return plain ? v : `"${v.replace(/(["\\])/g, '\\$1')}"`;
}

// 編集画面の内容 → .md。f: { name, description, start, tabs, tools(null=全部), context, askFirst, vision, temperature, maxRounds, prompt }
export function serializeSkill(f) {
    const items = (a) => `[${a.join(', ')}]`;
    return ['---', `name: ${quoted(f.name)}`, `description: ${quoted(f.description)}`, 'metadata:',
        f.start ? `  start: ${quoted(f.start)}` : '',
        `  tabs: ${f.tabs.includes('all') ? 'all' : items(f.tabs)}`,
        `  tools: ${f.tools ? items(f.tools) : 'all'}`,
        f.context.length ? `  context: ${items(f.context)}` : '',
        f.askFirst ? '  ask-first: true' : '',
        f.vision ? '  vision: true' : '',
        f.temperature == null ? '' : `  temperature: ${f.temperature}`,
        f.maxRounds == null ? '' : `  max-rounds: ${f.maxRounds}`,
        '---'].filter(Boolean).join('\n') + `\n${f.prompt.trim()}\n`;
}

function readCustom() {
    try {
        const list = JSON.parse(localStorage.getItem(CUSTOM_KEY));
        return Array.isArray(list) ? list.filter((s) => typeof s?.id === 'string' && typeof s.text === 'string') : [];
    } catch { return []; }
}

export const customSkills = () => readCustom().map((s) => {
    const skill = parseSkill(s.id, s.text);
    return skill && { ...skill, custom: true };
}).filter(Boolean);

// id が無ければ新しく作る。容量不足などで保存できないときは例外になる（黙って失うと困るため）
export function saveCustomSkill(id, text) {
    const list = readCustom();
    const key = id || `my-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const at = list.findIndex((s) => s.id === key);
    if (at >= 0) list[at] = { id: key, text };
    else list.push({ id: key, text });
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list));
    return key;
}

export const deleteCustomSkill = (id) => localStorage.setItem(CUSTOM_KEY, JSON.stringify(readCustom().filter((s) => s.id !== id)));

// .md の文字列を、保存前の確認に使える形にする。前書き（---）が無ければ、全体を指示とみなす。
// 失敗は code（empty / long）を付けた例外で返す
export function draftSkill(text, fallbackName = '') {
    const skill = parseSkill('', text) || { ...parseSkill('', '---\nname:\n---'), prompt: String(text).trim() };
    if (!skill.prompt) throw Object.assign(new Error('empty skill'), { code: 'empty' });
    if (skill.prompt.length > TEXT_MAX) throw Object.assign(new Error('skill too long'), { code: 'long' });
    if (!skill.texts.name) skill.texts.name = fallbackName;
    return skill;
}

// zip 内の1ファイルを文字列にする。zip に書かれたサイズは偽れるので、実際に展開した量が limit を超えたら止める
function unzipText(entry, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        const stream = entry.internalStream('uint8array');
        stream.on('data', (chunk) => {
            size += chunk.length;
            if (size <= limit) { chunks.push(chunk); return; }
            stream.pause();
            chunks.length = 0;
            reject(Object.assign(new Error('skill too long'), { code: 'long' }));
        });
        stream.on('error', () => reject(Object.assign(new Error('broken zip'), { code: 'zip' })));
        stream.on('end', () => new Blob(chunks).text().then(resolve, reject));
        stream.resume();
    });
}

// 取り込むファイル（.md、または SKILL.md を含む .zip）を読む。戻り値の extra は、使わない同梱ファイルの数
export async function readSkillFile(file) {
    const base = file.name.replace(/\.[^.]+$/, '');
    if (!/\.zip$/i.test(file.name)) {
        if (!/\.(md|markdown|txt)$/i.test(file.name)) throw Object.assign(new Error('not a skill file'), { code: 'type' });
        if (file.size > TEXT_MAX * 4) throw Object.assign(new Error('skill too long'), { code: 'long' });
        return { skill: draftSkill(await file.text(), base), extra: 0 };
    }
    if (file.size > ZIP_MAX) throw Object.assign(new Error('zip too large'), { code: 'long' });
    const zip = await window.JSZip.loadAsync(file).catch(() => { throw Object.assign(new Error('broken zip'), { code: 'zip' }); });
    const files = Object.values(zip.files).filter((f) => !f.dir && !/(^|\/)(__MACOSX\/|\.)/.test(f.name));
    const found = files.filter((f) => /^([^/]+\/)?SKILL\.md$/i.test(f.name));
    if (found.length !== 1) throw Object.assign(new Error('no single SKILL.md'), { code: 'zip' });
    return { skill: draftSkill(await unzipText(found[0], TEXT_MAX * 4), base), extra: files.length - 1 };
}

// 返答の中から、スキルの .md が書かれたコードブロックを探す。{ start, end, code } か null。
// スキルの中の例（```prompt など）で途切れないよう、入れ子を数える。ラベルを間違えるモデルがあるので、中身でも判断する
export function findSkillBlock(content) {
    const open = /^[ \t]*```([\w-]*)[ \t]*\n(?=[ \t]*---[ \t]*\n[\s\S]{0,400}?^[ \t]*name:)/m.exec(content);
    if (!open) return null;
    const from = open.index + open[0].length;
    let pos = from;
    let depth = 0;
    for (const line of content.slice(from).split('\n')) {
        if (/^\s*```\s*$/.test(line)) {
            if (!depth) return { start: open.index, end: pos + line.length, code: content.slice(from, pos).trim() };
            depth--;
        } else if (/^\s*```[\w-]+\s*$/.test(line)) depth++;
        pos += line.length + 1;
    }
    return { start: open.index, end: content.length, code: content.slice(from).replace(/\n\s*```\s*$/, '').trim() };
}

// AIに渡す本文。ほかの言語の語が見えていると、返答に混ざるため外す。language は chat-tools.js の detectLanguage の値
export const promptFor = (prompt, language) => prompt.replace(/\{\{([^{}|]+)((?:\| *(?:Japanese|Chinese): [^{}|]+)+)\}\}/g, (_, english, others) =>
    (others.split('|').map((x) => x.trim()).find((x) => language && x.startsWith(`${language}:`))?.slice(language.length + 1) ?? english).trim());
export const skillText = (skill, key, lang) => String(skill.texts[`${key}-${lang}`] ?? skill.texts[key] ?? '');
export const skillFitsTab = (skill, tab) => skill.tabs.includes('all') || skill.tabs.includes(tab);
