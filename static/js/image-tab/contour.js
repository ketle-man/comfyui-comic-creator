/**
 * 輪郭抽出 → ベジェパス化（TraceLine の contourExtractor / pathRefinement を移植）。
 * DOM に依存しない純粋な関数だけを置く。
 *
 * ノード: { x, y, inDx, inDy, outDx, outDy, smooth }（ハンドルは x, y からの相対）
 * パス  : { nodes, rawPoints, size, isHole, edited }（size は画像の [幅, 高さ]。すべて閉じたパス、塗りは evenodd）
 *
 * 座標は canvas 座標（画素 i は [i, i+1] を占める）。TraceLine は画素中心が整数の座標系なので +0.5 している。
 */

export const DEFAULT_EXTRACTION = {
    source: "auto",          // "auto" | "spot" | "luminance" | "mask"
    sensitivity: 30,         // auto / spot: 背景色からの距離のしきい値
    threshold: 128,          // luminance / mask のしきい値
    spotColor: null,         // [r, g, b] 背景とみなす色
    invert: false,
    offsetPx: 0,
    minArea: 120,
    includeHoles: true,
};

export const DEFAULT_REFINEMENT = {
    tolerance: 1.2,          // RDP の許容誤差 (px)
    smoothness: 68,          // 0..100
    cornerAngle: 55,         // これより大きく曲がる点は角のまま残す (度)
    preSmooth: 2,
};

// ────────────────────────────────────────────
// 前景マスクの作成
// ────────────────────────────────────────────

function colorDist(r1, g1, b1, r2, g2, b2) {
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db);
}

function median(arr) {
    if (arr.length === 0) return 255;
    arr.sort((a, b) => a - b);
    return arr[arr.length >> 1];
}

/** 画像の縁から背景色を推定する（全体の中央値 + 行ごとの左右端の平均。縦グラデーションの背景に対応） */
function estimateBackground(data, w, h) {
    const rs = [], gs = [], bs = [];
    let transparent = 0, total = 0;
    const margin = Math.max(2, Math.min(6, Math.floor(Math.min(w, h) * 0.02)));
    for (let y = 0; y < h; y++) {
        const edgeRow = y < margin || y >= h - margin;
        for (let x = 0; x < w; x++) {
            if (!edgeRow && x >= margin && x < w - margin) continue;
            if ((x + y) % 2 !== 0) continue;
            const p = (y * w + x) * 4;
            total++;
            if (data[p + 3] < 200) { transparent++; continue; }
            rs.push(data[p]); gs.push(data[p + 1]); bs.push(data[p + 2]);
        }
    }
    const globalBg = [median(rs), median(gs), median(bs)];

    const strip = Math.max(2, Math.min(8, Math.floor(w * 0.025)));
    const raw = new Float32Array(h * 3);
    for (let y = 0; y < h; y++) {
        let sr = 0, sg = 0, sb = 0, n = 0;
        for (let x = 0; x < strip; x++) {
            for (const xx of [x, w - 1 - x]) {
                const p = (y * w + xx) * 4;
                if (data[p + 3] < 200) continue;
                sr += data[p]; sg += data[p + 1]; sb += data[p + 2]; n++;
            }
        }
        raw.set(n ? [sr / n, sg / n, sb / n] : globalBg, y * 3);
    }

    const rowBg = new Float32Array(h * 3);
    const rad = 10;
    for (let y = 0; y < h; y++) {
        for (let c = 0; c < 3; c++) {
            let s = 0;
            for (let d = -rad; d <= rad; d++) {
                s += raw[Math.max(0, Math.min(h - 1, y + d)) * 3 + c];
            }
            rowBg[y * 3 + c] = s / (rad * 2 + 1);
        }
    }
    return { hasAlpha: total > 0 && transparent / total > 0.15, globalBg, rowBg };
}

