/** Mask > Vector の「輪郭抽出」モードのプロパティパネル（表示のみ。処理は ImageTab の _trace* が行う） */

const tr = (key, ...args) => window.t("image.trace." + key, ...args);

export const DEFAULT_TRACE_OUTPUT = {
    targetId: "",            // 対象画像のレイヤー id（"" = 表示中の全レイヤー）
    applyMode: "replace",    // マスクに塗るとき: "replace" | "add" | "erase"
    feather: 0,              // 切り抜き・PNG の境界ぼかし (px)
    hideSource: true,
    format: "svg-outline",   // "svg-outline" | "svg-mask" | "svg-cutout" | "png-cutout" | "png-mask"
    strokeColor: "#000000",
    strokeWidth: 2,
    fillEnabled: false,
    fillColor: "#cccccc",
    closedSections: ["refine"],
};

function el(tag, props = {}, ...children) {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
}

/**
 * @param {HTMLElement} container
 * @param {object} o { trace, out, targets(): {id,name}[], onFill, onCutout, onVector, onSave, onCopy, rebuild }
 * @returns {{ refreshTargets(): void }}
 */
export function buildTracePanel(container, o) {
    const { trace, out } = o;
    const ex = trace.extraction, rf = trace.refinement;
    const needPaths = []; // パスが無いと押せないボタン

    const row = (label, ...children) => el("div", { className: "ie-props-row" },
        ...(label ? [el("label", { textContent: label })] : []), ...children);

    // クリック後にフォーカスを外す（残ると Enter の「マスクに塗る」がボタンの再実行になる）
    const button = (label, onclick, cls = "") => {
        const b = el("button", { type: "button", className: `it-btn it-btn-sm ${cls}`, textContent: label });
        b.onclick = () => { b.blur(); onclick(); };
        return b;
    };

    const slider = (key, obj, prop, min, max, step, onchange) => {
        const val   = el("span", { textContent: obj[prop] });
        const input = el("input", { type: "range", min, max, step });
        input.value   = obj[prop];
        input.oninput = () => {
            obj[prop] = parseFloat(input.value);
            val.textContent = obj[prop];
            onchange?.();
        };
        return el("div", { className: "ie-props-row" },
            el("div", { className: "ie-trace-head" }, el("label", { textContent: tr(key) }), val), input);
    };

    const check = (key, obj, prop, onchange) => {
        const input = el("input", { type: "checkbox", checked: obj[prop] });
        input.onchange = () => { obj[prop] = input.checked; onchange?.(); };
        return el("label", { className: "ie-trace-check" }, input, tr(key));
    };

    const select = (options, value, onchange) => {
        const s = el("select", { className: "ie-opt-select" },
            ...options.map(([v, label]) => el("option", { value: v, textContent: label })));
        s.value    = value;
        s.onchange = () => onchange(s.value);
        return s;
    };

    const section = (key, ...children) => {
        const d = el("details", { className: "ie-trace-section", open: !out.closedSections.includes(key) },
            el("summary", { textContent: tr("section." + key) }), ...children);
        d.ontoggle = () => {
            out.closedSections = out.closedSections.filter(k => k !== key);
            if (!d.open) out.closedSections.push(key);
        };
        return d;
    };

    const extractLater = () => trace.schedule("extract");
    const refitLater   = () => trace.schedule("refit");

    // ── 抽出 ──────────────────────────────────────
    const targetSel = select([], "", v => { out.targetId = v; extractLater(); });
    const refreshTargets = () => {
        const list = o.targets();
        if (!list.some(l => l.id === out.targetId)) out.targetId = "";
        targetSel.replaceChildren(
            el("option", { value: "", textContent: tr("target.all") }),
            ...list.map(l => el("option", { value: l.id, textContent: l.name })));
        targetSel.value = out.targetId;
    };
    refreshTargets();

    const sourceSel = select(["auto", "spot", "luminance", "mask"].map(v => [v, tr("source." + v)]), ex.source, v => {
        ex.source = v;
        // 背景色が未指定なら、まずクリックで拾ってもらう
        trace.picking = v === "spot" && !ex.spotColor;
        if (!trace.picking) extractLater();
        o.rebuild();
    });

    const pickBtn = ex.source === "spot"
        ? button("", () => { trace.picking = !trace.picking; refresh(); }) : null;
    const status  = el("div", { className: "ie-trace-status" });

    container.append(
        row(tr("target"), targetSel),
        row(tr("source"), sourceSel),
        ...(pickBtn ? [row(tr("bgColor"), pickBtn)] : []),
        button(tr("extract"), () => trace.extract(), "it-btn-primary"),
        status,
    );

    container.append(section("adjust",
        ex.source === "auto" || ex.source === "spot"
            ? slider("sensitivity", ex, "sensitivity", 1, 150, 1, extractLater)
            : slider("threshold", ex, "threshold", 1, 254, 1, extractLater),
        slider("minArea", ex, "minArea", 0, 5000, 10, extractLater),
        slider("offset", ex, "offsetPx", -30, 30, 1, extractLater),
        check("holes", ex, "includeHoles", extractLater),
        check("invert", ex, "invert", extractLater),
    ));

    container.append(section("refine",
        slider("tolerance", rf, "tolerance", 0.2, 12, 0.1, refitLater),
        slider("smoothness", rf, "smoothness", 0, 100, 1, refitLater),
        slider("corner", rf, "cornerAngle", 10, 170, 1, refitLater),
    ));

    // ── 編集 ──────────────────────────────────────
    const delBtn   = button(tr("deletePath"), () => trace.deletePath());
    const resetBtn = button(tr("reset"), () => trace.reset());
    container.append(el("div", { className: "ie-trace-btns" }, delBtn, resetBtn));

    // ── マスクに塗る ──────────────────────────────
    const fillBtn = button(tr("fill"), o.onFill, "it-btn-primary");
    needPaths.push(fillBtn);
    container.append(section("mask",
        select(["replace", "add", "erase"].map(v => [v, tr("mode." + v)]), out.applyMode, v => { out.applyMode = v; }),
        fillBtn,
    ));

    // ── 切り抜き ──────────────────────────────────
    const cutBtn = button(tr("cutout"), o.onCutout, "it-btn-primary");
    needPaths.push(cutBtn);
    container.append(section("cutout",
        slider("feather", out, "feather", 0, 30, 0.5),
        check("hideSource", out, "hideSource"),
        cutBtn,
    ));

    // ── 書き出し ──────────────────────────────────
    const saveBtn = button(tr("save"), o.onSave, "it-btn-primary");
    const copyBtn = button(tr("copy"), o.onCopy);
    const isSvg   = out.format.startsWith("svg-");
    needPaths.push(saveBtn);
    if (isSvg) needPaths.push(copyBtn);
    const color = (prop) => {
        const c = el("input", { type: "color", value: out[prop] });
        c.oninput = () => { out[prop] = c.value; };
        return c;
    };
    // ── ベクターレイヤー ──────────────────────────
    const outlineStyle = () => [
        el("div", { className: "ie-trace-head" }, el("label", { textContent: tr("strokeColor") }), color("strokeColor")),
        slider("strokeWidth", out, "strokeWidth", 0, 30, 0.5),
        el("div", { className: "ie-trace-head" }, check("fillEnabled", out, "fillEnabled"), color("fillColor")),
    ];
    const vecBtn = button(tr("toVector"), o.onVector, "it-btn-primary");
    needPaths.push(vecBtn);
    container.append(section("vector", ...outlineStyle(), vecBtn));

    container.append(section("export",
        select(["svg-outline", "svg-cutout", "svg-mask", "png-cutout", "png-mask"].map(v => [v, tr("format." + v)]),
            out.format, v => { out.format = v; o.rebuild(); }),
        ...(out.format === "svg-outline" ? [el("div", { className: "ie-trace-hint", textContent: tr("outlineStyleHint") })] : []),
        el("div", { className: "ie-trace-btns" }, saveBtn, ...(isSvg ? [copyBtn] : [])),
    ));

    container.append(el("div", { className: "ie-trace-hint", textContent: tr("hint") }));

    const refresh = () => {
        const nodes = trace.paths.reduce((sum, p) => sum + p.nodes.length, 0);
        status.textContent = trace.picking ? tr("status.pick")
            : trace.status === "done" ? tr("status.done", trace.paths.length, nodes)
            : tr("status." + trace.status);
        for (const b of needPaths) b.disabled = trace.paths.length === 0;
        resetBtn.disabled = trace.paths.length === 0 && !trace.picking;
        delBtn.disabled   = !trace.hasSelection;
        if (pickBtn) {
            pickBtn.textContent = tr(trace.picking ? "picking" : "pick");
            pickBtn.classList.toggle("ie-opt-active", trace.picking);
            pickBtn.style.boxShadow = ex.spotColor ? `inset 14px 0 0 rgb(${ex.spotColor.join(",")})` : "";
        }
    };
    trace.onStateChange = refresh;
    refresh();
    return { refreshTargets };
}
