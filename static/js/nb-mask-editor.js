/**
 * Nano Banana 3 のマスク編集: 範囲を塗るモーダルと、送信用の画像・結果の後処理
 * type="module"。
 *
 * API の条件（2026-12-20 公式仕様）: マスクはPNG・元画像と同じピクセル数・白=編集/黒=保護、
 * 元画像は不透明で 512x512〜2K 相当、縦横比は 8:1 まで。
 * 出力は決まった縦横比だけなので、元画像に余白を足していちばん近い比率に合わせて送り、結果から余白を切り落とす。
 */
import { t } from './i18n.js';

const RATIOS = [[1, 1], [2, 3], [3, 2], [3, 4], [4, 3], [4, 5], [5, 4], [9, 16], [16, 9], [21, 9], [1, 4], [4, 1], [1, 8], [8, 1]];
const MAX_AREA = 4000000;      // 2K 相当（2048x2048）より少し小さめ
const MIN_SIDE = 512;
const MAX_PNG_CHARS = 10000000; // これを超える元画像は JPEG で送る（リクエストの大きさの上限対策）
const UNDO_LIMIT = 20;

function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(t('nb.maskImageError')));
        img.src = src;
    });
}

/** 元画像 w×h を、API で使える縦横比に余白で合わせたときの寸法。x,y,w,h は余白の中での元画像の位置 */
function maskLayout(w, h) {
    const r = w / h;
    const [a, b] = RATIOS.reduce((best, c) =>
        Math.abs(Math.log(c[0] / c[1] / r)) < Math.abs(Math.log(best[0] / best[1] / r)) ? c : best);
    const ratio = a / b;
    const fit = s => {
        const iw = Math.max(1, Math.round(w * s)), ih = Math.max(1, Math.round(h * s));
        const W = Math.max(iw, Math.round(ih * ratio)), H = Math.max(ih, Math.round(iw / ratio));
        return { W, H, x: Math.floor((W - iw) / 2), y: Math.floor((H - ih) / 2), w: iw, h: ih };
    };
    const full = fit(1);
    let s = Math.min(1, Math.sqrt(MAX_AREA / (full.W * full.H)));
    const short = Math.min(full.W, full.H) * s;
    if (short < MIN_SIDE) s *= (MIN_SIDE + 1) / short;
    return s === 1 ? full : fit(s);
}

/** 送信用の元画像・マスクを作る。mask は元画像の上に塗った canvas（塗った所が不透明） */
async function buildMaskRequest(srcDataUrl, mask) {
    const img = await loadImage(srcDataUrl);
    const L = maskLayout(img.naturalWidth, img.naturalHeight);
    const base = makeCanvas(L.W, L.H), bctx = base.getContext('2d');
    bctx.fillStyle = '#fff';               // 透明な元画像は受け付けられないため白で埋める
    bctx.fillRect(0, 0, L.W, L.H);
    bctx.drawImage(img, L.x, L.y, L.w, L.h);

    const m = makeCanvas(L.W, L.H), mctx = m.getContext('2d');
    mctx.drawImage(mask, L.x, L.y, L.w, L.h);
    const id = mctx.getImageData(0, 0, L.W, L.H), px = id.data;
    let painted = false;
    for (let i = 0; i < px.length; i += 4) {
        const on = px[i + 3] > 127;
        painted ||= on;
        px[i] = px[i + 1] = px[i + 2] = on ? 255 : 0;
        px[i + 3] = 255;
    }
    if (!painted) throw new Error(t('nb.maskNeedsPaint'));
    mctx.putImageData(id, 0, 0);

    let mime = 'image/png', data = base.toDataURL(mime);
    if (data.length > MAX_PNG_CHARS) { mime = 'image/jpeg'; data = base.toDataURL(mime, 0.95); }
    return { base: { data, mime }, mask: { data: m.toDataURL('image/png'), mime: 'image/png' }, layout: L, source: img, paint: mask };
}

