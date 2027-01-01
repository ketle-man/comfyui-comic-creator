// ============================================================
// main.js 分割ファイル (追加): AIチャットに見せる絵（31-ai-panel.js・31a-ai-panel-tools.js から利用）
// 主なトップレベル定義: pagePicture, canvasPicture, initPictures, renderPictureTray, takePictures, messagePictures
//
// 絵の渡し方は2つ。
//   - 利用者が添付する … 「絵を見せる」の選択（レイアウト: ページ・コマ、Image: キャンバス・レイヤー）、📎、貼り付け、ドロップ
//   - AIがツールで見る  … look_at_page / look_at_canvas（31a）
// 会話に保存するのは縮小画像だけ。LLMへ送る絵はこのファイルのメモリに置くので、再読み込みすると送れなくなる
// （messagePictures が、その旨を文でLLMへ伝える）。
// ============================================================

import { t } from '../i18n.js';
import { state } from './01-state.js';
import { dbGet } from './00-db.js';
import { getBoundingBoxFromPoints } from './08-panels-images.js';
import { buildMergedSvg } from './07-pages.js';
import { drawSvgOnCanvas, embedFontsInSvg } from './12-text-png-export.js';

const SEND_MAX_PX = 1024;      // LLMへ送る絵の長辺
const THUMB_PX = 128;          // 会話に残す縮小画像の長辺
export const PICTURES_MAX = 4; // 1回の送信・1回のやり取りで送る枚数

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const kept = new Map();        // 添付の id → 送る絵（data URL）
let tray = [];                 // 送信前の添付 [{ id, label, thumb }]
let seq = 0;

// ============================================================
// 絵を作る
// ============================================================

function toJpeg(source, width, height, maxPx, quality) {
    const scale = Math.min(1, maxPx / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';    // 透明な部分は白にする
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
}

// 戻り値: { label, data, thumb }
function picture(source, width, height, label) {
    return { label, data: toJpeg(source, width, height, SEND_MAX_PX, 0.88), thumb: toJpeg(source, width, height, THUMB_PX, 0.7) };
}

export function pagePanels() {
    return [...(state.activePage?.panels || [])]
        .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
        .map((panel, i) => ({ panel, number: i + 1, bbox: panel.points ? getBoundingBoxFromPoints(panel.points) : null }));
}

// 開いているページ、または1つのコマ（番号）を、出力と同じ見た目（下書きは除く）で描く
// name: ほかのページを全体で描くときの、ページの名前と見出し
export async function pagePicture(number = null, { name = state.activePage?.name, label = t('aiPanel.picPage') } = {}) {
    if (!name) throw new Error(t('layout.msgNoActivePage'));
    const record = await dbGet('pages', name);
    const svgText = record && (buildMergedSvg(record) || record.svgContent);
    if (!svgText) throw new Error(t('page.msgPageDataNotFound', name));
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const root = doc.documentElement;
    let box;
    if (number == null) {
        const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
        box = vb.length === 4 && vb[2] > 0 && vb[3] > 0 ? { x: vb[0], y: vb[1], width: vb[2], height: vb[3] }
            : { x: 0, y: 0, width: record.width || 21000, height: record.height || 29700 };
    } else {
        box = pagePanels().find((p) => p.number === number)?.bbox;
        if (!box?.width || !box?.height) throw new Error(t('aiPanel.picNoPanel', number));
    }
    root.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    const scale = SEND_MAX_PX / Math.max(box.width, box.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(box.width * scale));
    canvas.height = Math.max(1, Math.round(box.height * scale));
    await drawSvgOnCanvas(canvas.getContext('2d'), await embedFontsInSvg(new XMLSerializer().serializeToString(doc)), canvas.width, canvas.height);
    return picture(canvas, canvas.width, canvas.height, number == null ? label : t('aiPanel.picPanel', number));
}

const imageTab = () => window._ccImageTab;
export const hasCanvas = () => !!imageTab()?._layerMgr;

// Imageタブのキャンバス全体（保存時と同じ合成）、または選択中のレイヤー
export function canvasPicture(layerOnly = false) {
    const tab = imageTab();
    if (!hasCanvas()) throw new Error(t('aiPanel.picNoCanvas'));
    const layer = layerOnly ? tab._layerMgr.activeLayer : null;
    const canvas = layerOnly ? layer?.canvas : tab._buildCompositeCanvas();
    if (!canvas?.width || !canvas.height) throw new Error(t('aiPanel.picNoCanvas'));
    return picture(canvas, canvas.width, canvas.height, layer ? t('aiPanel.picLayer', layer.name) : t('aiPanel.picCanvas'));
}

async function blobPicture(blob, label) {
    const url = URL.createObjectURL(blob);
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return picture(img, img.naturalWidth || 1024, img.naturalHeight || 1024, label);
    } catch {
        throw new Error(t('aiPanel.picNotImage', label));
    } finally {
        URL.revokeObjectURL(url);
    }
}

// ============================================================
// 送信前の添付
// ============================================================

let report = () => {};         // (kind, text) … パネルの状態欄

function attach(pic) {
    if (tray.length >= PICTURES_MAX) throw new Error(t('aiPanel.picTooMany', PICTURES_MAX));
    const id = `p${Date.now().toString(36)}${seq++}`;
    kept.set(id, pic.data);
    tray.push({ id, label: pic.label, thumb: pic.thumb });
}

