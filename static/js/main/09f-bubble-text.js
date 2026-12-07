// ============================================================
// フキダシ管理 追加ファイル: フキダシ内包テキスト
// 「四角/角丸四角/楕円」専用のシンプル形状（textbox-*、後方互換のため残置）に加え、
// 既存の09b-balloon-shapes系（尻尾付き・雲もこもこ/なみなみ等、以下h2タイプ）にも
// 同じテキスト内包の仕組みを統合する。
// フキダシの形状作成は09a/09b/09c/09d側（h2挿入ボタン・ハンドル操作）に任せ、
// 本ファイルは「選択中のフキダシにテキストを内包する」適用処理とレンダリングを担う（編集UIは30-properties-panel.js）
// （導線は「フキダシ形状の作成・調整」と「テキストの詳細設定」の2つに分離する方針）。
// type="module" として読み込まれる（ESモジュール化 G4）。09a〜09fは相互に密結合しており
// 循環importが多数発生するが、循環先シンボルの参照はすべて関数内部に閉じているため安全。
// 主なトップレベル定義: _isBubbleTextType,_bubbleTextUpdateShape,_bubbleTextSyncH2Text,applyBubbleTextToShape,openBubbleTextModal,initBubbleTextTools
// 未ESM化の外部依存（非moduleのグローバル関数はwindowプロパティとして自動的に見えるため、
// 呼び出し箇所は書き換えていない）:
//   state（01-state.js）, _fontMgrGoogleList/_fontMgr/_fontMgrCatNames/_fontMgrCatLabel/_fontMgrLoad（19-font-manager.js）
// ============================================================

import { t } from '../i18n.js';
import { wrapTextKinsoku } from '../kinsoku.js';
import { _isObjectLocked } from './03-layers-panel.js';
import { pushHistory, savePanelSvg } from './07-pages.js';
import { saveOverlaySvg, updateShapePath } from './09b-balloon-shapes.js';
import { renderHandles } from './09c-balloon-handles.js';
import { state } from './01-state.js';
import { _fontMgr, _fontMgrCatLabel, _fontMgrCatNames, _fontMgrGoogleList, _fontMgrLoad } from './19-font-manager.js';
import { focusPropertiesFor } from './30-properties-panel.js';

const BUBBLE_TEXT_PT_TO_SVG = 3.528; // 09a-balloon-init.js のフォントサイズ変換係数を踏襲
// 行（縦書きは列）方向の折り返し長さの既定倍率。内接矩形（楕円は√2で割る）だけで測ると、
// 見やすい文字サイズでは早く改行されすぎるため、行方向だけ1.2倍まで使う。
// balloon-fit-core.js の WRAP_BASE と MCP の comic_logic.py の _WRAP_BASE も同じ値にすること
const BUBBLE_TEXT_WRAP_BASE = 1.2;
// 余白（文字サイズに対する割合）の既定値
const BUBBLE_TEXT_PADDING_EM = 0.5;

let _bubbleTextMeasureCanvas = null;

// shapeType文字列 → 形状種別('rect'|'rounded'|'oval')。対象外はnull
// （新規作成の導線は無いが、過去に作成済みのtextbox-*要素の編集のため判定は維持する）
function _bubbleTextShapeKind(shapeType) {
    if (shapeType === 'textbox-rect') return 'rect';
    if (shapeType === 'textbox-rounded') return 'rounded';
    if (shapeType === 'textbox-oval') return 'oval';
    return null;
}

function _isBubbleTextType(shapeType) {
    return _bubbleTextShapeKind(shapeType) !== null;
}

// 09b-balloon-shapes.js の h2 タイプ判定と同じ集合（尻尾付き・雲を含む既存フキダシ全形状）
function _isH2BalloonType(shapeType) {
    return shapeType === 'bomb' || shapeType === 'thought' || shapeType === 'normal'
        || shapeType === 'rect' || shapeType === 'caption' || shapeType === 'cloudpuffy' || shapeType === 'cloudwavy';
}

