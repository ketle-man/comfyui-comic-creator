// ============================================================
// 画面のテーマ（配色）。設定タブの「テーマ」で選ぶ
//
// 保存先: localStorage の ccc_ui_theme = { id, colors, mode, vars }
//   id     … THEMES の id（''=既定の濃色）
//   colors … ユーザーが上書きした色（COLOR_TARGETS の key → #rrggbb）
//   mode / vars … 計算済みの結果。index.html の先頭の短いスクリプトが読み、表示のちらつきを防ぐ
// 既定のまま色も変えていないときは何も保存せず、style.css の値だけで表示する。
// ページの絵や書き出しには影響しない（変えるのは画面の部品の色だけ）。
// 配色は Workflow Studio のテーマと同じ。半透明の色は、重なる画面が透けないように不透明へ直してある。
// ============================================================

import { t } from './i18n.js';

const KEY = 'ccc_ui_theme';
const HEX = /^#[0-9a-f]{6}$/i;

const T = (id, key, bg, panel, field, hover, border, text, text2, primary, accent) => ({ id, key, bg, panel, field, hover, border, text, text2, primary, accent });

export const THEMES = [
    T('', 'theme.default', '#1e1e1e', '#2d2d2d', '#111111', '#3d3d3d', '#3e3e3e', '#e0e0e0', '#cccccc', '#0078d4', '#4dff91'),
    T('deep-ocean', 'theme.deepOcean', '#1a1a2e', '#16213e', '#1e2a4a', '#253358', '#2a3a5c', '#e0e0e0', '#a0a0b0', '#2672d6', '#9d85ff'),
    T('pop-vibrant', 'theme.popVibrant', '#f8f9fa', '#ffffff', '#ffffff', '#f0f4ff', '#e0e0e0', '#2d2d2d', '#666666', '#ff6b6b', '#00d2d3'),
    T('light-minimalist', 'theme.lightMinimalist', '#ffffff', '#f5f5f5', '#ffffff', '#f0f4ff', '#dddddd', '#333333', '#888888', '#4a9eff', '#6366f1'),
    T('cyberpunk', 'theme.cyberpunk', '#000000', '#0a0a0a', '#0d0d0d', '#1a1a1a', '#04451a', '#00ff41', '#00cc33', '#ff00ff', '#00ffff'),
    T('glassmorphism', 'theme.glassmorphism', '#1a0533', '#2c1943', '#240f3d', '#3f2d54', '#43325a', '#f0f0f0', '#c0c0d0', '#7b68ee', '#da77f2'),
    T('neumorphism', 'theme.neumorphism', '#d1d9e6', '#dbe2ed', '#e4eaf3', '#c8d0dd', '#b3bccb', '#3d4657', '#5a6578', '#6c8ebf', '#7986cb'),
    T('retro-pixel', 'theme.retroPixel', '#2c2c34', '#3a3a44', '#24242c', '#4a4a54', '#000000', '#f0f0e0', '#b0b0a0', '#5b8fd4', '#d45bd4'),
    T('pastel-dream', 'theme.pastelDream', '#f0e6ff', '#e8f5e9', '#ffffff', '#fff3e0', '#e1bee7', '#5d4e75', '#8e7ca8', '#b39ddb', '#80deea'),
    T('brutalism', 'theme.brutalism', '#ffffff', '#f0f0f0', '#ffffff', '#ccff00', '#000000', '#000000', '#333333', '#ccff00', '#000000'),
    T('earthy', 'theme.earthy', '#f5e6d3', '#ede0d4', '#fff8f0', '#e3d2c0', '#d4b896', '#3e2723', '#6d4c41', '#8d6e63', '#bf6830'),
    T('material', 'theme.material', '#fafafa', '#ffffff', '#ffffff', '#e8eaf6', '#e0e0e0', '#212121', '#757575', '#3f51b5', '#ff4081'),
    T('monotone-accent', 'theme.monotoneAccent', '#f7f7f7', '#ffffff', '#ffffff', '#f0f0f0', '#d0d0d0', '#1a1a1a', '#808080', '#ff6b35', '#ff6b35'),
    T('corporate', 'theme.corporate', '#f0f4f8', '#ffffff', '#ffffff', '#ebf0f6', '#cbd5e1', '#1e293b', '#64748b', '#2563eb', '#7c3aed'),
];

// 上書きできる色
export const COLOR_TARGETS = ['bg', 'panel', 'field', 'border', 'text', 'primary'];