async function attachAll(makers) {
    report('busy', t('aiPanel.picPreparing'));
    try {
        for (const make of makers) attach(await make());
        report('', '');
    } catch (e) {
        report('error', e.message);
    }
    renderTray();
    $('ai-panel-input').focus();
}

const attachFiles = (files) => attachAll([...files].map((f) => () => blobPicture(f, f.name || t('aiPanel.picImage'))));

function renderTray() {
    const box = $('ai-panel-tray');
    box.style.display = tray.length ? '' : 'none';
    box.innerHTML = tray.map((p) => `<span class="ai-pic" title="${esc(p.label)}"><img src="${esc(p.thumb)}" alt="" /><span>${esc(p.label)}</span><button type="button" data-remove="${esc(p.id)}" title="${esc(t('aiPanel.picRemove'))}">✕</button></span>`).join('');
}

// 選択欄はそのタブで見せられる物だけにする。無いタブでは隠す（📎・貼り付け・ドロップはどのタブでも使える）
function fillSelect(tab) {
    const options = [];
    if (tab === 'layout' && state.activePage) {
        options.push(['page', t('aiPanel.picPage')]);
        pagePanels().forEach(({ panel, number }) => options.push([`panel:${number}`,
            t('aiPanel.picPanel', number) + (panel.id === state.selectedPanelId ? t('aiPanel.picSelected') : '')]));
    }
    if (tab === 'image' && hasCanvas()) options.push(['canvas', t('aiPanel.picCanvas')], ['layer', t('aiPanel.picActiveLayer')]);
    const select = $('ai-panel-look');
    select.style.display = tab === 'layout' || tab === 'image' ? '' : 'none';
    select.innerHTML = `<option value="">${esc(t('aiPanel.picShow'))}</option>`
        + (options.length ? options.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('')
            : `<option value="" disabled>${esc(t(tab === 'image' ? 'aiPanel.picNoCanvas' : 'layout.msgNoActivePage'))}</option>`);
}

export function renderPictureTray(tab, busy) {
    fillSelect(tab);
    $('ai-panel-look').disabled = busy;
    $('ai-panel-file-btn').disabled = busy;
    renderTray();
}

// 送信する添付を取り出して、欄を空にする
export function takePictures() {
    const out = tray;
    tray = [];
    renderTray();
    return out;
}

export const hasPictures = () => tray.length > 0;

/**
 * 会話 → 添付の絵を付けた会話（LLMへ送る形）。新しいものから PICTURES_MAX 枚までを送り、
 * 送れない絵は文で伝える。canSee=false なら絵は送らない。
 */
export function messagePictures(messages, canSee) {
    let left = canSee ? PICTURES_MAX : 0;
    return [...messages].reverse().map((m) => {
        if (!m.images?.length) return m;
        const sent = m.images.filter((p) => kept.has(p.id) && left-- > 0);
        const names = (list) => list.map((p) => p.label).join(', ');
        const gone = m.images.filter((p) => !sent.includes(p));
        return {
            ...m,
            content: [
                sent.length ? `[Attached pictures, in order: ${names(sent)}]` : '',
                gone.length ? `[Not visible to you any more: ${names(gone)}. If you need them, ask the user to attach them again.]` : '',
                m.content,
            ].filter(Boolean).join('\n'),
            images: sent.map((p) => kept.get(p.id)),
        };
    }).reverse();
}

export function initPictures(onStatus, isBusy, currentTab) {
    report = onStatus;
    const select = $('ai-panel-look');
    // コマの選択やページの切り替えは知らせが来ないので、開く直前に作り直す
    select.addEventListener('pointerdown', () => fillSelect(currentTab()));
    select.addEventListener('focus', () => fillSelect(currentTab()));
    select.addEventListener('change', () => {
        const v = select.value;
        select.value = '';
        if (!v || isBusy()) return;
        attachAll([async () => {
            if (v === 'page') return pagePicture();
            if (v.startsWith('panel:')) return pagePicture(Number(v.slice(6)));
            return canvasPicture(v === 'layer');
        }]);
    });
    const file = $('ai-panel-file');
    $('ai-panel-file-btn').addEventListener('click', () => file.click());
    file.addEventListener('change', () => { attachFiles(file.files); file.value = ''; });
    $('ai-panel-tray').addEventListener('click', (e) => {
        const id = e.target.closest('[data-remove]')?.dataset.remove;
        if (!id) return;
        tray = tray.filter((p) => p.id !== id);
        kept.delete(id);
        renderTray();
    });
    $('ai-panel-input').addEventListener('paste', (e) => {
        const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (!files.length || isBusy()) return;
        e.preventDefault();
        attachFiles(files);
    });
    // ドロップ: ファイルのほか、アプリ内の画像（生成結果など。同じサーバーのものだけ）も受け取る
    const main = $('ai-panel-main');
    main.addEventListener('dragover', (e) => {
        if (![...e.dataTransfer.types].some((x) => x === 'Files' || x === 'text/uri-list')) return;
        e.preventDefault();
        e.stopPropagation();
    });
    main.addEventListener('drop', (e) => {
        const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
        const link = e.dataTransfer.getData('text/uri-list').split('\n')[0].trim();
        if (!files.length && !link) return;
        e.preventDefault();
        e.stopPropagation();
        if (isBusy()) return;
        if (files.length) { attachFiles(files); return; }
        attachAll([async () => {
            const url = new URL(link, location.origin);
            if (url.origin !== location.origin && url.protocol !== 'data:') throw new Error(t('aiPanel.picOtherSite'));
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return blobPicture(await res.blob(), t('aiPanel.picImage'));
        }]);
    });
}
