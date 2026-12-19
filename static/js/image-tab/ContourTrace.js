import {
    DEFAULT_EXTRACTION, DEFAULT_REFINEMENT,
    extractPaths, refitPath, closestOnPath, insertNode, addToCanvasPath,
} from "./contour.js";

const HIT_RADIUS   = 8;   // 画面 px
const DBLCLICK_MS  = 400;

/**
 * Mask > Vector の「輪郭抽出」モード。抽出したパスの保持・編集・表示を受け持つ
 * （comfyui-mask-editor-one の ContourTrace.js を Image タブ向けに変更したもの）。
 * パスはドキュメント座標で持ち、マスクに塗る・切り抜く・書き出す処理は ImageTab 側が行う。
 */
export class ContourTrace {
    constructor() {
        this.extraction = { ...DEFAULT_EXTRACTION };
        this.refinement = { ...DEFAULT_REFINEMENT };
        this.paths      = [];
        this.status     = "idle";    // "idle" | "done" | "empty" | "noImage" | "noMask"
        this.picking    = false;     // 次のクリックで背景色を拾う
        this._path      = null;      // 選択中のパス
        this._node      = -1;        // 選択中のノード番号
        this._drag      = null;      // { kind: "node" | "in" | "out", dx, dy }
        this._lastDown  = null;      // ダブルクリック判定用 { x, y, time }
        this._timer     = null;
        this._pending   = null;      // "extract" | "refit"

        // ImageTab から差し込む
        this.getImageData  = () => null; // 対象画像（ドキュメントサイズ）の ImageData
        this.getMaskData   = () => null; // マスクレイヤー（ドキュメントサイズ）の ImageData
        this.onRender      = null;       // 線・ノードの再描画
        this.onCommit      = null;       // Enter キー
        this.onStateChange = null;       // パネルの表示更新
    }

    get dragging()     { return !!this._drag; }
    get hasSelection() { return !!this._path; }

    reset() {
        this._cancelPending();
        this.paths   = [];
        this.status  = "idle";
        this.picking = false;
        this._select(null);
        this._changed();
    }

    // ── 抽出・整形 ────────────────────────────────

    extract() {
        this._cancelPending();
        const fromMask = this.extraction.source === "mask";
        const src = fromMask ? this.getMaskData() : this.getImageData();
        this.paths  = src ? extractPaths(src, this.extraction, this.refinement) : [];
        this.status = !src ? (fromMask ? "noMask" : "noImage") : this.paths.length ? "done" : "empty";
        this._select(this.paths[0] ?? null);
        this._changed();
    }

