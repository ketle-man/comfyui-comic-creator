// moss-char-ref.js — MOSS-Image タブの「キャラ参照」（SnapRef Moss、任意機能）
//   ・キャラ（名前・外見の説明・参照画像 最大4枚・強さ・Fidelity・白黒変換の black_point）を登録・管理する
//   ・生成時に、選んだキャラの参照画像を /api/ccc/moss/generate の char_ref として送る（サーバーが SnapRefMossAdvanced を挿入）
//   ・外見の説明は、参照するキャラ（任意）と「説明だけ加えるキャラ」（参照なし。2人目以降の人物向け）の分を全体プロンプトに加える
//   ・「白黒で描く」: 参照を線画＋トーンへ変換（サーバー側。ノードが無ければ灰色）し、白黒の指定とネガティブの色の語を加える
//
// ・保存先は IndexedDB の settings ストア（id = 'moss_char:<時刻>'）。設定タブの一括バックアップにそのまま含まれる
// ・タブ側の選択状態は localStorage 'ccc_moss_charref'（バックアップ対象キー）
// ・PRE1 の重みで参照が効くのは 1 回の生成で 1 人だけ（2人分の画像を入れると1人に混ざる）
// ・v4 の重みでは、2〜4人の同時参照（1人1枚）と、画風だけを借りる参照が使える。画像は全部で最大 4 枚（ノードの入力数）
// ・画風の画像は IndexedDB の settings ストア（id = 'moss_style:current'）に 1 枚だけ保存する
// ・検証: eagle_comic_creator_spa/snapref_test（1人は顔＋全身が最良、白黒は線画＋トーン・black_point 0.20。
//   同時参照は全身＋外見の説明が最良。顔の画像だけだと小物が、説明が無いと服が、相手に移りやすい）

import { t } from './i18n.js';
import { dbGetAll, dbPut, dbDelete, dbReady } from './main/00-db.js';

const ID_PREFIX = 'moss_char:';
const STYLE_ID = 'moss_style:current';
const PREFS_KEY = 'ccc_moss_charref';
const MAX_IMAGES = 4;
const MAX_PIXELS = 512 * 1024;   // アダプタも 0.5MP 以下に縮めて読むので、保存もそこまで
const ROLES = ['face', 'body', 'other'];
// 「manga」を入れると、DMD など CFG 1 の設定で意味のない文字やフキダシが描き込まれやすい（2026-12-04 実測）ので使わない
const MONO_PROMPT = 'Monochrome black and white ink illustration with screentone shading, greyscale.';
const MONO_NEGATIVE = 'color, colorful, colored, saturated';
// 白黒で描くとき、外見の説明（英訳後）の色の語を灰色の濃淡に置き換える。色の語が残ると、白黒の指定があってもその部分に色が付く
const MONO_SHADES = [
    [/\b(?:navy(?: blue)?|indigo|maroon|burgundy|crimson)\b/gi, 'dark gray'],
    [/\b(?:blonde?|golden|gold|yellow|cream|beige|pink|cyan)\b/gi, 'light gray'],
    [/\b(?:red|orange|amber|green|blue|purple|violet|brown|teal|turquoise|magenta|scarlet|lime|olive)\b/gi, 'gray'],
];
const toMonoDescription = (text) => MONO_SHADES.reduce((s, [re, w]) => s.replace(re, w), String(text || ''));
// サンプルキャラ: Auto タブの「サンプル」の話者（ポチ・ミケ）と同じ名前にして、Auto の MOSS-Image 生成でそのまま参照されるようにする。
// 画像は MOSS-Image（DMD 8step）で生成した全身図と、そこから切り抜いた顔（static/img/charref_samples、2026-12-07）
const SAMPLE_DIR = '/ccc_static/img/charref_samples/';
const SAMPLE_CHARS = [
    { key: 'pochi', appearance: 'A cute anthropomorphic Shiba Inu dog astronaut with orange and white fur, pointed ears and a curled tail, wearing a white space suit with orange stripes and a dog-bone patch on the chest.' },
    { key: 'mike', appearance: 'A cute anthropomorphic calico cat with white fur and orange and black patches, wearing a navy blue mission control uniform jacket and a headset with a microphone, calm half-closed eyes.' },
];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : d; };

let _caps = null;          // /api/ccc/moss/char-ref/status の結果
let _chars = [];           // 登録済みキャラ（名前順）
let _style = null;         // 画風の画像 { id, dataUrl, strength, enabled }
let _inited = false;

// ─── 設定（タブ側の選択状態） ───
function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY) || 'null') || {}; } catch (_) { return {}; }
}
function savePrefs(patch) {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch })); } catch (_) { /* ignore */ }
}

