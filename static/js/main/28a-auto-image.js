// ============================================================
// main.js 分割ファイル (追加): Autoタブの画像生成（28-auto-tab.js から利用）
// type="module" として読み込まれる。
// 主なトップレベル定義: generateAutoImage, listWorkflowFilenames
//
// 生成エンジンは3つ（Chatの画像生成でラジオボタン選択、各設定は設定タブの「画像生成」欄）:
//   local  … Workflow Studio経由（既存の requestPanelImageFromWorkflowStudio。専用ワークフロー指定に対応）
//   gemini … Nanobanana（既存の requestNanobananaGenerate。APIキーはNanobananaタブと共通）
//   moss   … MOSS-Image（/api/ccc/moss/generate。モデル等は MOSS-Image タブの設定、サイズだけ設定タブ。
//            キャラ参照（SnapRef Moss）はコマのセリフの話者名とキャラ参照の名前を照合して使う、moss-char-ref.js）
// 生成した画像はどちらも ComfyUI の output/cc_auto/ に保存する（/api/ccc/save-auto-image）。
// ============================================================

import { t } from '../i18n.js';
import { requestPanelImageFromWorkflowStudio } from './14-integrations.js';
import { requestNanobananaGenerate } from '../nanobanana.js';
import { autoTranslateTexts } from '../prompt-translate.js';
import { getMossParams } from '../moss.js';
import { getCharRefRequest, getCharRefRequestForAutoPanel, toMonoDescription } from '../moss-char-ref.js';
import { prepareVramForGeneration } from '../vram-prepare.js';
import { fitSizeToAspect, pickNanobananaResolution } from '../auto-comic-core.js';

