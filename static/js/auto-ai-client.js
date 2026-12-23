// ============================================================
// Autoタブ用 LLMクライアント（DOM非依存）
//
// ComfyUI-Workflow-Studio の static/js/ai-tab.js / util.js（AI TOOLタブ）から、必要部分を
// 2026-09-21 時点で移植したもの。CC単体で動かすため（WFS未導入でも動く）、WFS側とは実装が二重になる。
// WFS側の仕様変更を取り込みたいときは、上記2ファイルの callLLM/callChat/fetchModels/
// unloadAiModel/_applyGenOptions/stripThinkingTags を見比べて同期すること。
//
// バックエンド:
//   ローカル … Ollama / LM Studio / Lemonade / Unsloth（Unslothはキーを持つサーバー経由）
//   Gemini   … NanobananaタブのAPIキー（NANOBANANA_API_KEY）をサーバー側で使うテキスト生成
// 翻訳・VLM（画像入力）用の関数は移植していない（導入時に追加する）。
// ============================================================

import { resolveBackendError, t } from './i18n.js';

export const LOCAL_BACKENDS = ['ollama', 'lmstudio', 'lemonade', 'unsloth'];

const BACKEND_DEFAULT_PORTS = {
    ollama: 11434,
    lmstudio: 1234,
    lemonade: 13305,
    unsloth: 8888,
};

// ブラウザは、ページのホスト名（127.0.0.1 と localhost）と接続先のホスト名が異なると、
// ローカルLLMへのfetchをブロックすることがある（CORSヘッダーが正しくても "Failed to fetch" になる）。
// そのため既定の接続先は、ページを開いているホスト名に合わせる。
export function getPageLoopbackHost() {
    const h = globalThis.location?.hostname;
    return h === '127.0.0.1' || h === 'localhost' ? h : 'localhost';
}

export function getBackendDefaultUrl(backend) {
    return `http://${getPageLoopbackHost()}:${BACKEND_DEFAULT_PORTS[backend] || BACKEND_DEFAULT_PORTS.ollama}`;
}

// 接続先がループバックで、ページのホスト名と異なる場合、ホスト名を合わせたURLを返す。該当しなければ ''。
export function suggestHostMatchedUrl(url) {
    try {
        const u = new URL(url);
        const pageHost = getPageLoopbackHost();
        const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
        if (!loopback || u.hostname === pageHost || globalThis.location?.hostname !== pageHost) return '';
        u.hostname = pageHost;
        return u.origin;
    } catch {
        return '';
    }
}

// ============================================
// 設定の保存（CC側localStorage。WFSの wfm_ai_settings とは共有しない）
// ============================================

const SETTINGS_KEY = 'ccc_auto_ai_settings';

export const DEFAULT_AI_SETTINGS = Object.freeze({
    engine: 'local',        // 'local' | 'gemini'
    backend: 'ollama',      // LOCAL_BACKENDS のいずれか
    backendUrl: '',         // 空ならバックエンド既定URL
    model: '',
    thinkingMode: false,
    maxTokens: 0,           // 0=バックエンド任せ
    releaseLlm: true,       // AIチャットの画像生成（ローカル・MOSS）の前にLLMをVRAMから外す
    geminiModel: '',
    geminiThinkingLevel: '',   // Gemini 4 の思考レベル（''=モデル既定。geminiThinkingLevels を参照）
    // 画像生成（Chatの画像生成ボタン）。エンジンの選択はChat側、各エンジンの設定は設定タブ
    imageEngine: 'local',            // 'local'（Workflow Studio経由）| 'gemini'（Nanobanana）| 'moss'（MOSS-Image）
    imgLocalWfEnabled: false,        // 専用ワークフローを使う
    imgLocalWfFile: '',
    imgLocalWidth: 1024,
    imgLocalHeight: 1024,
    imgLocalNegative: '',
    imgGeminiModel: 'gemini-3.1-flash-image',
    imgGeminiResolution: '1024x1024',
    imgGeminiImageSize: '',
    imgMossWidth: 1024,              // MOSS-Image のサイズ（モデル等は MOSS-Image タブの設定を使う）
    imgMossHeight: 1024,
    // フキダシ・意思決定モデル（接続先・モデル・しきい値はWorkflow Studioの設定を共有、decision-client.js）
    balloonAutoFit: true,            // フキダシと文字の大きさをセリフの量に合わせる（OFF=従来の均等配置）
    decisionBubbleType: false,       // セリフからフキダシの形を推定する
    decisionImportance: false,       // コマの重要度を推定する（オートレイアウトのコマの大きさに反映）
});