// ─── 保存・読み込み ───
async function listChars() {
    await dbReady; // DB を開く前に呼ばれても待つ（初期化は 01-state.js 側）
    const all = await dbGetAll('settings');
    return all.filter((r) => typeof r?.id === 'string' && r.id.startsWith(ID_PREFIX))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

function normalizeChar(c) {
    return {
        id: c.id, name: String(c.name || '').slice(0, 100), appearance: String(c.appearance || '').slice(0, 2000),
        images: (Array.isArray(c.images) ? c.images : []).filter((i) => typeof i?.dataUrl === 'string').slice(0, MAX_IMAGES)
            .map((i) => ({ role: ROLES.includes(i.role) ? i.role : 'other', dataUrl: i.dataUrl, weight: clamp(i.weight, 0, 2, 1) })),
        strength: clamp(c.strength, 0, 2, 1), fidelity: clamp(c.fidelity, 0, 1, 1),
        monoBlackPoint: clamp(c.monoBlackPoint, 0, 0.7, 0.2),
        createdAt: c.createdAt || Date.now(), updatedAt: Date.now(),
    };
}

async function saveChar(c) {
    const rec = normalizeChar(c);
    await dbPut('settings', rec);
    return rec;
}

async function reloadChars() {
    _chars = await listChars();
    const all = await dbGetAll('settings');
    _style = all.find((r) => r?.id === STYLE_ID && typeof r.dataUrl === 'string') || null;
    renderPanel();
}

// ─── 画像の読み込み（0.5MP 以下へ縮め、透過は保ったまま PNG にする） ───
function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
    });
}

function loadImageEl(src) {
    return new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error(t('charRef.errImageLoad')));
        im.src = src;
    });
}

async function shrinkToDataUrl(src) {
    const im = await loadImageEl(src);
    let w = im.naturalWidth, h = im.naturalHeight;
    if (w * h > MAX_PIXELS) {
        const s = Math.sqrt(MAX_PIXELS / (w * h));
        w = Math.max(16, Math.round(w * s)); h = Math.max(16, Math.round(h * s));
    }
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(im, 0, 0, w, h);
    return cv.toDataURL('image/png');
}

const b64Of = (dataUrl) => String(dataUrl).replace(/^data:[^,]*,/, '');

// ─── 状態の取得 ───
async function fetchCaps() {
    try {
        const r = await fetch('/api/ccc/moss/char-ref/status');
        const d = await r.json();
        _caps = d.status === 'ok' ? d : { available: false };
    } catch (_) {
        _caps = { available: false };
    }
    return _caps;
}

// ─── 重み（PRE1 / v4）と、v4 だけの機能 ───
/** 使う重みの情報 { name, style, multi, usable }。使えないときは null */
function currentAdapter() {
    if (!_caps?.available) return null;
    const usable = (_caps.adapter_info || []).filter((i) => i.usable);
    const want = loadPrefs().adapter;
    return usable.find((i) => i.name === want) || usable.find((i) => i.name === _caps.adapter) || null;
}

const activeStyle = () => (_style?.enabled && _style.strength > 0 && currentAdapter()?.style ? _style : null);
const maxCharImages = () => MAX_IMAGES - (activeStyle() ? 1 : 0);
// 同時参照で使う 1 枚: 全身 → 最初の画像
const mainImage = (c) => c.images.find((i) => i.role === 'body') || c.images[0];

/**
 * 参照するキャラ（0〜4人）と画風から char_ref を作る。1人なら全部の画像、2人以上なら1人1枚。
 * 参照するものが無ければ null。
 */
function buildCharRef(refs, mono) {
    const adapter = currentAdapter();
    if (!adapter) return null;
    const chars = refs.filter((c) => c.images.length);
    const st = activeStyle();
    if (!chars.length && !st) return null;
    const out = { images: [], strength: 1, fidelity: 1, mono, adapter: adapter.name };
    if (chars.length > 1) {
        // 強さはキャラごとに画像の重みで渡す。Fidelity はノードに1つしかないので、いちばん低い（自由度の高い）値に合わせる
        out.separate = true;
        out.images = chars.slice(0, maxCharImages()).map((c) => ({
            data: b64Of(mainImage(c).dataUrl), mime: 'image/png', weight: c.strength, mono_black_point: c.monoBlackPoint }));
        out.fidelity = Math.min(...chars.map((c) => c.fidelity));
    } else if (chars.length) {
        const c = chars[0];
        out.images = c.images.slice(0, maxCharImages()).map((i) => ({ data: b64Of(i.dataUrl), mime: 'image/png', weight: i.weight }));
        Object.assign(out, { strength: c.strength, fidelity: c.fidelity, mono_black_point: c.monoBlackPoint });
    }
    if (st) out.style = { data: b64Of(st.dataUrl), strength: st.strength };
    return out;
}

/** 参照するキャラの外見の説明。2人以上なら（服や小物が入れ替わるのを防ぐため）設定によらず加える */
function refAppearances(refs, prefs) {
    return refs.length > 1 || prefs.useAppearance ? refs.map((c) => c.appearance.trim()).filter(Boolean) : [];
}

/** タブで選んだ、同時に参照するキャラ（主のキャラを含む。v4 でなければ主のキャラだけ） */
function tabRefChars() {
    const cur = selectedChar();
    if (!cur) return [];
    if (!cur.images.length || !currentAdapter()?.multi) return [cur];
    const ids = new Set(Array.isArray(loadPrefs().multiIds) ? loadPrefs().multiIds : []);
    return [cur, ..._chars.filter((c) => c.id !== cur.id && ids.has(c.id) && c.images.length)].slice(0, maxCharImages());
}