// テキストを内包できる対象（textbox-* または h2タイプ）かどうか
function _bubbleTextCanHoldText(shapeType) {
    return _isBubbleTextType(shapeType) || _isH2BalloonType(shapeType);
}

// テキストを1文字ずつ詰めて折り返す（日本語には単語区切りが無いため文字単位で判定する）。
// 行頭・行末の禁則処理つき（kinsoku.js）。
// vertical=true の場合、幅ではなく「文字数×フォントサイズ」を高さの近似値として折返し判定する
// （プロポーショナルフォントの字形実測ではなく近似だが、縦書きの用途では十分実用的なため）。
// 戻り値: { lines: string[], maxLineExtent: number }
function _bubbleTextWrapLines(text, fontFamily, fontSizeSvg, maxExtentSvg, vertical) {
    if (!_bubbleTextMeasureCanvas) _bubbleTextMeasureCanvas = document.createElement('canvas');
    const ctx = _bubbleTextMeasureCanvas.getContext('2d');
    ctx.font = `${fontSizeSvg}px ${fontFamily}`;

    // 1文字単位の折り返し＋禁則処理（kinsoku.js。balloon-fit-core.js の見積もりも同じ関数を使う）
    const lines = wrapTextKinsoku(text,
        (s) => (vertical ? s.length * fontSizeSvg : ctx.measureText(s).width), maxExtentSvg);

    const maxLineExtent = vertical
        ? lines.reduce((m, l) => Math.max(m, l.length * fontSizeSvg), 0)
        : lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
    return { lines, maxLineExtent };
}

// 対象フキダシのテキスト内包エリア(cx,cy,rx,ry,kind)を返す。
// rx/ryは常に「現在の形状サイズ」をそのまま使う（テキスト量に応じて箱を自動拡大することはしない。
// 箱のサイズはハンドルでの調整、またはtextbox-*の場合のみ従来のrx/ryを踏襲する）。
// kind='oval'は内接矩形計算に√2係数を使う形状（textbox-oval、および楕円ベースのh2形状）。
// バクダン/雲は輪郭が凹凸のためテキストがはみ出しやすく、内接矩形をさらに絞る(safety)。
function _bubbleTextAreaFor(el) {
    const cx = parseFloat(el.dataset.cx) || 0;
    const cy = parseFloat(el.dataset.cy) || 0;
    const rx = parseFloat(el.dataset.rx) || 1;
    const ry = parseFloat(el.dataset.ry) || 1;
    const type = el.dataset.shapeType;
    const isOvalKind = type === 'textbox-oval' || type === 'normal' || type === 'thought'
        || type === 'bomb' || type === 'cloudpuffy' || type === 'cloudwavy';
    const safety = (type === 'bomb' || type === 'cloudpuffy' || type === 'cloudwavy') ? 0.75 : 1.0;
    return { cx, cy, rx: rx * safety, ry: ry * safety, kind: isOvalKind ? 'oval' : 'rect' };
}