/** 抽出設定から 0/1 の前景マスクを作る（ノイズ除去・穴埋め・拡大縮小まで） */
export function buildMask({ width: w, height: h, data }, s) {
    const n = w * h;
    const mask = new Uint8Array(n);

    if (s.source === "mask") {
        for (let i = 0; i < n; i++) mask[i] = data[i * 4 + 3] >= s.threshold ? 1 : 0;
    } else if (s.source === "luminance") {
        for (let i = 0, p = 0; i < n; i++, p += 4) {
            const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
            mask[i] = data[p + 3] >= 128 && lum < s.threshold ? 1 : 0;
        }
    } else if (s.source === "spot") {
        const [sr, sg, sb] = s.spotColor ?? [255, 255, 255];
        for (let i = 0, p = 0; i < n; i++, p += 4) {
            mask[i] = data[p + 3] >= 128
                && colorDist(data[p], data[p + 1], data[p + 2], sr, sg, sb) > s.sensitivity ? 1 : 0;
        }
    } else {
        const bg = estimateBackground(data, w, h);
        const [gr, gg, gb] = bg.globalBg;
        for (let i = 0, p = 0; i < n; i++, p += 4) {
            if (bg.hasAlpha) { mask[i] = data[p + 3] >= 128 ? 1 : 0; continue; }
            const row = Math.floor(i / w) * 3;
            const r = data[p], g = data[p + 1], b = data[p + 2];
            const d = Math.min(
                colorDist(r, g, b, gr, gg, gb),
                colorDist(r, g, b, bg.rowBg[row], bg.rowBg[row + 1], bg.rowBg[row + 2])
            );
            mask[i] = d > s.sensitivity ? 1 : 0;
        }
    }

    if (s.invert) for (let i = 0; i < n; i++) mask[i] ^= 1;

    flipComponents(mask, w, h, 1, size => size < s.minArea);
    if (s.includeHoles) {
        const minHole = Math.max(25, Math.floor(s.minArea * 0.35));
        flipComponents(mask, w, h, 0, size => size < minHole);
    } else {
        flipComponents(mask, w, h, 0, (_size, touchesBorder) => !touchesBorder);
    }
    if (s.offsetPx) offsetMask(mask, w, h, s.offsetPx);
    return mask;
}

/** 値 target の連結成分（4近傍）のうち shouldFlip が true のものを反転する */
function flipComponents(mask, w, h, target, shouldFlip) {
    const n = w * h;
    const visited = new Uint8Array(n);
    const queue = new Int32Array(n);
    let tail = 0;
    const visit = (i) => {
        if (visited[i] || mask[i] !== target) return;
        visited[i] = 1;
        queue[tail++] = i;
    };
    for (let start = 0; start < n; start++) {
        if (visited[start] || mask[start] !== target) continue;
        let head = 0, touchesBorder = false;
        tail = 0;
        visit(start);
        while (head < tail) {
            const i = queue[head++];
            const x = i % w, y = (i - x) / w;
            if (x === 0 || x === w - 1 || y === 0 || y === h - 1) touchesBorder = true;
            if (x > 0)     visit(i - 1);
            if (x < w - 1) visit(i + 1);
            if (y > 0)     visit(i - w);
            if (y < h - 1) visit(i + w);
        }
        if (shouldFlip(tail, touchesBorder)) {
            for (let k = 0; k < tail; k++) mask[queue[k]] = target ^ 1;
        }
    }
}

/** 前景を offset px 広げる（負なら縮める）。2パスの Chamfer 距離変換 */
function offsetMask(mask, w, h, offset) {
    const target = offset > 0 ? 1 : 0;
    const radius = Math.abs(offset);
    const D = Math.SQRT2;
    const dist = new Float32Array(w * h);
    for (let i = 0; i < dist.length; i++) dist[i] = mask[i] === target ? 0 : 1e6;

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            let d = dist[i];
            if (x > 0) d = Math.min(d, dist[i - 1] + 1);
            if (y > 0) {
                d = Math.min(d, dist[i - w] + 1);
                if (x > 0)     d = Math.min(d, dist[i - w - 1] + D);
                if (x < w - 1) d = Math.min(d, dist[i - w + 1] + D);
            }
            dist[i] = d;
        }
    }
    for (let y = h - 1; y >= 0; y--) {
        for (let x = w - 1; x >= 0; x--) {
            const i = y * w + x;
            let d = dist[i];
            if (x < w - 1) d = Math.min(d, dist[i + 1] + 1);
            if (y < h - 1) {
                d = Math.min(d, dist[i + w] + 1);
                if (x < w - 1) d = Math.min(d, dist[i + w + 1] + D);
                if (x > 0)     d = Math.min(d, dist[i + w - 1] + D);
            }
            dist[i] = d;
        }
    }
    for (let i = 0; i < dist.length; i++) if (dist[i] <= radius) mask[i] = target;
}

