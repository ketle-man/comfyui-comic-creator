/**
 * Unlimited-SVG（baidu/Unlimited-SVG、画像→SVG の生成モデル）を ComfyUI 経由で呼ぶクライアント。DOM 非依存。
 *
 * ノードパックは4種類あり、どれも別のノード名・引数を使う。入っているものを /object_info で調べて使い分ける:
 *   t8       T8mars/Comfyui-Unlimited-SVG-T8（量子化した重みに対応）
 *   jtydhr88 jtydhr88/ComfyUI-UnlimitedSVG
 *   nynxz    Nynxz/ComfyUI-UnlimitedSVG（標準の CLIPLoader で読み込む）
 *   fl       filliptm/ComfyUI-FL-UnlimitedSVG
 * 重みの自動ダウンロード（数GB）は起こさない。fl は download_if_missing を必ず false にする。
 * CC は ComfyUI から配信されるので、既定の接続先は同一オリジン。
 */

const POLL_MS = 500;
const TIMEOUT_MS = 20 * 60 * 1000;

const base = (b) => (b || location.origin).replace(/\/+$/, '');

async function nodeInfo(b, name) {
    try {
        const res = await fetch(`${base(b)}/api/object_info/${encodeURIComponent(name)}`);
        return res.ok ? (await res.json())[name] ?? null : null;
    } catch (_) {
        return null;
    }
}

/** 入力の選択肢。新形式 ["COMBO", {options}] と旧形式 [[...]] の両方 */
function options(info, input) {
    const spec = info?.input?.required?.[input];
    return Array.isArray(spec?.[0]) ? spec[0] : (spec?.[1]?.options || []);
}

const isSvgWeight = (n) => /unlimited[-_ ]?svg/i.test(n);

/**
 * パックごとのグラフの作り方。text は SVG 文字列（STRING）の出力、svg は SVG 型の出力。
 * 文字列で受け取れるものは PreviewAny で読む（output フォルダにファイルを残さない）。
 */
const PACKS = {
    t8: {
        detail: ['2048', '1536', '1280', '1024'],
        graph: (o) => ({
            ld: { class_type: 'UnlimitedSVGLoader', inputs: { model_name: o.model, compute_dtype: 'auto', kv_cache_dtype: 'auto', moe_kernel: 'auto_fused_triton', device_strategy: 'auto_vram' } },
            gen: { class_type: 'UnlimitedSVGGenerate', inputs: {
                model: ['ld', 0], image: ['img', 0], task_preset: 'custom', max_new_tokens: Math.min(30000, o.maxTokens),
                temperature: o.temperature, top_p: o.temperature > 0 ? 0.9 : 1, top_k: 0, seed: o.seed, resolution: o.detail,
                speculative_decoding: 'auto_svg_ngram_trie', use_cuda_graph: true, auto_crop_viewbox: true,
                repair_incomplete_svg: true, anti_loop_guard: o.temperature > 0, prompt: '<image> SVG:',
            } },
        }),
        text: ['gen', 1],
    },
    jtydhr88: {
        graph: (o) => ({
            ld: { class_type: 'UnlimitedSVGLoader', inputs: { model_name: o.model } },
            gen: { class_type: 'UnlimitedSVGImageToSVG', inputs: { image: ['img', 0], clip: ['ld', 0], max_length: Math.min(32768, o.maxTokens), temperature: o.temperature, seed: o.seed } },
        }),
        svg: ['gen', 0],
    },
    nynxz: {
        detail: ['2048', '1280', '1024'],
        graph: (o) => ({
            ld: { class_type: 'CLIPLoader', inputs: { clip_name: o.model, type: 'stable_diffusion' } },
            gen: { class_type: 'UnlimitedSVG_ImageToSVG', inputs: {
                model: ['ld', 0], image: ['img', 0], temperature: o.temperature, max_tokens: Math.min(32768, o.maxTokens), seed: o.seed,
                image_size: +o.detail, auto_close_svg: true, crop_to_aspect: true,
            } },
        }),
        text: ['gen', 1],
    },
    fl: {
        graph: (o) => ({
            ld: { class_type: 'FLUnlimitedSVGModelLoader', inputs: { download_if_missing: false, precision: 'bf16', cuda_graphs: true } },
            gen: { class_type: 'FLUnlimitedSVGVectorize', inputs: {
                model: ['ld', 0], images: ['img', 0], seed: o.seed, temperature: o.temperature,
                max_new_tokens: Math.min(30976, Math.ceil(o.maxTokens / 256) * 256), crop_to_image: true,
            } },
        }),
        text: ['gen', 2],
    },
};

/**
 * 使えるパックと重みの候補。重みが見つからないパックは models が空（fl は一覧を持たないので ['']）。
 * @returns {Promise<{ pack: string, models: string[], detail: string[] }[]>} 使える順
 */
export async function unlimitedSvgStatus(b) {
    const [t8, jt, loader, ny, fl] = await Promise.all(
        ['UnlimitedSVGGenerate', 'UnlimitedSVGImageToSVG', 'UnlimitedSVGLoader', 'UnlimitedSVG_ImageToSVG', 'FLUnlimitedSVGVectorize']
            .map(n => nodeInfo(b, n)));
    // t8 と jtydhr88 は UnlimitedSVGLoader という同じ名前のノードを持ち、両方入れると片方だけが有効になる
    const t8Loader = !!loader?.input?.required?.compute_dtype;
    const found = [];
    if (t8 && t8Loader) found.push({ pack: 't8', models: options(loader, 'model_name').filter(n => /\.safetensors$/i.test(n)) });
    if (jt && loader && !t8Loader) found.push({ pack: 'jtydhr88', models: options(loader, 'model_name').filter(isSvgWeight) });
    if (ny) found.push({ pack: 'nynxz', models: options(await nodeInfo(b, 'CLIPLoader'), 'clip_name').filter(isSvgWeight) });
    if (fl) found.push({ pack: 'fl', models: [''] });
    return found
        .map(f => ({ ...f, detail: PACKS[f.pack].detail || [] }))
        .sort((x, y) => (y.models.length > 0) - (x.models.length > 0));
}

