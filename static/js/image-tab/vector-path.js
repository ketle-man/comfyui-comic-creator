/**
 * SVG の図形 ⇄ ノード列。DOM に依存しない純粋な関数だけを置く。
 * 1つの d は複数のサブパス { nodes, closed } になる。ノードは contour.js と同じ形
 * { x, y, inDx, inDy, outDx, outDy, smooth }（ハンドルはノードからの相対座標）。
 */
import { closestOnPath, insertNode } from "./contour.js";

const fmt = (v) => String(Math.round(v * 1000) / 1000 + 0); // + 0 で -0 を 0 にする

const node = (x, y) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, smooth: false });

const ARG_COUNT = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** d 属性 → [コマンド, 引数...][]。円弧のフラグは "a1 1 0 01.5.5" のような詰めた書き方にも対応 */
function tokenize(d) {
    const out = [];
    const num = /[\s,]*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
    const flag = /[\s,]*([01])/y;
    const cmdRe = /[\s,]*([MmLlHhVvCcSsQqTtAaZz])/y;
    let pos = 0, cmd = null;
    while (pos < d.length) {
        cmdRe.lastIndex = pos;
        const m = cmdRe.exec(d);
        if (m) { cmd = m[1]; pos = cmdRe.lastIndex; if (/z/i.test(cmd)) { out.push([cmd]); cmd = null; continue; } }
        if (!cmd) break;
        const n = ARG_COUNT[cmd.toUpperCase()], args = [];
        for (let i = 0; i < n; i++) {
            const re = cmd.toUpperCase() === "A" && (i === 3 || i === 4) ? flag : num;
            re.lastIndex = pos;
            const a = re.exec(d);
            if (!a) return out; // 壊れたデータはそこまで（SVG の仕様と同じ）
            args.push(+a[1]);
            pos = re.lastIndex;
        }
        out.push([cmd, ...args]);
        if (cmd === "M") cmd = "L"; else if (cmd === "m") cmd = "l"; // 2組目以降は直線
    }
    return out;
}

/** 円弧 → 3次ベジェの列（SVG 仕様 F.6.5 / F.6.6。TraceLine の svgImporter.ts を移植） */
function arcToCubics(x1, y1, rx, ry, phiDeg, large, sweep, x2, y2) {
    if (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9) return [];
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry) return [[x1, y1, x2, y2, x2, y2]];
    const phi = phiDeg * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const xp = cos * dx + sin * dy, yp = -sin * dx + cos * dy;
    const lambda = (xp / rx) ** 2 + (yp / ry) ** 2;
    if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
    const den = (rx * yp) ** 2 + (ry * xp) ** 2;
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * ry) ** 2 - den) / den);
    const cxp = k * rx * yp / ry, cyp = -k * ry * xp / rx;
    const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
    const a0 = Math.atan2((yp - cyp) / ry, (xp - cxp) / rx);
    let da = Math.atan2((-yp - cyp) / ry, (-xp - cxp) / rx) - a0;
    if (!sweep && da > 0) da -= 2 * Math.PI;
    if (sweep && da < 0) da += 2 * Math.PI;
    const n = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 2) - 1e-9));
    const step = da / n, t = 4 / 3 * Math.tan(step / 4);
    const at = (px, py) => [cx + cos * rx * px - sin * ry * py, cy + sin * rx * px + cos * ry * py];
    const out = [];
    for (let i = 0; i < n; i++) {
        const a = a0 + i * step, b = a + step;
        const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
        out.push([...at(ca - t * sa, sa + t * ca), ...at(cb + t * sb, sb - t * cb), ...(i === n - 1 ? [x2, y2] : at(cb, sb))]);
    }
    return out;
}

