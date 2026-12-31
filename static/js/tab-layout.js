// ============================================================
// 上部タブの表示・非表示と並び順（設定タブで変更する。Workflow Studio の tab-layout.js と同じ考え方）
//
// 保存先: localStorage の ccc_tab_layout = { order: [タブid], hidden: [タブid] }
// ============================================================

import { t } from './i18n.js';

const KEY = 'ccc_tab_layout';
const ALWAYS_SHOWN = 'settings';   // この設定へ戻る入り口なので、常に表示する

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const row = () => document.querySelector('header .tabs');
const buttons = () => [...row().querySelectorAll(':scope > .tab-btn')];

let _defaults = null;   // index.html での並び。動かす前に読む
const defaults = () => (_defaults ||= buttons().map((b) => b.dataset.tab));

// 今は無いタブは捨てる。更新で増えたタブは末尾ではなく、もともと左隣だったタブの右に入れる
export function normalizeLayout(saved, base) {
    const known = (list) => [...new Set(Array.isArray(list) ? list : [])].filter((id) => base.includes(id));
    const order = known(saved?.order);
    base.forEach((id, i) => {
        if (!order.includes(id)) order.splice(i === 0 ? 0 : order.indexOf(base[i - 1]) + 1, 0, id);
    });
    return { order, hidden: known(saved?.hidden).filter((id) => id !== ALWAYS_SHOWN) };
}

function current() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { /* 壊れていたら初期状態 */ }
    return normalizeLayout(saved, defaults());
}

function save(layout) {
    if (layout) localStorage.setItem(KEY, JSON.stringify(layout));
    else localStorage.removeItem(KEY);
    applyTabLayout();
}

export function applyTabLayout() {
    const { order, hidden } = current();
    const map = new Map(buttons().map((b) => [b.dataset.tab, b]));
    const after = buttons().at(-1).nextElementSibling;   // タブの後ろのボタン（ws再読込など）は動かさない
    if (order.some((id, i) => buttons()[i].dataset.tab !== id)) order.forEach((id) => row().insertBefore(map.get(id), after));
    // 開いている間は CSS で見せるので、ほかのボタンから隠したタブへ移っても使える
    map.forEach((b, id) => b.classList.toggle('tab-off', hidden.includes(id)));
}

// 起動時に開くタブ（表示している先頭のタブ）
export function startTab() {
    const { order, hidden } = current();
    return order.find((id) => !hidden.includes(id));
}

export function initTabLayoutSettings() {
    const box = document.getElementById('tab-layout-settings-body');
    if (!box) return;

    function render(focus) {
        const { order, hidden } = current();
        const names = new Map(buttons().map((b) => [b.dataset.tab, b.textContent.trim()]));
        box.innerHTML = `
            <div class="tab-layout-list">
                ${order.map((id, i) => {
                    const name = esc(names.get(id));
                    const fixed = id === ALWAYS_SHOWN;
                    return `<div class="tab-layout-row" draggable="true" data-id="${id}">
                        <span class="tab-layout-handle" aria-hidden="true">⠿</span>
                        <label><input type="checkbox" ${hidden.includes(id) ? '' : 'checked'} ${fixed ? 'disabled' : ''}> ${name}${fixed ? ` <small>${t('tabLayout.always')}</small>` : ''}</label>
                        <button type="button" class="btn small secondary" data-move="up" title="${t('tabLayout.up')}" aria-label="${t('tabLayout.up')}: ${name}" ${i === 0 ? 'disabled' : ''} data-ic="chevron-up"></button>
                        <button type="button" class="btn small secondary" data-move="down" title="${t('tabLayout.down')}" aria-label="${t('tabLayout.down')}: ${name}" ${i === order.length - 1 ? 'disabled' : ''} data-ic="chevron-down"></button>
                    </div>`;
                }).join('')}
            </div>
            <button type="button" class="btn small secondary" data-reset>${t('tabLayout.reset')}</button>`;

        const place = (id, refId, after) => {
            const next = order.filter((x) => x !== id);
            next.splice(next.indexOf(refId) + (after ? 1 : 0), 0, id);
            save({ order: next, hidden });
        };
        const clearMarks = () => box.querySelectorAll('.drop-before, .drop-after').forEach((r) => r.classList.remove('drop-before', 'drop-after'));
        const dragged = () => box.querySelector('.dragging')?.dataset.id;

        box.querySelector('[data-reset]').addEventListener('click', () => { save(null); render({ selector: '[data-reset]' }); });
        box.querySelectorAll('.tab-layout-row').forEach((el, i) => {
            const id = el.dataset.id;
            el.querySelector('input').addEventListener('change', (e) => {
                save({ order, hidden: e.target.checked ? hidden.filter((x) => x !== id) : [...hidden, id] });
                render({ id, selector: 'input' });
            });
            el.querySelectorAll('[data-move]').forEach((btn) => btn.addEventListener('click', () => {
                const up = btn.dataset.move === 'up';
                place(id, order[i + (up ? -1 : 1)], !up);
                render({ id, selector: `[data-move="${btn.dataset.move}"]` });
            }));
            const isAfter = (e) => { const r = el.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
            el.addEventListener('dragstart', (e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', '');
                el.classList.add('dragging');
            });
            el.addEventListener('dragend', () => { el.classList.remove('dragging'); clearMarks(); });
            el.addEventListener('dragover', (e) => {
                if (!dragged()) return;
                e.preventDefault();
                clearMarks();
                if (dragged() !== id) el.classList.add(isAfter(e) ? 'drop-after' : 'drop-before');
            });
            el.addEventListener('drop', (e) => {
                const from = dragged();
                if (!from) return;
                e.preventDefault();
                if (from === id) return;
                place(from, id, isAfter(e));
                render();
            });
        });

        if (focus) {
            const scope = focus.id ? box.querySelector(`[data-id="${focus.id}"]`) : box;
            const target = scope?.querySelector(focus.selector);
            // 端まで動かすと押したボタンが無効になるので、同じ行のもう一方へ移す
            (target?.disabled ? scope.querySelector('button:not(:disabled)') : target)?.focus();
        }
    }
    render();
}