// フキダシ(g要素)内の内包テキスト(<text>)を、現在のdataset(bubbleText/fontFamily/fontSizeSvg/
// textAlign/textValign/bubbleTextVertical)とareaに合わせて再構築する。textbox-*・h2タイプ共通で使う。
function _bubbleTextRenderText(el, area) {
    const fontFamily = el.dataset.fontFamily || 'BIZ UDPGothic';
    const fontSizeSvg = parseFloat(el.dataset.fontSizeSvg) || 40;
    // 余白と折り返し幅はプロパティでフキダシごとに調整できる（未設定なら既定値）
    const padEmRaw = parseFloat(el.dataset.textPaddingEm);
    const padding = fontSizeSvg * (Number.isFinite(padEmRaw) ? padEmRaw : BUBBLE_TEXT_PADDING_EM);
    const wrapScale = (parseFloat(el.dataset.textWrapScale) || 100) / 100;
    const text = el.dataset.bubbleText || '';
    const vertical = el.dataset.bubbleTextVertical === '1';
    // align=主軸（横書き=水平、縦書き=垂直）、valign=副軸（横書き=垂直、縦書き=水平）。
    // valignの値は常に'top'/'center'/'bottom'で保持し、縦書き時は'top'=左端寄せ・'bottom'=右端寄せとして読み替える
    // （画面上の物理的な位置に寄せる。延長フキダシを重ねて配置した際、テキストを隅に寄せて衝突を避けるための機能）。
    const align = el.dataset.textAlign || 'center';
    const valign = el.dataset.textValign || 'center';
    const lineHeightMult = parseFloat(el.dataset.lineHeightMult) || 1.4;
    const lineHeight = fontSizeSvg * lineHeightMult;
    // 点線ボックスのドラッグで指定した位置オフセット（フキダシのローカル座標、寄せ位置からの追加移動量）
    const ox = parseFloat(el.dataset.textOffsetX) || 0;
    const oy = parseFloat(el.dataset.textOffsetY) || 0;
    const k = area.kind === 'oval' ? Math.SQRT2 : 1;
    // 楕円形状は対角線方向の実効半径がrx/ryそのものより小さい（内接矩形相当のrx/k, ry/k）ため、
    // 折り返し判定だけでなく寄せ位置の計算にも同じkを反映し、どの方向に寄せてもpadding分の
    // 見た目マージンを確保する（端に寄せすぎて輪郭に接触しないようにするため）
    // 行方向（横書き=水平、縦書き=垂直）だけ、既定倍率×折り返し幅の分まで伸ばす。
    // 寄せ位置の計算も同じ範囲を使い、上寄せ・下寄せでも伸ばした範囲の端から並べる
    const stretch = (range) => Math.max(0, range - padding) * BUBBLE_TEXT_WRAP_BASE * wrapScale + padding;
    const hRange = vertical ? area.rx / k : stretch(area.rx / k);
    const vRange = vertical ? stretch(area.ry / k) : area.ry / k;

    const ns = 'http://www.w3.org/2000/svg';
    let textEl = el.querySelector('.bubbletext-text');
    if (!textEl) {
        textEl = document.createElementNS(ns, 'text');
        textEl.setAttribute('class', 'bubbletext-text');
        textEl.style.pointerEvents = 'none';
    }
    el.appendChild(textEl); // 常に最前面へ（h2タイプは背景pathを毎回作り直すため）

    // 背景色ピッカーの継承を受けないよう塗り・線をここで明示する
    textEl.setAttribute('fill', el.dataset.textColor || '#000000');
    textEl.setAttribute('stroke', 'none');
    textEl.setAttribute('font-family', fontFamily);
    textEl.setAttribute('font-size', fontSizeSvg);
    textEl.setAttribute('font-weight', el.dataset.textBold === '1' ? 'bold' : 'normal');
    textEl.style.pointerEvents = 'none';
    // 09e-text-tool.js 側の単独テキスト選択・回転処理が誤って付与しうる状態を毎回リセットする
    // （回転・選択は外側の<g>=balloon-shapeが一元管理するため、内部の<text>は独自状態を持たない）
    textEl.classList.remove('selected');
    textEl.removeAttribute('transform');
    delete textEl.dataset.angle;
    delete textEl.dataset.bboxCx;
    delete textEl.dataset.bboxCy;
    textEl.innerHTML = '';

    const anchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';

    if (vertical) {
        // SVG1.1の writing-mode="tb" 属性はSVG2/CSS Writing Modesを実装する現行ブラウザでは
        // 無効な値として無視される（有効なのは horizontal-tb|vertical-rl|vertical-lr）ため、
        // 属性ではなくCSSプロパティとして設定する。text-orientation:uprightで
        // 日本語の字形を回転させず正立のまま縦に並べる
        textEl.style.writingMode = 'vertical-rl';
        textEl.style.textOrientation = 'upright';
        const availHeight = Math.max(fontSizeSvg, (vRange - padding) * 2);
        const { lines } = _bubbleTextWrapLines(text, fontFamily, fontSizeSvg, availHeight, true);
        textEl.setAttribute('text-anchor', anchor);
        // 列は右→左に配置。textAlignは各列内での縦位置(上/中央/下)として流用する。
        // vertical-rlのtext-anchorはy座標を基準にインライン方向(縦)の整列を決めるため、
        // 横書きのtextX計算と対称に、上寄せ/下寄せではエリアの上端/下端を基準点にする
        // （中心cy固定のままanchorだけ切り替えると、テキストが中心からずれた側に伸びるだけで
        // 上下が逆に見えてしまう）
        // valign(副軸=横方向): 'top'=列群の左端をエリア左端に、'bottom'=列群の右端をエリア右端に合わせる
        const totalW = lines.length * lineHeight;
        const startX = valign === 'top' ? (area.cx - hRange + padding + totalW - lineHeight * 0.5)
            : valign === 'bottom' ? (area.cx + hRange - padding - lineHeight * 0.5)
            : (area.cx + totalW / 2 - lineHeight * 0.5);
        const textY = align === 'left' ? (area.cy - vRange + padding) : align === 'right' ? (area.cy + vRange - padding) : area.cy;
        lines.forEach((line, i) => {
            const tspan = document.createElementNS(ns, 'tspan');
            tspan.setAttribute('x', startX - i * lineHeight + ox);
            tspan.setAttribute('y', textY + oy);
            tspan.textContent = line || ' ';
            textEl.appendChild(tspan);
        });
    } else {
        textEl.style.writingMode = '';
        textEl.style.textOrientation = '';
        const availWidth = Math.max(fontSizeSvg, (hRange - padding) * 2);
        const { lines } = _bubbleTextWrapLines(text, fontFamily, fontSizeSvg, availWidth, false);
        const textX = align === 'left' ? (area.cx - hRange + padding) : align === 'right' ? (area.cx + hRange - padding) : area.cx;
        textEl.setAttribute('text-anchor', anchor);
        const totalH = lines.length * lineHeight;
        // valign(副軸=縦方向): 'top'=テキストブロック上端をエリア上端に、'bottom'=下端をエリア下端に合わせる
        const startY = valign === 'top' ? (area.cy - vRange + padding + lineHeight * 0.8)
            : valign === 'bottom' ? (area.cy + vRange - padding - totalH + lineHeight * 0.8)
            : (area.cy - totalH / 2 + lineHeight * 0.8);
        lines.forEach((line, i) => {
            const tspan = document.createElementNS(ns, 'tspan');
            tspan.setAttribute('x', textX + ox);
            tspan.setAttribute('y', startY + i * lineHeight + oy);
            tspan.textContent = line || ' '; // 空行も高さを保つためnbsp
            textEl.appendChild(tspan);
        });
    }
}

