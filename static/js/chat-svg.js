// AIチャットの返答に書かれたSVGを、画像として表示できる形にする（DOMへは挿入しない）。
// 表示は <img src="data:image/svg+xml,..."> に限る。ブラウザが <img> 内のスクリプトと外部読み込みを
// 止めるため、LLMが書いたSVGをそのまま描いても安全。インラインで差し込まないこと。

const SVG_NS = 'http://www.w3.org/2000/svg';

// 全体がSVGのコードか（先頭の XML 宣言・DOCTYPE・コメントは読み飛ばす）
export function isSvgCode(code) {
    return /^\s*(?:(?:<\?xml[^>]*>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->)\s*)*<svg[\s>]/i.test(code);
}

// 戻り値: data URL。XMLとして壊れていて描けないときは ''
export function svgToDataUrl(code) {
    // LLMが省きがちな名前空間を補う（無いと <img> では描かれない）
    const src = code.slice(code.search(/<svg[\s>]/i)).replace(/^<svg\b([^>]*)/i, (_, attrs) => {
        let add = '';
        if (!/\sxmlns\s*=/.test(attrs)) add += ` xmlns="${SVG_NS}"`;
        if (/xlink:/.test(code) && !/xmlns:xlink\s*=/.test(attrs)) add += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
        return `<svg${add}${attrs}`;
    });
    const doc = new DOMParser().parseFromString(src, 'image/svg+xml');
    const root = doc.documentElement;
    if (doc.querySelector('parsererror') || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) return '';
    // viewBox が無いと、縮めて表示したときに端が切れる
    if (!root.hasAttribute('viewBox')) {
        const [w, h] = ['width', 'height'].map((k) => (/^\s*[\d.]+(px)?\s*$/.test(root.getAttribute(k) || '') ? parseFloat(root.getAttribute(k)) : 0));
        if (w > 0 && h > 0) root.setAttribute('viewBox', `0 0 ${w} ${h}`);
    }
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
}