async function saveStyle(patch) {
    _style = { id: STYLE_ID, dataUrl: '', strength: 1, enabled: true, ...(_style || {}), ...patch };
    await dbPut('settings', _style);
    renderPanel();
}

function renderV4Rows(available, cur) {
    const infos = _caps?.adapter_info || [];
    const adapter = available ? currentAdapter() : null;
    const sel = $('moss-charref-adapter');
    sel.innerHTML = infos.filter((i) => i.usable).map((i) => `<option value="${esc(i.name)}">${esc(i.name.replace(/\.safetensors$/, ''))}</option>`).join('');
    if (adapter) sel.value = adapter.name;
    $('moss-charref-adapter-row').style.display = adapter ? '' : 'none';
    // 使えない重み（Anima 用の SnapRef v1〜v3、古いノードでの v4）の説明
    const notes = [];
    if (infos.some((i) => i.kind === 'anima')) notes.push(t('charRef.animaAdapter', infos.filter((i) => i.kind === 'anima').map((i) => i.name).join(', ')));
    if (infos.some((i) => i.kind === 'moss' && !i.usable)) notes.push(t('charRef.oldNode'));
    if (adapter && !adapter.multi) notes.push(t('charRef.v4Hint'));
    $('moss-charref-adapter-note').textContent = notes.join(' ');

    // 同時に参照するキャラ（v4）
    const showMulti = !!adapter?.multi && !!cur?.images.length;
    $('moss-charref-multi-row').style.display = showMulti ? '' : 'none';
    if (showMulti) {
        const refs = tabRefChars();
        const full = refs.length >= maxCharImages();
        const others = _chars.filter((c) => c.id !== cur.id && c.images.length);
        $('moss-charref-multi').innerHTML = others.length
            ? others.map((c) => {
                const on = refs.includes(c);
                return `<label class="comfyui-checkbox-label" style="display:inline-flex; align-items:center; gap:4px; margin-right:10px; font-size:12px; cursor:pointer;"><input type="checkbox" data-multi-id="${esc(c.id)}" ${on ? 'checked' : ''} ${!on && full ? 'disabled' : ''}><img src="${esc(mainImage(c).dataUrl)}" alt="" style="height:28px; max-width:28px; object-fit:contain; background:#fff; border-radius:2px;"> ${esc(c.name || t('charRef.unnamed'))}</label>`;
            }).join('')
            : `<span style="font-size:11px; color:var(--text-dim)">${esc(t('charRef.multiNone'))}</span>`;
        const noDesc = refs.length > 1 ? refs.filter((c) => !c.appearance.trim()).map((c) => c.name || t('charRef.unnamed')) : [];
        $('moss-charref-multi-warn').textContent = noDesc.length ? t('charRef.multiNoDesc', noDesc.join(t('charRef.nameSep'))) : '';
    }

    // 画風の参照（v4）
    $('moss-charref-style-row').style.display = adapter?.style ? '' : 'none';
    const has = !!_style?.dataUrl;
    $('moss-charref-style-on').checked = has && !!_style.enabled;
    $('moss-charref-style-on').disabled = !has;
    $('moss-charref-style-img').style.display = has ? '' : 'none';
    if (has) $('moss-charref-style-img').src = _style.dataUrl; else $('moss-charref-style-img').removeAttribute('src');
    $('moss-charref-style-clear').style.display = has ? '' : 'none';
    $('moss-charref-style-strength').value = _style?.strength ?? 1;
}

// ─── タブ側の欄 ───
function selectedChar() {
    const id = loadPrefs().selectedId;
    return _chars.find((c) => c.id === id) || null;
}

