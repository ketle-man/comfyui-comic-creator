/** Vector ツールのプロパティパネル（表示のみ。処理は VectorTool と ImageTab の _vector* が行う） */
import { childParts, partName } from "./vector-doc.js";

const tr = (key, ...args) => window.t("image.vector." + key, ...args);

/** 画像→SVG 変換の設定（タブを閉じるまで保持） */
export const DEFAULT_VECTORIZE = {
    targetId: "",            // 対象画像のレイヤー id（"" = 表示中の全レイヤー）
    preset: "illustration",  // "logo" | "line" | "illustration" | "photo"
    detail: "2048",
    maxTokens: 16384,
    seed: 0,
    hideSource: true,
    model: "",
    closedSections: [],
};
/** 用途ごとの temperature（モデル作者の推奨: 図・ロゴは 0 付近、写真・イラストは 0.5〜0.8） */
export const VECTORIZE_PRESETS = { logo: 0, line: 0, illustration: 0.5, photo: 0.65 };

function el(tag, props = {}, ...children) {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
}

function toHex(css) {
    const c = (css?.match(/[\d.]+/g) || []).map(Number);
    return css?.startsWith("rgb") && c.length >= 3 ? "#" + c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, "0")).join("") : null;
}

/**
 * @param {HTMLElement} container      設定のペイン
 * @param {HTMLElement} partsContainer 部品一覧のペイン（設定の右隣）
 * @param {object} o { tool, conv, targets(): {id,name}[], status(): {pack,models,detail}[]|null, running(): {seconds,tokens}|null,
 *                     onOpenFile(file), onConvert, onCancel, onSplit, onCode, onRaster, onSave, onSaveAll, onCopy }
 * @returns {{ refresh(): void, refreshConvert(): void }}
 */
