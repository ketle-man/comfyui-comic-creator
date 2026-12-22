/**
 * SVG の許可リスト方式サニタイズ（Nanobanana の SVG 挿入と Image タブのベクターレイヤーで共用）。DOM 依存。
 *
 * 描画に要る要素だけを残し、script / foreignObject / アニメーション / on* 属性 / 外部参照を落とす。
 * href は '#…' と data:image/(png|jpeg|webp|gif) だけを許す（外部URLの画像も読み込ませない）。
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

const ALLOWED_TAGS = new Set([
    'svg', 'g', 'defs', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
    'text', 'tspan', 'textPath', 'image', 'title', 'desc', 'marker',
    'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'filter',
    'feGaussianBlur', 'feOffset', 'feBlend', 'feColorMatrix', 'feComposite', 'feFlood', 'feMerge', 'feMergeNode', 'feMorphology',
    'feDropShadow', 'feComponentTransfer', 'feFuncR', 'feFuncG', 'feFuncB', 'feFuncA', 'feTurbulence', 'feDisplacementMap', 'feTile',
]);
const SAFE_HREF = /^(#[\w.:-]+|data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+)$/i;
const SAFE_URL  = /url\((['"]?)(#[^'"()\\]+|data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+)\1\)/gi;

// 外部を読みに行ける CSS の書き方。'\' は u\72l( のように関数名を隠せるので、あるだけで外す
const UNSAFE_VALUE = /\\|(?:url|src|image-set|cross-fade|expression)\(|@import/i;

/**
 * コメントと処理命令を消し、CDATA を普通の文字にする。XML では無害でも、文字列にして innerHTML で読み直すと
 * HTML では「<!-->」や「<?x >」がそこで閉じ、続きが要素（<img onerror> など）になるため。
 */
export function stripNonElementNodes(root) {
    const doc = root.ownerDocument;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION | NodeFilter.SHOW_CDATA_SECTION);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
        if (n.nodeType === Node.CDATA_SECTION_NODE) n.replaceWith(doc.createTextNode(n.data));
        else n.remove();
    }
}

/**
 * root 以下をその場でサニタイズする。root が許可外なら null。
 * @returns {{ root: Element, removed: string[] }|null} removed = 落とした要素名（重複なし）
 */
export function sanitizeSvg(root) {
    if (!root || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) return null;
    stripNonElementNodes(root);
    const removed = new Set();
    for (const el of [root, ...root.querySelectorAll('*')]) {
        if (el !== root && !root.contains(el)) continue;   // 既に親ごと消えた要素
        if (!ALLOWED_TAGS.has(el.localName) || el.namespaceURI !== SVG_NS) {
            removed.add(el.localName);
            el.remove();
            continue;
        }
        for (const attr of [...el.attributes]) {
            const name  = attr.name.toLowerCase();
            const value = attr.value.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');   // 制御文字・空白を除いてから判定
            if (name.startsWith('on')) {
                el.removeAttributeNode(attr);
            } else if (name === 'href' || name.endsWith(':href')) {
                if (!SAFE_HREF.test(value)) {
                    if (el.localName === 'image') removed.add('image');
                    el.removeAttributeNode(attr);
                }
            } else if (UNSAFE_VALUE.test(value.replace(SAFE_URL, ''))) {
                // 内部参照以外の url() や、エスケープで隠した指定は外す。fill / mask / filter などの属性も
                // style と同じく CSS として解釈されるので、属性名で区別せずすべてに掛ける
                el.removeAttributeNode(attr);
            }
        }
    }
    return { root, removed: [...removed] };
}