// textbox-*(四角/角丸四角/楕円)専用: 背景シェイプ(rect/ellipse)を再構築してからテキストを描画する。
// h2タイプは本体path生成を09b-balloon-shapes.jsの_updateH2ShapePathが担当するため、
// この関数ではなく_bubbleTextSyncH2Textを使う。
function _bubbleTextUpdateShape(el) {
    const kind = _bubbleTextShapeKind(el.dataset.shapeType);
    if (!kind) return;

    const cx = parseFloat(el.dataset.cx) || 0;
    const cy = parseFloat(el.dataset.cy) || 0;
    const rx = parseFloat(el.dataset.rx) || 1;
    const ry = parseFloat(el.dataset.ry) || 1;
    const fontSizeSvg = parseFloat(el.dataset.fontSizeSvg) || 40;

    const ns = 'http://www.w3.org/2000/svg';

    // 背景シェイプ
    let bg = el.querySelector('.bubbletext-bg');
    if (!bg || bg.tagName.toLowerCase() !== (kind === 'oval' ? 'ellipse' : 'rect')) {
        if (bg) bg.remove();
        bg = document.createElementNS(ns, kind === 'oval' ? 'ellipse' : 'rect');
        bg.setAttribute('class', 'bubbletext-bg');
        el.insertBefore(bg, el.firstChild);
    }
    if (kind === 'oval') {
        bg.setAttribute('cx', cx);
        bg.setAttribute('cy', cy);
        bg.setAttribute('rx', rx);
        bg.setAttribute('ry', ry);
    } else {
        bg.setAttribute('x', cx - rx);
        bg.setAttribute('y', cy - ry);
        bg.setAttribute('width', rx * 2);
        bg.setAttribute('height', ry * 2);
        if (kind === 'rounded') {
            const r = Math.min(parseFloat(el.dataset.rectRadius) || fontSizeSvg * 0.6, rx, ry);
            bg.setAttribute('rx', r);
            bg.setAttribute('ry', r);
        } else {
            bg.removeAttribute('rx');
            bg.removeAttribute('ry');
        }
    }

    _bubbleTextRenderText(el, _bubbleTextAreaFor(el));

    const angle = parseFloat(el.dataset.angle || 0);
    if (angle) el.setAttribute('transform', `rotate(${angle},${cx},${cy})`);
    else el.removeAttribute('transform');
}