function renderPanel() {
    const sel = $('moss-charref-select');
    if (!sel) return;
    // コマ単位モードのコマ一覧（moss.js）がキャラの選択肢を作り直せるように知らせる
    document.dispatchEvent(new CustomEvent('ccc:moss-chars-changed'));
    const prefs = loadPrefs();
    const available = !!_caps?.available && !!_caps?.adapter;
    const missing = $('moss-charref-missing');
    missing.style.display = available ? 'none' : '';
    missing.textContent = !_caps ? '' : (!_caps.available ? t('charRef.missingNode') : (!_caps.adapter ? t('charRef.missingAdapter') : ''));

    sel.innerHTML = `<option value="">${esc(t('charRef.none'))}</option>` +
        _chars.map((c) => `<option value="${esc(c.id)}">${esc(c.name || t('charRef.unnamed'))}</option>`).join('');
    sel.value = _chars.some((c) => c.id === prefs.selectedId) ? prefs.selectedId : '';
    sel.disabled = !available;

    const cur = available ? selectedChar() : null;
    renderV4Rows(available, cur);
    const refs = cur ? tabRefChars() : [];
    const multi = refs.length > 1;
    const note = $('moss-charref-note');
    note.dataset.i18n = currentAdapter()?.multi ? 'charRef.noteV4' : 'charRef.note';   // 言語の切り替えでも合うようにキーごと変える
    note.textContent = t(note.dataset.i18n);
    $('moss-charref-thumbs').innerHTML = cur
        ? cur.images.map((i) => `<img src="${esc(i.dataUrl)}" title="${esc(t('charRef.role_' + i.role))}" style="height:56px; max-width:72px; object-fit:contain; background:#fff; border:1px solid #444; border-radius:3px;">`).join('')
          + (cur.images.length ? '' : `<span style="font-size:11px; color:var(--err-text)">${esc(t('charRef.noImages'))}</span>`)
        : '';
    const useApp = $('moss-charref-use-appearance');
    // 同時参照のときは説明を必ず加えるので、オンのまま固定して見せる。使えないときはチェックを外して見せる（設定は残す）
    useApp.disabled = multi || !cur || !cur.appearance.trim();
    useApp.checked = multi || (!!prefs.useAppearance && !useApp.disabled);

    // 説明だけ加えるキャラ（参照するキャラ以外で、外見の説明があるもの）
    const extraIds = new Set(Array.isArray(prefs.extraIds) ? prefs.extraIds : []);
    const others = _chars.filter((c) => c.id !== cur?.id && !refs.includes(c) && c.appearance.trim());
    $('moss-charref-extra').innerHTML = others.length
        ? others.map((c) => `<label class="comfyui-checkbox-label" style="display:inline-flex; align-items:center; gap:4px; margin-right:10px; font-size:12px; cursor:pointer;" title="${esc(c.appearance)}"><input type="checkbox" data-extra-id="${esc(c.id)}" ${extraIds.has(c.id) ? 'checked' : ''}> ${esc(c.name || t('charRef.unnamed'))}</label>`).join('')
        : `<span style="font-size:11px; color:var(--text-dim)">${esc(t('charRef.extraNone'))}</span>`;
    $('moss-charref-mono').checked = !!prefs.mono;
    const monoNote = $('moss-charref-mono-note');
    monoNote.textContent = _caps?.available && _caps.mono === 'gray' ? t('charRef.monoGrayNote') : '';
}

/**
 * 生成リクエストに足すもの。moss.js の onGenerate / generatePanels から呼ぶ。
 * opts.charId（コマ単位モードのコマごとの選択）: 省略か '' ならタブの設定（選んだキャラ＋説明だけ加えるキャラ）。
 *   'none' ならキャラの参照も説明も付けない。キャラの id ならそのキャラだけ（参照画像＋外見の説明）。
 *   画風の参照はコマの選択によらず付く。
 * 戻り値: { charRef: char_ref または null, promptAddition: 全体プロンプトに足す外見の説明, mono: 白黒で描くか,
 *          monoPrompt, monoNegative }
 */
async function getCharRefRequest(opts = {}) {
    if (!_inited) return { charRef: null, promptAddition: '', mono: false, monoPrompt: MONO_PROMPT, monoNegative: MONO_NEGATIVE };
    const prefs = loadPrefs();
    const available = !!_caps?.available && !!_caps?.adapter;
    // SnapRef が使えないときはコマごとの選択を無視し、タブの設定（説明だけ加えるキャラ）だけを使う
    const explicit = available && !!opts.charId;
    let refs = [];
    if (!explicit) refs = available ? tabRefChars() : [];
    else if (opts.charId !== 'none') refs = _chars.filter((c) => c.id === opts.charId);
    const texts = refAppearances(refs, prefs);
    if (!explicit) {
        const extraIds = new Set(Array.isArray(prefs.extraIds) ? prefs.extraIds : []);
        for (const c of _chars) {
            if (!refs.includes(c) && extraIds.has(c.id) && c.appearance.trim()) texts.push(c.appearance.trim());
        }
    }
    const mono = !!prefs.mono;
    const charRef = buildCharRef(refs, mono);
    return { charRef, promptAddition: texts.join('\n'), mono, monoPrompt: MONO_PROMPT, monoNegative: MONO_NEGATIVE };
}

// 名前の照合用（前後の空白・全角半角・大文字小文字の違いを無視する）
const nameKey = (s) => String(s || '').normalize('NFKC').trim().toLowerCase();

/**
 * Auto タブのコマ用。脚本のセリフの話者名（names）とキャラ参照の名前を照合して決める。
 * charId: '' なら自動（一致したキャラのうち、参照画像のあるキャラを参照。v4 の重みなら最大4人、PRE1 なら最初の1人）、'none' なら参照しない、
 *   キャラの id ならそのキャラを参照。参照しない一致キャラは外見の説明だけを加える。
 * 参照するキャラの外見の説明は、キャラ参照欄の「外見の説明も加える」に従う。白黒もキャラ参照欄の設定。
 * 戻り値は getCharRefRequest と同じ形に { refName, describedNames } を足したもの（画面の表示用）。
 */
