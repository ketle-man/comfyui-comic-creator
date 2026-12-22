/**
 * ベクターレイヤーの SVG 文書処理（取り込み・描画・分割・統合）。
 *
 * ベクターレイヤーは layer.vectorProps.svg に「正規化済みの SVG 文字列」を原本として持ち、
 * layer.canvas はそれを表示サイズで描いた結果でしかない（LayerManager.js の Layer を参照）。
 * 正規化済み = サニタイズ済み・<style> は属性に展開・ルートの属性は xmlns / viewBox / width / height だけ。
 */
import { SVG_NS, sanitizeSvg } from "../svg-sanitize.js";
import { nodesToD } from "./contour-svg.js";

const MAX_SIDE = 8192;
/** 実際に塗られる要素（＝クリックや色変更の対象） */
export const LEAF_SELECTOR = "path,rect,circle,ellipse,line,polyline,polygon,text,image,use";
/** 中身が直接は描かれない入れ物 */
export const NON_RENDERED = "defs,symbol,clipPath,mask,pattern,marker,linearGradient,radialGradient,filter";
const PAINT_PROPS = new Set([
    "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin",
    "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "opacity", "color", "display", "visibility", "stop-color",
    "stop-opacity", "clip-path", "clip-rule", "mask", "filter", "font-family", "font-size", "font-weight", "font-style",
    "text-anchor", "letter-spacing", "word-spacing", "dominant-baseline", "writing-mode", "paint-order", "vector-effect",
    "flood-color", "flood-opacity", "marker-start", "marker-mid", "marker-end",
]);

const r3 = (v) => Math.round(v * 1000) / 1000;
const svgEl = (doc, tag, attrs = {}) => {
    const e = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
    return e;
};

export function serializeSvg(root) {
    return new XMLSerializer().serializeToString(root);
}

export function parseNormalized(svg) {
    return new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
}

/** 正規化済み SVG の viewBox */
export function viewBoxOf(svg) {
    const root = typeof svg === "string" ? svg.slice(0, svg.indexOf(">") + 1) : serializeSvg(svg.cloneNode(false));
    const v = (root.match(/viewBox="([^"]*)"/)?.[1] || "").split(/[\s,]+/).map(Number);
    return v.length === 4 && v.every(Number.isFinite) ? { x: v[0], y: v[1], w: v[2], h: v[3] } : { x: 0, y: 0, w: 100, h: 100 };
}

// ── 取り込み ──────────────────────────────────

function lengthPx(v) {
    const m = /^\s*([\d.]+(?:e[-+]?\d+)?)\s*(px|pt|pc|mm|cm|in)?\s*$/i.exec(v || "");
    if (!m) return 0; // % や em は viewBox から決める
    return +m[1] * ({ pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 }[(m[2] || "px").toLowerCase()] ?? 1);
}

function parseRoot(text) {
    const root = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
    if (root?.localName === "svg" && root.namespaceURI === SVG_NS && !root.querySelector("parsererror")) return root;
    // xmlns の抜けや閉じ忘れなど、XML として壊れているものは HTML パーサーで読む
    return new DOMParser().parseFromString(text, "text/html").querySelector("svg");
}

/** <style> の中身を属性に展開して外す（クラスで色を付ける Illustrator 等の SVG 用。詳細度は見ず、後に書かれた方を優先） */
export function inlineStyles(root) {
    for (const st of [...root.querySelectorAll("style")]) {
        try {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(st.textContent); // @import は無視される
            for (const rule of sheet.cssRules) {
                if (!rule.selectorText) continue;
                let hits = [];
                try { hits = root.querySelectorAll(rule.selectorText); } catch { /* 解釈できないセレクタ */ }
                for (const el of hits) for (const p of rule.style) {
                    if (PAINT_PROPS.has(p)) el.setAttribute(p, rule.style.getPropertyValue(p));
                }
            }
        } catch { /* 壊れた CSS */ }
        st.remove();
    }
}

