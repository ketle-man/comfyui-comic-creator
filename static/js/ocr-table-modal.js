// ============================================================
//  OCRタブ: 表の確認・修正モーダル
//  左に元画像の切り抜き、右に表を並べ、文字・行・列・結合セルを直して Excel 用（結合・罫線つき）/ TSV / CSV / Markdown でコピーする。
//  公開API: openOcrTableModal({ table, alt, state, rows, crop, onSave })
//    table / alt : ocr-table-core.js の表データ（alt は別モデルの読み取り。無ければ null）
//    state / rows: resolveTable の判定（'ok' | 'differs' | 'single' | 'truncated' | 'manual'）と要確認の行番号
//    shift       : 行の対応は同じで、列の位置だけ違う行がある
//    crop        : 元画像の切り抜き（data URL）
//    onSave      : ({ table, alt, rows }) => void  「適用」で呼ぶ
//  表の中身はモデルの出力なので、必ず textContent / value で入れる（innerHTML に入れない）。
// ============================================================

import { t } from './i18n.js';
import { insertRow, deleteRow, insertCol, deleteCol, splitCell, mergeCell, cellMap, compareTables, countOther, toTsv, toCsv, toHtml, toMarkdown } from './ocr-table-core.js';

const REPEAT_KEY = 'ccc_ocr_table_repeat';
export function tableRepeat() { try { return localStorage.getItem(REPEAT_KEY) !== '0'; } catch (_) { return true; } }

/**
 * Excel に結合セル・罫線ごと貼り付けられる形でコピーする（HTML とタブ区切りの両方を入れる）。
 * navigator.clipboard は HTML を整形して Excel 用の書式を落とすことがあり、http の LAN 接続では使えないため copy イベントで書き込む。
 */
export function copyTableForExcel(table) {
    let done = false;
    const onCopy = (e) => {
        e.clipboardData.setData('text/html', toHtml(table));
        e.clipboardData.setData('text/plain', toTsv(table, tableRepeat()));
        e.preventDefault(); e.stopImmediatePropagation();
        done = true;
    };
    window.addEventListener('copy', onCopy, true);
    try { document.execCommand('copy'); } catch (_) { /* done のまま false */ }
    window.removeEventListener('copy', onCopy, true);
    return done;
}

const UNDO_MAX = 50;

/** 食い違いの内容を文章にする（一覧の印の説明と、モーダルの上の帯で共用） */
export function tableStatusText({ table, state, rows = [], shift = false }) {
    if (state !== 'differs') return t(`ocr.tblState.${state}`);
    const texts = countOther(table), out = [];
    if (rows.length) out.push(t('ocr.tblState.differs', rows.length));
    if (shift) out.push(t('ocr.tblShift'));
    if (texts) out.push(t('ocr.tblTexts', texts));
    return (out.length ? out : [t('ocr.tblMissing')]).join(' ');
}