function resolveAutoPanelChars(names, charId) {
    const available = !!_caps?.available && !!_caps?.adapter;
    const matched = [];
    for (const n of names || []) {
        const c = _chars.find((ch) => nameKey(ch.name) && nameKey(ch.name) === nameKey(n));
        if (c && !matched.includes(c)) matched.push(c);
    }
    let refs = [];
    if (available) {
        if (charId && charId !== 'none') refs = _chars.filter((c) => c.id === charId);
        else if (!charId) refs = matched.filter((c) => c.images.length).slice(0, currentAdapter()?.multi ? maxCharImages() : 1);
    }
    return { refs, described: matched.filter((c) => !refs.includes(c) && c.appearance.trim()) };
}

async function getCharRefRequestForAutoPanel({ names = [], charId = '', mono: wantMono = null, appearance = false } = {}) {
    const prefs = loadPrefs();
    const { refs, described } = _inited ? resolveAutoPanelChars(names, charId) : { refs: [], described: [] };
    const texts = refAppearances(refs, appearance ? { useAppearance: true } : prefs);   // appearance: 設定によらず説明も加える
    for (const c of described) texts.push(c.appearance.trim());
    const mono = wantMono ?? !!prefs.mono;   // 指定があれば、キャラ参照の設定より優先する（AIチャットの完成ページ）
    const charRef = _inited ? buildCharRef(refs, mono) : null;
    return { charRef, promptAddition: texts.join('\n'), mono, monoPrompt: MONO_PROMPT, monoNegative: MONO_NEGATIVE,
        refName: refs.map((c) => c.name || t('charRef.unnamed')).join(t('charRef.nameSep')), describedNames: described.map((c) => c.name || t('charRef.unnamed')) };
}

/** Auto タブのコマのプロパティに出す「自動で選ばれるキャラ」の表示用（同期） */
function describeAutoPanelChars(names, charId) {
    if (!_inited) return { refName: '', describedNames: [] };
    const { refs, described } = resolveAutoPanelChars(names, charId);
    return { refName: refs.map((c) => c.name || t('charRef.unnamed')).join(t('charRef.nameSep')), describedNames: described.map((c) => c.name || t('charRef.unnamed')) };
}

/** サンプルキャラ（ポチ・ミケ。名前は表示言語に合わせる）のうち、同じ名前のキャラが無いものを追加する。追加したキャラを返す */
async function addSampleChars() {
    const have = new Set(_chars.map((c) => nameKey(c.name)));
    const added = [];
    let stamp = Date.now();
    for (const s of SAMPLE_CHARS) {
        const name = t('charRef.sampleName_' + s.key);
        if (have.has(nameKey(name))) continue;
        const images = [];
        for (const role of ['face', 'body']) images.push({ role, weight: 1, dataUrl: await shrinkToDataUrl(`${SAMPLE_DIR}${s.key}_${role}.webp`) });
        const rec = await saveChar({ id: `${ID_PREFIX}${stamp++}`, name, appearance: s.appearance, images });
        _chars.push(rec);
        added.push(rec);
    }
    if (added.length) {
        _chars.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
        renderPanel();
    }
    return added;
}

/** コマ単位モードのコマごとの選択欄用。available が false なら欄を出さない */
function getCharChoices() {
    const available = _inited && !!_caps?.available && !!_caps?.adapter;
    return { available, chars: _chars.map((c) => ({ id: c.id, name: c.name || t('charRef.unnamed') })) };
}