/** <use> を参照先の中身に置き換える（そのままでは部品の色や形を直せないため）。<symbol> はそのまま残す */
function expandUses(root) {
    for (let pass = 0; pass < 4; pass++) {
        const uses = [...root.querySelectorAll("use")];
        if (!uses.length || uses.length > 500) return;
        let changed = false;
        for (const u of uses) {
            const ref = u.getAttribute("href") || u.getAttribute("xlink:href") || "";
            const target = ref.startsWith("#") ? root.querySelector(`[id="${CSS.escape(ref.slice(1))}"]`) : null;
            if (!target) { u.remove(); continue; }
            if (target.localName === "symbol" || target.localName === "svg" || target.contains(u)
                || target.querySelectorAll("*").length > 2000 || u.closest("clipPath")) continue;
            const g = svgEl(root.ownerDocument, "g");
            for (const a of [...u.attributes]) {
                if (!/^(href|xlink:href|x|y|width|height)$/.test(a.name)) g.setAttribute(a.name, a.value);
            }
            const x = parseFloat(u.getAttribute("x")) || 0, y = parseFloat(u.getAttribute("y")) || 0;
            if (x || y) g.setAttribute("transform", `${g.getAttribute("transform") || ""} translate(${x},${y})`.trim());
            const c = target.cloneNode(true);
            for (const e of [c, ...c.querySelectorAll("[id]")]) e.removeAttribute("id");
            g.append(c);
            u.replaceWith(g);
            changed = true;
        }
        if (!changed) return;
    }
}

/**
 * 外から来た SVG をベクターレイヤーの原本の形に整える。描けるものが無ければ null。
 * @returns {{ svg: string, width: number, height: number, removed: string[] }|null}
 */