export function loadAiSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_KEY);
        return { ...DEFAULT_AI_SETTINGS, ...(raw ? JSON.parse(raw) : {}) };
    } catch {
        return { ...DEFAULT_AI_SETTINGS };
    }
}

export function saveAiSettings(patch) {
    const data = { ...loadAiSettings(), ...patch };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(data)); } catch { /* 保存できなくても動作は継続 */ }
    return data;
}

// ============================================
// 共通ヘルパー
// ============================================

export function isValidBackendUrl(url) {
    try {
        const u = new URL(url);
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
        return false;
    }
}

// Ollamaは `think`(bool) と `options.num_predict` で制御できるが、LM Studio/Lemonade/Unslothは
// OpenAI互換APIのため max_tokens のみ標準対応。thinking mode切替に対応しないバックエンド/モデル向けに、
// 出力からの <think> タグ除去（stripThinkingTags）でも担保する。
function applyGenOptions(body, backend, settings) {
    const maxTokens = parseInt(settings?.maxTokens, 10);
    // 使う側（AIチャットのスキル）が渡したときだけ付ける。無ければモデルの既定
    const temperature = typeof settings?.temperature === 'number' ? settings.temperature : null;
    if (temperature != null && backend !== 'ollama') body.temperature = temperature;
    if (backend === 'ollama') {
        body.think = !!settings?.thinkingMode;
        if (temperature != null) body.options = { ...(body.options || {}), temperature };
        if (maxTokens > 0) body.options = { ...(body.options || {}), num_predict: maxTokens };
        // 構造化出力（JSONスキーマ）とコンテキスト長は、使う側が settings で渡したときだけ付ける（MOSSのAIレイアウト作成）
        if (settings?.format) body.format = settings.format;
        if (settings?.numCtx > 0) body.options = { ...(body.options || {}), num_ctx: settings.numCtx };
    } else if (maxTokens > 0) {
        body.max_tokens = maxTokens;
    }
    return body;
}

export function stripThinkingTags(text) {
    return (text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
        .trim();
}

function finishText(text, settings) {
    return settings?.thinkingMode ? text : stripThinkingTags(text);
}

// エラー応答の本文から理由を取り出す。Ollama は {error:'...'}、OpenAI互換は {error:{message:'...'}}。JSON以外（HTML等）は出さない
function errorReason(text) {
    try {
        const data = JSON.parse(text);
        const reason = data?.error?.message || data?.error || data?.message;
        return typeof reason === 'string' ? reason.slice(0, 300) : '';
    } catch {
        return '';
    }
}

async function httpJson(url, init) {
    const res = await fetch(url, init);
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        const reason = errorReason(text);
        const err = new Error(`HTTP ${res.status}${reason ? `: ${reason}` : ''}`);
        err.detail = text.slice(0, 500);   // 例: Ollama の "... does not support tools"
        throw err;
    }
    return res.json();
}

function postJson(url, body, signal) {
    return httpJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
    });
}

// Unslothの推論内容は content とは別の reasoning_content に返る。既存の thinking mode の
// 表示/除去ロジック（applyGenOptions / stripThinkingTags）を共通に使うため <think> ブロックへ戻す。
function unslothContent(message) {
    const reasoning = message?.reasoning_content;
    const content = message?.content || '';
    return reasoning ? `<think>${reasoning}</think>${content}` : content;
}

