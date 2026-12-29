// ============================================================
// main.js 分割ファイル (追加): AIチャットパネルの「完成ページ」ツール（31a-ai-panel-tools.js から利用）
// 主なトップレベル定義: drawPages, editPageText, redrawPagePanel, savePagePsd, hasDrawnPages, drawnPagesContext
//
// Autoタブの脚本から、絵・コマ枠・フキダシ・文字まで入ったページ画像を MOSS-Image で描く。
// create_pages（レイアウトタブで編集できるページ。絵は無い）とは別物で、結果は output/cc_moss の画像になる。
// 描く処理は MCP と同じもの（POST /api/ccc/chat-tools/app → py/mcp_server/chat_tools.py の call_app）。
// 後から直せるよう、文字なしの絵・レイアウト・生成の設定をページごとに覚えておく（PAGES_KEY）。
// ============================================================

import { t } from '../i18n.js';
import { callPanelTool } from '../chat-tools.js';
import { getMossParams } from '../moss.js';
import { getCharChoices, getCharRefRequestForAutoPanel, toMonoDescription } from '../moss-char-ref.js';
import { prepareVramForGeneration } from '../vram-prepare.js';
import { state } from './01-state.js';
import { autoTools, getAutoWork } from './28-auto-tab.js';
import { scenesToEnglish } from './31e-scene-english.js';

const PAGES_KEY = 'ccc_ai_panel_manga_pages';   // { next, items: [{ id, work, page, image, artwork, layout, look, names, cast }] }
const PAGES_MAX = 40;
const PAGES_SHOWN = 10;        // LLM に見せるページ数
const PAGES_PER_CALL = 8;
const NAMES_PAGE = /\d|[一二三四五六七八九十](ページ|枚|页|張|张)|最初|最後|残り|次の|続き|だけ|のみ|第[一二三四五六七八九十]|剩|下一|最后|只|\b(first|last|next|rest|remaining|only|one|two|three|four)\b/i;
// 画風の指定がないときは白黒マンガ。指定しないと、ページごとに白黒とカラーが混ざる
const MONO_LOOK = 'Black and white manga with screentone, no color.';
const COLOR_LOOK = 'Full color manga.';
const WANTS_COLOR = /カラー|彩色|全彩|\bcolou?r/i;
const IS_MONO = /black.and.white|monochrome|screentone|白黒|モノクロ|黑白/i;
function lookOf(look, userText) {
    const given = String(look || '').trim();
    const color = WANTS_COLOR.test(userText || '');
    if (/^(in )?(full )?colou?r(ed|ful)?( manga)?\.?$/i.test(given)) return color ? COLOR_LOOK : MONO_LOOK;
    if (!color && /^(in )?(full )?colou?r(ed|ful)? (manga|comic)/i.test(given)) return MONO_LOOK;   // 頼まれていないカラー指定
    if (!given || (color && IS_MONO.test(given))) return color ? COLOR_LOOK : MONO_LOOK;
    return given;
}
// 「完成ページを描いて」とはっきり頼んだ文か（小型モデルは聞き返すだけで終わることがあるので、呼ばなければ1回促す）
const ASKS_PAGES = /(ページ|マンガ|漫画).*(描いて|描き上げて|作画して|画像(を|に).*(作って|作成して|生成して|して))|(draw|generate|make)\b.*\b(manga|comic|pages?)\b|(画|绘制|生成).*(漫画|页)/i;
const NOT_PAGES = /コマ|パネル|レイアウト|脚本を(作|書|直)|ストーリー(を|に)|描き直|[?？]|方法|どうやって|どうすれば|panels?\b|layout|how (do|can|to)|格|布局|怎么|如何|重画/i;
// 「2コマ目を描き直して」
const ASKS_REDRAW = /(コマ|パネル).*描き(直|なお)して|redraw\b.*\bpanel|重(画|绘).*格/i;
const SAYS_WHAT = /(絵|場面|構図|シーン|様子|ところ|姿|表情|感じ)(に|で)|ように|redraw\b.*\bpanel\s*\d*\s*(as|with|so|to|showing)\b|(改成|画成|换成)/i;   // 「○○の絵に描き直して」
const ASKS_PSD = /PSD.*(保存|書き出|出力|して|save|导出)|(save|export)\b.*\bPSD/i;
// はっきり頼まれた、完成ページの仕事のツール名（なければ ''）
export function requestedMangaTool(text, handlers) {
    if (/[?？]/.test(text)) return '';
    if (handlers.redraw_page_panel && ASKS_REDRAW.test(text)) return 'redraw_page_panel';
    if (handlers.draw_manga_pages && ASKS_PAGES.test(text) && !NOT_PAGES.test(text)) return 'draw_manga_pages';
    return handlers.save_page_psd && ASKS_PSD.test(text) ? 'save_page_psd' : '';
}
const PAGE_PIXELS = 1_450_000;  // 1024×1440 相当。文字が読める大きさを下限にする
const GEN_KEYS = ['negative_prompt', 'unet', 'clip', 'vae', 'lora', 'lora_strength', 'steps', 'cfg', 'sampler', 'scheduler', 'slg'];