// WFS経由の生成結果は発行元ページ限りのblob URLで返ることがあるため、保存前にdata URLへ変換する
async function urlToDataUrl(url) {
    if (url.startsWith('data:')) return url;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

// Gemini APIの返す画像は素のbase64のことがあり、PNGとは限らない。マジックバイトで形式を判定する。
function normalizeImage(raw) {
    if (raw.startsWith('data:')) return raw;
    let mime = 'image/png';
    if (raw.startsWith('/9j/')) mime = 'image/jpeg';
    else if (raw.startsWith('UklGR')) mime = 'image/webp';
    else if (raw.startsWith('R0lGOD')) mime = 'image/gif';
    return `data:${mime};base64,${raw}`;
}

function extensionOf(dataUrl) {
    const m = dataUrl.match(/^data:image\/(\w+)/);
    if (!m) return 'png';
    return m[1] === 'jpeg' ? 'jpg' : m[1];
}

async function saveToCcAuto(dataUrl, engine) {
    const filename = `auto_${engine}_${Date.now()}.${extensionOf(dataUrl)}`;
    const res = await fetch('/api/ccc/save-auto-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl, filename }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status !== 'ok') throw new Error(data.message || `HTTP ${res.status}`);
    return { url: data.url, filename: data.filename || filename };
}

// Workflow Studioの保存済みワークフロー名一覧（WFS未導入・未接続なら空配列）
export async function listWorkflowFilenames() {
    try {
        const res = await fetch('/api/wfm/workflows');
        if (!res.ok) return [];
        const list = await res.json();
        return (list || []).map((w) => w.filename).filter((name) => name && !name.startsWith('.'));   // .index.json 等の内部ファイルは除く
    } catch {
        return [];
    }
}

async function generateLocal(settings, prompt, aspect) {
    let width = Math.max(64, parseInt(settings.imgLocalWidth, 10) || 1024);
    let height = Math.max(64, parseInt(settings.imgLocalHeight, 10) || 1024);
    if (aspect) ({ width, height } = fitSizeToAspect(width, height, aspect, 64));
    const wf = { enabled: !!settings.imgLocalWfEnabled && !!settings.imgLocalWfFile, file: settings.imgLocalWfFile || '' };
    // 設定タブ「プロンプト翻訳」で自動翻訳がオンなら、送る文だけ英語に訳す（Gemini は日本語のまま理解するので訳さない）
    const [promptEn, negativeEn] = await autoTranslateTexts([prompt, settings.imgLocalNegative || '']);
    const result = await requestPanelImageFromWorkflowStudio(promptEn, width, height, negativeEn, wf);
    if (!result?.ok || !result.url) throw new Error(result?.message || t('auto.errImageGenFailed'));
    return urlToDataUrl(result.url);
}

// Gemini 用の「絵だけ」の指示。指示文を理解するモデルなので、描かないものを具体的に書く
// （付けないと、「manga style」のコマに英語のセリフ・擬音・ページの枠と余白を描き足した）
const PANEL_ARTWORK_GEMINI = 'Draw only the artwork of one comic panel. The picture fills the whole image to the edges, without a panel frame or page margin. '
    + 'Speech balloons, captions and sound effects are added later, so draw none of them and no other lettering over the picture.\nScene: ';

async function generateGemini(settings, prompt, panel, aspect) {
    let [width, height] = String(settings.imgGeminiResolution || '1024x1024').split('x').map(Number);
    if (aspect) ({ width, height } = pickNanobananaResolution(aspect));
    const payload = {
        model: settings.imgGeminiModel,
        prompt: (panel ? PANEL_ARTWORK_GEMINI : '') + prompt,
        width: width || 1024,
        height: height || 1024,
        num_images: 1,
    };
    if (settings.imgGeminiImageSize) payload.image_size = settings.imgGeminiImageSize;
    const images = await requestNanobananaGenerate(payload);
    return normalizeImage(images[0]);
}

// コマの絵にはフキダシ・文字を後から重ねるので、絵だけを描かせる（py/mcp_server/moss_pages.py の PANEL_ARTWORK と同じ文。
// 「No text」と書くと、かえって文字が出やすい。ネガティブは CFG=1 の高速プリセットでは効かない）
const PANEL_ARTWORK = 'Wordless picture, artwork only: it shows just the scene.';
const PANEL_NEGATIVE = 'text, letters, speech bubble, caption box, watermark';

// MOSS-Image: モデル・LoRA・ステップ・CFG・シード等は MOSS-Image タブで選んでいる値をそのまま使う。
// panel（オートレイアウトのコマ）: { names: セリフの話者名, charId: '' 自動 / 'none' / キャラの id }。
// 省略時（Chat の画像生成）は MOSS-Image タブのキャラ参照欄の設定（選んだキャラ・説明だけ加えるキャラ）を使う。
async function generateMoss(settings, prompt, panel, aspect) {
    const base = await getMossParams();
    if (!base.unet || !base.clip || !base.vae) throw new Error(t('auto.errMossNoModel'));
    let width = Math.max(256, parseInt(settings.imgMossWidth, 10) || 1024);
    let height = Math.max(256, parseInt(settings.imgMossHeight, 10) || 1024);
    if (aspect) ({ width, height } = fitSizeToAspect(width, height, aspect, 16));
    const cr = panel ? await getCharRefRequestForAutoPanel(panel) : await getCharRefRequest();
    // 自動翻訳がオンなら、プロンプト・外見の説明・ネガティブを訳す（MOSS-Image は英語が最も安定する）
    const [promptEn, charsEn, negativeEn] = await autoTranslateTexts([prompt, cr.promptAddition || '', base.negative_prompt || '']);
    const body = {
        ...base, width, height, num_images: 1,
        prompt: [panel ? PANEL_ARTWORK : '', [promptEn, cr.mono ? toMonoDescription(charsEn) : charsEn].filter(Boolean).join('\n'), cr.mono ? cr.monoPrompt : ''].filter(Boolean).join(' '),
        negative_prompt: [panel ? PANEL_NEGATIVE : '', negativeEn.trim(), cr.mono ? cr.monoNegative : ''].filter(Boolean).join(', '),
    };
    if (cr.charRef) body.char_ref = cr.charRef;
    await prepareVramForGeneration();
    const res = await fetch('/api/ccc/moss/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.status !== 'ok' || !d.images?.length) throw new Error(d.message || t('auto.errImageGenFailed'));
    const im = d.images[0];
    const url = `/api/view?filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder || '')}&type=${encodeURIComponent(im.type || 'output')}`;
    return urlToDataUrl(url);
}

// 画像を1枚生成し、output/cc_auto/ へ保存する。戻り値: { url, filename, engine }
// panel（オートレイアウトのコマ）は、MOSS-Image のキャラ参照（generateMoss を参照）と、「絵だけ」の指示に使う
// aspect（コマの幅/高さ）を渡すと、設定のサイズの面積を保ったまま、コマの縦横比に合わせて描く
export async function generateAutoImage(settings, prompt, panel = null, aspect = 0) {
    const engine = ['gemini', 'moss'].includes(settings.imageEngine) ? settings.imageEngine : 'local';
    let dataUrl;
    if (engine === 'gemini') dataUrl = await generateGemini(settings, prompt, panel, aspect);
    else if (engine === 'moss') dataUrl = await generateMoss(settings, prompt, panel, aspect);
    else dataUrl = await generateLocal(settings, prompt, aspect);
    const saved = await saveToCcAuto(dataUrl, engine);
    return { ...saved, engine };
}