export function normalizeSvg(text) {
    const src = parseRoot(String(text || ""));
    if (!src) return null;

    const vb = (src.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    const hasVb = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
    let width = lengthPx(src.getAttribute("width")), height = lengthPx(src.getAttribute("height"));
    const box = hasVb ? vb : [0, 0, width || 300, height || 150];
    if (!width && !height) { width = box[2]; height = box[3]; }
    else if (!width) width = height * box[2] / box[3];
    else if (!height) height = width * box[3] / box[2];

    // Inkscape のレイヤー名を引き継ぐ
    for (const e of src.querySelectorAll("*")) {
        const label = e.getAttribute("inkscape:label");
        if (label && !e.hasAttribute("data-name")) e.setAttribute("data-name", label);
    }
    for (const e of [...src.querySelectorAll("metadata")]) e.remove();
    // リンクと switch は中身だけ残す
    for (const e of [...src.querySelectorAll("a,switch")]) if (e.namespaceURI === SVG_NS) e.replaceWith(...e.childNodes);
    inlineStyles(src);
    const clean = sanitizeSvg(src);
    if (!clean) return null;
    for (const e of [...src.querySelectorAll("image")]) if (!e.hasAttribute("href") && !e.hasAttribute("xlink:href")) e.remove(); // 外部画像は読み込まない
    expandUses(src);

    const doc  = document.implementation.createDocument(SVG_NS, "svg");
    const root = doc.documentElement;
    root.setAttribute("viewBox", box.map(r3).join(" "));
    root.setAttribute("width", r3(width));
    root.setAttribute("height", r3(height));

    // ルートに付いた fill 等は、分割・統合で失われないよう <g> に移す
    let body = root;
    const inherited = [...src.attributes].filter(a => PAINT_PROPS.has(a.name) || a.name === "style");
    if (inherited.length) {
        body = svgEl(doc, "g");
        for (const a of inherited) body.setAttribute(a.name, a.value);
        root.append(body);
    }
    for (const n of [...src.childNodes]) if (n.nodeType === 1) body.append(doc.importNode(n, true));

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_TEXT);
    const drop = [];
    while (walker.nextNode()) {
        const n = walker.currentNode;
        if (n.nodeType === 8 || (!n.data.trim() && !n.parentNode.closest("text"))) drop.push(n);
    }
    drop.forEach(n => n.remove());

    for (const e of root.querySelectorAll("*")) {
        for (const a of [...e.attributes]) {
            // inkscape: 等の独自属性は外す（xlink:href は href に揃える）
            if (a.localName === "href" && a.name !== "href") {
                e.removeAttributeNode(a);
                if (!e.hasAttribute("href")) e.setAttribute("href", a.value);
            } else if (a.name.includes(":") && !a.name.startsWith("xml:") && !a.name.startsWith("xmlns")) e.removeAttributeNode(a);
        }
        // style の transform は編集（transform 属性の書き換え）を打ち消すので属性に移す
        const tf = e.style?.transform;
        if (tf) {
            try { e.setAttribute("transform", matrixAttr(new DOMMatrix(tf))); } catch { /* 変換できない指定は捨てる */ }
            e.style.removeProperty("transform");
        }
        // 入れ子の <svg> は座標計算を単純にするため <g> にする
        if (e.localName === "svg") {
            const v = (e.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
            const num = (k) => parseFloat(e.getAttribute(k)) || 0;
            let m = new DOMMatrix().translate(num("x"), num("y"));
            if (v.length === 4 && v[2] > 0 && v[3] > 0) {
                const s = Math.min((num("width") || v[2]) / v[2], (num("height") || v[3]) / v[3]);
                m = m.scale(s).translate(-v[0], -v[1]);
            }
            const g = svgEl(doc, "g", { id: e.getAttribute("id"), transform: matrixAttr(m) });
            g.append(...e.childNodes);
            e.replaceWith(g);
        }
    }
    const drawable = [...root.querySelectorAll(LEAF_SELECTOR)].some(e => !e.closest(NON_RENDERED));
    if (!drawable) return null;
    return { svg: serializeSvg(root), width: r3(width), height: r3(height), removed: clean.removed };
}

// ── 描画 ──────────────────────────────────────

/** 正規化済み SVG を w×h のキャンバスに描く。<img> として描くのでスクリプト等は実行されない */
export async function rasterizeSvg(svg, w, h) {
    const cw = Math.max(1, Math.min(MAX_SIDE, Math.round(w))), ch = Math.max(1, Math.min(MAX_SIDE, Math.round(h)));
    const sized = svg.replace(/^([\s\S]*?<svg\b)([^>]*)>/, (_, head, attrs) =>
        `${head}${attrs.replace(/\s(width|height|preserveAspectRatio)="[^"]*"/g, "")} width="${cw}" height="${ch}" preserveAspectRatio="none">`);
    const url = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = cw; canvas.height = ch;
        canvas.getContext("2d").drawImage(img, 0, 0, cw, ch);
        return canvas;
    } finally {
        URL.revokeObjectURL(url);
    }
}

// ── 座標 ──────────────────────────────────────

export function matrixAttr(m) {
    const f = (v) => String(+v.toFixed(6) + 0);
    return `matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map(f).join(" ")})`;
}

/** 要素自身の transform（属性は書き換えない） */
export function ownMatrix(el) {
    let m = new DOMMatrix();
    const list = el.transform?.baseVal;
    for (let i = 0; i < (list?.numberOfItems ?? 0); i++) m = m.multiply(DOMMatrix.fromMatrix(list.getItem(i).matrix));
    return m;
}

/** el の座標 → SVG のユーザー座標（el 自身の transform を含む） */
export function matrixToUser(el) {
    let m = new DOMMatrix();
    for (let e = el; e && e.localName !== "svg"; e = e.parentElement) m = ownMatrix(e).multiply(m);
    return m;
}