// h2タイプ(尻尾付き・雲等)専用: 本体pathは_updateH2ShapePathが既に生成済みの前提で、
// テキストデータがあればオーバーレイとして<text>を追加/更新し、無ければ既存のテキストを削除する。
// 09b-balloon-shapes.jsの_updateH2ShapePath末尾から呼ばれる。
function _bubbleTextSyncH2Text(el) {
    const text = el.dataset.bubbleText;
    if (!text || !text.trim()) {
        const existing = el.querySelector('.bubbletext-text');
        if (existing) existing.remove();
        return;
    }
    _bubbleTextRenderText(el, _bubbleTextAreaFor(el));
}

// 図形が実際に属しているコマ（またはオーバーレイ）へ保存する。
// 現在UIで選択中のコマ(state.selectedPanelId)ではなく、要素自身のDOM上の所属先を見て判定する。
// 編集は任意のコマの図形をダブルクリックして開始できるため、UI選択状態と一致するとは限らない。
async function _bubbleTextSaveFor(el, overlaySvgEl) {
    const clipPanelG = el.closest('g[data-clip-panel]');
    if (clipPanelG) {
        await savePanelSvg(clipPanelG.getAttribute('data-clip-panel'), overlaySvgEl);
    } else {
        await saveOverlaySvg(overlaySvgEl);
    }
}

// プロパティで指定した内容を、選択中のフキダシ(el)へ適用する（textbox-*・h2タイプ共通の入口）。
// rx/ryは変更しない（箱のサイズはハンドル操作、またはtextbox-*の既存サイズをそのまま使う）。
// opts.history=false で履歴を積まない、opts.save=false で保存しない（プロパティの逐次反映では
// 呼び出し側が編集の最初に1回だけ履歴を積み、保存は間引いて行うため）
async function applyBubbleTextToShape(el, { text, fontSizePt, textAlign, textValign, fontFamily, vertical, textColor, fillColor, borderEnabled, lineHeightMult, bold, wrapScale, paddingEm }, opts = {}) {
    const overlaySvgEl = el.ownerSVGElement || el.closest('svg');
    if (!overlaySvgEl) return null;

    if (opts.history !== false) pushHistory();

    const fontSizeSvg = Math.round((fontSizePt || 150) * BUBBLE_TEXT_PT_TO_SVG);
    const ff = fontFamily || el.dataset.fontFamily || state.balloon.fontFamily || 'BIZ UDPGothic';

    el.dataset.bubbleText = text;
    el.dataset.fontFamily = ff;
    el.dataset.fontSizeSvg = fontSizeSvg;
    // モーダルで寄せ位置を変えた場合は、ドラッグで付けた位置オフセットを解除して寄せ位置を優先する
    if ((el.dataset.textAlign || 'center') !== (textAlign || 'center') || (el.dataset.textValign || 'center') !== (textValign || 'center')) {
        delete el.dataset.textOffsetX;
        delete el.dataset.textOffsetY;
    }
    el.dataset.textAlign = textAlign || 'center';
    el.dataset.textValign = textValign || 'center';
    el.dataset.bubbleTextVertical = vertical ? '1' : '0';
    el.dataset.textColor = textColor || '#000000';
    el.dataset.lineHeightMult = lineHeightMult || 1.4;
    el.dataset.textBold = bold ? '1' : '0';
    // 折り返し幅(%)・余白(字)は渡されたときだけ更新する（既定値のときは属性を持たない）
    if (wrapScale !== undefined) {
        if (Math.round(wrapScale) === 100) delete el.dataset.textWrapScale; else el.dataset.textWrapScale = Math.round(wrapScale);
    }
    if (paddingEm !== undefined) {
        if (Math.abs(paddingEm - BUBBLE_TEXT_PADDING_EM) < 1e-6) delete el.dataset.textPaddingEm; else el.dataset.textPaddingEm = paddingEm;
    }

    const kind = _bubbleTextShapeKind(el.dataset.shapeType);
    if (kind) {
        // textbox-*: 塗り・線もこのモーダルで管理する（h2タイプはbox-color/border-color UIに任せる）
        el.setAttribute('fill', fillColor || '#FFFFFF');
        if (borderEnabled === false) {
            el.setAttribute('stroke', 'none');
            el.setAttribute('stroke-width', 0);
        } else {
            const curWidth = parseFloat(el.getAttribute('stroke-width'));
            el.setAttribute('stroke', '#000000');
            el.setAttribute('stroke-width', curWidth || state.balloon.borderWidth || 40);
        }
        _bubbleTextUpdateShape(el);
    } else {
        updateShapePath(el); // h2タイプ: _updateH2ShapePath経由でテキストが同期される
    }

    if (state.selectedShapeId === el.id) renderHandles(el);

    if (opts.save !== false) await _bubbleTextSaveFor(el, overlaySvgEl);

    return el;
}

