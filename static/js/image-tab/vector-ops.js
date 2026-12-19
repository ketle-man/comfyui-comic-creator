/**
 * ImageTab のベクターレイヤー関連のメソッド（image-tab.js で ImageTab.prototype に混ぜ込む）。
 * this は ImageTab。SVG そのものの処理は vector-doc.js、部品・ノードの編集は VectorTool.js にある。
 */
import { Layer } from "./LayerManager.js";
import {
    normalizeSvg, viewBoxOf, userToDoc, mapPoint, splitSvg, mergeVectorLayers, stripWhiteBackdrop, contourToSvg,
} from "./vector-doc.js";
import { VectorTool } from "./VectorTool.js";
import { buildVectorPanel, DEFAULT_VECTORIZE, VECTORIZE_PRESETS } from "./VectorPanel.js";
import { unlimitedSvgStatus, imageToSvg } from "../unlimited-svg-client.js";
import { prepareVramForGeneration } from "../vram-prepare.js";

const tr = (key, ...args) => window.t("image.vector." + key, ...args);
const MAX_SPLIT = 60;       // これ以上の枚数にはレイヤーを分けない（一覧が使いものにならなくなる）
const MODEL_SIDE = 2048;    // モデルが見る画像の一辺

export const vectorOps = {
    _initVector() {
        const tool = this._vectorTool = new VectorTool();
        this._vectorize       = { ...DEFAULT_VECTORIZE };
        this._vectorizeStatus = null;   // 使えるノードパック（未確認なら null）
        this._vectorizeRun    = null;   // 変換中 { abort, seconds, tokens, timer }
        this._vectorPanel     = null;
        tool.getScale      = () => 1 / this._zoom;
        tool.beginHud      = () => this._beginHud();
        tool.groupName     = () => tr("groupName");
        tool.onBeforeEdit  = () => this._saveUndo();
        tool.onEdited      = layer => this._vectorRender(layer);
        tool.onStateChange = () => this._vectorPanel?.refresh();
        tool.onMessage     = key => this._toast(tr("msg." + key), "info");
    },

    // ── 編集表示の層（HUD） ───────────────────────
    // 輪郭線・ノードを絵と同じ canvas に描くと、拡大表示で一緒に引き伸ばされてぼやける。
    // そこで表示域と同じ大きさ・画面の解像度の canvas を重ね、ズームとパンは描画側の変換で掛ける。

    /** HUD を消し、ドキュメント座標で描ける ctx を返す */
    _beginHud() {
        const wrap = document.getElementById("ie-canvas-wrap");
        if (!wrap) return null;
        if (!this._hud?.isConnected) {
            this._hud = document.createElement("canvas");
            this._hud.id = "ie-canvas-hud";
            wrap.append(this._hud);
        }
        const c = this._hud, dpr = window.devicePixelRatio || 1;
        const w = Math.round(wrap.clientWidth * dpr), h = Math.round(wrap.clientHeight * dpr);
        if (c.width !== w || c.height !== h) {
            c.width  = w;
            c.height = h;
            c.style.width  = wrap.clientWidth + "px";
            c.style.height = wrap.clientHeight + "px";
        }
        const ctx = c.getContext("2d"), view = this._viewOffset || { x: 0, y: 0 };
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const k = dpr * this._zoom;
        ctx.setTransform(k, 0, 0, k, view.x * dpr, view.y * dpr);
        return ctx;
    },

    /** ズーム・パンのたびに、使用中のツールの編集表示を描き直す */
    _refreshHud() {
        if (this._activeTool === "vector") this._vectorTool.render();
        else if (this._maskVectorTool?.method === "trace") this._maskVectorTool._renderPreview();
    },

    // ── ツールの切り替え ──────────────────────────

    _vectorActivate() {
        const overlay = document.getElementById("ie-canvas-select-overlay");
        this._selectTool?.clearSelection();
        if (overlay) { overlay.style.pointerEvents = "auto"; overlay.style.cursor = "default"; }
        this._vectorOpenActive();
    },

    _vectorDeactivate() {
        this._vectorTool.close();
        const overlay = document.getElementById("ie-canvas-select-overlay");
        if (overlay) overlay.style.pointerEvents = "none";
        const partsPane = document.getElementById("ie-vec-parts-pane");
        if (partsPane) partsPane.style.display = "none";
        this._vectorPanel = null;
    },

    /** アクティブなレイヤーを編集対象にする（ベクターでなければ何も開かない） */
    _vectorOpenActive() {
        this._vectorTool.open(this._layerMgr?.activeLayer);
        this._vectorPanel?.refresh();
        this._vectorPanel?.refreshConvert();
    },

    _renderVectorPanel() {
        const pane = document.getElementById("ie-props-pane"), body = document.getElementById("ie-props-body");
        const title = document.getElementById("ie-props-title");
        const partsPane = document.getElementById("ie-vec-parts-pane"), partsBody = document.getElementById("ie-vec-parts-body");
        if (!pane || !body || !partsPane || !partsBody) return;
        pane.style.display = partsPane.style.display = "flex";
        if (title) title.textContent = "Vector";
        body.innerHTML = "";
        this._vectorPanel = buildVectorPanel(body, partsBody, {
            tool: this._vectorTool, conv: this._vectorize,
            targets:    () => this._traceTargets(),
            status:     () => this._vectorizeStatus,
            running:    () => this._vectorizeRun,
            onOpenFile: file => this._loadFile(file),
            onConvert:  () => this._vectorConvert(),
            onCancel:   () => this._vectorizeRun?.abort.abort(),
            onSplit:    () => this._vectorSplit(),
            onCode:     () => this._vectorEditCode(),
            onRaster:   () => this._vectorRasterize(),
            onSave:     () => this._vectorSave([this._vectorTool.layer]),
            onSaveAll:  () => this._vectorSave(this._layerMgr.layers.filter(l => l.type === "vector" && l.visible), true),
            onCopy:     () => this._vectorCopy(),
        });
        // ノードを入れて ComfyUI を再起動した場合に備え、パネルを開くたびに調べ直す
        unlimitedSvgStatus().then(s => {
            this._vectorizeStatus = s;
            if (!this._vectorizeRun) this._vectorPanel?.refreshConvert();
        });
    },

    /** 編集中のレイヤーの外をクリックしたとき、その位置に見えている別のベクターレイヤーがあれば切り替える */
    _vectorPickLayer(x, y) {
        if (this._vectorTool.leafAt(x, y) || this._vectorTool.mode === "node") return;
        for (const layer of this._layerMgr.layers) {
            if (!layer.visible || layer.locked || layer.type !== "vector" || layer === this._vectorTool.layer) continue;
            const p = this._canvasToLayerCoords(layer, x, y);
            if (p.x < 0 || p.y < 0 || p.x >= layer.canvas.width || p.y >= layer.canvas.height) continue;
            if (layer.ctx.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data[3] === 0) continue;
            this._layerMgr.setActive(layer.id);
            this._selectedLayerIds = new Set([layer.id]);
            this._vectorOpenActive();
            this._refreshLayerList();
            return;
        }
    },

    // ── 描き直し ──────────────────────────────────

    /** 原本の SVG からレイヤーを描き直す。描いている間に次の変更が来たら、最後の状態だけを描く */
    async _vectorRender(layer) {
        if (layer._vecBusy) { layer._vecAgain = true; return; }
        layer._vecBusy = true;
        try {
            do {
                layer._vecAgain = false;
                if (await layer.renderVector()) this._updateCompositeView();
            } while (layer._vecAgain);
        } catch (err) {
            console.warn("[image-tab] vector render:", err);
        } finally {
            layer._vecBusy = false;
        }
        this._refreshLayerList();
    },

    /** 画素を書き換える機能（ぼかし・背景除去など）を掛ける前に、普通の画像レイヤーにする */
    _bakeVector(layer) {
        if (!layer?.vectorProps) return;
        layer.vectorProps = null;
        layer.type = "image";
        this._toast(tr("msg.baked", layer.name), "info");
    },

    // ── レイヤーの追加 ────────────────────────────

    /** @param {object} p Layer に設定する値（x, y, displayW, displayH は必須）。index はレイヤーの並びの位置 */
    async _addVectorLayer(svg, name, { index = this._layerMgr.activeIndex, ...p }) {
        this._layerMgr.activeIndex = Math.max(0, index);
        const layer = this._layerMgr.addLayer("vector", name, { contentW: 1, contentH: 1 });
        Object.assign(layer, p, { vectorProps: { svg } });
        await layer.renderVector();
        return layer;
    },

    /** 追加したレイヤーを選んだ状態にして表示を更新する */
    _vectorShow(layer) {
        this._layerMgr.setActive(layer.id);
        this._selectedLayerIds = new Set([layer.id]);
        if (this._activeTool === "vector") this._vectorOpenActive();
        else if (this._activeTool === "select") this._selectTool?.setLayer(layer);
        this._updateCompositeView();
        this._refreshLayerList();
    },

    /** SVG ファイルをベクターレイヤーとして開く。SVG として扱えなければ false（呼び出し側が画像として読む） */
    async _loadSvgText(text, name) {
        const doc = normalizeSvg(text);
        if (!doc) return false;
        let { width: w, height: h } = doc;
        if (this._layerMgr?.layers.length) {
            this._saveUndo();
            // はみ出すものは縮め、小さなアイコンはキャンバスの半分まで広げる（ベクターなので劣化しない）
            const fit = Math.min(this._canvasW / w, this._canvasH / h), s = Math.min(fit, Math.max(1, fit / 2));
            w *= s; h *= s;
            const layer = await this._addVectorLayer(doc.svg, name, { displayW: w, displayH: h, x: (this._canvasW - w) / 2, y: (this._canvasH - h) / 2 });
            if (this._activeTool !== "vector") this._setActiveTool("select");
            this._vectorShow(layer);
        } else {
            const side = Math.max(w, h), s = side < 512 ? 1024 / side : side > 4096 ? 4096 / side : 1;
            w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s));
            const tool = this._activeTool;
            this._canvasW  = w;
            this._canvasH  = h;
            this._baseName = name;
            this._initCanvases();
            const layer = await this._addVectorLayer(doc.svg, name, { displayW: w, displayH: h, x: 0, y: 0 });
            this._undoStack = [];
            this._redoStack = [];
            this._setActiveTool(tool === "vector" ? "vector" : "select");
            this._vectorShow(layer);
            this._fitToView();
        }
        document.getElementById("ie-placeholder").style.display = "none";
        if (doc.removed.length) this._toast(tr("msg.loadedPartly", doc.removed.join(", ")), "info", 5000);
        else this._toast(tr("msg.loaded", name), "success");
        return true;
    },

    // ── 画像 → SVG（Unlimited-SVG） ────────────────

    /** 変換に渡す画像。長辺を MODEL_SIDE に収め、透明な部分は白で埋める */
    async _vectorSourceImage(target) {
        const src = target ? target.canvas : this._traceSourceCanvas();
        if (!src) return null;
        const s = Math.min(1, MODEL_SIDE / Math.max(src.width, src.height));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(src.width * s)); c.height = Math.max(1, Math.round(src.height * s));
        const ctx = c.getContext("2d", { willReadFrequently: true });
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(src, 0, 0, c.width, c.height);
        const { data } = ctx.getImageData(0, 0, c.width, c.height);
        let clear = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
        return {
            blob: await new Promise(resolve => c.toBlob(resolve, "image/png")),
            transparent: clear > data.length / 4 * 0.01,
        };
    },

    async _vectorConvert() {
        if (this._vectorizeRun) return;
        const mgr = this._layerMgr, conv = this._vectorize, pack = this._vectorizeStatus?.[0];
        if (!mgr) { this._toast(window.t("image.msg.openImageFirst"), "info"); return; }
        if (!pack) return;
        const target = mgr.layers.find(l => l.id === conv.targetId) ?? null;
        const image  = await this._vectorSourceImage(target);
        if (!image) { this._toast(window.t("image.trace.status.noImage"), "info"); return; }
        // 変換中に元のレイヤーが動いたり消えたりしても困らないよう、置き場所を控えておく
        const place = target
            ? Object.fromEntries(["x", "y", "displayW", "displayH", "rotation", "flipX", "flipY", "opacity", "blendMode", "groupId"].map(k => [k, target[k]]))
            : { x: 0, y: 0, displayW: this._canvasW, displayH: this._canvasH };
        const name = `${target?.name ?? this._baseName} (vector)`;

        const t0  = Date.now();
        const run = this._vectorizeRun = { abort: new AbortController(), seconds: 0, tokens: 0 };
        run.timer = setInterval(() => {
            run.seconds = Math.round((Date.now() - t0) / 1000);
            this._vectorPanel?.refreshConvert();
        }, 1000);
        this._vectorPanel?.refreshConvert();
        try {
            await prepareVramForGeneration();
            if (run.abort.signal.aborted) return;
            const text = await imageToSvg({
                pack: pack.pack, model: conv.model, image: image.blob, temperature: VECTORIZE_PRESETS[conv.preset],
                seed: conv.seed, maxTokens: conv.maxTokens, detail: conv.detail, signal: run.abort.signal,
                onProgress: n => { run.tokens = n; },
            });
            const doc = normalizeSvg(text);
            if (!doc) throw new Error(tr("msg.noResult"));
            const svg = image.transparent ? stripWhiteBackdrop(doc.svg) : doc.svg;
            if (this._layerMgr !== mgr) { this._toast(tr("msg.docChanged"), "error", 5000); return; }

            this._saveUndo();
            const live = mgr.layers.find(l => l.id === target?.id);
            // 対象レイヤーの直上（対象に掛かるマスクより上）、全レイヤー対象なら一番上に置く
            let index = live ? mgr.layers.indexOf(live) : 0;
            while (index > 0 && mgr.layers[index - 1].type === "mask") index--;
            const layer = await this._addVectorLayer(svg, name, { ...place, index });
            if (conv.hideSource) for (const l of target ? [live] : this._traceTargets()) if (l && l !== layer) l.visible = false;
            this._vectorShow(layer);
            const cut = run.tokens >= conv.maxTokens - 1;
            this._toast(cut ? tr("msg.truncated") : tr("msg.converted", Math.round((Date.now() - t0) / 1000)), cut ? "info" : "success", 5000);
        } catch (err) {
            if (err.name === "AbortError") this._toast(tr("msg.cancelled"), "info");
            else this._toast(tr("msg.convertFailed", err.message), "error", 8000);
        } finally {
            clearInterval(run.timer);
            this._vectorizeRun = null;
            this._vectorPanel?.refreshConvert();
        }
    },

    // ── 輪郭抽出 → ベクターレイヤー ───────────────

    async _traceToVector() {
        const trace = this._maskVectorTool.trace;
        trace.flush();
        if (!this._layerMgr || !trace.paths.length) return;
        const target = this._traceTargetLayer();
        const name   = `${target?.name ?? this._baseName} (outline)`;
        const made   = contourToSvg(trace.paths, this._traceOut, name);
        if (!made) return;
        this._saveUndo();
        const { box } = made;
        const layer = await this._addVectorLayer(made.svg, name, { x: box.x, y: box.y, displayW: box.w, displayH: box.h, index: 0 });
        this._vectorShow(layer);
        this._setActiveTool("vector");
        this._toast(tr("msg.traced", layer.name), "success");
    },

    // ── ベクターグループ（分割・統合） ────────────

    /** SVG の最上位の部品ごとにレイヤーを分け、1つのレイヤーグループにまとめる */
    async _vectorSplit() {
        const layer = this._vectorTool.layer;
        if (!layer) return;
        const parts = splitSvg(layer.vectorProps.svg);
        if (parts.length < 2) { this._toast(tr("msg.splitNone"), "info", 5000); return; }
        if (parts.length > MAX_SPLIT) { this._toast(tr("msg.splitMany", parts.length, MAX_SPLIT), "info", 5000); return; }
        this._saveUndo();
        const mgr = this._layerMgr, vb = viewBoxOf(layer.vectorProps.svg), m = userToDoc(layer, vb);
        const made = [];
        for (const p of parts.reverse()) { // レイヤーは先頭が一番上
            const c = mapPoint(m, p.box.x + p.box.w / 2, p.box.y + p.box.h / 2);
            const w = p.box.w * layer.displayW / vb.w, h = p.box.h * layer.displayH / vb.h;
            const l = new Layer(p.name, "vector", 1, 1);
            Object.assign(l, {
                x: c.x - w / 2, y: c.y - h / 2, displayW: w, displayH: h, rotation: layer.rotation, flipX: layer.flipX, flipY: layer.flipY,
                opacity: layer.opacity, blendMode: layer.blendMode, visible: layer.visible && !p.hidden, vectorProps: { svg: p.svg },
            });
            made.push(l);
        }
        await Promise.all(made.map(l => l.renderVector()));
        const index = mgr.layers.indexOf(layer);
        if (index < 0) return;
        mgr.layers.splice(index, 1, ...made);
        mgr.createGroup(made.map(l => l.id), layer.name);
        this._vectorShow(made[0]);
        this._toast(tr("msg.split", made.length), "success");
    },

    /** ベクターレイヤーどうしの統合。画像にせず、レイヤー1枚を <g> 1つにして SVG のまま1枚にまとめる */
    async _vectorMerge(layers, name = "Merged") {
        this._saveUndo();
        const ordered = this._layerMgr.layers.filter(l => layers.includes(l));
        const { svg, box } = mergeVectorLayers([...ordered].reverse());
        const merged = new Layer(name, "vector", 1, 1);
        Object.assign(merged, { x: box.x, y: box.y, displayW: box.w, displayH: box.h, vectorProps: { svg } });
        await merged.renderVector();
        // 全員が同じグループで、外に残るメンバーがいるときだけグループに残す
        const gid = ordered[0].groupId, rest = this._layerMgr.layers.some(l => l.groupId === gid && !layers.includes(l));
        merged.groupId = gid && rest && ordered.every(l => l.groupId === gid) ? gid : null;
        this._layerMgr.replaceLayers(ordered.map(l => l.id), merged);
        this._vectorShow(merged);
        this._toast(tr("msg.merged", ordered.length), "success");
    },

    _isVectorGroup(members) {
        return members.length > 0 && members.every(l => l.type === "vector");
    },

    /** Select ツールでの移動に、同じベクターグループの仲間を付いて行かせる（グループの 🔗 で切り替え） */
    _vectorMoveGroup(eventType) {
        if (eventType === "transformEnd") { this._vecMove = null; return; }
        const sel = this._selectTool.getSelectedLayer();
        if (!sel?.groupId || this._selectTool._dragMode !== "move") return;
        if (this._vecMove?.sel !== sel) {
            const group   = this._layerMgr.groups.find(g => g.id === sel.groupId);
            const members = this._layerMgr.layers.filter(l => l.groupId === sel.groupId);
            const linked  = group && group.linked !== false && this._isVectorGroup(members);
            const from    = this._selectTool._origTransform;
            this._vecMove = { sel, from, others: linked ? members.filter(l => l !== sel).map(l => ({ l, x: l.x, y: l.y })) : [] };
        }
        const { from, others } = this._vecMove;
        for (const o of others) { o.l.x = o.x + sel.x - from.x; o.l.y = o.y + sel.y - from.y; }
    },

    /** ベクターグループの見出しのボタン（レイヤーパネル） */
    _vectorGroupAction(action, groupId) {
        const group = this._layerMgr.groups.find(g => g.id === groupId);
        const members = this._layerMgr.layers.filter(l => l.groupId === groupId);
        if (!group) return;
        if (action === "group-link") {
            group.linked = group.linked === false;
            this._refreshLayerList();
        } else if (action === "group-merge") {
            this._vectorMerge(members, group.name);
        } else if (action === "group-svg") {
            this._vectorSave(members.filter(l => l.visible), false, group.name);
        }
    },

    // ── コードの編集・画像化 ──────────────────────

    _vectorEditCode() {
        const layer = this._vectorTool.layer;
        if (!layer) return;
        const overlay = document.createElement("div");
        overlay.className = "ie-confirm-overlay";
        overlay.innerHTML = `
            <div class="ie-confirm-box">
                <div class="ie-confirm-title"></div>
                <textarea class="ie-vec-code" spellcheck="false"></textarea>
                <div class="ie-confirm-btns" style="margin-top:10px;">
                    <button class="it-btn it-btn-sm it-btn-primary" data-a="apply"></button>
                    <button class="it-btn it-btn-sm" data-a="cancel"></button>
                </div>
            </div>`;
        const area = overlay.querySelector("textarea");
        overlay.querySelector(".ie-confirm-title").textContent = tr("codeHeading", layer.name);
        overlay.querySelector('[data-a="apply"]').textContent  = tr("apply");
        overlay.querySelector('[data-a="cancel"]').textContent = window.t("common.cancel");
        // 1行が長くなりすぎないよう、要素の区切りで改行して見せる（文字の要素の中は空白が変わるので触らない）
        area.value = layer.vectorProps.svg.replace(/(\/>|<\/(?!text|tspan|textPath)[\w]+>|<(?:svg|g|defs|clipPath|mask|linearGradient|radialGradient)\b[^>]*[^/]>)(?=<(?!\/?t(?:ext|span)))/g, "$1\n");
        area.addEventListener("keydown", e => e.stopPropagation()); // 画像タブのショートカットに渡さない
        overlay.querySelector('[data-a="cancel"]').onclick = () => overlay.remove();
        overlay.querySelector('[data-a="apply"]').onclick = () => {
            const doc = normalizeSvg(area.value);
            if (!doc) { this._toast(tr("msg.badCode"), "error"); return; }
            overlay.remove();
            if (!this._layerMgr?.layers.includes(layer)) return;
            this._saveUndo();
            const before = viewBoxOf(layer.vectorProps.svg), after = viewBoxOf(doc.svg);
            // viewBox を書き換えたときは、中身の縮尺が変わらないように表示サイズを合わせる
            layer.displayW *= after.w / before.w;
            layer.displayH *= after.h / before.h;
            layer.vectorProps.svg = doc.svg;
            this._vectorTool.open(layer);
            this._vectorRender(layer);
        };
        document.body.append(overlay);
        area.focus();
        area.setSelectionRange(0, 0);
    },

    _vectorRasterize() {
        const layer = this._vectorTool.layer;
        if (!layer) return;
        this._saveUndo();
        this._bakeVector(layer);
        this._vectorOpenActive();
        this._refreshLayerList();
    },

    // ── 書き出し ──────────────────────────────────

    /** @param {boolean} page true ならキャンバス全体の大きさで、false ならレイヤーの範囲だけを書き出す */
    _vectorExportSvg(layers, page) {
        if (!layers.length) { this._toast(tr("msg.nothingToSave"), "info"); return null; }
        // 変形していない1枚だけなら、原本をそのまま出す
        const only = layers.length === 1 && !page ? layers[0] : null;
        if (only && !only.rotation && !only.flipX && !only.flipY && only.opacity >= 1 && only.blendMode === "source-over") return only.vectorProps.svg;
        const bottomUp = this._layerMgr.layers.filter(l => layers.includes(l)).reverse();
        return mergeVectorLayers(bottomUp, page ? { x: 0, y: 0, w: this._canvasW, h: this._canvasH } : null).svg;
    },

    _vectorSave(layers, page = false, name = page ? this._baseName : layers[0]?.name) {
        const svg = this._vectorExportSvg(layers, page);
        if (!svg) return;
        const a = document.createElement("a");
        a.href     = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        a.download = `${(name || "vector").replace(/[\\/:*?"<>|]+/g, "_")}.svg`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        this._toast(window.t("image.trace.msg.saved", a.download), "success");
    },

    async _vectorCopy() {
        const svg = this._vectorExportSvg([this._vectorTool.layer], false);
        if (!svg) return;
        try {
            await navigator.clipboard.writeText(svg);
            this._toast(window.t("image.trace.msg.copied"), "success");
        } catch {
            this._toast(window.t("image.trace.msg.copyFailed"), "error");
        }
    },
};