// ────────────────────────────────────────────
// Marching Squares（サブピクセル補間つき）
// ────────────────────────────────────────────

// セルの辺: 0=上 1=右 2=下 3=左。前景が進行方向の右側に来る向き（外周 = 面積が正、穴 = 負）
const SEGMENTS = [
    null, [3, 2], [2, 1], [3, 1], [1, 0], null, [2, 0], [3, 0],
    [0, 3], [0, 2], null, [0, 1], [1, 3], [1, 2], [2, 3], null,
];

/** 0/1 マスクの輪郭を閉じた点列の配列で返す */
export function traceLoops(mask, w, h) {
    // 1px の余白をつけて 1-2-1 でぼかす。画像の外は端の画素を延長し、輪郭が画像の縁に一致するようにする
    const pw = w + 2, ph = h + 2;
    const field = new Float32Array(pw * ph);
    for (let y = 0; y < h; y++) {
        const ys = [Math.max(0, y - 1) * w, y * w, Math.min(h - 1, y + 1) * w];
        for (let x = 0; x < w; x++) {
            const xl = Math.max(0, x - 1), xr = Math.min(w - 1, x + 1);
            let sum = 0;
            for (let k = 0; k < 3; k++) {
                sum += (mask[ys[k] + xl] + 2 * mask[ys[k] + x] + mask[ys[k] + xr]) * (k === 1 ? 2 : 1);
            }
            field[(y + 1) * pw + x + 1] = sum / 16;
        }
    }

    // 各辺を通る輪郭は高々1本なので「次の辺」を配列で持てる（辺 ID: 水平 = 2i、垂直 = 2i+1）
    const next = new Int32Array(pw * ph * 2).fill(-1);
    const starts = [];
    const edgeId = (cell, e) => e === 0 ? cell * 2
        : e === 1 ? (cell + 1) * 2 + 1
        : e === 2 ? (cell + pw) * 2
        : cell * 2 + 1;
    const link = (cell, from, to) => {
        const id = edgeId(cell, from);
        next[id] = edgeId(cell, to);
        starts.push(id);
    };
    for (let y = 0; y < ph - 1; y++) {
        for (let x = 0; x < pw - 1; x++) {
            const c = y * pw + x;
            const tl = field[c], tr = field[c + 1], bl = field[c + pw], br = field[c + pw + 1];
            const idx = (tl >= 0.5 ? 8 : 0) | (tr >= 0.5 ? 4 : 0) | (br >= 0.5 ? 2 : 0) | (bl >= 0.5 ? 1 : 0);
            if (idx === 0 || idx === 15) continue;
            const joined = tl + tr + br + bl >= 2;
            if (idx === 5) {
                if (joined) { link(c, 3, 0); link(c, 1, 2); } else { link(c, 1, 0); link(c, 3, 2); }
            } else if (idx === 10) {
                if (joined) { link(c, 0, 1); link(c, 2, 3); } else { link(c, 0, 3); link(c, 2, 1); }
            } else {
                link(c, SEGMENTS[idx][0], SEGMENTS[idx][1]);
            }
        }
    }

    const pointOf = (edge) => {
        const i = edge >> 1, vertical = edge & 1;
        const x = i % pw, y = (i - x) / pw;
        const a = field[i], b = field[vertical ? i + pw : i + 1];
        const f = Math.max(0.05, Math.min(0.95, (0.5 - a) / (b - a)));
        // 余白の 1px を引き、画素中心 (+0.5) に合わせる
        return vertical ? { x: x - 0.5, y: y - 0.5 + f } : { x: x - 0.5 + f, y: y - 0.5 };
    };

    const loops = [];
    for (const s of starts) {
        if (next[s] < 0) continue;
        const loop = [];
        for (let e = s; next[e] >= 0;) {
            loop.push(pointOf(e));
            const to = next[e];
            next[e] = -1;
            e = to;
        }
        if (loop.length >= 6) loops.push(loop);
    }
    return loops;
}