// フォント選択(Google/システム/カテゴリのタブ切替)を初期化する（プロパティペインで使う）。
// レイアウトタブの#font-family周り（09a-balloon-init.js/09d-balloon-tools.js）と同じ
// データソース（_fontMgrGoogleList/queryLocalFonts/_fontMgr.favorites）を使うが、
// グローバルな#font-family固定ではなくモーダル内の要素を対象にした独立実装
// （プロパティペインは選択が変わるたびにDOMを作り直すため、対象要素を都度この関数へ渡す）。
function _bubbleTextInitFontTabs(dialog, preferredFont) {
    const tabs = dialog.querySelectorAll('.btm-font-tab');
    const favCatSel = dialog.querySelector('#btm-font-fav-cat');
    const reloadBtn = dialog.querySelector('#btm-font-reload');
    const fontSel = dialog.querySelector('#btm-font-family');

    const setOptions = (names, emptyKey) => {
        fontSel.innerHTML = '';
        if (names.length === 0) {
            const opt = document.createElement('option');
            opt.textContent = t(emptyKey);
            opt.disabled = true;
            fontSel.appendChild(opt);
            return;
        }
        names.forEach(name => {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name;
            fontSel.appendChild(opt);
        });
    };

    const loadGoogle = () => {
        setOptions(_fontMgrGoogleList(), 'fontsel.noCategoryFonts');
    };

    const loadSystem = async () => {
        if (!window.queryLocalFonts) { setOptions([], 'fontsel.noLocalFontApi'); return; }
        try {
            const fonts = await window.queryLocalFonts();
            const families = [...new Set(fonts.map(f => f.family))].sort((a, b) => a.localeCompare(b));
            setOptions(families, 'fontsel.noCategoryFonts');
        } catch (err) {
            fontSel.innerHTML = '';
            const opt = document.createElement('option');
            opt.textContent = t('fontsel.fetchFailed', err.message);
            opt.disabled = true;
            fontSel.appendChild(opt);
        }
    };

    const loadFavorites = (category) => {
        const cats = category ? [category] : Object.keys(_fontMgr.favorites);
        const names = [...new Set(cats.flatMap(c => _fontMgr.favorites[c] || []))].sort((a, b) => a.localeCompare(b));
        setOptions(names, 'fontsel.noCategoryFonts');
    };

    const syncFavCatSelect = () => {
        const cats = _fontMgrCatNames();
        favCatSel.innerHTML = `<option value="">${t('layout.fontCatAll')}</option>`;
        cats.forEach(cat => {
            const opt = document.createElement('option');
            opt.value = cat;
            opt.textContent = _fontMgrCatLabel(cat);
            favCatSel.appendChild(opt);
        });
    };

    const activateTab = (tab) => {
        tabs.forEach(t2 => t2.classList.remove('active-font-tab'));
        tab.classList.add('active-font-tab');
    };

    tabs.forEach(tab => {
        tab.addEventListener('click', async () => {
            activateTab(tab);
            const src = tab.dataset.src;
            favCatSel.style.display = src === 'favorites' ? '' : 'none';
            reloadBtn.style.display = src === 'system' ? '' : 'none';
            if (src === 'google') loadGoogle();
            else if (src === 'system') await loadSystem();
            else {
                _fontMgrLoad();
                syncFavCatSelect();
                loadFavorites(favCatSel.value);
            }
        });
    });
    favCatSel.addEventListener('change', () => loadFavorites(favCatSel.value));
    reloadBtn.addEventListener('click', () => loadSystem());

    // 初期表示はGoogleタブ。現在値がリストに無い場合（システムフォント等）は
    // 先頭に追加して選択できるようにする
    loadGoogle();
    if (preferredFont) {
        const exists = Array.from(fontSel.options).some(o => o.value === preferredFont);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = preferredFont;
            opt.textContent = preferredFont;
            fontSel.insertBefore(opt, fontSel.firstChild);
        }
        fontSel.value = preferredFont;
    }
}