// Unslothはローカルでも常にAPIキーが必要なため、サーバー(/api/ccc/auto/unsloth-proxy)が
// キー(.envのUNSLOTH_API_KEY)を付けて中継する
async function unslothProxy(baseUrl, path, method, payload, signal) {
    const res = await fetch('/api/ccc/auto/unsloth-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl, path, method, payload }),
        signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    return data;
}

// ============================================
// ローカルLLM
// ============================================

export async function fetchModels(url, backend) {
    if (backend === 'ollama') {
        const data = await httpJson(`${url}/api/tags`);
        return (data.models || []).map((m) => m.name);
    }
    if (backend === 'unsloth') {
        const data = await unslothProxy(url, '/v1/models', 'GET');
        return (data.data || []).map((m) => m.id);
    }
    // LM Studio / Lemonade（OpenAI互換）
    const data = await httpJson(`${url}/v1/models`);
    return (data.data || []).map((m) => m.id);
}

export async function testConnection(url, backend) {
    const models = await fetchModels(url, backend);
    return models.length;
}

// モデルをVRAM/メモリからアンロードする。公式APIが無い場合(Unsloth)は "UNSUPPORTED" を投げる。
export async function unloadModel(url, backend, model) {
    if (!model) throw new Error('No model selected');
    if (backend === 'ollama') {
        // keep_alive:0 + 空プロンプトが公式に文書化されたアンロード方法（専用エンドポイントは無い）
        await postJson(`${url}/api/generate`, { model, prompt: '', keep_alive: 0 });
    } else if (backend === 'lmstudio') {
        await postJson(`${url}/api/v1/models/unload`, { instance_id: model });
    } else if (backend === 'lemonade') {
        await postJson(`${url}/api/v1/unload`, { model_name: model });
    } else {
        throw new Error('UNSUPPORTED');
    }
}

// 画像つきの発言（images: data URL の配列）を、バックエンドの形式に直す
function withImages(messages, backend) {
    return messages.map(({ images, ...m }) => {
        if (!images?.length) return m;
        if (backend === 'ollama') return { ...m, images: images.map((u) => u.slice(u.indexOf(',') + 1)) };
        return { ...m, content: [{ type: 'text', text: m.content }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] };
    });
}

// 今のモデルが画像を読めるか。true / false / null（調べられない。LM Studio など）
const visionCache = new Map();
export async function supportsVision(settings) {
    if (settings.engine === 'gemini') return true;
    if (settings.backend !== 'ollama') return null;
    const url = (settings.backendUrl || getBackendDefaultUrl(settings.backend)).replace(/\/+$/, '');
    const key = `${url} ${settings.model}`;
    if (!visionCache.has(key)) {
        try {
            const { capabilities } = await postJson(`${url}/api/show`, { model: settings.model }, AbortSignal.timeout(5000));
            if (!Array.isArray(capabilities)) return null;   // 古い Ollama
            visionCache.set(key, capabilities.includes('vision'));
        } catch {
            return null;
        }
    }
    return visionCache.get(key);
}

// Ollama は思考に対応しないモデルへ think:true を送ると 400 を返す。そのときは思考なしで送り直し、
// 次からは最初から思考なしで送る（再読み込みまで覚えておく）
const noThinkingModels = new Set();
async function ollamaChat(url, body, signal) {
    const key = `${url} ${body.model}`;
    if (body.think && noThinkingModels.has(key)) body.think = false;
    try {
        return await postJson(`${url}/api/chat`, body, signal);
    } catch (e) {
        if (!body.think || !/does not support thinking/i.test(e?.detail || '')) throw e;
        noThinkingModels.add(key);
        return postJson(`${url}/api/chat`, { ...body, think: false }, signal);
    }
}

// messages: [{role:'system'|'user'|'assistant', content, images?}]
// 戻り値: { content, toolCalls }（toolCalls は tools を渡したときのみ入り得る）
export async function callChat(url, backend, model, messages, tools, settings = {}, signal = undefined) {
    const body = applyGenOptions({ model, messages: withImages(messages, backend), stream: false }, backend, settings);
    if (backend === 'ollama') {
        if (tools) body.tools = tools;
        const message = (await ollamaChat(url, body, signal)).message || {};
        return { content: finishText(message.content || '', settings), toolCalls: message.tool_calls || null };
    }
    if (tools) { body.tools = tools; body.tool_choice = 'auto'; }
    if (backend === 'unsloth') {
        const data = await unslothProxy(url, '/v1/chat/completions', 'POST', body, signal);
        const message = data.choices?.[0]?.message || {};
        return { content: finishText(unslothContent(message), settings), toolCalls: message.tool_calls || null };
    }
    const data = await postJson(`${url}/v1/chat/completions`, body, signal);
    const message = data.choices?.[0]?.message || {};
    return { content: finishText(message.content || '', settings), toolCalls: message.tool_calls || null };
}

// 単発プロンプト
export async function callLLM(url, backend, model, prompt, settings = {}) {
    const { content } = await callChat(url, backend, model, [{ role: 'user', content: prompt }], undefined, settings);
    return content;
}

// ============================================
// Gemini（サーバー経由。キーはブラウザに出さない）
// ============================================

async function geminiRequest(url, init) {
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status === 'error') {
        throw new Error(resolveBackendError(data.error_code, data.error_params) || data.message || data.detail || `HTTP ${res.status}`);
    }
    return data;
}