export function buildVectorPanel(container, partsContainer, o) {
    const { tool, conv } = o;
    const expanded = new WeakSet(); // 開いているグループ

    // クリック後にフォーカスを外す（残るとスペースキーの画面移動などがボタンの再実行になる）
    const button = (label, onclick, { cls = "", title = "" } = {}) => {
        const b = el("button", { type: "button", className: `it-btn it-btn-sm ${cls}`, textContent: label, title });
        b.onclick = () => { b.blur(); onclick(); };
        return b;
    };
    const buttons = (...children) => el("div", { className: "ie-trace-btns" }, ...children);
    const head = (label, ...children) => el("div", { className: "ie-trace-head" }, el("label", { textContent: label }), ...children);
    const select = (options, value, onchange) => {
        const s = el("select", { className: "ie-opt-select" }, ...options.map(([v, label]) => el("option", { value: v, textContent: label })));
        s.value = value;
        s.onchange = () => onchange(s.value);
        return s;
    };
    const row = (label, child) => el("div", { className: "ie-props-row" }, el("label", { textContent: label }), child);
    const section = (key, ...children) => {
        const d = el("details", { className: "ie-trace-section", open: !conv.closedSections.includes(key) },
            el("summary", { textContent: tr("section." + key) }), ...children);
        d.ontoggle = () => {
            conv.closedSections = conv.closedSections.filter(k => k !== key);
            if (!d.open) conv.closedSections.push(key);
        };
        return d;
    };

    // ── 読み込み ──────────────────────────────────
    const file = el("input", { type: "file", accept: ".svg,image/svg+xml", style: "display:none" });
    file.onchange = () => { if (file.files[0]) o.onOpenFile(file.files[0]); file.value = ""; };
    container.append(button(tr("open"), () => file.click(), { title: tr("openTitle") }), file);

    // ── 画像 → SVG ────────────────────────────────
    const convBody = el("div", { className: "ie-vec-col" });
    const runText = el("div", { className: "ie-trace-status" }), cancel = button(tr("cancel"), o.onCancel);
    const refreshConvert = () => {
        const status = o.status(), run = o.running(), pack = status?.[0];
        if (run) {
            // 毎秒呼ばれるので、押している途中のボタンを作り直さない
            runText.textContent = tr("running", run.seconds, run.tokens);
            if (!cancel.isConnected) convBody.replaceChildren(runText, cancel);
            return;
        }
        if (!pack?.models.length) {
            convBody.replaceChildren(el("div", { className: "ie-trace-hint", textContent: tr(!status ? "checking" : pack ? "noModel" : "noNode") }));
            return;
        }
        const targets = o.targets();
        if (!targets.some(l => l.id === conv.targetId)) conv.targetId = "";
        if (!pack.models.includes(conv.model)) conv.model = pack.models[0];
        if (pack.detail.length && !pack.detail.includes(conv.detail)) conv.detail = pack.detail[0];
        const seed = el("input", { type: "number", min: 0, step: 1, value: conv.seed, className: "ie-opt-input" });
        seed.onchange = () => { conv.seed = Math.max(0, Math.floor(+seed.value || 0)); seed.value = conv.seed; };
        const hide = el("input", { type: "checkbox", checked: conv.hideSource });
        hide.onchange = () => { conv.hideSource = hide.checked; };
        convBody.replaceChildren(
            row(tr("target"), select([["", tr("targetAll")], ...targets.map(l => [l.id, l.name])], conv.targetId, v => { conv.targetId = v; })),
            row(tr("preset"), select(Object.keys(VECTORIZE_PRESETS).map(k => [k, tr("preset." + k)]), conv.preset, v => { conv.preset = v; refreshConvert(); })),
            ...(pack.models.length > 1 ? [row(tr("model"), select(pack.models.map(m => [m, m]), conv.model, v => { conv.model = v; }))] : []),
            ...(pack.detail.length ? [row(tr("detail"), select(pack.detail.map(d => [d, `${d}px`]), conv.detail, v => { conv.detail = v; }))] : []),
            row(tr("maxTokens"), select([4096, 8192, 16384, 30000].map(n => [String(n), tr("tokens", n)]), String(conv.maxTokens), v => { conv.maxTokens = +v; })),
            ...(VECTORIZE_PRESETS[conv.preset] > 0 ? [row(tr("seed"), seed)] : []),
            el("label", { className: "ie-trace-check" }, hide, tr("hideSource")),
            button(tr("convert"), o.onConvert, { cls: "it-btn-primary" }));
    };
    container.append(section("convert", convBody));
    refreshConvert();

    // ── 部品の一覧 ────────────────────────────────
    const modeObj  = button(tr("mode.object"), () => tool.setMode("object"), { title: tr("mode.objectTitle") });
    const modeNode = button(tr("mode.node"), () => tool.setMode("node"), { title: tr("mode.nodeTitle") });
    const tree     = el("div", { className: "ie-vec-tree" });
    const count    = el("div", { className: "ie-trace-status" });
    const up    = button("↑", () => tool.reorder(1), { title: tr("up") });
    const down  = button("↓", () => tool.reorder(-1), { title: tr("down") });
    const dup   = button("⧉", () => tool.duplicate(), { title: tr("duplicate") });
    const del   = button("🗑", () => tool.remove(), { title: tr("delete") });
    const group = button(tr("group"), () => tool.group(), { title: tr("groupTitle") });
    const ungrp = button(tr("ungroup"), () => tool.ungroup(), { title: tr("ungroupTitle") });
    const smooth  = button(tr("smooth"), () => tool.toggleSmooth(), { title: tr("smoothTitle") });
    const delNode = button(tr("deleteNode"), () => tool.deleteNode());
    const objBtns  = el("div", { className: "ie-vec-col" }, buttons(up, down, dup, del), buttons(group, ungrp));
    const nodeBtns = buttons(smooth, delNode);
    const empty = el("div", { className: "ie-trace-hint", textContent: tr("noLayer") });
    const parts = el("div", { className: "ie-vec-parts" }, buttons(modeObj, modeNode), count, tree, objBtns, nodeBtns);
    const partsEmpty = el("div", { className: "ie-trace-hint", textContent: tr("partsEmpty") });
    partsContainer.replaceChildren(partsEmpty, parts);

    const drawTree = () => {
        const rows = [];
        const walk = (parent, depth) => {
            for (const e of childParts(parent).reverse()) { // 上にあるものを先に並べる
                const isGroup = e.localName === "g" && childParts(e).length > 0;
                const open = isGroup && expanded.has(e), hidden = e.getAttribute("display") === "none", name = partName(e);
                const twist = el("span", { className: "ie-vec-twist", textContent: isGroup ? (open ? "▼" : "▶") : "" });
                const eye   = el("button", { type: "button", className: "ie-layer-vis-btn", title: tr("toggle") });
                eye.dataset.ic = hidden ? "eye-off" : "eye";
                const item  = el("div", {
                    className: `ie-vec-item${tool.selection.includes(e) ? " active" : ""}`, title: `${name}\n${tr("renameHint")}`,
                }, twist, eye, el("span", { className: "ie-layer-name", textContent: name }));
                item.style.paddingLeft = `${depth * 9}px`;
                twist.onclick = ev => {
                    ev.stopPropagation();
                    if (!isGroup) return;
                    if (open) expanded.delete(e); else expanded.add(e);
                    drawTree();
                };
                eye.onclick = ev => { ev.stopPropagation(); tool.toggleHidden(e); };
                item.onclick = ev => {
                    const same = tool.selection.filter(s => s.parentElement === e.parentElement);
                    if (ev.shiftKey) tool.select(same.includes(e) ? same.filter(s => s !== e) : [...same, e]);
                    else if (tool.selection.length !== 1 || tool.selection[0] !== e) tool.select([e]);
                };
                item.ondblclick = () => {
                    const v = prompt(tr("renamePrompt"), name);
                    if (v?.trim()) tool.rename(e, v.trim());
                };
                rows.push(item);
                if (open) walk(e, depth + 1);
            }
        };
        walk(tool.root, 0);
        tree.replaceChildren(...rows);
    };

    // ── 色と線 ────────────────────────────────────
    // 連続した変更（ドラッグ中の input）は1回の Undo にまとめる
    const live = (input, apply) => {
        input.addEventListener("input", () => { tool.beginGesture(); apply(); });
        input.addEventListener("change", () => tool.endGesture());
        return input;
    };
    const paint = (prop) => {
        const color = live(el("input", { type: "color" }), () => tool.setPaint(prop, color.value));
        const none  = button(tr("none"), () => {
            const off = none.classList.contains("ie-opt-active");
            tool.beginGesture();
            tool.setPaint(prop, off ? color.value : "none");
            tool.endGesture();
        });
        const note = el("span", { className: "ie-vec-note" });
        return { row: head(tr(prop), note, color, none), set(v) {
            const hex = toHex(v.value);
            if (hex) color.value = hex;
            note.textContent = v.mixed ? tr("mixed") : v.value?.startsWith("url") ? tr("gradient") : "";
            none.classList.toggle("ie-opt-active", !v.mixed && v.value === "none");
        } };
    };
    const fill = paint("fill"), stroke = paint("stroke");
    const widthIn = live(el("input", { type: "number", min: 0, step: 0.5, className: "ie-opt-input ie-vec-num" }),
        () => tool.setPaint("stroke-width", Math.max(0, +widthIn.value || 0)));
    const opVal = el("span"), opIn = live(el("input", { type: "range", min: 0, max: 100 }), () => {
        opVal.textContent = opIn.value + "%";
        tool.setOpacity(+opIn.value / 100);
    });
    const textIn  = live(el("input", { type: "text", className: "ie-opt-input" }), () => tool.setText(textIn.value));
    const textRow = row(tr("text"), textIn);
    const paints  = el("div", { className: "ie-vec-col" }, fill.row, stroke.row, head(tr("strokeWidth"), widthIn));
    const look = section("look", paints, el("div", { className: "ie-props-row" }, head(tr("opacity"), opVal), opIn), textRow);

    // ── レイヤー ──────────────────────────────────
    const split = button(tr("split"), o.onSplit, { title: tr("splitTitle") });
    const layerOps = section("layer",
        split,
        button(tr("code"), o.onCode, { title: tr("codeTitle") }),
        button(tr("raster"), o.onRaster, { title: tr("rasterTitle") }));
    const exportOps = section("export",
        buttons(button(tr("save"), o.onSave, { cls: "it-btn-primary", title: tr("saveTitle") }), button(tr("copy"), o.onCopy)),
        button(tr("saveAll"), o.onSaveAll, { title: tr("saveAllTitle") }));
    const hint = el("div", { className: "ie-trace-hint", textContent: tr("hint") });
    container.append(empty, look, layerOps, exportOps, hint);

    const refresh = () => {
        const on = !!tool.root;
        empty.style.display = partsEmpty.style.display = on ? "none" : "";
        for (const e of [parts, look, layerOps, exportOps, hint]) e.style.display = on ? "" : "none";
        if (!on) return;
        const n = tool.selection.length, node = tool.mode === "node";
        // 選んだ部品が見えるように、親のグループを開く
        for (const s of tool.selection) for (let p = s.parentElement; p && p !== tool.root; p = p.parentElement) expanded.add(p);
        drawTree();
        tree.querySelector(".active")?.scrollIntoView({ block: "nearest" });
        modeObj.classList.toggle("ie-opt-active", !node);
        modeNode.classList.toggle("ie-opt-active", node);
        modeNode.disabled = !tool.canEditNodes;
        count.textContent = node ? (tool.nodeCount > 1 ? tr("nodesSelected", tool.nodeCount) : tr("nodeStatus")) : n ? tr("selected", n) : tr("selectHint");
        objBtns.style.display  = node ? "none" : "";
        nodeBtns.style.display = node ? "" : "none";
        for (const b of [up, down, dup, del, group]) b.disabled = !n;
        ungrp.disabled = !tool.selection.some(e => e.localName === "g");
        smooth.disabled = delNode.disabled = !tool.nodeCount;

        const st = tool.style();
        look.style.display = st ? "" : "none";
        if (!st) return;
        paints.style.display = st.paintable ? "" : "none";
        fill.set(st.fill); stroke.set(st.stroke);
        widthIn.value = Math.round((st.strokeWidth.value || 0) * 100) / 100;
        opIn.value = Math.round(st.opacity * 100);
        opVal.textContent = opIn.value + "%";
        textRow.style.display = st.text === null ? "none" : "";
        if (st.text !== null && document.activeElement !== textIn) textIn.value = st.text;
    };
    refresh();
    return { refresh, refreshConvert };
}