/** 生成結果から余白を切り落とす。keepOutside なら、塗った範囲だけを元画像（元の大きさ）に重ねる */
async function applyMaskResult(resultDataUrl, req, keepOutside) {
    const res = await loadImage(resultDataUrl);
    const { W, H, x, y, w, h } = req.layout;
    const kx = res.naturalWidth / W, ky = res.naturalHeight / H;
    const crop = [x * kx, y * ky, w * kx, h * ky];
    if (!keepOutside) {
        const out = makeCanvas(Math.max(1, Math.round(w * kx)), Math.max(1, Math.round(h * ky)));
        out.getContext('2d').drawImage(res, ...crop, 0, 0, out.width, out.height);
        return out.toDataURL('image/png');
    }
    const ow = req.source.naturalWidth, oh = req.source.naturalHeight;
    const edit = makeCanvas(ow, oh), ectx = edit.getContext('2d');
    ectx.imageSmoothingQuality = 'high';
    ectx.drawImage(res, ...crop, 0, 0, ow, oh);
    // 境目が線にならないよう、塗った範囲を少しだけ外へぼかしてから切り抜く
    const soft = makeCanvas(ow, oh), sctx = soft.getContext('2d');
    sctx.filter = `blur(${Math.max(1, Math.round(Math.max(ow, oh) * 0.003))}px)`;
    sctx.drawImage(req.paint, 0, 0, ow, oh);
    sctx.filter = 'none';
    sctx.drawImage(req.paint, 0, 0, ow, oh);
    ectx.globalCompositeOperation = 'destination-in';
    ectx.drawImage(soft, 0, 0);
    const out = makeCanvas(ow, oh), octx = out.getContext('2d');
    octx.drawImage(req.source, 0, 0);
    octx.drawImage(edit, 0, 0);
    return out.toDataURL('image/png');
}