// 旧「テキストを内包」モーダルの入口。モーダルは廃止し、右ペインの「プロパティ」で編集する
// （修正のたびにモーダルを閉じないと仕上がりを確認できなかったため）。
// 呼び出し元（「テキストを内包」ボタン・ダブルクリック）はこの名前のまま使う。
function openBubbleTextModal(existingEl) {
    if (!existingEl) return;
    focusPropertiesFor(existingEl, { selectAll: false });
}

// フキダシ（textbox-* または h2タイプ）をダブルクリックすると、プロパティの本文欄へ移れるようにする。
// 09e-text-tool.js の dblclick(テキスト単体の再編集ダイアログ)と同じsvgEl・同じイベントを奪い合うため、
// キャプチャフェーズで先取りしてstopImmediatePropagationし、テキストダイアログが二重に開かないようにする
let _bubbleTextDblClickHandler = null;
function initBubbleTextTools(svgEl) {
    if (!svgEl) return;
    if (_bubbleTextDblClickHandler) svgEl.removeEventListener('dblclick', _bubbleTextDblClickHandler, true);
    _bubbleTextDblClickHandler = (e) => {
        // 選択中フキダシのテキスト点線ボックスの三角コーナー（ハンドル層）のダブルクリックでも同じ
        const shape = e.target.closest('.balloon-shape')
            || (e.target.closest('.balloon-textbox-mark') ? document.getElementById(state.selectedShapeId) : null);
        if (!shape || !_bubbleTextCanHoldText(shape.dataset.shapeType)) return;
        if (typeof _isObjectLocked === 'function' && _isObjectLocked(shape)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        openBubbleTextModal(shape);
    };
    svgEl.addEventListener('dblclick', _bubbleTextDblClickHandler, true);
}

export {
    BUBBLE_TEXT_PADDING_EM, BUBBLE_TEXT_PT_TO_SVG, BUBBLE_TEXT_WRAP_BASE, _bubbleTextAreaFor, _bubbleTextCanHoldText, _bubbleTextInitFontTabs,
    _bubbleTextRenderText, _bubbleTextSaveFor, _bubbleTextShapeKind, _bubbleTextSyncH2Text,
    _bubbleTextUpdateShape, _bubbleTextWrapLines, _isBubbleTextType, _isH2BalloonType,
    applyBubbleTextToShape, initBubbleTextTools, openBubbleTextModal,
};

// まだESM化されていない main/以下の classic <script> から呼べるようにするブリッジ
// （ESモジュール化移行中の一時措置。全分割ファイルのESM化が完了したら、
//  各呼び出し元をimport文に置き換えてこのブロックごと削除する）。