    /** スライダー操作を間引いて反映する。一度も抽出していなければ何もしない */
    schedule(kind) {
        if (this.status === "idle") return;
        if (this._pending !== "extract") this._pending = kind;
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this.flush(), 60);
    }

    _cancelPending() {
        clearTimeout(this._timer);
        this._timer = this._pending = null;
    }

    /** 間引き中の変更をすぐ反映する（確定・書き出し・編集の前に呼ぶ） */
    flush() {
        const kind = this._pending;
        this._cancelPending();
        if (kind === "extract") {
            this.extract();
        } else if (kind === "refit") {
            const sel  = this.paths.indexOf(this._path);
            this.paths = this.paths.map(p => refitPath(p, this.refinement));
            this._select(this.paths[sel] ?? null);
            this._changed();
        }
    }

    /** 現在のパスで ctx を塗る（evenodd。ctx はドキュメント座標であること） */
    fill(ctx) {
        ctx.beginPath();
        for (const p of this.paths) addToCanvasPath(ctx, p.nodes);
        ctx.fill("evenodd");
    }

    // ── 編集 ──────────────────────────────────────

    deletePath() {
        this.flush();
        if (!this._path) return;
        this.paths = this.paths.filter(p => p !== this._path);
        if (this.paths.length === 0) this.status = "empty";
        this._select(this.paths[0] ?? null);
        this._changed();
    }

    _deleteNode() {
        if (this._node < 0 || this._path.nodes.length <= 3) return;
        this._path.nodes.splice(this._node, 1);
        this._path.edited = true;
        this._select(this._path);
        this._changed();
    }

    _select(path, node = -1) {
        this._path = path;
        this._node = node;
        this._drag = null;
    }

    /** 選択中のノードのハンドル → 選択中のパスのノードの順に当たり判定 */
    _hit(x, y, radius) {
        if (!this._path) return null;
        const nodes = this._path.nodes;
        const sel   = nodes[this._node];
        if (sel) {
            for (const kind of ["out", "in"]) {
                const d = Math.hypot(sel.x + sel[kind + "Dx"] - x, sel.y + sel[kind + "Dy"] - y);
                // ハンドルが短いときはノード本体を優先
                if (d <= radius && d < Math.hypot(sel.x - x, sel.y - y)) return { kind, index: this._node };
            }
        }
        let best = null, bestD = radius;
        nodes.forEach((n, index) => {
            const d = Math.hypot(n.x - x, n.y - y);
            if (d <= bestD) { bestD = d; best = { kind: "node", index }; }
        });
        return best;
    }

    /**
     * @param {number} scale 画面 1px がドキュメントの何 px か
     * @returns {boolean} ドラッグを始めたら true
     */
    onMouseDown(x, y, scale) {
        if (this.picking) {
            this._pickColor(x, y);
            return false;
        }
        this.flush(); // 間引き中の変更を先に反映（古いパスを編集しないように）
        const radius = HIT_RADIUS * scale;

        // pointerdown の detail は常に 0 なので、ダブルクリックは時刻と距離で判定する
        const now    = performance.now();
        const last   = this._lastDown;
        const double = !!last && now - last.time < DBLCLICK_MS && Math.hypot(x - last.x, y - last.y) <= radius;
        this._lastDown = double ? null : { x, y, time: now };

        let hit = this._hit(x, y, radius);
        if (!hit) {
            let near = null;
            for (const path of this.paths) {
                const c = closestOnPath(path.nodes, x, y);
                if (c.distance <= radius && (!near || c.distance < near.distance)) near = { ...c, path };
            }
            if (near && near.path === this._path && double) {
                // 選択中のパスの線上をダブルクリック → ノード追加
                hit = { kind: "node", index: insertNode(this._path.nodes, near.index, near.t) };
                this._path.edited = true;
            } else if (near && near.path !== this._path) {
                this._select(near.path);
                hit = this._hit(x, y, radius);
            }
        }

        if (hit) {
            const n = this._path.nodes[hit.index];
            const px = hit.kind === "node" ? n.x : n.x + n[hit.kind + "Dx"];
            const py = hit.kind === "node" ? n.y : n.y + n[hit.kind + "Dy"];
            this._node = hit.index;
            this._drag = { kind: hit.kind, dx: px - x, dy: py - y };
        } else {
            this._node = -1;
        }
        this._changed();
        return this.dragging;
    }

    onMouseMove(x, y, altKey) {
        if (!this._drag) return;
        const n  = this._path.nodes[this._node];
        const px = x + this._drag.dx, py = y + this._drag.dy;
        if (this._drag.kind === "node") {
            n.x = px;
            n.y = py;
        } else {
            const side = this._drag.kind, other = side === "in" ? "out" : "in";
            if (altKey) n.smooth = false; // Alt: 反対側と連動させず角にする
            const dx = px - n.x, dy = py - n.y;
            n[side + "Dx"] = dx;
            n[side + "Dy"] = dy;
            const len = Math.hypot(dx, dy);
            if (n.smooth && len > 1e-4) {
                const olen = Math.hypot(n[other + "Dx"], n[other + "Dy"]);
                n[other + "Dx"] = -dx / len * olen;
                n[other + "Dy"] = -dy / len * olen;
            }
        }
        this._path.edited = true;
        this.onRender?.();
    }

    onMouseUp() {
        this._drag = null;
    }

    onKeyDown(e) {
        if (e.key === "Escape") {
            e.preventDefault();
            this.reset();
        } else if (e.key === "Enter" && this.paths.length) {
            e.preventDefault();
            this.onCommit?.();
        } else if ((e.key === "Backspace" || e.key === "Delete") && this._path && !this._drag) {
            e.preventDefault();
            if (e.shiftKey) this.deletePath();
            else this._deleteNode();
        }
    }

    _pickColor(x, y) {
        const src = this.getImageData();
        this.picking = false;
        if (src) {
            const px = Math.max(0, Math.min(src.width  - 1, Math.floor(x)));
            const py = Math.max(0, Math.min(src.height - 1, Math.floor(y)));
            const p  = (py * src.width + px) * 4;
            this.extraction.spotColor = [src.data[p], src.data[p + 1], src.data[p + 2]];
        }
        this.extract();
    }

    // ── 描画 ──────────────────────────────────────

    _changed() {
        this.onRender?.();
        this.onStateChange?.();
    }

    /** @param {number} s 画面 1px がドキュメントの何 px か（ズームしても線と点の見た目の大きさを保つ） */
    render(ctx, s) {
        ctx.save();
        for (const p of this.paths) {
            const active = p === this._path;
            ctx.beginPath();
            addToCanvasPath(ctx, p.nodes);
            ctx.lineWidth   = (active ? 3.5 : 3) * s;
            ctx.strokeStyle = "rgba(0, 0, 0, 0.5)";
            ctx.stroke();
            ctx.lineWidth   = (active ? 2 : 1.5) * s;
            ctx.strokeStyle = active ? "rgba(255, 210, 40, 1)"
                : p.isHole ? "rgba(255, 130, 200, 0.9)" : "rgba(80, 200, 255, 0.9)";
            ctx.stroke();
        }

        if (this._path) {
            const dot = (x, y, r, color) => {
                ctx.beginPath();
                ctx.arc(x, y, r * s, 0, Math.PI * 2);
                ctx.fillStyle   = color;
                ctx.strokeStyle = "rgba(0, 0, 0, 0.7)";
                ctx.fill();
                ctx.stroke();
            };
            ctx.lineWidth = s;
            for (const n of this._path.nodes) dot(n.x, n.y, 4, "rgba(255, 255, 255, 0.95)");

            const sel = this._path.nodes[this._node];
            if (sel) {
                for (const k of ["in", "out"]) {
                    const dx = sel[k + "Dx"], dy = sel[k + "Dy"];
                    if (!dx && !dy) continue;
                    ctx.strokeStyle = "rgba(255, 80, 80, 0.9)";
                    ctx.beginPath();
                    ctx.moveTo(sel.x, sel.y);
                    ctx.lineTo(sel.x + dx, sel.y + dy);
                    ctx.stroke();
                    dot(sel.x + dx, sel.y + dy, 4, "rgba(255, 150, 150, 1)");
                }
                dot(sel.x, sel.y, 5.5, "rgba(255, 80, 80, 1)");
            }
        }
        ctx.restore();
    }
}