/** d 属性 → サブパスの列 */
export function parsePathD(d) {
    const subs = [];
    let cur = null, x = 0, y = 0, sx = 0, sy = 0, ctrl = null, prev = "";
    const ensure = () => {
        if (!cur) { cur = { nodes: [node(x, y)], closed: false }; subs.push(cur); }
        return cur;
    };
    const cubic = (x1, y1, x2, y2, ex, ey) => {
        const nodes = ensure().nodes, a = nodes[nodes.length - 1];
        a.outDx = x1 - a.x; a.outDy = y1 - a.y;
        const b = node(ex, ey);
        b.inDx = x2 - ex; b.inDy = y2 - ey;
        nodes.push(b);
        x = ex; y = ey;
    };
    for (const [c, ...a] of tokenize(d || "")) {
        const C = c.toUpperCase(), rel = c !== C, ox = rel ? x : 0, oy = rel ? y : 0;
        let nextCtrl = null;
        switch (C) {
            case "M":
                x = a[0] + ox; y = a[1] + oy; sx = x; sy = y; cur = null; ensure();
                break;
            case "L": case "H": case "V":
                ensure();
                if (C === "H") x = a[0] + ox; else if (C === "V") y = a[0] + oy; else { x = a[0] + ox; y = a[1] + oy; }
                cur.nodes.push(node(x, y));
                break;
            case "C":
                nextCtrl = [a[2] + ox, a[3] + oy];
                cubic(a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy, a[4] + ox, a[5] + oy);
                break;
            case "S": {
                const [px, py] = /[CS]/.test(prev) && ctrl ? [2 * x - ctrl[0], 2 * y - ctrl[1]] : [x, y];
                nextCtrl = [a[0] + ox, a[1] + oy];
                cubic(px, py, a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy);
                break;
            }
            case "Q": case "T": {
                const [qx, qy] = C === "Q" ? [a[0] + ox, a[1] + oy]
                    : /[QT]/.test(prev) && ctrl ? [2 * x - ctrl[0], 2 * y - ctrl[1]] : [x, y];
                const ex = a[C === "Q" ? 2 : 0] + ox, ey = a[C === "Q" ? 3 : 1] + oy;
                nextCtrl = [qx, qy];
                cubic(x + (qx - x) * 2 / 3, y + (qy - y) * 2 / 3, ex + (qx - ex) * 2 / 3, ey + (qy - ey) * 2 / 3, ex, ey);
                break;
            }
            case "A":
                for (const k of arcToCubics(x, y, a[0], a[1], a[2], a[3], a[4], a[5] + ox, a[6] + oy)) cubic(...k);
                break;
            case "Z":
                if (cur) { closeSub(cur); x = sx; y = sy; cur = null; }
                break;
        }
        ctrl = nextCtrl; prev = C;
    }
    // 点1つだけのサブパスは描かれないので落とす
    const out = subs.filter(s => s.nodes.length > 1);
    for (const s of out) for (const n of s.nodes) n.smooth = isSmooth(n);
    return out;
}

/** 始点と同じ位置で終わっていれば、終点のノードを始点にまとめて閉じる */
function closeSub(sub) {
    const a = sub.nodes[0], z = sub.nodes[sub.nodes.length - 1];
    if (sub.nodes.length > 1 && Math.hypot(a.x - z.x, a.y - z.y) < 1e-4) {
        a.inDx = z.inDx; a.inDy = z.inDy;
        sub.nodes.pop();
    }
    sub.closed = true;
}

/** 両側のハンドルがほぼ一直線なら滑らかなノード */
export function isSmooth(n) {
    const li = Math.hypot(n.inDx, n.inDy), lo = Math.hypot(n.outDx, n.outDy);
    if (li < 1e-3 || lo < 1e-3) return false;
    return (n.inDx * n.outDx + n.inDy * n.outDy) / (li * lo) < -0.998;
}