export function openOcrTableModal({ table, alt = null, state = 'manual', rows = [], shift = false, crop = '', onSave }) {
    let cur = structuredClone(table), other = alt ? structuredClone(alt) : null, suspect = new Set(rows);
    let sel = { r: 0, c: 0 };
    const undo = [];

    const overlay = document.createElement('div');
    overlay.className = 'tsm-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'tsm-dialog ocr-table-dialog';
    dialog.innerHTML = `
        <div class="tsm-header"><h3 data-t="ocr.tableTitle"></h3><button type="button" class="tsm-close-btn" data-act="close">×</button></div>
        <div class="ocr-table-status"></div>
        <div class="ocr-table-tools">
            <button type="button" class="btn small secondary" data-act="rowAdd" data-t="ocr.tblRowAdd"></button>
            <button type="button" class="btn small secondary" data-act="rowDel" data-t="ocr.tblRowDel"></button>
            <button type="button" class="btn small secondary" data-act="colAdd" data-t="ocr.tblColAdd"></button>
            <button type="button" class="btn small secondary" data-act="colDel" data-t="ocr.tblColDel"></button>
            <button type="button" class="btn small secondary" data-act="mergeR" data-t="ocr.tblMergeR"></button>
            <button type="button" class="btn small secondary" data-act="mergeD" data-t="ocr.tblMergeD"></button>
            <button type="button" class="btn small secondary" data-act="split" data-t="ocr.tblSplit"></button>
            <button type="button" class="btn small secondary" data-act="useOther" data-t="ocr.tblUseOther"></button>
            <button type="button" class="btn small secondary" data-act="undo" data-t="bbox.undoDelete"></button>
            <button type="button" class="btn small secondary" data-act="swap" data-t="ocr.tblSwap"></button>
        </div>
        <div class="ocr-table-body"><div class="ocr-table-crop"><img alt=""></div><div class="ocr-table-edit"></div></div>
        <div class="ocr-table-foot">
            <button type="button" class="btn small primary" data-act="excel" data-t="ocr.tblCopyExcel"></button>
            <label><input type="checkbox" data-el="repeat"> <span data-t="ocr.tblRepeat"></span></label>
            <button type="button" class="btn small secondary" data-act="tsv" data-t="ocr.tblCopyTsv"></button>
            <button type="button" class="btn small secondary" data-act="csv" data-t="ocr.tblCopyCsv"></button>
            <button type="button" class="btn small secondary" data-act="md" data-t="ocr.tblCopyMd"></button>
            <span class="ocr-table-msg"></span>
            <button type="button" class="btn small secondary" data-act="close" data-t="common.cancel"></button>
            <button type="button" class="btn small primary" data-act="save" data-t="ocr.tblSave"></button>
        </div>`;
    dialog.querySelectorAll('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
    const $q = (s) => dialog.querySelector(s);
    $q('[data-act="excel"]').title = t('ocr.tblCopyExcelTitle');
    if (crop) $q('.ocr-table-crop img').src = crop; else $q('.ocr-table-crop').remove();
    $q('[data-el="repeat"]').checked = tableRepeat();
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const status = $q('.ocr-table-status');
    status.textContent = tableStatusText({ table, state, rows, shift });
    status.classList.toggle('warn', state !== 'ok' && state !== 'manual');

    const push = () => { undo.push({ cur: structuredClone(cur), other: other && structuredClone(other), suspect: new Set(suspect) }); if (undo.length > UNDO_MAX) undo.shift(); };
    const cellAt = () => cellMap(cur)[Math.min(sel.r, cur.rows - 1)][Math.min(sel.c, cur.cols - 1)];

    function markSel() {
        const s = cellAt();
        dialog.querySelectorAll('.ocr-table-edit td').forEach(td => td.classList.toggle('sel', +td.dataset.r === s.r && +td.dataset.c === s.c));
        $q('[data-act="undo"]').disabled = !undo.length;
        $q('[data-act="swap"]').disabled = !other;
        $q('[data-act="useOther"]').disabled = s.other === undefined && s.orig === undefined;
        $q('[data-act="split"]').disabled = s.rs * s.cs === 1;
        $q('[data-act="mergeR"]').disabled = s.c + s.cs >= cur.cols;
        $q('[data-act="mergeD"]').disabled = s.r + s.rs >= cur.rows;
        $q('[data-act="rowDel"]').disabled = cur.rows <= 1;
        $q('[data-act="colDel"]').disabled = cur.cols <= 1;
    }

    /** 折り返した文字が隠れないよう、入力欄の高さを中身に合わせる */
    const fit = (ta) => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`; };

    function render() {
        const box = $q('.ocr-table-edit');
        const top = box.scrollTop, left = box.scrollLeft;
        const el = document.createElement('table');
        for (let r = 0; r < cur.rows; r++) {
            const tr = document.createElement('tr');
            for (const c of cur.cells.filter(x => x.r === r)) {
                const td = document.createElement('td');
                td.rowSpan = c.rs; td.colSpan = c.cs; td.dataset.r = c.r; td.dataset.c = c.c;
                for (let i = r; i < r + c.rs; i++) if (suspect.has(i)) td.classList.add('suspect');
                if (c.orig) { td.classList.add('fixed'); td.title = t('ocr.tblFixed', c.orig); }
                if (c.other !== undefined) { td.classList.add('other'); td.title = t('ocr.tblOther', c.other); }
                const ta = document.createElement('textarea');
                ta.value = c.text;
                ta.rows = 1;
                ta.addEventListener('focus', () => { sel = { r: c.r, c: c.c }; markSel(); });
                let pushed = false;   // 1回の入力（フォーカス中）を1つの取り消し単位にする
                ta.addEventListener('blur', () => { pushed = false; });
                ta.addEventListener('input', () => {
                    if (!pushed) { push(); pushed = true; }
                    c.text = ta.value; delete c.orig; delete c.other; td.classList.remove('fixed', 'other'); td.removeAttribute('title');
                    fit(ta);
                    markSel();
                });
                td.appendChild(ta); tr.appendChild(td);
            }
            el.appendChild(tr);
        }
        box.replaceChildren(el);
        const tas = [...el.querySelectorAll('textarea')], hs = tas.map(ta => ta.scrollHeight);   // 読み取りをまとめてから書く（大きな表で遅くしない）
        tas.forEach((ta, i) => { ta.style.height = `${hs[i]}px`; });
        box.scrollTop = top; box.scrollLeft = left;
        markSel();
    }

    /** 行の追加・削除に合わせて要確認の行番号をずらす */
    const shiftSuspect = (at, d) => { suspect = new Set([...suspect].filter(r => d > 0 || r !== at).map(r => (r >= at ? r + d : r))); };
    const edit = (next) => { if (next === cur) return; cur = next; render(); };

    const msg = $q('.ocr-table-msg');
    async function copy(text) {
        try { await navigator.clipboard.writeText(text); msg.textContent = t('ocr.copied'); }
        catch (_) { msg.textContent = t('ocr.copyFailed'); }
    }
    const repeat = () => $q('[data-el="repeat"]').checked;
    $q('[data-el="repeat"]').addEventListener('change', () => { try { localStorage.setItem(REPEAT_KEY, repeat() ? '1' : '0'); } catch (_) { /* ignore */ } });

    const close = () => overlay.remove();
    const ACTS = {
        close,
        save: () => { onSave?.({ table: cur, alt: other, rows: [...suspect] }); close(); },
        rowAdd: (s) => { push(); shiftSuspect(s.r + s.rs, 1); edit(insertRow(cur, s.r + s.rs)); },
        rowDel: () => { const r = Math.min(sel.r, cur.rows - 1); push(); shiftSuspect(r, -1); edit(deleteRow(cur, r)); },
        colAdd: (s) => { push(); edit(insertCol(cur, s.c + s.cs)); },
        colDel: () => { push(); edit(deleteCol(cur, Math.min(sel.c, cur.cols - 1))); },
        mergeR: (s) => { push(); edit(mergeCell(cur, s.r, s.c, 'right')); },
        mergeD: (s) => { push(); edit(mergeCell(cur, s.r, s.c, 'down')); },
        split: (s) => { push(); edit(splitCell(cur, s.r, s.c)); },
        // 選択セルの文字を、もう一方の読み取り（補正済みのセルなら補正前）と入れ替える
        useOther: (s) => {
            push();
            const swapTo = s.other ?? s.orig;
            if (s.other !== undefined) s.other = s.text; else s.orig = s.text;
            s.text = swapTo; render();
        },
        undo: () => { const u = undo.pop(); if (!u) return; other = u.other; suspect = u.suspect; edit(u.cur); },
        swap: () => { if (!other) return; push(); const prev = cur; const next = other; other = prev; suspect = new Set(compareTables(next, prev).rows); edit(next); },
        excel: () => { msg.textContent = t(copyTableForExcel(cur) ? 'ocr.copied' : 'ocr.copyFailed'); },
        tsv: () => copy(toTsv(cur, repeat())),
        csv: () => copy(toCsv(cur, repeat())),
        md: () => copy(toMarkdown(cur, repeat())),
    };
    dialog.addEventListener('click', (e) => { const a = e.target.closest('[data-act]')?.dataset.act; if (a) ACTS[a](cellAt()); });
    // 背後のタブのショートカット（Delete で枠を削除など）へキーを渡さない
    overlay.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape' && !e.isComposing) close(); });
    render();
    dialog.querySelector('.ocr-table-edit textarea')?.focus();
}