/** マスクを塗るモーダルを開く。決定で塗った canvas（何も塗っていなければ null）、キャンセルで undefined を返す */
async function openMaskEditor(srcDataUrl, current) {
    const img = await loadImage(srcDataUrl);
    // 塗りの解像度は送信する大きさに合わせる（8K 画像などで取り消し履歴が重くならないように）
    const L = maskLayout(img.naturalWidth, img.naturalHeight);
    const mask = makeCanvas(L.w, L.h), ctx = mask.getContext('2d', { willReadFrequently: true });
    if (current) ctx.drawImage(current, 0, 0, L.w, L.h);

    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.id = 'nb-mask-editor';
        overlay.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,0.75); z-index:10000; display:flex; flex-direction:column; align-items:center; gap:10px; padding:14px; box-sizing:border-box;';

        const bar = document.createElement('div');
        bar.style.cssText = 'display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:8px; background:var(--bg-primary); color:var(--text-primary); border:1px solid var(--border-color); border-radius:6px; padding:8px 12px;';
        const stage = document.createElement('div');
        stage.style.cssText = 'flex:1; min-height:0; width:100%; display:flex; align-items:center; justify-content:center;';
        const view = makeCanvas(L.w, L.h), vctx = view.getContext('2d');
        // touch-action: none が無いと、ペンの動きがスクロールと誤判定されて線が途切れる
        view.style.cssText = 'touch-action:none; cursor:crosshair; box-shadow:0 0 0 1px #555; background:repeating-conic-gradient(#bbb 0% 25%, #fff 0% 50%) 0 0/20px 20px;';
        stage.appendChild(view);
        overlay.append(bar, stage);

        const button = (label, onClick, cls = 'secondary') => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `btn small ${cls}`;
            b.textContent = label;
            b.addEventListener('click', onClick);
            bar.appendChild(b);
            return b;
        };

        let tool = 'brush', drawing = false, last = null, rect = null, hover = null;
        const undo = [];
        const tools = {};
        const setTool = name => {
            tool = name;
            for (const [k, b] of Object.entries(tools)) {
                b.classList.toggle('primary', k === name);
                b.classList.toggle('secondary', k !== name);
                b.style.outline = k === name ? '2px solid #ff5050' : '';
                b.setAttribute('aria-pressed', String(k === name));
            }
        };
        tools.brush = button(t('nb.maskBrush'), () => setTool('brush'));
        tools.rect = button(t('nb.maskRect'), () => setTool('rect'));
        tools.eraser = button(t('nb.maskEraser'), () => setTool('eraser'));

        const sizeLabel = document.createElement('label');
        sizeLabel.style.cssText = 'display:inline-flex; align-items:center; gap:4px; font-size:12px;';
        const size = document.createElement('input');
        const long = Math.max(L.w, L.h);
        size.type = 'range'; size.min = 4; size.max = Math.round(long * 0.3); size.value = Math.round(long * 0.06);
        sizeLabel.append(t('nb.maskSize'), size);
        bar.appendChild(sizeLabel);

        const snapshot = () => {
            undo.push(ctx.getImageData(0, 0, L.w, L.h));
            if (undo.length > UNDO_LIMIT) undo.shift();
        };
        const doUndo = () => { if (!drawing && undo.length) { ctx.putImageData(undo.pop(), 0, 0); render(); } };
        button(t('nb.maskUndo'), doUndo);
        button(t('nb.maskInvert'), () => {
            snapshot();
            ctx.globalCompositeOperation = 'xor';
            ctx.fillStyle = '#f00';
            ctx.fillRect(0, 0, L.w, L.h);
            ctx.globalCompositeOperation = 'source-over';
            render();
        });
        button(t('nb.maskClear'), () => { snapshot(); ctx.clearRect(0, 0, L.w, L.h); render(); });
        button(t('common.cancel'), () => close(undefined));
        button(t('nb.maskDone'), () => {
            const d = ctx.getImageData(0, 0, L.w, L.h).data;
            let painted = false;
            for (let i = 3; i < d.length && !painted; i += 4) painted = d[i] > 127;
            close(painted ? mask : null);
        }, 'primary');

        function render() {
            vctx.clearRect(0, 0, L.w, L.h);
            vctx.drawImage(img, 0, 0, L.w, L.h);
            vctx.globalAlpha = 0.5;
            vctx.drawImage(mask, 0, 0);
            if (rect) {
                vctx.fillStyle = '#f00';
                vctx.fillRect(rect.x, rect.y, rect.w, rect.h);
            }
            vctx.globalAlpha = 1;
            if (hover && tool !== 'rect') {
                vctx.beginPath();
                vctx.arc(hover.x, hover.y, size.value / 2, 0, Math.PI * 2);
                vctx.lineWidth = Math.max(1, long / 700);
                vctx.strokeStyle = '#fff';
                vctx.stroke();
                vctx.setLineDash([vctx.lineWidth * 4, vctx.lineWidth * 4]);
                vctx.strokeStyle = '#000';
                vctx.stroke();
                vctx.setLineDash([]);
            }
        }
        const fit = () => {
            const s = Math.min((stage.clientWidth) / L.w, (stage.clientHeight) / L.h);
            view.style.width = `${Math.floor(L.w * s)}px`;
            view.style.height = `${Math.floor(L.h * s)}px`;
        };
        const pos = e => {
            const r = view.getBoundingClientRect();
            return { x: (e.clientX - r.left) * L.w / r.width, y: (e.clientY - r.top) * L.h / r.height };
        };
        const stroke = (a, b) => {
            ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
            ctx.strokeStyle = '#f00';
            ctx.lineWidth = Number(size.value);
            ctx.lineCap = ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            ctx.globalCompositeOperation = 'source-over';
        };
        view.addEventListener('pointerdown', e => {
            if (e.button !== 0 || drawing) return;
            e.preventDefault();
            try { view.setPointerCapture(e.pointerId); } catch { /* 無視 */ }
            snapshot();
            drawing = true;
            last = hover = pos(e);
            if (tool !== 'rect') stroke(last, last);
            render();
        });
        view.addEventListener('pointermove', e => {
            hover = pos(e);
            if (drawing && tool === 'rect') {
                rect = { x: Math.min(last.x, hover.x), y: Math.min(last.y, hover.y), w: Math.abs(hover.x - last.x), h: Math.abs(hover.y - last.y) };
            } else if (drawing) {
                stroke(last, hover);
                last = hover;
            }
            render();
        });
        const end = () => {
            if (!drawing) return;
            drawing = false;
            if (rect) {
                ctx.fillStyle = '#f00';
                ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
                rect = null;
            }
            render();
        };
        view.addEventListener('pointerup', end);
        view.addEventListener('pointercancel', end);
        view.addEventListener('pointerleave', () => { if (!drawing) { hover = null; render(); } });

        // 開いている間は、後ろの画面のショートカットへキー操作を渡さない
        const onKey = e => {
            if (e.key === 'Escape') { e.preventDefault(); close(undefined); }
            else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); }
            e.stopPropagation();
        };
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', fit);
        function close(result) {
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', fit);
            overlay.remove();
            resolve(result);
        }

        setTool('brush');
        document.body.appendChild(overlay);
        fit();
        render();
        tools.brush.focus();
    });
}

export { maskLayout, buildMaskRequest, applyMaskResult, openMaskEditor };
