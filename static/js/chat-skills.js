// ============================================================
// AIチャットのスキル（DOM非依存）
//
// スキル = AIへの指示書。Workflow Studio と同じ .md（name / description ＋ metadata）で、同梱分は static/skills/ に置く。
// CC独自の設定はすべて metadata に入れる:
//   name-ja, name-zh, description-ja, description-zh … 画面の表示名と説明
//   start(-ja, -zh) … 選んだときに出す、最初の依頼のボタン
//   tabs       … 選べるタブ（all なら全部）
//   tools      … 使ってよいツール。省略するとそのタブの全部、[] ならなし
//   context    … 指示に足す情報（script = 開いているページの脚本、engine = 画像エンジン、empty-panels = 絵のないコマの番号。
//                絵のあるコマへの生成と挿入も止める。番号の指定か描き直しの依頼があれば通す）
//   ask-first  … 先に相談する。そのスキルでAIが一度答えるまで、変更するツールを渡さない
//   vision     … 画像を読めるモデルが必要
//   temperature … 返答のばらつき（0〜2。省略するとモデルの既定）
//   max-rounds … ツールの結果を渡して聞き直す最大回数（既定は chat-tools.js の MAX_TOOL_ROUNDS）
// 有料の生成とページ作成の確認は、スキルに関係なくツール側で行う。
// ============================================================

const BUILTIN = ['storyboard-to-art', 'dialogue-proofreader', 'story-editor', 'image-prompt-writer', 'art-critique', 'svg-illustrator'];
const ROUNDS_LIMIT = 16;

function scalar(value) {
    const v = value.trim();
    if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map((x) => scalar(x)).filter((x) => x !== '');
    if (v === 'true' || v === 'false') return v === 'true';
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    return v.replace(/^(["'])([\s\S]*)\1$/, '$2');
}

// 使うのは「key: value」と metadata の1段だけなので、YAML全体には対応しない
export function parseSkill(id, text) {
    const m = String(text).replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
    if (!m) return null;
    const top = {};
    const meta = {};
    let inMeta = false;
    for (const line of m[1].split('\n')) {
        const kv = line.match(/^(\s*)([\w-]+):(.*)$/);
        if (!kv) continue;
        if (!kv[1]) inMeta = kv[2] === 'metadata';
        if (kv[1] ? inMeta : !inMeta) (kv[1] ? meta : top)[kv[2]] = scalar(kv[3]);
    }
    const list = (v) => (Array.isArray(v) ? v.map(String) : v == null || v === '' ? [] : [String(v)]);
    return {
        id,
        prompt: m[2].trim(),
        texts: { ...meta, name: String(top.name || id), description: String(top.description || '') },
        tabs: list(meta.tabs ?? 'all'),
        tools: 'tools' in meta ? list(meta.tools) : null,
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

export const skillText = (skill, key, lang) => String(skill.texts[`${key}-${lang}`] ?? skill.texts[key] ?? '');
export const skillFitsTab = (skill, tab) => skill.tabs.includes('all') || skill.tabs.includes(tab);