// APIキーの設定有無。戻り値: { hasKey, masked }
export async function getGeminiKeyStatus() {
    try {
        const data = await (await fetch('/api/ccc/nanobanana/key')).json();
        return { hasKey: data.status === 'ok', masked: data.masked || '' };
    } catch {
        return { hasKey: false, masked: '' };
    }
}

// テキスト生成に使えるGeminiモデル名の一覧（画像・音声・埋め込み系は除外）
export async function fetchGeminiTextModels() {
    const data = await geminiRequest('/api/ccc/nanobanana/models');
    return (data.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name) => /^gemini-/.test(name) && !/image|imagen|tts|audio|live|embedding|robotics|computer-use|aqa/i.test(name));
}

// Gemini 4 の思考レベルの選択肢（Gemini 4 以外は [] ＝選べない）。XHIGH は Hydrogen / Neon だけ。
// 既定（''）は Hydrogen / Neon が HIGH、Carbon / Argon が MEDIUM（Google のドキュメントより）
export function geminiThinkingLevels(model) {
    const m = String(model || '');
    if (!m.startsWith('gemini-4')) return [];
    return /hydrogen|neon/.test(m) ? ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'] : ['LOW', 'MEDIUM', 'HIGH'];
}

// 思考レベルのセレクト用の選択肢 [{ value, label }]（先頭は「モデル既定」）。Gemini 4 以外は []
export function geminiThinkingOptions(model) {
    const levels = geminiThinkingLevels(model);
    if (!levels.length) return [];
    const def = /hydrogen|neon/.test(model) ? 'HIGH' : 'MEDIUM';
    return [{ value: '', label: t('aiThink.default', def) }, ...levels.map((v) => ({ value: v, label: t(`aiThink.${v}`) }))];
}

// 戻り値: 文字列。tools を渡したときは { content, toolCalls, geminiParts }（geminiParts はツールの結果と一緒に送り返す）
export async function geminiChat(model, messages, opts = {}) {
    const data = await geminiRequest('/api/ccc/auto/gemini-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            messages,
            json: !!opts.json,
            temperature: opts.temperature,
            max_tokens: opts.maxTokens,
            thinking_level: opts.thinkingLevel || '',
            tools: opts.tools,
            tool_choice: opts.toolChoice,
        }),
        signal: opts.signal,
    });
    if (!opts.tools) return data.text || '';
    return { content: data.text || '', toolCalls: data.tool_calls?.length ? data.tool_calls : null, geminiParts: data.parts };
}

// ============================================
// 統合入口（設定に従ってローカル/Geminiへ振り分ける）
// ============================================

// 設定の妥当性を確認し、問題があれば理由（言語キー用のコード）を返す。OKなら null。
export function validateAiSettings(settings) {
    if (settings.engine === 'gemini') {
        return settings.geminiModel ? null : 'noGeminiModel';
    }
    const url = settings.backendUrl || getBackendDefaultUrl(settings.backend);
    if (!isValidBackendUrl(url)) return 'invalidUrl';
    if (!settings.model) return 'noModel';
    return null;
}

// messages: [{role, content}]。opts: { json?: boolean, tools?: array, toolChoice?: 'none'（Gemini用）, signal?: AbortSignal }
// 戻り値: { content, toolCalls }
export async function aiChat(settings, messages, opts = {}) {
    if (settings.engine === 'gemini') {
        const geminiOpts = { json: opts.json, thinkingLevel: settings.geminiThinkingLevel, temperature: settings.temperature, signal: opts.signal };
        if (opts.tools) return geminiChat(settings.geminiModel, messages, { ...geminiOpts, tools: opts.tools, toolChoice: opts.toolChoice });
        const content = await geminiChat(settings.geminiModel, messages, geminiOpts);
        return { content, toolCalls: null };
    }
    const url = (settings.backendUrl || getBackendDefaultUrl(settings.backend)).replace(/\/+$/, '');
    return callChat(url, settings.backend, settings.model, messages, opts.tools, settings, opts.signal);
}