// ────────────────────────────────────────────
// 簡略化・ベジェ化
// ────────────────────────────────────────────

function signedArea(pts) {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        sum += a.x * b.y - b.x * a.y;
    }
    return sum / 2;
}

function segmentDistance(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 < 1e-8 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** 鋭い角を残しながら階段状のギザギザをならす（閉じた点列） */
function preSmooth(points, passes) {
    let cur = points;
    const n = points.length;
    for (let k = 0; k < passes; k++) {
        const src = cur;
        cur = src.map((c, i) => {
            const p = src[(i - 1 + n) % n], q = src[(i + 1) % n];
            const ax = c.x - p.x, ay = c.y - p.y, bx = q.x - c.x, by = q.y - c.y;
            const len = Math.hypot(ax, ay) * Math.hypot(bx, by);
            const w = len > 1e-8 && (ax * bx + ay * by) / len < 0.35 ? 0.05 : 0.25;
            return {
                x: c.x * (1 - 2 * w) + (p.x + q.x) * w,
                y: c.y * (1 - 2 * w) + (p.y + q.y) * w,
            };
        });
    }
    return cur;
}

/** 閉じた点列の Ramer-Douglas-Peucker。長い輪郭でもスタックがあふれないよう反復で処理する */
function simplifyClosed(points, tolerance) {
    const n = points.length;
    if (n <= 4 || tolerance <= 0) return points;
    let far = 0, best = -1;
    for (let i = 1; i < n; i++) {
        const d = Math.hypot(points[i].x - points[0].x, points[i].y - points[0].y);
        if (d > best) { best = d; far = i; }
    }
    const keep = new Uint8Array(n);
    keep[0] = keep[far] = 1;
    const stack = [[0, far], [far, n]]; // n は points[0] に戻る位置
    while (stack.length) {
        const [s, e] = stack.pop();
        let max = tolerance, idx = -1;
        for (let i = s + 1; i < e; i++) {
            const d = segmentDistance(points[i], points[s], points[e % n]);
            if (d > max) { max = d; idx = i; }
        }
        if (idx >= 0) {
            keep[idx] = 1;
            stack.push([s, idx], [idx, e]);
        }
    }
    const out = points.filter((_, i) => keep[i]);
    return out.length >= 3 ? out : points;
}

/**
 * 点列を簡略化し、角を残しつつベジェのハンドルを付ける。
 * 画像の縁から 1px 以内の点は縁に揃える（端まで続く領域で縁に塗り残しが出ないように）。
 */
export function fitNodes(rawPoints, r, [w, h]) {
    const snap = (v, max) => v < 1 ? 0 : v > max - 1 ? max : v;
    const pts = simplifyClosed(preSmooth(rawPoints, r.preSmooth), r.tolerance)
        .map(p => ({ x: snap(p.x, w), y: snap(p.y, h) }));
    const n = pts.length;
    const tension = (r.smoothness / 100) * 0.42;
    const corner = (r.cornerAngle * Math.PI) / 180;
    return pts.map((c, i) => {
        const node = { x: c.x, y: c.y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, smooth: false };
        const p = pts[(i - 1 + n) % n], q = pts[(i + 1) % n];
        const ax = c.x - p.x, ay = c.y - p.y, bx = q.x - c.x, by = q.y - c.y;
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        const tx = q.x - p.x, ty = q.y - p.y, lt = Math.hypot(tx, ty);
        if (tension < 0.001 || la < 1e-4 || lb < 1e-4 || lt < 1e-4) return node;
        const turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
        if (turn > corner) return node;
        node.inDx  = -tx / lt * la * tension;
        node.inDy  = -ty / lt * la * tension;
        node.outDx =  tx / lt * lb * tension;
        node.outDy =  ty / lt * lb * tension;
        node.smooth = true;
        return node;
    });
}

/** ImageData から輪郭パスを抽出する（面積の大きい順） */
export function extractPaths(imageData, extraction, refinement) {
    const { width: w, height: h } = imageData;
    const minArea = Math.max(20, extraction.minArea * 0.3);
    return traceLoops(buildMask(imageData, extraction), w, h)
        .map(rawPoints => ({ rawPoints, signed: signedArea(rawPoints) }))
        .filter(l => Math.abs(l.signed) >= minArea)
        .sort((a, b) => Math.abs(b.signed) - Math.abs(a.signed))
        .map(({ rawPoints, signed }) => ({
            rawPoints,
            nodes: fitNodes(rawPoints, refinement, [w, h]),
            size: [w, h],
            isHole: signed < 0,
            edited: false,
        }));
}

/** 整形設定だけを変えて作り直す。手で編集したパスは編集後の形から作り直す */
export function refitPath(path, refinement) {
    const rawPoints = path.edited ? samplePath(path.nodes, 12) : path.rawPoints;
    return { ...path, rawPoints, nodes: fitNodes(rawPoints, refinement, path.size), edited: false };
}

// ────────────────────────────────────────────
// パスの操作
// ────────────────────────────────────────────

function bezierAt(a, b, t) {
    const m = 1 - t;
    const k0 = m * m * m, k1 = 3 * m * m * t, k2 = 3 * m * t * t, k3 = t * t * t;
    return {
        x: k0 * a.x + k1 * (a.x + a.outDx) + k2 * (b.x + b.inDx) + k3 * b.x,
        y: k0 * a.y + k1 * (a.y + a.outDy) + k2 * (b.y + b.inDy) + k3 * b.y,
    };
}

function samplePath(nodes, steps) {
    const pts = [];
    nodes.forEach((a, i) => {
        const b = nodes[(i + 1) % nodes.length];
        for (let s = 0; s < steps; s++) pts.push(bezierAt(a, b, s / steps));
    });
    return pts;
}

/** パス上で (x, y) に最も近い位置 { index, t, distance } */
export function closestOnPath(nodes, x, y) {
    const best = { index: 0, t: 0, distance: Infinity };
    const STEPS = 24;
    nodes.forEach((a, index) => {
        const b = nodes[(index + 1) % nodes.length];
        let prev = a;
        for (let s = 1; s <= STEPS; s++) {
            const cur = bezierAt(a, b, s / STEPS);
            const distance = segmentDistance({ x, y }, prev, cur);
            if (distance < best.distance) {
                best.index = index;
                best.t = (s - 0.5) / STEPS;
                best.distance = distance;
            }
            prev = cur;
        }
    });
    return best;
}

/** 形を変えずにノードを追加する（de Casteljau 分割）。追加したノードの番号を返す */
export function insertNode(nodes, index, t) {
    const a = nodes[index], b = nodes[(index + 1) % nodes.length];
    const mix = (u, v) => ({ x: u.x + (v.x - u.x) * t, y: u.y + (v.y - u.y) * t });
    const c1 = { x: a.x + a.outDx, y: a.y + a.outDy };
    const c2 = { x: b.x + b.inDx,  y: b.y + b.inDy };
    const q0 = mix(a, c1), q1 = mix(c1, c2), q2 = mix(c2, b);
    const r0 = mix(q0, q1), r1 = mix(q1, q2), s = mix(r0, r1);
    a.outDx = q0.x - a.x; a.outDy = q0.y - a.y;
    b.inDx  = q2.x - b.x; b.inDy  = q2.y - b.y;
    nodes.splice(index + 1, 0, {
        x: s.x, y: s.y,
        inDx:  r0.x - s.x, inDy:  r0.y - s.y,
        outDx: r1.x - s.x, outDy: r1.y - s.y,
        smooth: true,
    });
    return index + 1;
}

/** Canvas2D / Path2D に閉じたパスを追加する */
export function addToCanvasPath(ctx, nodes) {
    if (nodes.length < 2) return;
    ctx.moveTo(nodes[0].x, nodes[0].y);
    nodes.forEach((a, i) => {
        const b = nodes[(i + 1) % nodes.length];
        ctx.bezierCurveTo(a.x + a.outDx, a.y + a.outDy, b.x + b.inDx, b.y + b.inDy, b.x, b.y);
    });
    ctx.closePath();
}