// ---- 色の計算 ----
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, ratio) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * ratio)); };
const lum = (h) => { const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// 背景に対して読める濃さになるまで、本文の色へ近づける
function readable(color, text, backs, min = 4.5) {
    for (let r = 0; r < 1; r += 0.1) {
        const c = mix(color, text, r);
        if (backs.every((b) => contrast(c, b) >= min)) return c;
    }
    return text;
}

function cleanColors(colors) {
    return Object.fromEntries(COLOR_TARGETS.filter((k) => HEX.test(colors?.[k])).map((k) => [k, colors[k].toLowerCase()]));
}

// 選択 → 画面へ入れる変数。既定のままなら null
export function resolveTheme({ id = '', colors = {} } = {}) {
    const base = THEMES.find((x) => x.id === id) || THEMES[0];
    const own = cleanColors(colors);
    if (!base.id && !Object.keys(own).length) return null;
    const c = { ...base, ...own };
    const light = lum(c.bg) > 0.3;
    const backs = [c.bg, c.panel];
    if (own.bg || own.panel || own.text) c.hover = mix(c.panel, c.text, 0.12);
    const soft = (color) => readable(color, c.text, backs);
    const text2 = soft(c.text2);
    return {
        mode: light ? 'light' : 'dark',
        vars: {
            '--bg-color': c.bg, '--secondary-color': c.panel, '--hover-color': c.hover, '--border-color': c.border,
            '--text-color': c.text, '--text-secondary': text2, '--text-muted': text2, '--text-dim': text2,
            '--primary-color': c.primary, '--on-primary': contrast('#ffffff', c.primary) >= 4.5 || contrast('#ffffff', c.primary) >= contrast('#000000', c.primary) ? '#ffffff' : '#000000',
            '--field-bg': c.field, '--input-bg': c.field, '--field-text': readable(c.text, light ? '#000000' : '#ffffff', [c.field]),
            '--strong-text': light ? '#000000' : '#ffffff',
            '--bg-tertiary': mix(c.bg, c.text, 0.04),
            '--btn-bg': mix(c.panel, c.text, 0.08), '--btn-hover': mix(c.panel, c.text, 0.18), '--btn-text': c.text,
            '--tint': light ? '0, 0, 0' : '255, 255, 255', '--shade': light ? 'rgba(0, 0, 0, 0.05)' : 'rgba(0, 0, 0, 0.2)',
            '--ok-text': soft(light ? '#2e7d32' : '#81c784'), '--err-text': soft(light ? '#c62828' : '#e57373'),
            '--info-text': soft(light ? '#1565c0' : '#64b5f6'), '--warn-text': soft(light ? '#8a5a00' : '#e0b040'), '--warning-color': soft(light ? '#8a5a00' : '#e0b040'),
            '--on-text': soft(c.accent), '--link-text': soft(c.primary),
        },
    };
}

// ---- 保存と反映 ----
function load() {
    try {
        const s = JSON.parse(localStorage.getItem(KEY) || '{}');
        return { id: THEMES.some((x) => x.id === s.id) ? s.id : '', colors: cleanColors(s.colors) };
    } catch { return { id: '', colors: {} }; }
}

let _applied = [];
export function applyTheme(state = load()) {
    const root = document.documentElement;
    const res = resolveTheme(state);
    // 先頭のスクリプトが入れた分も消す
    [...new Set([..._applied, ...[...root.style].filter((k) => k.startsWith('--'))])].forEach((k) => root.style.removeProperty(k));
    _applied = Object.keys(res?.vars || {});
    if (!res) { delete root.dataset.theme; delete root.dataset.themeMode; return null; }
    root.dataset.theme = state.id || 'custom';
    root.dataset.themeMode = res.mode;
    _applied.forEach((k) => root.style.setProperty(k, res.vars[k]));
    return res;
}

function save(state) {
    const res = applyTheme(state);
    if (res) localStorage.setItem(KEY, JSON.stringify({ ...state, ...res }));
    else localStorage.removeItem(KEY);
}

export function initThemeSettings() {
    applyTheme();
    window.addEventListener('storage', (e) => { if (e.key === KEY) { applyTheme(); render(); } });
    const box = document.getElementById('theme-settings-body');
    if (!box) return;

    function render(focus) {
        const state = load();
        const base = THEMES.find((x) => x.id === state.id);
        box.innerHTML = `
            <div class="theme-grid" role="radiogroup" aria-label="${t('theme.title')}">
                ${THEMES.map((x) => `<button type="button" class="theme-card" role="radio" aria-checked="${x.id === state.id}" data-theme-id="${x.id}">
                    <span class="theme-swatch">${[x.bg, x.panel, x.primary, x.accent].map((c) => `<span style="background:${c}"></span>`).join('')}</span>
                    <span>${t(x.key)}</span></button>`).join('')}
            </div>
            <details class="theme-custom" ${Object.keys(state.colors).length || focus?.startsWith('[data-color') ? 'open' : ''}>
                <summary>${t('theme.customize')}</summary>
                <div class="theme-colors">
                    ${COLOR_TARGETS.map((k) => `<label><input type="color" data-color="${k}" value="${state.colors[k] || base[k]}"> ${t('theme.color_' + k)}</label>`).join('')}
                </div>
                <button type="button" class="btn small secondary" data-theme-reset ${Object.keys(state.colors).length ? '' : 'disabled'}>${t('theme.resetColors')}</button>
            </details>`;
        box.querySelectorAll('[data-theme-id]').forEach((b) => b.addEventListener('click', () => {
            save({ ...state, id: b.dataset.themeId });
            render(`[data-theme-id="${b.dataset.themeId}"]`);
        }));
        box.querySelectorAll('[data-color]').forEach((i) => i.addEventListener('input', () => {
            state.colors[i.dataset.color] = i.value;
            save(state);
            box.querySelector('[data-theme-reset]').disabled = false;
        }));
        box.querySelector('[data-theme-reset]').addEventListener('click', () => { save({ id: state.id, colors: {} }); render('summary'); });
        if (focus) box.querySelector(focus)?.focus();
    }
    render();
}
