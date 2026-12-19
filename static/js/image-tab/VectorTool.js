/**
 * Image Edit Tab - Vector Tool
 * ベクターレイヤーの中身（SVG の部品とノード）を選択・変形・編集する。座標はすべてドキュメント座標で受け取る。
 * 編集のたびに SVG 文字列を layer.vectorProps.svg に書き戻し、onEdited で描き直しを頼む。
 */
import {
    LEAF_SELECTOR, NON_RENDERED, mountSvg, serializeSvg, viewBoxOf, userToDoc, matrixToUser, ownMatrix, matrixAttr,
    mapPoint, mapBox, unionBox, childParts, topScope, isRendered,
} from "./vector-doc.js";
import { SVG_NS } from "../svg-sanitize.js";
import { parsePathD, subpathsToD, shapeToD, closestOnSubpath, insertNode, isSmooth } from "./vector-path.js";

const HIT = 8;            // 画面 px
const HANDLE = 4.5;       // 画面 px
const ROTATE_DIST = 26;   // 画面 px
const DRAG_START = 3;     // 画面 px。これ未満の動きはクリック扱い
const DBLCLICK_MS = 400;
const SHAPES = "path,rect,circle,ellipse,line,polyline,polygon";
const GEOMETRY_ATTRS = ["x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "x1", "y1", "x2", "y2", "points", "pathLength"];

const dropEmptyStyle = (el) => { if (!el.getAttribute("style")) el.removeAttribute("style"); };

export class VectorTool {
    constructor() {
        this.layer     = null;
        this.root      = null;      // 編集中の SVG（Shadow DOM 上の生きた要素）
        this.scope     = null;      // この要素の直下の部品がクリックの対象（ダブルクリックで1段潜る）
        this.selection = [];
        this.mode      = "object";  // "object" | "node"
        this._subs     = null;      // ノード編集中の図形のサブパス（図形のローカル座標）
        this._nodeSel  = new Set(); // 選択中のノード（_subs の中のオブジェクトそのもの）
        this._drag     = null;
        this._lastDown = null;
        this._gesture  = false;
        this._svgText  = "";

        // ImageTab から差し込む
        this.onBeforeEdit  = null;    // 変更の直前（Undo の記録）
        this.onEdited      = null;    // (layer) 変更のたび
        this.onStateChange = null;    // 選択・構造が変わった（パネルの更新）
        this.onMessage     = null;    // ("cantEmpty" | "cantUngroup")
        this.groupName     = () => "group";
        this.getScale      = () => 1; // 画面 1px がドキュメントの何 px か
        this.beginHud      = () => null; // 編集表示の層を消し、ドキュメント座標で描ける ctx を返す
    }

    // ── 開く・閉じる ──────────────────────────────

    /** レイヤーを編集対象にする。同じレイヤーを開き直したとき（Undo 後など）は選択位置を引き継ぐ */
    open(layer) {
        if (!layer?.vectorProps) { this.close(); return; }
        const same = this.root && this.layer?.id === layer.id;
        this._endNudge();
        this.layer = layer;
        if (!same || this._svgText !== layer.vectorProps.svg) {
            const paths = same ? this.selection.map(e => this._pathOf(e)) : [];
            const scope = same ? this._pathOf(this.scope) : null;
            const nodes = same && this._subs ? this._subs.map(sub => sub.nodes.map(n => this._nodeSel.has(n))) : [];
            this.root?.remove();
            this._svgText  = layer.vectorProps.svg;
            this.root      = mountSvg(this._svgText);
            this.scope     = (scope && this._atPath(scope)) || topScope(this.root);
            this.selection = paths.map(p => this._atPath(p)).filter(Boolean);
            this._drag     = null;
            if (this.mode === "node" && !this._nodeTarget()) this.mode = "object";
            this._loadNodes();
            // ノードの数が変わっていなければ（移動や 角⇄滑らか の Undo）、ノードの選択も引き継ぐ
            if (this._subs?.length === nodes.length && this._subs.every((sub, i) => sub.nodes.length === nodes[i].length)) {
                this._subs.forEach((sub, i) => sub.nodes.forEach((n, j) => { if (nodes[i][j]) this._nodeSel.add(n); }));
            }
        }
        this.render();
        this.onStateChange?.();
    }

    close() {
        this._endNudge();
        this.root?.remove();
        this.root = this.layer = this.scope = this._subs = this._drag = null;
        this._nodeSel.clear();
        this.selection = [];
        this._gesture = false;
        this._clear();
    }

    _pathOf(el) {
        const p = [];
        for (let e = el; e && e !== this.root; e = e.parentElement) p.unshift([...e.parentElement.children].indexOf(e));
        return p;
    }

    _atPath(p) {
        return p.reduce((e, i) => e?.children[i] ?? null, this.root);
    }

    // ── 変更の記録 ────────────────────────────────

    /** 連続した操作（ドラッグ・スライダー）の始まり。最初の1回だけ Undo を記録する */
    beginGesture() {
        if (this._gesture) return;
        this._gesture = true;
        this.onBeforeEdit?.();
    }

    commit() {
        this._svgText = this.layer.vectorProps.svg = serializeSvg(this.root);
        this.onEdited?.(this.layer);
        this.render();
    }

    endGesture() {
        if (!this._gesture) return;
        this._gesture = false;
        this.onStateChange?.();
    }

    /** 1回で終わる変更 */
    edit(fn) {
        if (!this.root) return;
        this._endNudge();
        this.beginGesture();
        fn();
        this.commit();
        this.endGesture();
    }

    // ── 座標 ──────────────────────────────────────

    /** el の座標 → ドキュメント座標 */
    _docMatrix(el) {
        return userToDoc(this.layer, viewBoxOf(this._svgText)).multiply(matrixToUser(el));
    }

    _boxOf(el) {
        let box = null;
        for (const leaf of el.matches(LEAF_SELECTOR) ? [el] : el.querySelectorAll(LEAF_SELECTOR)) {
            if (!isRendered(leaf)) continue;
            let b;
            try { b = leaf.getBBox(); } catch { continue; }
            if (b.width || b.height) box = unionBox(box, mapBox(this._docMatrix(leaf), b.x, b.y, b.width, b.height));
        }
        return box;
    }

    selectionBox() {
        return this.selection.reduce((box, el) => unionBox(box, this._boxOf(el)), null);
    }

    _starts() {
        return this.selection.map(el => ({ el, own: ownMatrix(el), parent: this._docMatrix(el.parentElement) }));
    }

    /** ドキュメント座標での変換 A を、start（_starts() の1件）の状態に対して掛ける */
    _applyDoc(start, A) {
        start.el.setAttribute("transform", matrixAttr(start.parent.inverse().multiply(A).multiply(start.parent).multiply(start.own)));
    }

    // ── 選択 ──────────────────────────────────────

    /** 点の位置にある一番上の図形 */
    leafAt(x, y) {
        if (!this.root) return null;
        const tol = HIT * this.getScale() * 0.6;
        const leaves = [...this.root.querySelectorAll(LEAF_SELECTOR)];
        for (let i = leaves.length - 1; i >= 0; i--) {
            const el = leaves[i];
            if (!isRendered(el)) continue;
            const m = this._docMatrix(el);
            if (Math.abs(m.a * m.d - m.b * m.c) < 1e-12) continue; // つぶれた図形
            const p = mapPoint(m.inverse(), x, y), cs = getComputedStyle(el);
            if (cs.visibility === "hidden") continue;
            if (!el.matches(SHAPES)) {
                const b = el.getBBox();
                if (p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height) return el;
                continue;
            }
            const pt = this.root.createSVGPoint();
            pt.x = p.x; pt.y = p.y;
            if (cs.fill !== "none" && el.isPointInFill(pt)) return el;
            if (cs.stroke !== "none") {
                // 細い線もつかめるよう、判定の間だけ太くする
                const keep = el.style.strokeWidth, w = parseFloat(cs.strokeWidth) || 0;
                el.style.strokeWidth = String(Math.max(w, tol * 2 / (Math.hypot(m.a, m.b) || 1)));
                const hit = el.isPointInStroke(pt);
                el.style.strokeWidth = keep;
                dropEmptyStyle(el);
                if (hit) return el;
            }
        }
        return null;
    }

    /** 図形を含む、いまの階層の部品。階層の外にあるときは階層を外側へ広げる */
    _partOf(leaf) {
        while (this.scope !== this.root && !(this.scope !== leaf && this.scope.contains(leaf))) this.scope = this.scope.parentElement;
        let e = leaf;
        while (e.parentElement !== this.scope) e = e.parentElement;
        return e;
    }

    select(list) {
        this.selection = list.filter(Boolean);
        if (this.selection.length) this.scope = this.selection[0].parentElement;
        if (this.mode === "node" && !this._nodeTarget()) this.mode = "object";
        this._loadNodes();
        this.render();
        this.onStateChange?.();
    }

    setMode(mode) {
        this.mode = mode;
        this._loadNodes();
        this.render();
        this.onStateChange?.();
    }

    /** ノード編集できる図形（1つだけ選んでいるとき） */
    _nodeTarget() {
        const el = this.selection.length === 1 ? this.selection[0] : null;
        return el?.matches(SHAPES) ? el : null;
    }

    get canEditNodes() { return !!this._nodeTarget(); }

    _loadNodes() {
        this._nodeSel.clear();
        const el = this.mode === "node" ? this._nodeTarget() : null;
        this._subs = el ? parsePathD(this._dOf(el)) : null;
    }

    _dOf(el) {
        if (el.localName === "path") return el.getAttribute("d") || "";
        return shapeToD(el.localName, k => el[k]?.baseVal?.value ?? (parseFloat(el.getAttribute(k)) || 0), el.getAttribute("points") || "");
    }

    /** ノードの変更を図形に書き戻す。基本図形はこの時点で <path> に変える */
    _writeNodes() {
        let el = this._nodeTarget();
        if (el.localName !== "path") {
            const path = this.root.ownerDocument.createElementNS(SVG_NS, "path");
            for (const a of el.attributes) if (!GEOMETRY_ATTRS.includes(a.name)) path.setAttribute(a.name, a.value);
            el.replaceWith(path);
            this.selection = [path];
            el = path;
        }
        el.setAttribute("d", subpathsToD(this._subs));
        this.commit();
    }

    // ── マウス ────────────────────────────────────

    /** 選択枠・ハンドルの上か（ここでは別のレイヤーへ切り替えない） */
    selectionHit(x, y) {
        const b = this.root && this.selection.length ? this.selectionBox() : null, s = this.getScale();
        return !!b && ((x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) || !!this._handleAt(x, y, s));
    }

    /** @returns {boolean} ドラッグを始めたら true */
    onMouseDown(x, y, e) {
        if (!this.root) return false;
        this._endNudge();
        const s = this.getScale(), now = performance.now(), last = this._lastDown;
        // pointerdown の detail は常に 0 なので、ダブルクリックは時刻と距離で判定する
        const double = !!last && now - last.time < DBLCLICK_MS && Math.hypot(x - last.x, y - last.y) <= HIT * s;
        this._lastDown = double ? null : { x, y, time: now };

        if (this.mode === "node" && this._subs) {
            if (this._nodeDown(x, y, s, double, !!e?.shiftKey)) return true;
            const leaf = this.leafAt(x, y);
            if (!leaf && double) { this.setMode("object"); return false; }
            // ドラッグなら囲んだノードを選ぶ。動かさずに離したら、その場所の別の図形に切り替える
            const other = leaf && leaf !== this.selection[0] && leaf.matches(SHAPES) ? leaf : null;
            this._drag = { kind: "marquee", x, y, x1: x, y1: y, other, base: new Set(this._nodeSel) };
            return true;
        }

        const handle = this.selection.length && !double ? this._handleAt(x, y, s) : null;
        if (handle) {
            this._drag = { kind: handle, x, y, box: this.selectionBox(), starts: this._starts() };
            return true;
        }

        const leaf = this.leafAt(x, y);
        if (!leaf) {
            // 選択枠の中なら、すき間をつかんでも動かせる
            const b = this.selectionBox();
            if (!b || x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) {
                if (this.selection.length) this.select([]);
                return false;
            }
        } else if (double && this.selection.length === 1 && this.selection[0].contains(leaf)) {
            // ダブルクリック: グループなら1段潜り、図形ならノード編集へ
            const cur = this.selection[0];
            if (cur.localName === "g") {
                this.scope = cur;
                this.select([this._partOf(leaf)]);
            } else if (cur.matches(SHAPES)) {
                this.setMode("node");
            }
            return false;
        } else {
            const part = e?.ctrlKey || e?.metaKey ? leaf : this._partOf(leaf);
            if (e?.shiftKey) {
                // 複数選択は同じ階層の中だけ（親子を同時に動かすと二重に動くため）
                const same = this.selection.filter(el => el.parentElement === part.parentElement);
                this.select(same.includes(part) ? same.filter(el => el !== part) : [...same, part]);
                if (!this.selection.includes(part)) return false;
            } else if (!this.selection.includes(part)) {
                this.select([part]);
            }
        }
        this._drag = { kind: "move", x, y, box: this.selectionBox(), starts: this._starts() };
        return true;
    }

    onMouseMove(x, y, e) {
        const d = this._drag;
        if (!d) return;
        if (!d.moved) {
            if (Math.hypot(x - d.x, y - d.y) < DRAG_START * this.getScale()) return;
            d.moved = true;
            if (d.kind !== "marquee") this.beginGesture();
        }
        if (d.kind === "marquee") { this._marqueeMove(x, y); return; }
        if (d.kind === "node" || d.kind === "in" || d.kind === "out") { this._nodeMove(x, y, e); return; }
        const b = d.box;
        if (!b) return;
        const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
        let A = new DOMMatrix();
        if (d.kind === "move") {
            let dx = x - d.x, dy = y - d.y;
            if (e?.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
            A = A.translate(dx, dy);
        } else if (d.kind === "rotate") {
            let deg = (Math.atan2(y - cy, x - cx) - Math.atan2(d.y - cy, d.x - cx)) * 180 / Math.PI;
            if (e?.shiftKey) deg = Math.round(deg / 15) * 15;
            A = A.translate(cx, cy).rotate(deg).translate(-cx, -cy);
        } else {
            const left = d.kind.includes("l"), top = d.kind.includes("t");
            const ax = left ? b.x1 : b.x0, ay = top ? b.y1 : b.y0, w = (left ? b.x0 : b.x1) - ax, h = (top ? b.y0 : b.y1) - ay;
            const limit = (v) => Math.abs(v) < 0.01 ? 0.01 * (Math.sign(v) || 1) : v; // 0 倍にすると元に戻せない
            let sx = Math.abs(w) < 1e-6 ? 1 : limit((w + x - d.x) / w), sy = Math.abs(h) < 1e-6 ? 1 : limit((h + y - d.y) / h);
            if (!e?.shiftKey) sx = sy = Math.abs(w) > Math.abs(h) ? sx : sy; // 既定は縦横比を保つ。Shift で自由変形
            A = A.translate(ax, ay).scale(sx, sy).translate(-ax, -ay);
        }
        for (const s of d.starts) this._applyDoc(s, A);
        this.commit();
    }

    onMouseUp() {
        const d = this._drag;
        this._drag = null;
        if (d?.kind === "marquee") {
            if (d.moved) { this._lastDown = null; this.onStateChange?.(); }
            else if (d.other) { this.select([d.other]); return; }
        } else if (d?.moved) {
            this.endGesture();
        } else if (d?.only) {
            // 複数選択中のノードを動かさずにクリックしただけなら、そのノードだけにする
            this._nodeSel = new Set([d.only]);
            this.onStateChange?.();
        }
        this.render();
    }

    _handles(box, s) {
        return {
            tl: [box.x0, box.y0], tr: [box.x1, box.y0], br: [box.x1, box.y1], bl: [box.x0, box.y1],
            rotate: [(box.x0 + box.x1) / 2, box.y0 - ROTATE_DIST * s],
        };
    }

    _handleAt(x, y, s) {
        const box = this.selectionBox();
        if (!box) return null;
        for (const [k, [hx, hy]] of Object.entries(this._handles(box, s))) if (Math.hypot(x - hx, y - hy) <= HIT * s) return k;
        return null;
    }

    // ── ノード編集 ────────────────────────────────

    get nodeCount() { return this._nodeSel.size; }

    /** 1つだけ選んでいるときのノード（ハンドルを出して編集できるのはこのときだけ） */
    selectedNode() {
        return this._nodeSel.size === 1 ? [...this._nodeSel][0] : null;
    }

    _marqueeMove(x, y) {
        const d = this._drag, m = this._docMatrix(this.selection[0]);
        d.x1 = x; d.y1 = y;
        const x0 = Math.min(d.x, x), x1 = Math.max(d.x, x), y0 = Math.min(d.y, y), y1 = Math.max(d.y, y);
        this._nodeSel = new Set(d.base); // 始点で Shift を押していなければ base は空
        for (const { nodes } of this._subs) for (const n of nodes) {
            const q = mapPoint(m, n.x, n.y);
            if (q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1) this._nodeSel.add(n);
        }
        this.render();
    }

    _nodeDown(x, y, s, double, shift) {
        const m = this._docMatrix(this.selection[0]), inv = m.inverse(), p = mapPoint(inv, x, y);
        const dist = (px, py) => { const q = mapPoint(m, px, py); return Math.hypot(q.x - x, q.y - y); };
        const start = (drag) => {
            this._drag = drag && { ...drag, x, y, inv };
            this.render();
            this.onStateChange?.();
            return true;
        };
        const sel = this.selectedNode();
        if (sel) {
            for (const k of ["out", "in"]) {
                if (!sel[k + "Dx"] && !sel[k + "Dy"]) continue;
                const dh = dist(sel.x + sel[k + "Dx"], sel.y + sel[k + "Dy"]);
                // ハンドルが短いときはノード本体を優先
                if (dh <= HIT * s && dh < dist(sel.x, sel.y)) {
                    return start({ kind: k, dx: sel.x + sel[k + "Dx"] - p.x, dy: sel.y + sel[k + "Dy"] - p.y });
                }
            }
        }
        let best = null;
        for (const { nodes } of this._subs) for (const n of nodes) {
            const d = dist(n.x, n.y);
            if (d <= HIT * s && (!best || d < best.d)) best = { d, n };
        }
        if (best) {
            const on = this._nodeSel.has(best.n);
            if (shift && on) { this._nodeSel.delete(best.n); return start(null); }
            if (!shift && !on) this._nodeSel.clear();
            this._nodeSel.add(best.n);
            return start({
                kind: "node", only: shift ? null : best.n, px: p.x, py: p.y,
                starts: [...this._nodeSel].map(n => ({ n, x: n.x, y: n.y })),
            });
        }

        if (double) {
            // 線の上をダブルクリック → ノードを追加
            const k = Math.hypot(m.a, m.b) || 1;
            let near = null;
            this._subs.forEach((sub, si) => {
                const c = closestOnSubpath(sub, p.x, p.y);
                if (c.distance * k <= HIT * s && (!near || c.distance < near.distance)) near = { ...c, si };
            });
            if (near) {
                this.beginGesture();
                const nodes = this._subs[near.si].nodes, index = insertNode(nodes, near.index, near.t);
                // 直線の途中に足したノードは角にする（線上に残ったハンドルも消す）
                const n = nodes[index], a = nodes[index - 1], b = nodes[(index + 1) % nodes.length];
                if (isStraight(a, n, b)) {
                    for (const [q, side] of [[a, "out"], [n, "in"], [n, "out"], [b, "in"]]) q[side + "Dx"] = q[side + "Dy"] = 0;
                }
                n.smooth = isSmooth(n);
                this._nodeSel = new Set([n]);
                this._writeNodes();
                this.endGesture();
                return true;
            }
        }
        if (!shift && this._nodeSel.size) {
            this._nodeSel.clear();
            this.render();
            this.onStateChange?.();
        }
        return false;
    }

    _nodeMove(x, y, e) {
        const d = this._drag, p = mapPoint(d.inv, x, y);
        if (d.kind === "node") {
            for (const o of d.starts) { o.n.x = o.x + p.x - d.px; o.n.y = o.y + p.y - d.py; }
        } else {
            const n = this.selectedNode(), px = p.x + d.dx, py = p.y + d.dy;
            const side = d.kind, other = side === "in" ? "out" : "in";
            if (e?.altKey) n.smooth = false; // Alt: 反対側と連動させず角にする
            const dx = px - n.x, dy = py - n.y, len = Math.hypot(dx, dy);
            n[side + "Dx"] = dx; n[side + "Dy"] = dy;
            if (n.smooth && len > 1e-4) {
                const o = Math.hypot(n[other + "Dx"], n[other + "Dy"]);
                n[other + "Dx"] = -dx / len * o; n[other + "Dy"] = -dy / len * o;
            }
        }
        this._writeNodes();
    }

    /** 選択中のノードを 角 ⇄ 滑らか に切り替える。複数のときは、すべて滑らかなら角に、そうでなければ滑らかに揃える */
    toggleSmooth() {
        if (!this._nodeSel.size) return;
        const smooth = ![...this._nodeSel].every(n => n.smooth);
        this._endNudge();
        this.beginGesture();
        for (const { nodes, closed } of this._subs) nodes.forEach((n, i) => {
            if (!this._nodeSel.has(n) || n.smooth === smooth) return;
            n.smooth = smooth;
            if (!smooth) { n.inDx = n.inDy = n.outDx = n.outDy = 0; return; }
            // 前後のノードを結ぶ向きに、それぞれの距離の 1/3 のハンドルを出す
            const a = nodes[i - 1] ?? (closed ? nodes[nodes.length - 1] : n), b = nodes[i + 1] ?? (closed ? nodes[0] : n);
            const len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
            const la = Math.hypot(n.x - a.x, n.y - a.y) / 3, lb = Math.hypot(b.x - n.x, b.y - n.y) / 3;
            n.inDx = -ux * la; n.inDy = -uy * la; n.outDx = ux * lb; n.outDy = uy * lb;
        });
        this._writeNodes();
        this.endGesture();
    }

    /** 選択中のノードをすべて削除する */
    deleteNode() {
        if (!this._nodeSel.size) return;
        // ノードが1つ以下になった線は消す
        const left = this._subs.map(sub => ({ sub, nodes: sub.nodes.filter(n => !this._nodeSel.has(n)) })).filter(o => o.nodes.length >= 2);
        if (!left.length) { this.remove(); return; } // 図形が消えるなら部品ごと削除
        this._endNudge();
        this.beginGesture();
        this._subs = left.map(({ sub, nodes }) => ({ ...sub, nodes }));
        this._nodeSel.clear();
        this._writeNodes();
        this.endGesture();
    }

    // ── 部品の操作 ────────────────────────────────

    /** 選択中の部品を削除する。空のレイヤーになるときは何もしない */
    remove() {
        if (!this.selection.length) return;
        const left = [...this.root.querySelectorAll(LEAF_SELECTOR)]
            .some(l => !l.closest(NON_RENDERED) && !this.selection.some(s => s.contains(l)));
        if (!left) { this.onMessage?.("cantEmpty"); return; }
        this.edit(() => {
            this.selection.forEach(e => e.remove());
            this.selection = [];
            while (this.scope !== this.root && !childParts(this.scope).length) {
                const empty = this.scope;
                this.scope = empty.parentElement;
                empty.remove();
            }
            if (this.mode === "node") this.mode = "object";
            this._loadNodes();
        });
    }

    duplicate() {
        if (!this.selection.length) return;
        this.edit(() => {
            const k = 10 * this.getScale(), shift = new DOMMatrix().translate(k, k);
            const order = this._ordered();
            let after = order[order.length - 1];
            this.selection = order.map(el => {
                const c = el.cloneNode(true), own = ownMatrix(el), parent = this._docMatrix(el.parentElement);
                for (const e of [c, ...c.querySelectorAll("[id]")]) {
                    if (!e.hasAttribute("id")) continue;
                    if (!e.hasAttribute("data-name")) e.setAttribute("data-name", e.getAttribute("id"));
                    e.removeAttribute("id");
                }
                after.after(c);
                after = c;
                this._applyDoc({ el: c, own, parent }, shift);
                return c;
            });
            this._loadNodes();
        });
    }

    /** 選択中の部品を重なり順（下から）に並べたもの */
    _ordered() {
        return childParts(this.selection[0].parentElement).filter(e => this.selection.includes(e));
    }

    /** 重なり順を1つ上(+1)／下(-1)へ */
    reorder(dir) {
        if (!this.selection.length) return;
        const list = this._ordered(), sib = childParts(list[0].parentElement);
        const edge = sib[sib.indexOf(dir > 0 ? list[list.length - 1] : list[0]) + dir];
        if (!edge) return;
        this.edit(() => { if (dir > 0) edge.after(...list); else edge.before(...list); });
    }

    group() {
        if (!this.selection.length) return;
        this.edit(() => {
            const list = this._ordered();
            const g = this.root.ownerDocument.createElementNS(SVG_NS, "g");
            g.setAttribute("data-name", this.groupName());
            list[list.length - 1].after(g);
            g.append(...list);
            this.selection = [g];
            this.mode = "object";
            this._loadNodes();
        });
    }

    /** 切り抜き・マスク・フィルターの付いたグループは、見た目が変わるので解除しない */
    ungroup() {
        const groups = this.selection.filter(e => e.localName === "g");
        if (!groups.length) return;
        if (groups.some(g => ["clip-path", "mask", "filter"].some(a => g.hasAttribute(a) || g.style.getPropertyValue(a)) || g.style.mixBlendMode)) {
            this.onMessage?.("cantUngroup");
            return;
        }
        this.edit(() => {
            const out = [];
            for (const g of groups) {
                const gm = ownMatrix(g), kids = [...g.children].filter(c => !["title", "desc"].includes(c.localName));
                const own = [...g.attributes].filter(a => !["id", "data-name", "transform", "opacity", "display", "class", "style"].includes(a.name));
                const op = parseFloat(g.getAttribute("opacity") ?? g.style.opacity);
                for (const c of kids) {
                    if (c.matches(NON_RENDERED)) continue;
                    if (g.hasAttribute("transform")) c.setAttribute("transform", matrixAttr(gm.multiply(ownMatrix(c))));
                    const free = (p) => !c.hasAttribute(p) && !c.style.getPropertyValue(p);
                    for (const p of g.style) if (p !== "opacity" && free(p)) c.style.setProperty(p, g.style.getPropertyValue(p));
                    for (const a of own) if (free(a.name)) c.setAttribute(a.name, a.value);
                    if (op < 1) c.setAttribute("opacity", op * parseFloat(c.getAttribute("opacity") ?? (c.style.opacity || 1)));
                    if (g.getAttribute("display") === "none") c.setAttribute("display", "none");
                    out.push(c);
                }
                g.replaceWith(...kids);
            }
            this.selection = [...this.selection.filter(e => !groups.includes(e)), ...out];
            this._loadNodes();
        });
    }

    toggleHidden(el) {
        this.edit(() => {
            if (el.getAttribute("display") === "none") el.removeAttribute("display");
            else el.setAttribute("display", "none");
        });
    }

    rename(el, name) {
        this.edit(() => el.setAttribute("data-name", name));
    }

    /** 矢印キーでの移動。続けて押している間は1回の操作としてまとめる */
    nudge(dx, dy) {
        const node = this.mode === "node";
        if (node ? !this._nodeSel.size : !this.selection.length) return;
        this.beginGesture();
        if (node) {
            const inv = this._docMatrix(this.selection[0]).inverse();
            for (const n of this._nodeSel) { n.x += inv.a * dx + inv.c * dy; n.y += inv.b * dx + inv.d * dy; }
            this._writeNodes();
        } else {
            const A = new DOMMatrix().translate(dx, dy);
            for (const s of this._starts()) this._applyDoc(s, A);
            this.commit();
        }
        clearTimeout(this._nudgeTimer);
        this._nudgeTimer = setTimeout(() => this._endNudge(), 600);
    }

    _endNudge() {
        if (!this._nudgeTimer) return;
        clearTimeout(this._nudgeTimer);
        this._nudgeTimer = null;
        this.endGesture();
    }

    // ── 色と線 ────────────────────────────────────

    _leaves() {
        return this.selection.flatMap(e => e.matches(LEAF_SELECTOR) ? [e] : [...e.querySelectorAll(LEAF_SELECTOR)]);
    }

    /** 選択中の部品の見た目。値が混ざっている項目は mixed が true */
    style() {
        const leaves = this._leaves().filter(e => e.localName !== "image");
        if (!this.selection.length) return null;
        const read = (fn) => {
            const vals = [...new Set(leaves.map(e => fn(getComputedStyle(e))))];
            return { value: vals[0], mixed: vals.length > 1 };
        };
        const first = this.selection[0];
        return {
            paintable:   leaves.length > 0,
            fill:        read(c => c.fill),
            stroke:      read(c => c.stroke),
            strokeWidth: read(c => parseFloat(c.strokeWidth) || 0),
            opacity:     parseFloat(first.getAttribute("opacity") ?? (first.style.opacity || 1)),
            text:        this.selection.length === 1 && first.localName === "text" && !first.children.length ? first.textContent : null,
        };
    }

    /**
     * 塗り・線を変える。複数の図形があるときは、その種類の塗り（線）を持つ図形だけを変える
     * （線だけの図形まで塗りつぶさないため）。どれも持っていなければ全部に付ける。
     * 以下の set* は beginGesture() / endGesture() で挟んで使う
     */
    setPaint(prop, value) {
        const leaves = this._leaves().filter(e => e.localName !== "image");
        const having = leaves.filter(e => getComputedStyle(e)[prop === "fill" ? "fill" : "stroke"] !== "none");
        for (const e of having.length ? having : leaves) {
            e.style.removeProperty(prop);
            dropEmptyStyle(e);
            e.setAttribute(prop, value);
        }
        this.commit();
    }

    setOpacity(v) {
        for (const e of this.selection) {
            e.style.removeProperty("opacity");
            dropEmptyStyle(e);
            e.setAttribute("opacity", v);
        }
        this.commit();
    }

    setText(v) {
        this.selection[0].textContent = v;
        this.commit();
    }

    // ── キーボード ────────────────────────────────

    /** @returns {boolean} 処理したら true */
    onKeyDown(e) {
        if (!this.root || this._drag) return false;
        const ctrl = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
        if (key === "escape") {
            if (this.mode === "node") this.setMode("object");
            else if (this.scope !== this.root && this.scope !== topScope(this.root)) this.select([this.scope]);
            else if (this.selection.length) this.select([]);
            return true;
        }
        if (!this.selection.length) return false;
        if (key === "delete" || key === "backspace") {
            if (this.mode === "node") this.deleteNode(); else this.remove();
            return true;
        }
        if (key === "c" && !ctrl && !e.altKey && !e.shiftKey && this.mode === "node") {
            if (!e.repeat) this.toggleSmooth(); // 押しっぱなしで行き来しないように
            return true;
        }
        if (ctrl && key === "d") { this.duplicate(); return true; }
        if (ctrl && key === "g") { if (e.shiftKey) this.ungroup(); else this.group(); return true; }
        const arrow = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
        if (arrow && (this.mode === "object" || this._nodeSel.size)) {
            const k = e.shiftKey ? 10 : 1;
            this.nudge(arrow[0] * k, arrow[1] * k);
            return true;
        }
        return false;
    }

    // ── 表示 ──────────────────────────────────────

    _clear() {
        this.beginHud();
    }

    _tracePath(ctx, subs, m) {
        const pt = (x, y) => { const p = mapPoint(m, x, y); return [p.x, p.y]; };
        for (const { nodes, closed } of subs) {
            ctx.moveTo(...pt(nodes[0].x, nodes[0].y));
            for (let i = 0; i < (closed ? nodes.length : nodes.length - 1); i++) {
                const a = nodes[i], b = nodes[(i + 1) % nodes.length];
                ctx.bezierCurveTo(...pt(a.x + a.outDx, a.y + a.outDy), ...pt(b.x + b.inDx, b.y + b.inDy), ...pt(b.x, b.y));
            }
            if (closed) ctx.closePath();
        }
    }

    render() {
        const ctx = this.beginHud();
        if (!ctx || !this.root || !this.selection.length) return;
        const s = this.getScale(), nodes = this.mode === "node" && this._subs;
        ctx.save();

        // 選んだ図形の輪郭（図形が多いグループは枠だけ）
        const leaves = this._leaves().filter(e => e.matches(SHAPES) && isRendered(e));
        if (leaves.length <= 60) {
            ctx.beginPath();
            for (const e of leaves) this._tracePath(ctx, nodes || parsePathD(this._dOf(e)), this._docMatrix(e));
            ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.lineWidth = 3 * s; ctx.stroke();
            ctx.strokeStyle = "#35c4ff"; ctx.lineWidth = 1.25 * s; ctx.stroke();
        }

        const box = nodes ? null : this.selectionBox();
        if (nodes) this._renderNodes(ctx, s);
        else if (box) {
            const h = this._handles(box, s);
            ctx.strokeStyle = "#35c4ff"; ctx.lineWidth = s;
            ctx.setLineDash([5 * s, 3 * s]);
            ctx.strokeRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(h.rotate[0], box.y0); ctx.lineTo(...h.rotate);
            ctx.stroke();
            ctx.fillStyle = "#fff";
            for (const [k, [hx, hy]] of Object.entries(h)) {
                ctx.beginPath();
                if (k === "rotate") ctx.arc(hx, hy, HANDLE * s, 0, Math.PI * 2);
                else ctx.rect(hx - HANDLE * s, hy - HANDLE * s, HANDLE * 2 * s, HANDLE * 2 * s);
                ctx.fill(); ctx.stroke();
            }
        }
        ctx.restore();
    }

    _renderNodes(ctx, s) {
        const m = this._docMatrix(this.selection[0]), sel = this.selectedNode();
        ctx.lineWidth = s;
        ctx.strokeStyle = "rgba(0,0,0,0.7)";
        // 角のノードは四角、滑らかなノードは丸
        const dot = (x, y, r, color, square) => {
            const p = mapPoint(m, x, y);
            ctx.beginPath();
            if (square) ctx.rect(p.x - r * s, p.y - r * s, r * 2 * s, r * 2 * s); else ctx.arc(p.x, p.y, r * s, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill(); ctx.stroke();
        };
        for (const { nodes } of this._subs) for (const n of nodes) if (!this._nodeSel.has(n)) dot(n.x, n.y, 4, "#fff", !n.smooth);
        if (!sel) for (const n of this._nodeSel) dot(n.x, n.y, 5, "#ff5050", !n.smooth);
        const d = this._drag;
        if (d?.kind === "marquee" && d.moved) {
            const box = [Math.min(d.x, d.x1), Math.min(d.y, d.y1), Math.abs(d.x1 - d.x), Math.abs(d.y1 - d.y)];
            ctx.fillStyle = "rgba(53,196,255,0.15)"; ctx.fillRect(...box);
            ctx.strokeStyle = "#35c4ff"; ctx.setLineDash([4 * s, 3 * s]); ctx.strokeRect(...box); ctx.setLineDash([]);
        }
        if (!sel) return;
        for (const k of ["in", "out"]) {
            const dx = sel[k + "Dx"], dy = sel[k + "Dy"];
            if (!dx && !dy) continue;
            const a = mapPoint(m, sel.x, sel.y), b = mapPoint(m, sel.x + dx, sel.y + dy);
            ctx.strokeStyle = "#ff5050";
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
            ctx.strokeStyle = "rgba(0,0,0,0.7)";
            dot(sel.x + dx, sel.y + dy, 4, "#ff9696");
        }
        dot(sel.x, sel.y, 5.5, "#ff5050", !sel.smooth);
    }
}

/** a → n → b がほぼ一直線で、ハンドルもその線上にあるか（直線に足したノードの判定） */
function isStraight(a, n, b) {
    const ux = b.x - a.x, uy = b.y - a.y, len = Math.hypot(ux, uy) || 1;
    const off = (x, y) => Math.abs((x - a.x) * uy - (y - a.y) * ux) / len;
    const eps = len * 1e-4 + 1e-6;
    return [[n.x, n.y], [a.x + a.outDx, a.y + a.outDy], [n.x + n.inDx, n.y + n.inDy], [n.x + n.outDx, n.y + n.outDy], [b.x + b.inDx, b.y + b.inDy]]
        .every(([x, y]) => off(x, y) <= eps);
}
