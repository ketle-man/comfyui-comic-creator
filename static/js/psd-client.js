// ============================================================
// レイヤーの画像からPSDを作るサーバーAPIの呼び出し（ページのPSD出力とImageタブで共用）
// 画像はBlobのまま multipart で送る。base64のJSONにすると、大きなページ（A4の初期サイズ 5657×8000 など）で
// ComfyUI のリクエスト上限（既定100MB）を超え、「Request Entity Too Large」になる。
// ============================================================

import { resolveBackendError } from './i18n.js';

/**
 * @param {{width:number, height:number, composite?:Blob, layers:Array<{image:Blob, name:string}>}} psd
 *   layers は背面から順に。image 以外の項目（left, top, visible, opacity, blendMode）はそのままサーバーへ渡す
 * @returns {Promise<Blob>}
 */
export async function requestPsd({ width, height, composite = null, layers }) {
    const form = new FormData();
    form.append('meta', JSON.stringify({ width, height, layers: layers.map(({ image, ...rest }) => rest) }));
    if (composite) form.append('composite', composite, 'composite.png');
    layers.forEach((l, i) => form.append(`layer${i}`, l.image, `layer${i}.png`));
    const res = await fetch('/api/ccc/psd/export-layers', { method: 'POST', body: form });
    if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(resolveBackendError(e.error_code, e.error_params) || e.message || `HTTP ${res.status}`);
    }
    return new Blob([await res.arrayBuffer()], { type: 'image/vnd.adobe.photoshop' });
}
