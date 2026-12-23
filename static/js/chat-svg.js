// AIチャットの返答に書かれたSVGを、画像として表示・保存できる形にする（DOMへは挿入しない）。
// 表示は <img src="data:image/svg+xml,..."> に限る。ブラウザが <img> 内のスクリプトと外部読み込みを
// 止めるため、LLMが書いたSVGをそのまま描いても安全。インラインで差し込まないこと。
// 保存したファイルは直接開かれるとスクリプトが動くので、保存用は必ず無害化する。

import { SVG_NS, sanitizeSvg } from './svg-sanitize.js';
import { inlineStyles } from './image-tab/vector-doc.js';

// 全体がSVGのコードか。先頭の XML 宣言・DOCTYPE・コメントを順に読み飛ばす
// （1つの正規表現にまとめると、閉じていないコメントの繰り返しで固まるため）
export function isSvgCode(code) {
    let rest = code.trimStart();
    while (rest.startsWith('<?') || rest.startsWith('<!')) {
        const close = rest.startsWith('<!--') ? '-->' : '>';
        const end = rest.indexOf(close);
        if (end < 0) return false;
        rest = rest.slice(end + close.length).trimStart();
    }
    return /^<svg[\s>]/i.test(rest);
}

const toDataUrl = (root) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;

// 戻り値: { view: 表示用, file: 保存用（無害化済み） } の data URL。XMLとして壊れていて描けないときは null
export function svgToDataUrls(code) {
    // LLMが省きがちな名前空間を補う（無いと <img> では描かれない）
    const src = code.slice(code.search(/<svg[\s>]/i)).replace(/^<svg\b([^>]*)/i, (_, attrs) => {
        let add = '';
        if (!/\sxmlns\s*=/.test(attrs)) add += ` xmlns="${SVG_NS}"`;
        if (/xlink:/.test(code) && !/xmlns:xlink\s*=/.test(attrs)) add += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
        return `<svg${add}${attrs}`;
    });
    let doc = new DOMParser().parseFromString(src, 'image/svg+xml');
    if (doc.querySelector('parsererror')) {
        // 小型モデルは同じ属性を2回書くなど、XMLとして少しだけ壊れたものを書く。HTMLとして読めば描けるので、整えて読み直す
        const loose = new DOMParser().parseFromString(src, 'text/html').querySelector('svg');
        if (!loose) return null;
        doc = new DOMParser().parseFromString(new XMLSerializer().serializeToString(loose), 'image/svg+xml');
    }
    const root = doc.documentElement;
    if (doc.querySelector('parsererror') || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) return null;
    // viewBox が無いと、縮めて表示したときに端が切れる
    if (!root.hasAttribute('viewBox')) {
        const [w, h] = ['width', 'height'].map((k) => (/^\s*[\d.]+(px)?\s*$/.test(root.getAttribute(k) || '') ? parseFloat(root.getAttribute(k)) : 0));
        if (w > 0 && h > 0) root.setAttribute('viewBox', `0 0 ${w} ${h}`);
    }
    const view = toDataUrl(root);
    inlineStyles(root);   // 無害化で <style> が消えるので、先に色などを属性へ移す
    return sanitizeSvg(root) ? { view, file: toDataUrl(root) } : null;
}