// ─── 管理ダイアログ ───
function openManager() {
    const overlay = document.createElement('div');
    overlay.className = 'tsm-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'tsm-dialog';
    dialog.style.cssText = 'width:820px; max-width:96vw; height:auto; max-height:92vh; display:flex; flex-direction:column;';
    dialog.innerHTML = `
        <div class="tsm-header">
            <h3>${esc(t('charRef.managerTitle'))}</h3>
            <button type="button" class="tsm-close-btn" data-act="close" title="${esc(t('common.close'))}">×</button>
        </div>
        <div style="display:flex; gap:12px; padding:12px 16px; min-height:0; overflow:hidden; flex:1; font-size:13px;">
            <div style="width:200px; display:flex; flex-direction:column; gap:6px;">
                <div id="mcr-list" style="flex:1; min-height:240px; max-height:60vh; overflow:auto; border:1px solid var(--border-color); border-radius:4px;"></div>
                <div style="display:flex; gap:4px; flex-wrap:wrap;">
                    <button type="button" class="btn small" data-act="add">${esc(t('charRef.add'))}</button>
                    <button type="button" class="btn small secondary" data-act="dup">${esc(t('charRef.duplicate'))}</button>
                    <button type="button" class="btn small secondary" data-act="del">${esc(t('charRef.delete'))}</button>
                    <button type="button" class="btn small secondary" data-act="samples" title="${esc(t('charRef.samplesTitle'))}">${esc(t('charRef.samples'))}</button>
                </div>
            </div>
            <div id="mcr-edit" style="flex:1; min-width:0; overflow:auto; max-height:70vh; display:flex; flex-direction:column; gap:8px;"></div>
        </div>
        <div class="tsm-footer" style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:10px 16px; border-top:1px solid var(--border-color);">
            <span id="mcr-status" style="font-size:12px; color:#aaa;"></span>
            <button type="button" class="btn small secondary" data-act="close">${esc(t('common.close'))}</button>
        </div>`;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    const $q = (sel) => dialog.querySelector(sel);
    const setStatus = (s, color) => { const el = $q('#mcr-status'); el.textContent = s || ''; el.style.color = color || '#aaa'; };

    let editId = loadPrefs().selectedId && _chars.some((c) => c.id === loadPrefs().selectedId) ? loadPrefs().selectedId : (_chars[0]?.id || null);
    let saveTimer = null;
    const monoPreviews = new Map();   // 画像の添字 → 変換結果の data URL（表示中のキャラだけ）

    const current = () => _chars.find((c) => c.id === editId) || null;

    const persist = async (c) => {
        const rec = await saveChar(c);
        const k = _chars.findIndex((x) => x.id === rec.id);
        if (k >= 0) _chars[k] = rec; else _chars.push(rec);
        setStatus(t('charRef.saved'));
        renderPanel();
        return rec;
    };
    const scheduleSave = (c) => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { persist(c).then(renderList); }, 400); };

    function renderList() {
        $q('#mcr-list').innerHTML = _chars.length
            ? _chars.map((c) => `<div data-id="${esc(c.id)}" style="padding:6px 8px; cursor:pointer; display:flex; align-items:center; gap:6px; ${c.id === editId ? 'background:var(--accent-color, #3a5a8a);' : ''}">
                ${c.images[0] ? `<img src="${esc(c.images[0].dataUrl)}" style="width:28px; height:28px; object-fit:cover; background:#fff; border-radius:3px;">` : '<span style="width:28px"></span>'}
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(c.name || t('charRef.unnamed'))}</span></div>`).join('')
            : `<div style="padding:8px; font-size:12px; color:var(--text-dim);">${esc(t('charRef.listEmpty'))}</div>`;
    }

    function renderEdit() {
        const c = current();
        const box = $q('#mcr-edit');
        if (!c) { box.innerHTML = `<div style="color:var(--text-dim); font-size:12px;">${esc(t('charRef.selectOrAdd'))}</div>`; return; }
        const slots = c.images.map((im, k) => `
            <div style="display:flex; flex-direction:column; gap:4px; width:150px; border:1px solid var(--border-color); border-radius:4px; padding:6px;">
                <div style="display:flex; gap:4px; height:110px;">
                    <img src="${esc(im.dataUrl)}" style="flex:1; min-width:0; object-fit:contain; background:#fff; border-radius:3px;">
                    ${monoPreviews.get(k) ? `<img src="${esc(monoPreviews.get(k))}" title="${esc(t('charRef.monoPreview'))}" style="flex:1; min-width:0; object-fit:contain; background:#fff; border-radius:3px;">` : ''}
                </div>
                <select data-role="${k}" class="comfyui-select" style="width:100%">${ROLES.map((r) => `<option value="${r}" ${im.role === r ? 'selected' : ''}>${esc(t('charRef.role_' + r))}</option>`).join('')}</select>
                <label style="font-size:11px; display:flex; align-items:center; gap:4px;">${esc(t('charRef.weight'))}
                    <input type="number" data-weight="${k}" value="${im.weight}" min="0" max="2" step="0.05" class="comfyui-input" style="width:60px"></label>
                <button type="button" class="btn small secondary" data-remove="${k}">${esc(t('charRef.removeImage'))}</button>
            </div>`).join('');
        box.innerHTML = `
            <label>${esc(t('charRef.name'))}<br><input type="text" id="mcr-name" class="comfyui-input" style="width:100%; box-sizing:border-box;" maxlength="100" value="${esc(c.name)}"></label>
            <label>${esc(t('charRef.appearance'))}<br>
                <textarea id="mcr-appearance" rows="3" class="comfyui-textarea" style="width:100%; box-sizing:border-box; background:var(--field-bg); color:var(--field-text);" maxlength="2000" placeholder="${esc(t('charRef.appearancePlaceholder'))}">${esc(c.appearance)}</textarea></label>
            <div style="font-size:11px; color:var(--text-dim);">${esc(t('charRef.appearanceNote'))}</div>
            <div>${esc(t('charRef.images', c.images.length, MAX_IMAGES))}</div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">${slots}</div>
            <div id="mcr-drop" style="border:2px dashed var(--border-color); border-radius:6px; padding:10px; text-align:center; font-size:12px; color:#aaa; ${c.images.length >= MAX_IMAGES ? 'display:none;' : ''}">
                ${esc(t('charRef.dropHint'))}
                <div style="margin-top:6px;"><button type="button" class="btn small" data-act="pick">${esc(t('charRef.pickFile'))}</button>
                <input type="file" id="mcr-file" accept="image/*" multiple style="display:none"></div>
            </div>
            <div style="font-size:11px; color:var(--text-dim);">${esc(t('charRef.imagesNote'))}</div>
            <div style="display:flex; gap:12px; flex-wrap:wrap; align-items:center;">
                <label title="${esc(t('charRef.strengthHint'))}">${esc(t('charRef.strength'))} <input type="number" id="mcr-strength" value="${c.strength}" min="0" max="2" step="0.05" class="comfyui-input" style="width:64px"></label>
                <label title="${esc(t('charRef.fidelityHint'))}">Fidelity <input type="number" id="mcr-fidelity" value="${c.fidelity}" min="0" max="1" step="0.05" class="comfyui-input" style="width:64px"></label>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; border-top:1px solid var(--border-color); padding-top:8px;">
                <label title="${esc(t('charRef.blackPointHint'))}">${esc(t('charRef.blackPoint'))} <input type="number" id="mcr-bp" value="${c.monoBlackPoint}" min="0" max="0.7" step="0.01" class="comfyui-input" style="width:64px"></label>
                <button type="button" class="btn small secondary" data-act="mono" ${c.images.length ? '' : 'disabled'}>${esc(t('charRef.monoPreviewBtn'))}</button>
                <span style="font-size:11px; color:var(--text-dim);">${esc(t('charRef.blackPointNote'))}</span>
            </div>`;
    }

    async function addImages(sources) {
        const c = current();
        if (!c) return;
        for (const src of sources) {
            if (c.images.length >= MAX_IMAGES) { setStatus(t('charRef.maxImages', MAX_IMAGES), 'var(--err-text)'); break; }
            try {
                const dataUrl = await shrinkToDataUrl(src);
                const role = c.images.length === 0 ? 'face' : (c.images.length === 1 ? 'body' : 'other');
                c.images.push({ role, dataUrl, weight: 1 });
            } catch (e) {
                setStatus(e.message || String(e), 'var(--err-text)');
            }
        }
        monoPreviews.clear();
        await persist(c);
        renderList(); renderEdit();
    }

    async function filesToSources(files) {
        const out = [];
        for (const f of files) if (f && /^image\//.test(f.type)) out.push(await fileToDataUrl(f));
        return out;
    }

    async function runMonoPreview() {
        const c = current();
        if (!c?.images.length) return;
        setStatus(t('charRef.monoRunning'));
        try {
            for (let k = 0; k < c.images.length; k++) {
                const r = await fetch('/api/ccc/moss/char-ref/mono-preview', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ image: b64Of(c.images[k].dataUrl), black_point: c.monoBlackPoint }),
                });
                const d = await r.json().catch(() => ({}));
                if (!r.ok || d.status !== 'ok') throw new Error(d.message || `HTTP ${r.status}`);
                monoPreviews.set(k, `data:image/png;base64,${d.image}`);
                if (k === c.images.length - 1) setStatus(d.method === 'gray' ? t('charRef.monoDoneGray') : t('charRef.monoDone'));
            }
        } catch (e) {
            setStatus(t('charRef.monoFailed', e.message || String(e)), 'var(--err-text)');
        }
        renderEdit();
    }

    const close = () => { clearTimeout(saveTimer); const c = current(); if (c && saveTimer) persist(c); overlay.remove(); document.removeEventListener('paste', onPaste); };
    async function onPaste(e) {
        const files = [...(e.clipboardData?.files || [])];
        if (!files.length || !current()) return;
        e.preventDefault();
        await addImages(await filesToSources(files));
    }
    document.addEventListener('paste', onPaste);

    dialog.addEventListener('click', async (e) => {
        const el = e.target.closest('[data-act],[data-id],[data-remove]');
        if (!el) return;
        const c = current();
        if (el.dataset.id) { editId = el.dataset.id; monoPreviews.clear(); renderList(); renderEdit(); return; }
        if (el.dataset.remove !== undefined && c) {
            c.images.splice(Number(el.dataset.remove), 1);
            monoPreviews.clear();
            await persist(c); renderList(); renderEdit(); return;
        }
        switch (el.dataset.act) {
            case 'close': close(); break;
            case 'add': {
                const rec = await persist({ id: `${ID_PREFIX}${Date.now()}`, name: t('charRef.newName', _chars.length + 1), appearance: '', images: [] });
                editId = rec.id; monoPreviews.clear(); renderList(); renderEdit();
                $q('#mcr-name')?.select();
                break;
            }
            case 'dup': {
                if (!c) break;
                const rec = await persist({ ...c, id: `${ID_PREFIX}${Date.now()}`, name: t('charRef.copyName', c.name), images: c.images.map((i) => ({ ...i })) });
                editId = rec.id; monoPreviews.clear(); renderList(); renderEdit();
                break;
            }
            case 'del': {
                if (!c || !confirm(t('charRef.confirmDelete', c.name || t('charRef.unnamed')))) break;
                await dbDelete('settings', c.id);
                _chars = _chars.filter((x) => x.id !== c.id);
                editId = _chars[0]?.id || null;
                monoPreviews.clear(); renderList(); renderEdit(); renderPanel();
                break;
            }
            case 'samples': {
                el.disabled = true;
                try {
                    const added = await addSampleChars();
                    if (added.length) { editId = added[0].id; monoPreviews.clear(); renderList(); renderEdit(); }
                    setStatus(added.length ? t('charRef.samplesAdded', added.map((c) => c.name).join(t('charRef.nameSep'))) : t('charRef.samplesExist'));
                } catch (err) {
                    setStatus(t('charRef.samplesFailed', err.message || String(err)), 'var(--err-text)');
                } finally { el.disabled = false; }
                break;
            }
            case 'pick': $q('#mcr-file')?.click(); break;
            case 'mono': runMonoPreview(); break;
        }
    });
    dialog.addEventListener('change', async (e) => {
        const c = current();
        if (!c) return;
        const el = e.target;
        if (el.id === 'mcr-file') { await addImages(await filesToSources([...el.files])); return; }
        if (el.dataset.role !== undefined) c.images[Number(el.dataset.role)].role = el.value;
        else if (el.dataset.weight !== undefined) c.images[Number(el.dataset.weight)].weight = clamp(el.value, 0, 2, 1);
        else if (el.id === 'mcr-strength') c.strength = clamp(el.value, 0, 2, 1);
        else if (el.id === 'mcr-fidelity') c.fidelity = clamp(el.value, 0, 1, 1);
        else if (el.id === 'mcr-bp') { c.monoBlackPoint = clamp(el.value, 0, 0.7, 0.2); monoPreviews.clear(); }
        else return;
        scheduleSave(c);
    });
    dialog.addEventListener('input', (e) => {
        const c = current();
        if (!c) return;
        if (e.target.id === 'mcr-name') c.name = e.target.value;
        else if (e.target.id === 'mcr-appearance') c.appearance = e.target.value;
        else return;
        scheduleSave(c);
    });
    dialog.addEventListener('dragover', (e) => { if (e.target.closest('#mcr-drop')) e.preventDefault(); });
    dialog.addEventListener('drop', async (e) => {
        if (!e.target.closest('#mcr-drop')) return;
        e.preventDefault();
        await addImages(await filesToSources([...(e.dataTransfer?.files || [])]));
    });
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

    renderList();
    renderEdit();
}