/** SVG のユーザー座標 → ドキュメント座標（レイヤーの位置・大きさ・回転・反転） */
export function userToDoc(layer, vb = viewBoxOf(layer.vectorProps.svg)) {
    return new DOMMatrix()
        .translate(layer.x + layer.displayW / 2, layer.y + layer.displayH / 2)
        .rotate(layer.rotation || 0)
        .scale((layer.flipX ? -1 : 1) * layer.displayW / vb.w, (layer.flipY ? -1 : 1) * layer.displayH / vb.h)
        .translate(-vb.x - vb.w / 2, -vb.y - vb.h / 2);
}

export function mapPoint(m, x, y) {
    return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

/** 矩形を変換した後の外接矩形 { x0, y0, x1, y1 } */
export function mapBox(m, x, y, w, h) {
    const p = [mapPoint(m, x, y), mapPoint(m, x + w, y), mapPoint(m, x + w, y + h), mapPoint(m, x, y + h)];
    const xs = p.map(q => q.x), ys = p.map(q => q.y);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

export function unionBox(a, b) {
    if (!a || !b) return a || b;
    return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

// ── 生きた DOM（getBBox・色の計算・当たり判定に要る） ─────

/** 保存データ（他人から受け取ったプロジェクトを含む）の SVG を無害化する。SVG として読めなければ null */
export function cleanStoredSvg(svg) {
    if (typeof svg !== "string") return null;
    const root  = parseRoot(svg);
    const clean = root && sanitizeSvg(root);
    return clean ? new XMLSerializer().serializeToString(clean.root) : null;
}

let host = null;
/** 正規化済み SVG を、ページの CSS や id と混ざらない Shadow DOM に置いて返す。使い終わったら remove() する */
export function mountSvg(svg) {
    if (!host) {
        host = document.createElement("div");
        host.setAttribute("aria-hidden", "true");
        host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;z-index:-1;";
        host.attachShadow({ mode: "open" });
        document.body.append(host);
    }
    // 生きた DOM に入れると on* 属性などが動くため、正規化済みのはずでも必ずもう一度かける
    const clean = sanitizeSvg(parseNormalized(svg));
    if (!clean) throw new Error("invalid SVG");
    const root = document.importNode(clean.root, true);
    host.shadowRoot.append(root);
    return root;
}

export function isRendered(el) {
    return !el.closest(NON_RENDERED) && !el.closest('[display="none"]');
}

/** 線の太さまで含めた、SVG ユーザー座標での外接矩形。描くものが無ければ null */
export function paintedBox(el) {
    let box = null;
    const leaves = el.matches(LEAF_SELECTOR) ? [el] : [...el.querySelectorAll(LEAF_SELECTOR)];
    for (const leaf of leaves) {
        if (leaf.closest(NON_RENDERED)) continue;
        let b;
        try { b = leaf.getBBox(); } catch { continue; }
        const cs  = getComputedStyle(leaf);
        const pad = cs.stroke !== "none" ? (parseFloat(cs.strokeWidth) || 0) * 0.75 : 0;
        if (!(b.width + pad) && !(b.height + pad)) continue;
        box = unionBox(box, mapBox(matrixToUser(leaf), b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2));
    }
    return box;
}

// ── id と defs ────────────────────────────────

function rewriteRefs(root, fn) {
    for (const el of root.querySelectorAll("*")) {
        for (const a of [...el.attributes]) {
            if (a.name === "href" && a.value.startsWith("#")) el.setAttribute("href", "#" + fn(a.value.slice(1)));
            else if (a.value.includes("url(")) {
                el.setAttribute(a.name, a.value.replace(/url\((['"]?)#([^'")]+)\1\)/g, (_, _q, id) => `url(#${fn(id)})`));
            }
        }
    }
}

/** 統合で id がぶつからないように接頭辞を付ける。参照されない id（部品の名前）は data-name に移す */
function prefixIds(root, prefix) {
    const used = new Set();
    rewriteRefs(root, id => { used.add(id); return prefix + id; });
    for (const el of root.querySelectorAll("[id]")) {
        const id = el.getAttribute("id");
        if (used.has(id)) el.setAttribute("id", prefix + id);
        else {
            if (!el.hasAttribute("data-name") && !el.closest("defs")) el.setAttribute("data-name", id);
            el.removeAttribute("id");
        }
    }
}

/** どこからも参照されない defs の中身を落とす */
function pruneDefs(root) {
    for (let pass = 0; pass < 6; pass++) {
        const used = new Set();
        rewriteRefs(root, id => { used.add(id); return id; });
        let n = 0;
        for (const d of root.querySelectorAll("defs")) {
            for (const e of [...d.children]) {
                if ([e, ...e.querySelectorAll("[id]")].some(x => used.has(x.getAttribute("id")))) continue;
                e.remove(); n++;
            }
            if (!d.children.length) d.remove();
        }
        if (!n) return;
    }
}

// ── 部品の名前・構造 ──────────────────────────

export function partName(el) {
    const own = el.getAttribute("data-name") || el.getAttribute("id");
    if (own) return own;
    const title = [...el.children].find(c => c.localName === "title")?.textContent.trim();
    return title || (el.localName === "text" ? el.textContent.trim().slice(0, 16) : "") || `<${el.localName}>`;
}

/** 部品として並べる子要素（下から順） */
export function childParts(el) {
    return [...el.children].filter(c => (c.localName === "g" || c.matches(LEAF_SELECTOR)));
}

/** <g> が1つだけの入れ子を飛ばした、実質的な最上位 */
export function topScope(root) {
    let scope = root;
    for (;;) {
        const parts = childParts(scope);
        if (parts.length !== 1 || parts[0].localName !== "g" || !childParts(parts[0]).length) return scope;
        scope = parts[0];
    }
}

// ── 分割・統合 ────────────────────────────────

/**
 * 最上位の部品ごとに、余白を落とした SVG に分ける（下から順）。
 * @returns {{ name: string, svg: string, hidden: boolean, box: {x,y,w,h} }[]} box は元の SVG のユーザー座標
 */
export function splitSvg(svg) {
    const root = mountSvg(svg);
    try {
        const vb = viewBoxOf(svg), scope = topScope(root);
        const chain = [];
        for (let e = scope; e !== root; e = e.parentElement) chain.push(e);
        const defs = [...root.querySelectorAll("defs")];
        const loose = [...root.querySelectorAll("linearGradient,radialGradient,clipPath,mask,filter,pattern,marker,symbol")]
            .filter(e => !e.closest("defs") && !e.parentElement.closest(NON_RENDERED));
        const out = [];
        for (const part of childParts(scope)) {
            const b = paintedBox(part);
            if (!b) continue;
            // フィルターの広がりは計算できないので、使っている部品は切り詰めない
            const full = part.matches("[filter]") || part.querySelector("[filter]") || chain.some(c => c.hasAttribute("filter"));
            const x0 = full ? vb.x : Math.max(vb.x, b.x0), x1 = full ? vb.x + vb.w : Math.min(vb.x + vb.w, b.x1);
            const y0 = full ? vb.y : Math.max(vb.y, b.y0), y1 = full ? vb.y + vb.h : Math.min(vb.y + vb.h, b.y1);
            if (x1 - x0 < 1e-3 || y1 - y0 < 1e-3) continue; // 画面外
            const piece = root.cloneNode(false);
            let node = part.cloneNode(true);
            const hidden = node.getAttribute("display") === "none";
            if (hidden) node.removeAttribute("display");
            for (const g of chain) { const c = g.cloneNode(false); c.append(node); node = c; }
            const d = svgEl(root.ownerDocument, "defs");
            for (const e of defs) d.append(...[...e.children].map(c => c.cloneNode(true)));
            d.append(...loose.map(c => c.cloneNode(true)));
            piece.append(d, node);
            const box = { x: r3(x0), y: r3(y0), w: r3(x1 - x0), h: r3(y1 - y0) };
            piece.setAttribute("viewBox", `${box.x} ${box.y} ${box.w} ${box.h}`);
            piece.setAttribute("width", box.w);
            piece.setAttribute("height", box.h);
            pruneDefs(piece);
            out.push({ name: partName(part), svg: serializeSvg(piece), hidden, box });
        }
        return out;
    } finally {
        root.remove();
    }
}

/**
 * 複数のベクターレイヤーを1つの SVG にまとめる。レイヤー1枚が <g> 1つになる。
 * @param {object[]} layers 下から順
 * @param {{x,y,w,h}} [view] 書き出す範囲（ドキュメント座標）。省略時は全レイヤーの外接矩形
 * @returns {{ svg: string, box: {x,y,w,h} }}
 */
export function mergeVectorLayers(layers, view = null) {
    let box = view && { x0: view.x, y0: view.y, x1: view.x + view.w, y1: view.y + view.h };
    const doc  = document.implementation.createDocument(SVG_NS, "svg");
    const root = doc.documentElement, defs = svgEl(doc, "defs");
    root.append(defs);
    layers.forEach((layer, i) => {
        const vb = viewBoxOf(layer.vectorProps.svg), m = userToDoc(layer, vb);
        if (!view) box = unionBox(box, mapBox(m, vb.x, vb.y, vb.w, vb.h));
        const live = mountSvg(layer.vectorProps.svg);
        let src, over;
        try {
            const b = paintedBox(live), eps = Math.max(vb.w, vb.h) * 0.002;
            over = b && (b.x0 < vb.x - eps || b.y0 < vb.y - eps || b.x1 > vb.x + vb.w + eps || b.y1 > vb.y + vb.h + eps);
            src = live.cloneNode(true);
        } finally {
            live.remove();
        }
        const prefix = layers.length > 1 ? `l${i + 1}-` : "";
        if (prefix) prefixIds(src, prefix);
        const g = svgEl(doc, "g", {
            "data-name": layer.name,
            transform: matrixAttr(m),
            opacity: layer.opacity < 1 ? r3(layer.opacity) : null,
            display: layer.visible ? null : "none",
            style: layer.blendMode !== "source-over" ? `mix-blend-mode:${layer.blendMode}` : null,
        });
        if (over) {
            // 単体では枠の外が隠れていたので、同じ見た目になるよう切り抜く
            const id = `${prefix}frame-${Math.random().toString(36).slice(2, 7)}`, clip = svgEl(doc, "clipPath", { id });
            clip.append(svgEl(doc, "rect", { x: vb.x, y: vb.y, width: vb.w, height: vb.h }));
            defs.append(clip);
            g.setAttribute("clip-path", `url(#${id})`);
        }
        for (const c of [...src.childNodes]) {
            if (c.localName === "defs") defs.append(...[...c.children].map(e => doc.importNode(e, true)));
            else g.append(doc.importNode(c, true));
        }
        root.append(g);
    });
    if (!defs.children.length) defs.remove();
    const out = { x: r3(box.x0), y: r3(box.y0), w: r3(box.x1 - box.x0), h: r3(box.y1 - box.y0) };
    root.setAttribute("viewBox", `${out.x} ${out.y} ${out.w} ${out.h}`);
    root.setAttribute("width", out.w);
    root.setAttribute("height", out.h);
    return { svg: serializeSvg(root), box: out };
}

// ── 生成結果の後処理 ──────────────────────────

/** 一番下にある「全面を覆う白い四角」を外す。透過画像を白で埋めてから変換した結果に使う */
export function stripWhiteBackdrop(svg) {
    const root = mountSvg(svg);
    try {
        const vb = viewBoxOf(svg);
        for (const leaf of [...root.querySelectorAll(LEAF_SELECTOR)]) {
            if (!isRendered(leaf)) continue;
            const b = paintedBox(leaf);
            const full = b && b.x0 <= vb.x + vb.w * 0.02 && b.y0 <= vb.y + vb.h * 0.02
                && b.x1 >= vb.x + vb.w * 0.98 && b.y1 >= vb.y + vb.h * 0.98;
            const d = leaf.getAttribute("d") || "";
            const isBox = leaf.localName === "rect" || (leaf.localName === "path" && !/[CSQTA]/i.test(d) && (d.match(/[\d.]+/g) || []).length <= 10);
            const c = (getComputedStyle(leaf).fill.match(/[\d.]+/g) || []).map(Number);
            if (!full || !isBox || !(c.length >= 3 && Math.min(c[0], c[1], c[2]) >= 240)) break;
            const g = leaf.parentElement;
            leaf.remove();
            if (g.localName === "g" && !g.children.length) g.remove();
        }
        return root.querySelector(LEAF_SELECTOR) ? serializeSvg(root) : svg;
    } finally {
        root.remove();
    }
}

// ── 輪郭抽出 → ベクター ───────────────────────

function nodeInside(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
}

const polyArea = (n) => Math.abs(n.reduce((s, a, i) => { const b = n[(i + 1) % n.length]; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;

/**
 * 輪郭抽出のパス → SVG。外側の輪郭1つ（とその穴）が <path> 1つになるので、あとから別々に色や形を直せる。
 * @param {object} style { strokeColor, strokeWidth, fillEnabled, fillColor }
 * @returns {{ svg: string, box: {x,y,w,h} }|null} box はドキュメント座標
 */
export function contourToSvg(paths, style, name) {
    const usable = paths.filter(p => p.nodes.length > 1);
    const outers = usable.filter(p => !p.isHole).map(p => ({ path: p, holes: [], area: polyArea(p.nodes) }));
    if (!outers.length) return null;
    for (const h of usable.filter(p => p.isHole)) {
        const parent = outers.filter(o => nodeInside(h.nodes[0], o.path.nodes)).sort((a, b) => a.area - b.area)[0];
        (parent ?? outers[0]).holes.push(h);
    }
    let box = null;
    for (const p of usable) for (const n of p.nodes) {
        // ベジェは制御点の凸包に収まる
        const xs = [n.x, n.x + n.inDx, n.x + n.outDx], ys = [n.y, n.y + n.inDy, n.y + n.outDy];
        box = unionBox(box, { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }
    const pad = style.strokeWidth / 2 + 1;
    const out = { x: Math.floor(box.x0 - pad), y: Math.floor(box.y0 - pad) };
    out.w = Math.ceil(box.x1 + pad) - out.x;
    out.h = Math.ceil(box.y1 + pad) - out.y;

    const doc  = document.implementation.createDocument(SVG_NS, "svg");
    const root = doc.documentElement;
    root.setAttribute("viewBox", `${out.x} ${out.y} ${out.w} ${out.h}`);
    root.setAttribute("width", out.w);
    root.setAttribute("height", out.h);
    const g = svgEl(doc, "g", { "data-name": name });
    outers.sort((a, b) => b.area - a.area).forEach((o, i) => g.append(svgEl(doc, "path", {
        "data-name": `outline-${i + 1}`,
        d: [o.path, ...o.holes].map(p => nodesToD(p.nodes)).filter(Boolean).join(" "),
        fill: style.fillEnabled ? style.fillColor : "none",
        "fill-rule": "evenodd",
        ...(style.strokeWidth > 0
            ? { stroke: style.strokeColor, "stroke-width": style.strokeWidth, "stroke-linecap": "round", "stroke-linejoin": "round" }
            : { stroke: "none" }),
    })));
    root.append(g);
    return { svg: serializeSvg(root), box: out };
}