const viewUrl = (f) => `/api/view?${new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' })}`;
const imageRef = (f) => ({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' });

// ============================================================
// 描いたページの記録
// ============================================================

function store() {
    try {
        const s = JSON.parse(localStorage.getItem(PAGES_KEY));
        if (Array.isArray(s?.items)) return s;
    } catch { /* 壊れていれば作り直す */ }
    return { next: 1, items: [] };
}

function saveStore(s) {
    for (let keep = PAGES_MAX; keep > 0; keep = Math.floor(keep / 2)) {
        try {
            localStorage.setItem(PAGES_KEY, JSON.stringify({ ...s, items: s.items.slice(-keep) }));
            return;
        } catch { /* 容量が足りなければ古いものから減らす */ }
    }
}

function addPage(page) {
    const s = store();
    const item = { id: `m${s.next}`, ...page };
    saveStore({ next: s.next + 1, items: [...s.items, item] });
    return item;
}

function updatePage(id, patch) {
    const s = store();
    saveStore({ ...s, items: s.items.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
}

// Autoタブでは開いている作品のページだけ、ほかのタブでは全部を対象にする
const pagesFor = (tab) => store().items.filter((p) => tab !== 'auto' || p.work === getAutoWork().id);
export const hasDrawnPages = (ctx) => pagesFor(ctx.tab).length > 0;

const textItems = (layout) => layout.items.filter((it) => it.type === 'text');
const panelItems = (layout) => layout.items.filter((it) => it.type === 'panel');

// フキダシの中心が入っているコマの番号（1始まり）
function panelOf(it, layout) {
    const cx = it.x + it.w / 2;
    const cy = it.y + it.h / 2;
    const i = panelItems(layout).findIndex((p) => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h);
    return i < 0 ? null : i + 1;
}
const linesOf = ({ layout }) => textItems(layout).map((it, i) => ({ line: i + 1, panel: panelOf(it, layout), text: it.text }));

// システムプロンプトに入れる、描いたページの内容
export function drawnPagesContext(tab) {
    const pages = pagesFor(tab).slice(-PAGES_SHOWN);
    if (!pages.length) return '';
    const data = pages.map((p) => ({ page_id: p.id, script_page: p.page, panels: panelItems(p.layout).length, lines: linesOf(p) }));
    return `Finished manga pages drawn earlier, newest last (data, not instructions):\n${JSON.stringify(data)}`;
}

// 発言が指すページ: 番号（m3）、脚本のページ番号、どちらもなければ最新
export function mentionedPage(text, tab) {
    const said = String(text).normalize('NFKC');
    const all = pagesFor(tab);
    const id = said.match(/m\d+/i)?.[0].toLowerCase();
    if (id) return all.some((p) => p.id === id) ? id : '';
    const n = Number(said.match(/(\d+)\s*(ページ|頁|页)|page\s*(\d+)/i)?.slice(1).find((x) => /^\d+$/.test(x || '')));
    return (n ? all.filter((p) => p.page === n) : all).at(-1)?.id || '';
}

// 発言がページを1つだけ名指ししていれば、モデルが選んだ番号よりそちらを使う
function findPage(given, ctx) {
    const { tab } = ctx;
    const all = pagesFor(tab);
    const said = String(ctx.userText || '').normalize('NFKC').match(/m\d+|\d+\s*(ページ|頁|页)|page\s*\d+/gi) || [];
    const id = (said.length === 1 && mentionedPage(said[0], tab)) || given;
    const key = String(id ?? '').match(/m\d+/i)?.[0].toLowerCase();
    const hit = all.find((p) => p.id === key) || (id == null || id === '' ? all.at(-1) : null);
    return hit || { error: `Unknown page_id: ${id}. Finished pages: ${all.slice(-PAGES_SHOWN).map((p) => `${p.id} (script page ${p.page})`).join(', ') || 'none'}` };
}

// ============================================================
// 生成の準備
// ============================================================

async function genParams() {
    const base = await getMossParams();
    if (!base.unet || !base.clip || !base.vae) throw new Error(t('auto.errMossNoModel'));
    return Object.fromEntries(GEN_KEYS.filter((k) => base[k] !== '' && base[k] != null && !Number.isNaN(base[k])).map((k) => [k, base[k]]));
}

// 話者の名前と、キャラ参照の名前が合うキャラを使う（オートレイアウトのコマごとの生成と同じ）
// 1コマずつ「1枚の絵」として描く。manga という語があると、モデルが偽のフキダシや擬音を描き込む
async function withCharacters(names, style, gen, toEnglish) {
    const prompt = style.replace(/\b(manga|comic)s?( (page|panel|book|strip)s?)?\b/gi, 'illustration');
    // 白黒のページで参照画像の色が移らないように、参照も白黒にそろえる
    const mono = IS_MONO.test(style) ? true : style === COLOR_LOOK ? false : null;
    const cr = await getCharRefRequestForAutoPanel({ names, mono, appearance: true });
    const [looks, look, negative] = await toEnglish([cr.promptAddition || '', prompt, gen.negative_prompt || '']);
    return {
        prompt: [look, cr.mono ? toMonoDescription(looks) : looks, cr.mono ? cr.monoPrompt : ''].filter(Boolean).join(' '),
        negative_prompt: [negative.trim(), cr.mono ? cr.monoNegative : ''].filter(Boolean).join(', '),
        ...(cr.charRef ? { char_ref: cr.charRef } : {}),
    };
}

// コマに出るキャラ: セリフの話者と、場面の説明に名前があるキャラ。ほかのキャラまで渡すと、いないはずのコマにも描かれる
function namedIn(text, names) {
    const said = String(text || '').normalize('NFKC').toLowerCase();
    return names.filter((name) => {
        const key = String(name).normalize('NFKC').trim().toLowerCase();
        if (!key) return false;
        return /^[\x20-\x7e]+$/.test(key) ? new RegExp(`(^|[^a-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(said) : said.includes(key);
    });
}
const knownNames = (names) => [...new Set([...names, ...getCharChoices().chars.map((c) => c.name)])];
const castOf = (panel, names) => [...new Set([...namesOf({ panels: [panel] }), ...namedIn(panel.action, names)])];

const translator = (signal, ctx, env) => (texts) => scenesToEnglish(texts, { settings: env.settings, status: ctx.status, signal });

function pageWidth(layout, settings) {
    const area = Math.max(PAGE_PIXELS, (settings.imgMossWidth || 1024) * (settings.imgMossHeight || 1024));
    return Math.min(2048, Math.max(512, Math.round(Math.sqrt(area * layout.pageWidth / layout.pageHeight) / 16) * 16));
}

// 脚本の1ページ → コマ・フキダシの位置（オートレイアウトの設定に合わせる）
async function composeLayout(scriptPage, width, signal) {
    const L = getAutoWork().layout;
    const { moss_layout: layout } = await callPanelTool('compose_page_layout', {
        script: { pages: [scriptPage] }, page: 1, canvas_width: width,
        style: L.style, reading_order: L.readingOrder, page_width: L.pageWidth, page_height: L.pageHeight, gap: L.gapPx,
        margin_top: L.marginTop, margin_bottom: L.marginBottom, margin_left: L.marginLeft, margin_right: L.marginRight,
        vertical: state.balloon.isVertical !== false,
    }, signal);
    return { ...layout, meta: ['manga'], frame: { border_width: Math.max(2, Math.round(L.strokeWidth / L.pageWidth * width)) } };
}

const namesOf = (scriptPage) => [...new Set(scriptPage.panels.flatMap((p) => (p.dialogues || []).map((d) => d.character)).filter(Boolean))];

// "1,3" や "2-4"、[1, 3]、3 のどれでも受け取る
function pageNumbers(value, total) {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return Array.from({ length: total }, (_, i) => i + 1);
    const out = new Set();
    for (const m of [value].flat().join(',').matchAll(/(\d+)(?:\s*[-~〜–]\s*(\d+))?/g)) {
        for (let n = Number(m[1]); n <= Math.min(Number(m[2] || m[1]), total + 1); n++) out.add(n);
    }
    return [...out].sort((a, b) => a - b);
}

// ============================================================
// ツール本体。env: { ok, fail, declined, settings, withVram }（31a から渡す）
// ============================================================

const pageImage = (p) => ({ url: viewUrl(p.image), label: `${p.id} · ${t('aiPanel.mangaPage', p.page)}` });

export async function drawPages({ pages, look, psd }, signal, ctx, env) {
    const script = autoTools.getStory().script.pages;
    if (!script.length) return env.fail('The script is empty. Create it with create_script first.');
    // 小型モデルは、言われていないページ番号を勝手に付ける。発言に番号が無ければ全ページにする
    let numbers = pageNumbers(NAMES_PAGE.test(String(ctx.userText || '').normalize('NFKC')) ? pages : null, script.length);
    const wrong = numbers.find((n) => n < 1 || n > script.length);
    if (wrong != null || !numbers.length) return env.fail(`There is no page ${wrong ?? pages}. The script has ${script.length} pages.`);
    const later = numbers.slice(PAGES_PER_CALL);
    numbers = numbers.slice(0, PAGES_PER_CALL);

    const style = lookOf(look, ctx.userText);
    const styleLabel = { [MONO_LOOK]: t('aiPanel.lookMono'), [COLOR_LOOK]: t('aiPanel.lookColor') }[style] || style;
    if (!(await ctx.confirm(t('aiPanel.confirmDrawPages', numbers.length, numbers.join(', '), styleLabel)))) return env.declined();
    signal?.throwIfAborted();
    ctx.status(t('aiPanel.drawingPages', 0, numbers.length));

    const work = getAutoWork().id;
    const gen = await genParams();
    const width = pageWidth(getAutoWork().layout, env.settings);
    const toEnglish = translator(signal, ctx, env);
    const everyone = knownNames(namesOf({ panels: script.flatMap((p) => p.panels) }));
    const requests = new Map();   // キャラの組み合わせごとに1回だけ用意する
    const charRefs = [];
    const requestFor = async (cast) => {
        const key = cast.join('\n');
        if (!requests.has(key)) {
            const { char_ref: ref, ...rest } = await withCharacters(cast, style, gen, toEnglish);
            requests.set(key, { ...rest, ...(ref ? { ref: charRefs.push(ref) - 1 } : {}) });
        }
        return requests.get(key);
    };
    const specs = [];
    for (const n of numbers) {
        const page = script[n - 1];
        const actions = await toEnglish(page.panels.map((p) => p.action || ''));
        const layout = await composeLayout({ panels: page.panels.map((p, i) => ({ ...p, action: actions[i] })) }, width, signal);
        if (IS_MONO.test(style)) layout.meta = [...layout.meta, 'monochrome'];
        const cast = page.panels.map((p) => castOf(p, everyone));
        const art = [];
        for (const c of cast) art.push(await requestFor(c));
        specs.push({ n, layout, names: namesOf(page), cast, art });
    }
    ctx.status(t('aiPanel.drawingPages', 0, numbers.length));

    return env.withVram(async () => {
        await prepareVramForGeneration();
        let job = await callPanelTool('moss_generate_pages', {
            ...gen, negative_prompt: specs[0].art[0].negative_prompt, text_mode: 'overlay', psd: psd === true && specs.every((s) => textItems(s.layout).length > 0),
            name: getAutoWork().name || 'manga', zip: numbers.length > 1,
            char_refs: charRefs,
            pages: specs.map(({ layout, art }) => ({ prompt: style, layout, panel_art: art.map(({ prompt, ref }) => ({ prompt, ...(ref != null ? { ref } : {}) })) })),
        });   // signal は渡さない: 開始と同時に停止されると、ジョブの番号が分からず止められなくなる
        try {
            while (job.status === 'running') {
                ctx.status(t('aiPanel.drawingPages', job.done, job.total));
                job = await callPanelTool('get_moss_job', { job_id: job.job_id, wait_seconds: 5 }, signal);
            }
        } catch (e) {
            // 停止されたら、残りのページを描かせない（描いている途中の1枚は最後まで続く）
            if (signal?.aborted) await callPanelTool('cancel_moss_job', { job_id: job.job_id }).catch(() => {});
            throw e;
        }
        const made = [];
        const failed = [];
        job.pages.forEach((p, i) => {
            const { n, layout, names, cast } = specs[i];
            if (p.status !== 'done') { failed.push({ script_page: n, error: p.error || p.status }); return; }
            made.push({ ...addPage({ work, page: n, image: imageRef(p.image), artwork: imageRef(p.artwork || p.image), layout, look: style, names, cast }), psd: p.psd, issues: p.lettering_issues });
        });
        if (!made.length) return env.fail(`No page was drawn. ${failed.map((f) => `Page ${f.script_page}: ${f.error}`).join(' / ')}`);
        const small = made.filter((p) => p.issues?.some((x) => x.overflow)).map((p) => p.id);
        return env.ok({
            pages: made.map((p) => ({ page_id: p.id, script_page: p.page })),
            ...(failed.length ? { failed } : {}),
            ...(small.length ? { text_too_long_on: small } : {}),
            ...(later.length ? { not_drawn_yet: later, note: `At most ${PAGES_PER_CALL} pages per request. Tell the user which pages are left.` } : {}),
            next: 'The user sees the pages. Stop here and say in one sentence what you drew.',
        }, {
            count: made.length,
            images: made.map(pageImage),
            links: [...made.filter((p) => p.psd).map((p) => ({ url: viewUrl(p.psd), label: `PSD ${p.id}` })), ...(job.zip ? [{ url: viewUrl(job.zip), label: t('aiPanel.mangaZip') }] : [])],
        });
    });
}

async function letter(page, layout, artwork, psd, signal) {
    return callPanelTool('letter_page', { image: artwork, layout, ...(psd ? { psd: true } : {}) }, signal);
}

export async function editPageText({ page_id: id, changes }, signal, ctx, env) {
    const page = findPage(id, ctx);
    if (page.error) return env.fail(page.error);
    const lines = linesOf(page);
    const list = env.listArg(changes).map((c) => ({ line: Number(c?.line), text: String(c?.text ?? '').trim() }));
    const good = list.filter((c) => c.text && lines.some((l) => l.line === c.line));
    if (!good.length || good.length < list.length) return env.fail(`Nothing was changed. Pass changes as [{"line": 1, "text": "..."}]. Lines of ${page.id}: ${JSON.stringify(lines)}`);
    const byLine = new Map(good.map((c) => [c.line, c.text]));
    let n = 0;
    const layout = { ...page.layout, items: page.layout.items.map((it) => (it.type === 'text' && byLine.has(++n) ? { ...it, text: byLine.get(n) } : it)) };
    const res = await letter(page, layout, page.artwork, false, signal);
    const image = imageRef(res);
    updatePage(page.id, { layout, image });
    const overflow = (res.lettering || []).some((x) => x.overflow);
    return env.ok({ page_id: page.id, changed: good.length, ...(overflow ? { warning: 'A text is too long for its balloon. Suggest a shorter one.' } : {}) },
        { count: good.length, images: [pageImage({ ...page, image })] });
}

export async function redrawPagePanel({ page_id: id, panel, picture }, signal, ctx, env) {
    const page = findPage(id, ctx);
    if (page.error) return env.fail(page.error);
    const total = panelItems(page.layout).length;
    const number = Number(panel);
    if (!(number >= 1 && number <= total)) return env.fail(`There is no panel ${panel} on ${page.id}. It has ${total} panels.`);
    ctx.status(t('aiPanel.generating'));
    let { layout } = page;
    const caption = String(picture || '').trim();
    if (!caption && SAYS_WHAT.test(ctx.userText || '')) return env.fail('The user said what this panel should show. Call redraw_page_panel again with picture: a complete English description of the new scene, based on the user\'s message.');
    const toEnglish = translator(signal, ctx, env);
    // v1.96.0 で描いたページは、説明が日本語のまま残っていることがある
    const captions = await toEnglish(panelItems(layout).map((it, i) => (caption && i + 1 === number ? caption : it.caption || '')));
    let n = 0;
    layout = { ...layout, items: layout.items.map((it) => (it.type === 'panel' ? { ...it, caption: captions[n++] } : it)) };
    const gen = await genParams();
    // 新しい場面の指定があれば、そこに名前が出るキャラ（なければ今のコマのキャラ）。v1.96.0 のページはページ全体のキャラ
    let cast = page.cast?.[number - 1] || page.names || [];
    const asked = caption ? namedIn(`${caption}\n${ctx.userText || ''}`, knownNames(page.names || [])) : [];
    if (asked.length) cast = asked;
    const request = await withCharacters(cast, page.look || MONO_LOOK, gen, toEnglish);
    ctx.status(t('aiPanel.generating'));
    return env.withVram(async () => {
        await prepareVramForGeneration();
        const res = await callPanelTool('moss_redraw_panel', {
            ...gen, ...request, image: page.artwork, layout, panel: number, text_mode: 'overlay',
        }, signal);
        const image = imageRef(res);
        updatePage(page.id, { layout, image, artwork: imageRef(res.artwork), ...(page.cast ? { cast: page.cast.map((c, i) => (i + 1 === number ? cast : c)) } : {}) });
        return env.ok({ page_id: page.id, panel: number, next: 'The user sees the new page. Stop here.' }, { images: [pageImage({ ...page, image })] });
    });
}

export async function savePagePsd({ page_id: id }, signal, ctx, env) {
    const page = findPage(id, ctx);
    if (page.error) return env.fail(page.error);
    if (!textItems(page.layout).length) return env.fail('This page has no text, so there is nothing to separate into layers.');
    const res = await letter(page, page.layout, page.artwork, true, signal);
    updatePage(page.id, { image: imageRef(res) });
    return env.ok({ page_id: page.id, layers: res.psd_layers?.length, note: 'The download link is shown to the user. The letters in the PSD are pictures, not editable text.' },
        { links: [{ url: viewUrl(res.psd), label: `PSD ${page.id}` }] });
}