/** サブパスの列 → d 属性 */
export function subpathsToD(subs) {
    return subs.map(({ nodes, closed }) => {
        if (nodes.length < 2) return "";
        const parts = [`M${fmt(nodes[0].x)} ${fmt(nodes[0].y)}`];
        const n = closed ? nodes.length : nodes.length - 1;
        for (let i = 0; i < n; i++) {
            const a = nodes[i], b = nodes[(i + 1) % nodes.length];
            const line = Math.max(Math.abs(a.outDx), Math.abs(a.outDy), Math.abs(b.inDx), Math.abs(b.inDy)) < 5e-4;
            if (!line) parts.push(`C${fmt(a.x + a.outDx)} ${fmt(a.y + a.outDy)} ${fmt(b.x + b.inDx)} ${fmt(b.y + b.inDy)} ${fmt(b.x)} ${fmt(b.y)}`);
            else if (i < nodes.length - 1) parts.push(`L${fmt(b.x)} ${fmt(b.y)}`); // 最後の直線は Z が引く
        }
        if (closed) parts.push("Z");
        return parts.join(" ");
    }).filter(Boolean).join(" ");
}

const K = 0.5522847498; // 円を4本のベジェで近似する係数

/** 基本図形 → d 属性。num(name) は属性値を数値で返す関数、points は polyline / polygon の points 属性 */
export function shapeToD(tag, num, points = "") {
    switch (tag) {
        case "line": return `M${num("x1")} ${num("y1")} L${num("x2")} ${num("y2")}`;
        case "polyline": case "polygon": {
            const v = (points.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || []).map(Number);
            const p = [];
            for (let i = 0; i + 1 < v.length; i += 2) p.push(`${p.length ? "L" : "M"}${v[i]} ${v[i + 1]}`);
            return p.join(" ") + (tag === "polygon" && p.length ? " Z" : "");
        }
        case "circle": case "ellipse": {
            const cx = num("cx"), cy = num("cy");
            const rx = num(tag === "circle" ? "r" : "rx"), ry = num(tag === "circle" ? "r" : "ry");
            const kx = rx * K, ky = ry * K;
            return `M${cx} ${cy - ry} C${cx + kx} ${cy - ry} ${cx + rx} ${cy - ky} ${cx + rx} ${cy}`
                + ` C${cx + rx} ${cy + ky} ${cx + kx} ${cy + ry} ${cx} ${cy + ry}`
                + ` C${cx - kx} ${cy + ry} ${cx - rx} ${cy + ky} ${cx - rx} ${cy}`
                + ` C${cx - rx} ${cy - ky} ${cx - kx} ${cy - ry} ${cx} ${cy - ry} Z`;
        }
        case "rect": {
            const x = num("x"), y = num("y"), w = num("width"), h = num("height");
            let rx = num("rx"), ry = num("ry");
            rx = Math.min(rx || ry, w / 2); ry = Math.min(ry || rx, h / 2);
            if (!rx || !ry) return `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`;
            const a = `A${rx} ${ry} 0 0 1`;
            return `M${x + rx} ${y} L${x + w - rx} ${y} ${a} ${x + w} ${y + ry} L${x + w} ${y + h - ry} ${a} ${x + w - rx} ${y + h}`
                + ` L${x + rx} ${y + h} ${a} ${x} ${y + h - ry} L${x} ${y + ry} ${a} ${x + rx} ${y} Z`;
        }
        default: return "";
    }
}

/** 点に最も近い位置 { index, t, distance }。開いたパスでは始点と終点の間を対象にしない */
export function closestOnSubpath(sub, x, y) {
    if (sub.closed) return closestOnPath(sub.nodes, x, y);
    let best = { index: 0, t: 0, distance: Infinity };
    for (let i = 0; i + 1 < sub.nodes.length; i++) {
        // 2ノードだけ渡すと戻りの区間も調べられるので、行きの区間（index 0）だけを使う
        const a = { ...sub.nodes[i], inDx: 0, inDy: 0 }, b = { ...sub.nodes[i + 1], outDx: 0, outDy: 0 };
        const c = closestOnPath([a, b], x, y);
        if (c.distance < best.distance) best = { index: i, t: c.index === 0 ? c.t : 0.5, distance: c.distance };
    }
    return best;
}

export { insertNode };