// ─── 初期化 ───
async function initMossCharRef() {
    const details = $('moss-charref-details');
    if (!details || _inited) return;
    _inited = true;
    const prefs = loadPrefs();
    if (prefs.open) details.open = true;
    details.addEventListener('toggle', () => savePrefs({ open: details.open }));
    $('moss-charref-select').addEventListener('change', (e) => { savePrefs({ selectedId: e.target.value || null }); renderPanel(); });
    $('moss-charref-use-appearance').addEventListener('change', (e) => savePrefs({ useAppearance: e.target.checked }));
    $('moss-charref-mono').addEventListener('change', (e) => savePrefs({ mono: e.target.checked }));
    $('moss-charref-extra').addEventListener('change', (e) => {
        const id = e.target.dataset?.extraId;
        if (!id) return;
        const set = new Set(Array.isArray(loadPrefs().extraIds) ? loadPrefs().extraIds : []);
        if (e.target.checked) set.add(id); else set.delete(id);
        savePrefs({ extraIds: [...set] });
    });
    $('moss-charref-adapter').addEventListener('change', (e) => { savePrefs({ adapter: e.target.value }); renderPanel(); });
    $('moss-charref-multi').addEventListener('change', (e) => {
        const id = e.target.dataset?.multiId;
        if (!id) return;
        const set = new Set(Array.isArray(loadPrefs().multiIds) ? loadPrefs().multiIds : []);
        if (e.target.checked) set.add(id); else set.delete(id);
        savePrefs({ multiIds: [...set] });
        renderPanel();
    });
    const styleErr = (err) => { $('moss-charref-adapter-note').textContent = err?.message || String(err); };
    const setStyleFile = async (file) => {
        if (!file || !/^image\//.test(file.type)) return;
        try { await saveStyle({ dataUrl: await shrinkToDataUrl(await fileToDataUrl(file)), enabled: true }); } catch (err) { styleErr(err); }
    };
    $('moss-charref-style-on').addEventListener('change', (e) => { saveStyle({ enabled: e.target.checked }).catch(styleErr); });
    $('moss-charref-style-strength').addEventListener('change', (e) => {
        const strength = clamp(e.target.value, 0, 2, 1);
        if (_style) saveStyle({ strength }).catch(styleErr); else e.target.value = strength;
    });
    $('moss-charref-style-pick').addEventListener('click', () => $('moss-charref-style-file').click());
    $('moss-charref-style-file').addEventListener('change', async (e) => { const file = e.target.files[0]; await setStyleFile(file); e.target.value = ''; });
    $('moss-charref-style-clear').addEventListener('click', async () => { await dbDelete('settings', STYLE_ID); _style = null; renderPanel(); });
    $('moss-charref-style-row').addEventListener('dragover', (e) => e.preventDefault());
    $('moss-charref-style-row').addEventListener('drop', (e) => { e.preventDefault(); setStyleFile(e.dataTransfer?.files?.[0]); });
    $('moss-charref-manage-btn').addEventListener('click', openManager);
    $('moss-charref-refresh-btn').addEventListener('click', async () => { await fetchCaps(); await reloadChars(); });
    await fetchCaps();
    await reloadChars();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { initMossCharRef(); });
else initMossCharRef();

export { toMonoDescription, getCharRefRequest, getCharChoices, getCharRefRequestForAutoPanel, describeAutoPanelChars, initMossCharRef };