async function uploadImage(b, blob) {
    const form = new FormData();
    form.append('image', new File([blob], `cc_vector_${Date.now()}.png`, { type: 'image/png' }));
    form.append('subfolder', 'cc_vector');
    form.append('overwrite', 'true');
    const res = await fetch(`${base(b)}/api/upload/image`, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`upload HTTP ${res.status}`);
    const d = await res.json();
    return d.subfolder ? `${d.subfolder}/${d.name}` : d.name;
}

/** 生成済みトークン数を受け取る WebSocket。つながらなくても生成には影響しない。戻り値は閉じる関数 */
function watchProgress(b, clientId, onTokens) {
    return new Promise(resolve => {
        let ws;
        try { ws = new WebSocket(`${base(b).replace(/^http/, 'ws')}/ws?clientId=${clientId}`); }
        catch (_) { resolve(() => {}); return; }
        ws.onmessage = (e) => {
            if (typeof e.data !== 'string') return;
            try {
                const m = JSON.parse(e.data);
                if (m.type === 'progress' && m.data?.node === 'gen') onTokens(m.data.value);
            } catch (_) { /* 関係のないメッセージ */ }
        };
        const done = () => resolve(() => ws.close());
        ws.onopen = ws.onerror = done;
        setTimeout(done, 1500);
    });
}

/** 自分が投入した生成だけを止める。待機中ならキューから外し、実行中のときだけ割り込む */
async function cancelPrompt(b, promptId) {
    const post = (path, body) => fetch(`${base(b)}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await post('/api/queue', { delete: [promptId] });
    const q = await (await fetch(`${base(b)}/api/queue`)).json();
    if ((q.queue_running || []).some(item => item[1] === promptId)) await post('/api/interrupt', { prompt_id: promptId });
}

const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/**
 * 画像1枚を SVG の文字列に変換する。中止したときは name が 'AbortError' の例外を投げる。
 * @param {object} o { base, pack, model, image: Blob, temperature, seed, maxTokens, detail, signal, onProgress(tokens) }
 */
export async function imageToSvg({ base: b, pack, model, image, temperature = 0, seed = 0, maxTokens = 16384, detail = '2048', signal, onProgress }) {
    const def = PACKS[pack];
    const name = await uploadImage(b, image);
    if (signal?.aborted) throw aborted();
    const g = { img: { class_type: 'LoadImage', inputs: { image: name } }, ...def.graph({ model, temperature, seed, maxTokens, detail }) };
    g.out = def.text
        ? { class_type: 'PreviewAny', inputs: { source: def.text } }
        : { class_type: 'SaveSVGNode', inputs: { svg: def.svg, filename_prefix: 'cc_vector/unlimited_svg' } };

    const clientId = `cc-vector-${crypto.randomUUID()}`;
    const closeWs = await watchProgress(b, clientId, v => onProgress?.(v));
    try {
        const res = await fetch(`${base(b)}/api/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: g, client_id: clientId }) });
        if (!res.ok) {
            const e = await res.json().catch(() => ({}));
            throw new Error(`HTTP ${res.status} ${e?.error?.message || ''} ${Object.values(e?.node_errors || {}).map(n => n.errors?.[0]?.details).join(' ')}`.trim());
        }
        const { prompt_id: pid } = await res.json();
        const t0 = Date.now();
        let h;
        for (;;) {
            if (signal?.aborted) { await cancelPrompt(b, pid).catch(() => {}); throw aborted(); }
            const r = await fetch(`${base(b)}/api/history/${pid}`);
            h = r.ok ? (await r.json())[pid] : null;
            if (h?.status && (h.status.completed || h.status.status_str === 'error')) break;
            if (Date.now() - t0 > TIMEOUT_MS) { await cancelPrompt(b, pid).catch(() => {}); throw new Error('timeout'); }
            await new Promise(ok => setTimeout(ok, POLL_MS));
        }
        if (h.status.status_str === 'error') {
            const msgs = h.status.messages || [];
            if (msgs.some(m => m[0] === 'execution_interrupted')) throw aborted();
            const m = msgs.find(x => x[0] === 'execution_error');
            throw new Error(m ? `${m[1]?.node_type || ''}: ${m[1]?.exception_message || 'error'}`.trim() : 'execution failed');
        }
        const out = h.outputs?.out || {};
        if (def.text) return Array.isArray(out.text) ? out.text.join('\n') : String(out.text || '');
        const f = (out.images || Object.values(out).find(Array.isArray) || [])[0];
        if (!f?.filename) throw new Error('no SVG in the result');
        const r = await fetch(`${base(b)}/api/view?filename=${encodeURIComponent(f.filename)}&subfolder=${encodeURIComponent(f.subfolder || '')}&type=${f.type || 'output'}`);
        if (!r.ok) throw new Error(`view HTTP ${r.status}`);
        return await r.text();
    } finally {
        closeWs();
    }
}
