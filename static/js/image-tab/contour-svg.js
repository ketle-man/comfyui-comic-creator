/**
 * 輪郭抽出のパス（contour.js のノード形式）→ SVG 文字列（TraceLine の pathRefinement を移植）。
 * DOM に依存しない純粋な関数だけを置く。パスはすべて閉じており、塗りは evenodd。
 */

const fmt = (v) => String(Math.round(v * 100) / 100 + 0); // + 0 で -0 を 0 にする

/** 1つのパスの d 属性 */
export function nodesToD(nodes) {
    if (nodes.length < 2) return "";
    const parts = [`M${fmt(nodes[0].x)} ${fmt(nodes[0].y)}`];
    nodes.forEach((a, i) => {
        const b = nodes[(i + 1) % nodes.length];
        const isLine = Math.max(Math.abs(a.outDx), Math.abs(a.outDy), Math.abs(b.inDx), Math.abs(b.inDy)) < 0.01;
        if (isLine) {
            if (i < nodes.length - 1) parts.push(`L${fmt(b.x)} ${fmt(b.y)}`); // 最後の直線は Z が引く
        } else {
            parts.push(`C${fmt(a.x + a.outDx)} ${fmt(a.y + a.outDy)} ${fmt(b.x + b.inDx)} ${fmt(b.y + b.inDy)} ${fmt(b.x)} ${fmt(b.y)}`);
        }
    });
    parts.push("Z");
    return parts.join(" ");
}

const pathsToD = (paths) => paths.map(p => nodesToD(p.nodes)).filter(Boolean).join(" ");

const wrapSvg = (w, h, body) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">\n${body}\n</svg>\n`;

/** 輪郭線（＋任意で塗り）。style: { strokeColor, strokeWidth, fillEnabled, fillColor } */
export function outlineSvg(paths, w, h, style) {
    const fill   = style.fillEnabled ? `fill="${style.fillColor}" fill-rule="evenodd"` : `fill="none"`;
    const stroke = style.strokeWidth > 0
        ? `stroke="${style.strokeColor}" stroke-width="${style.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"`
        : `stroke="none"`;
    return wrapSvg(w, h, `  <path d="${pathsToD(paths)}" ${fill} ${stroke}/>`);
}

/** 白黒マスク（白 = 対象、黒 = 背景） */
export function maskSvg(paths, w, h) {
    return wrapSvg(w, h,
        `  <rect width="${w}" height="${h}" fill="#000000"/>\n` +
        `  <path d="${pathsToD(paths)}" fill="#ffffff" fill-rule="evenodd"/>`);
}

/** 画像を埋め込み、輪郭の clipPath で切り抜いた SVG（切り抜き線をあとから編集できる） */
export function cutoutSvg(paths, w, h, imageDataUrl) {
    return wrapSvg(w, h,
        `  <defs>\n    <clipPath id="outline"><path d="${pathsToD(paths)}" clip-rule="evenodd"/></clipPath>\n  </defs>\n` +
        `  <image width="${w}" height="${h}" href="${imageDataUrl}" clip-path="url(#outline)"/>`);
}
