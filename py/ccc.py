import asyncio
import base64
import ipaddress
import json
import math
import os
import re
import subprocess
import threading
import time
import urllib.request
import urllib.error
import uuid
from datetime import datetime

import aiohttp
from aiohttp import web
from server import PromptServer

from pathlib import Path as _Path
from urllib.parse import urlparse as _urlparse
from urllib.parse import quote as _urlquote, unquote as _urlunquote

from . import gemini_chat
from .config import (
    PLUGIN_DIR,
    TEMPLATES_DIR, STATIC_DIR, ASSETS_DIR, ASSETS_JSON,
    OUTPUT_NANOBANANA_DIR, OUTPUT_AUTO_DIR, GMIC_TEMP_DIR, OUTPUT_VIDEO_DIR,
    SETTINGS_FILE,
    VALID_EXTENSIONS, GMIC_SERVER_URL,
    VALID_VIDEO_EXTENSIONS, MAX_VIDEO_UPLOAD_BYTES,
    MAX_JSON_IMAGE_UPLOAD_BYTES, MAX_PSD_UPLOAD_BYTES, MAX_PSD_EXPORT_BYTES,
    MAX_PSD_SIDE, MAX_PSD_CANVAS_PIXELS, MAX_PSD_TOTAL_PIXELS, MAX_PSD_LAYERS,
)

from . import net_guard

# ─── Security helpers ─────────────────────────────────────────────────────────

def _safe_path(base_dir, untrusted: str):
    """ファイル名をサニタイズし、base_dir 外への書き込みを防ぐ。"""
    name = os.path.basename(untrusted)
    if not name:
        raise ValueError(f"無効なファイル名: {untrusted!r}")
    dest = (_Path(base_dir) / name).resolve()
    base = _Path(base_dir).resolve()
    if not str(dest).startswith(str(base) + os.sep) and dest != base:
        raise ValueError(f"パストラバーサルを検出: {untrusted!r}")
    return dest

def _local_service_base(url, ports, param: str = 'url') -> str:
    """ローカルのサービスの URL を検証し、ホストとポートだけから組み立て直した URL を返す（net_guard 参照）。"""
    try:
        return net_guard.local_service_base(url, ports, param)[0]
    except net_guard.BlockedUrl as e:
        raise CCCError(e.code, str(e), **e.params)

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

_local_opener = urllib.request.build_opener(_NoRedirect)

def _key_urlopen(req, timeout):
    """APIキー付きの外部通信（Gemini API）用。urllib はリダイレクト先にも独自ヘッダー（x-goog-api-key）を送るため、
    追従しない（3xxはHTTPErrorになる）。"""
    return _local_opener.open(req, timeout=timeout)

def _local_urlopen(req, timeout):
    """ローカルサービス(Unsloth/Eagle/G'MIC)宛て用のurlopen。リダイレクトは追従しない（3xxはHTTPErrorになる）。
    ローカルサービスが返したLocationで外部ホストへ接続させない（SSRF対策。Workflow Studioのurl_guardと同じ方針）。"""
    return _local_opener.open(req, timeout=timeout)

_GMIC_QT_NAME_RE = re.compile(r'^gmic[-_]?qt[\w.-]*$', re.IGNORECASE)

def _upload_writable_dirs() -> list:
    """ComfyUI や Comic Creator の API からファイルを書き込めるフォルダ。ここにある実行ファイルは起動しない。"""
    import folder_paths
    dirs = [PLUGIN_DIR, getattr(folder_paths, 'models_dir', None)]
    for getter in ('get_input_directory', 'get_output_directory', 'get_temp_directory', 'get_user_directory'):
        fn = getattr(folder_paths, getter, None)
        if fn:
            dirs.append(fn())
    return [os.path.normcase(os.path.realpath(str(d))) for d in dirs if d]

def _validate_gmic_qt_path(path: str) -> str:
    """G'MIC Qt の実行ファイルのパスを検証し、リンクを解決した実際のパスを返す（空なら空のまま）。
    このパスは HTTP API から変更でき、そのまま subprocess.Popen で起動される。任意のプログラムを起動されないよう、
    ファイル名を G'MIC Qt のものに限り、API から書き込めるフォルダの中は拒否する。
    保存時だけでなく起動の直前にも必ず通すこと（settings.json の古い値や、保存後の差し替えを防ぐ）。"""
    if not path:
        return path
    # UNC はファイルに触れる前に拒否する（触れた時点で相手ホストへ認証情報つきで接続してしまうため）
    if path.replace('/', '\\').startswith('\\\\'):
        raise CCCError('gmic_path_unc', "ネットワークパス（UNC）は指定できません")
    # Windows は「C:\」のようなドライブ文字で始まるものだけ。\??\UNC\host\… のように、先頭が1つの \ でも
    # ネットワークへ接続する書き方があるため、拒否リストではなく許可する形で判定する
    if not (re.match(r'[A-Za-z]:[\\/]', path) if os.name == 'nt' else os.path.isabs(path)):
        raise CCCError('gmic_path_not_absolute', "フルパスで指定してください")
    if not os.path.isfile(path):
        raise CCCError('gmic_path_not_found', "指定されたファイルが見つかりません")
    real = os.path.realpath(path)
    if real.replace('/', '\\').startswith('\\\\'):
        raise CCCError('gmic_path_unc', "ネットワークパス（UNC）は指定できません")
    for p in (path, real):
        name = os.path.basename(p)
        if not _GMIC_QT_NAME_RE.match(name) or (os.name == 'nt' and not name.lower().endswith('.exe')):
            raise CCCError('gmic_path_not_gmic', "G'MIC Qt の実行ファイル（gmic_qt.exe）を指定してください")
    folder = os.path.normcase(real)
    if any(folder.startswith(d.rstrip(os.sep) + os.sep) for d in _upload_writable_dirs()):
        raise CCCError('gmic_path_in_writable_dir', "ComfyUI の入出力フォルダや Comic Creator のフォルダの中にあるファイルは指定できません")
    return real

def _require_local_request(request):
    """ComfyUI を動かしている PC の Comic Creator の画面からの要求だけを通す（起動するプログラムを決める設定用）。
    G'MIC Qt の画面はその PC に開くので、ほかの端末から変更できる必要はない。ほかのサイトからの要求（CSRF）と
    DNS リバインディングは Origin / Host で弾く。"""
    from .mcp_server import security
    try:
        ip = ipaddress.ip_address((request.remote or '').split('%')[0])
        local = (getattr(ip, 'ipv4_mapped', None) or ip).is_loopback
    except ValueError:
        local = False
    if not local or not security.same_origin_or_loopback(request.headers.get('Origin', ''), request.headers.get('Host', '')):
        raise CCCError('gmic_path_local_only', "G'MIC Qt のパスは、ComfyUI を動かしている PC で localhost（127.0.0.1）から開いた画面でだけ変更できます")

# ─── i18n対応エラー ─────────────────────────────────────────────────────────
# フロントエンドは error_code を i18n.js の t('err.<camelCaseコード>') にマッピングして
# 多言語表示する（message はサーバーログ用の日本語のまま。フロント表示には使わない）。

class CCCError(Exception):
    """機械可読な error_code / error_params を持つ例外。
    _error_response() で JSON レスポンスに変換され、フロントの t() 経由で多言語表示される。"""
    def __init__(self, code: str, message: str, **params):
        self.code = code
        self.params = params
        super().__init__(message)

def _error_response(e: Exception, status: int = 500, key: str = 'message') -> web.Response:
    """例外から統一形式のエラーレスポンスを作る。CCCErrorなら error_code/error_params も含める。
    key='message' なら {'status':'error','message':...}、key='detail' なら {'detail':...} 形式（既存ルートの形式に合わせる）。"""
    payload = {'status': 'error', key: str(e)} if key == 'message' else {key: str(e)}
    if isinstance(e, CCCError):
        payload['error_code'] = e.code
        payload['error_params'] = e.params
    return web.json_response(payload, status=status)

_GEMINI_MODEL_RE = re.compile(r'^[A-Za-z0-9._-]{1,100}$')

def _validate_gemini_model(model: str) -> str:
    """Gemini APIのモデル名を検証する。URLパスへ直接f-string埋め込みするため、
    '/'や'?'等を許すとリクエスト先パス・クエリを操作されAPIキーの不正流用につながる。"""
    if not model or not _GEMINI_MODEL_RE.match(model):
        raise CCCError('nanobanana_invalid_model', f'不正なモデル名です: {model!r}', model=model)
    return model

_FONT_WEIGHT_RE = re.compile(r'^\d{1,3}$')

def _validate_font_weight(weight: str) -> str:
    """Google Fonts CSS2 APIのweightクエリ値を検証する。URLクエリへ直接f-string埋め込みするため、
    '&'等を許すとクエリインジェクションにつながる。"""
    if not _FONT_WEIGHT_RE.match(weight):
        raise CCCError('font_invalid_weight', f'不正なweightです: {weight!r}', weight=weight)
    return weight

async def _read_json_limited(request, max_bytes: int) -> dict:
    """request.json() の代替。ボディサイズを上限チェックしてからパースする。
    base64画像等を含むJSONは request.json() だと無制限に読み込まれメモリDoSになるため、
    base64.b64decode する全ハンドラはこれを経由すること。"""
    if request.content_length is not None and request.content_length > max_bytes:
        raise CCCError('payload_too_large', f'リクエストサイズが大きすぎます（上限 {max_bytes // (1024 * 1024)}MB）', max_mb=max_bytes // (1024 * 1024))
    raw = await request.read()
    if len(raw) > max_bytes:
        raise CCCError('payload_too_large', f'リクエストサイズが大きすぎます（上限 {max_bytes // (1024 * 1024)}MB）', max_mb=max_bytes // (1024 * 1024))
    return json.loads(raw)

# ─── Jinja2 ──────────────────────────────────────────────────────────────────

_jinja_env = None

def _get_jinja_env():
    global _jinja_env
    if _jinja_env is None:
        try:
            from jinja2 import Environment, FileSystemLoader
            _jinja_env = Environment(loader=FileSystemLoader(str(TEMPLATES_DIR)))
        except ImportError:
            pass
    return _jinja_env

# ─── Settings ────────────────────────────────────────────────────────────────

_app_settings: dict = {}

def _load_settings():
    global _app_settings
    if SETTINGS_FILE.exists():
        try:
            _app_settings = json.loads(SETTINGS_FILE.read_text(encoding='utf-8'))
        except Exception:
            _app_settings = {}

def _save_settings():
    SETTINGS_FILE.write_text(
        json.dumps(_app_settings, indent=2, ensure_ascii=False), encoding='utf-8'
    )

_load_settings()

def _load_env_file():
    """PLUGIN_DIR/.env を KEY=VALUE 形式で読み込み、未設定の環境変数にのみ取り込む
    （実際の環境変数が常に優先）。python-dotenv 非依存の最小実装。
    メモ帳保存で付きがちな BOM 付き UTF-8 も許容する。"""
    env_path = PLUGIN_DIR / '.env'
    if not env_path.is_file():
        return
    try:
        for line in env_path.read_text(encoding='utf-8-sig').splitlines():
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, _, value = line.partition('=')
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value
    except Exception as e:
        print(f"[comic-creator] .env の読み込みに失敗しました: {e}")

_load_env_file()

# APIキーの優先順位: 環境変数 > .env（上で環境変数に取り込み済み） > settings.json
NANOBANANA_API_KEY: str = os.getenv('NANOBANANA_API_KEY', _app_settings.get('nanobananaApiKey', ''))

# ─── G'MIC jobs ──────────────────────────────────────────────────────────────

_gmic_jobs: dict = {}
_gmic_jobs_lock = threading.Lock()

def _sniff_image_ext(b: bytes):
    """先頭バイトから実画像形式を判定する。
    data: URLのMIMEは実体と食い違うことがある（例: Nanobanana生成画像は
    image/pngを名乗るJPEG）。拡張子が実体と違うとG'MIC-Qtが読み込めず
    即終了してGUIが起動しないため、実バイトを優先する。"""
    if b[:8] == b'\x89PNG\r\n\x1a\n':
        return '.png'
    if b[:2] == b'\xff\xd8':
        return '.jpg'
    if b[:4] == b'RIFF' and b[8:12] == b'WEBP':
        return '.webp'
    if b[:6] in (b'GIF87a', b'GIF89a'):
        return '.gif'
    if b[:2] == b'BM':
        return '.bmp'
    return None

def _gmic_run_gui(job_id: str, input_path: str, output_path: str):
    try:
        gmic_exe = _validate_gmic_qt_path(_app_settings.get('gmicQtPath', ''))
        if not gmic_exe:
            raise CCCError('gmic_qt_not_configured', "G'MIC Qtの実行ファイルパスが設定されていません（設定でgmicQtPathを指定してください）")
        with _gmic_jobs_lock:
            _gmic_jobs[job_id]['status'] = 'processing'
            _gmic_jobs[job_id]['message'] = "G'MIC GUIで編集中..."
            _gmic_jobs[job_id]['message_code'] = 'gmic_editing'
        args = [gmic_exe, '-o', output_path, input_path]
        proc = subprocess.Popen(args, creationflags=subprocess.CREATE_NEW_CONSOLE)
        proc.wait()
        time.sleep(0.5)
        if os.path.exists(output_path) and os.path.getsize(output_path) > 0:
            with _gmic_jobs_lock:
                _gmic_jobs[job_id]['status'] = 'completed'
                _gmic_jobs[job_id]['result_path'] = output_path
                _gmic_jobs[job_id]['message'] = '完了'
        else:
            raise CCCError('gmic_cancelled', "G'MIC GUIがキャンセルされました")
    except Exception as e:
        with _gmic_jobs_lock:
            _gmic_jobs[job_id]['status'] = 'failed'
            _gmic_jobs[job_id]['error'] = str(e)
            _gmic_jobs[job_id]['error_code'] = getattr(e, 'code', None)
            _gmic_jobs[job_id]['error_params'] = getattr(e, 'params', {})

# ─── PSD (Photoshop) 対応 ─────────────────────────────────────────────────────
# Canvas2D の globalCompositeOperation 文字列 <-> psd_tools.constants.BlendMode 名の相互変換テーブル
# (Imageタブの Layer.blendMode はCanvas2Dの合成モード文字列をそのまま保持している)
_PSD_BLEND_MODE_MAP = {
    "source-over": "NORMAL",
    "multiply": "MULTIPLY",
    "screen": "SCREEN",
    "overlay": "OVERLAY",
    "darken": "DARKEN",
    "lighten": "LIGHTEN",
    "color-dodge": "COLOR_DODGE",
    "color-burn": "COLOR_BURN",
    "hard-light": "HARD_LIGHT",
    "soft-light": "SOFT_LIGHT",
    "difference": "DIFFERENCE",
    "exclusion": "EXCLUSION",
    "hue": "HUE",
    "saturation": "SATURATION",
    "color": "COLOR",
    "luminosity": "LUMINOSITY",
}
# 逆引き: psd_tools.constants.BlendMode 名 -> Canvas2D 文字列（PSDインポート用）。
# CSSに対応物が無いPSD側のブレンドモード（Dissolve, Linear Burn/Dodge等）は "source-over" にフォールバックする。
_CSS_BLEND_MODE_REVERSE = {v: k for k, v in _PSD_BLEND_MODE_MAP.items()}

def _psd_too_big() -> CCCError:
    return CCCError('psd_too_many_pixels', 'PSDのサイズが大きすぎるか、レイヤーが多すぎます')

class _PsdPixelBudget:
    """展開する前に画素数を確かめる。小さなファイルから巨大な画像を展開させて、メモリを使い切るのを防ぐ。"""
    def __init__(self, width: int, height: int, layer_count: int):
        if max(width, height) > MAX_PSD_SIDE or width * height > MAX_PSD_CANVAS_PIXELS or layer_count > MAX_PSD_LAYERS:
            raise _psd_too_big()
        self.total = 0

    def add(self, width: int, height: int):
        self.total += width * height
        if max(width, height) > MAX_PSD_SIDE or width * height > MAX_PSD_CANVAS_PIXELS or self.total > MAX_PSD_TOTAL_PIXELS:
            raise _psd_too_big()

def _build_psd_from_layers(width: int, height: int, layers: list, composite=None) -> bytes:
    """Imageタブのレイヤー配列(dataURL+メタデータ)から1つのPSDを組み立て、バイナリを返す。
    各レイヤー画像はフロントエンド側で回転・反転・拡縮をベイクしたキャンバス全体サイズの
    PNGとして渡される前提のため位置は既定で(0,0)。切り抜いた画像は top/left で位置を渡せる（ページのPSD出力）。
    opacity/blendModeはPSDレイヤー属性として渡す。"""
    try:
        from psd_tools import PSDImage
        from psd_tools.api.layers import PixelLayer
        from psd_tools.constants import BlendMode
    except ImportError as e:
        raise RuntimeError(
            "psd-tools がインストールされていません。ComfyUIのpython環境で "
            "`pip install psd-tools` を実行してください。"
        ) from e
    from PIL import Image
    import io
    from .mcp_server.psd_alpha import mark_merged_alpha

    if not layers:
        raise ValueError("書き出すレイヤーがありません")
    if width <= 0 or height <= 0:
        raise ValueError("キャンバスサイズが不正です")
    budget = _PsdPixelBudget(width, height, len(layers))

    def open_image(v):
        """PNGのbytes（multipart）または dataURL（JSON）を開く。空なら None"""
        if isinstance(v, str):
            m = re.match(r"^data:image/\w+;base64,(.+)$", v)
            v = base64.b64decode(m.group(1)) if m else None
        if not v:
            return None
        im = Image.open(io.BytesIO(v))      # ここではヘッダーだけを読む。展開は convert() のとき
        if im.width > width or im.height > height:
            raise ValueError("画像がキャンバスより大きいです")
        budget.add(im.width, im.height)
        return im.convert("RGBA")

    base = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    # composite: 全レイヤーを合成した絵（任意）。レイヤーを読まないビューアーやサムネイルで表示される
    flat = open_image(composite)
    if flat:                    # RGBAにする。RGBだと、レイヤーの透明部分がマスクとして保存される
        if flat.size == base.size:
            base = flat
    psd = PSDImage.frompil(base)

    for layer_data in layers:
        name = str(layer_data.get("name") or "Layer")[:255]
        # 使えない画像を飛ばすと、レイヤーの欠けたPSDが成功扱いになるので、エラーにする
        try:
            im = open_image(layer_data.get("imageData"))
        except CCCError:
            raise
        except Exception as e:
            raise CCCError('psd_bad_layer', f'レイヤー「{name}」の画像を使えません: {e}', name=name) from e
        if im is None:
            raise CCCError('psd_bad_layer', f'レイヤー「{name}」の画像がありません', name=name)

        opacity = int(max(0.0, min(1.0, float(layer_data.get("opacity", 1.0)))) * 255)
        visible = bool(layer_data.get("visible", True))
        blend_key = _PSD_BLEND_MODE_MAP.get(layer_data.get("blendMode", "source-over"), "NORMAL")
        blend_mode = getattr(BlendMode, blend_key)

        # 名前は後から付ける。frompil() に渡すと、日本語の名前は保存時に UnicodeEncodeError になる
        pixel_layer = PixelLayer.frompil(im, psd, name="Layer", top=int(layer_data.get("top") or 0), left=int(layer_data.get("left") or 0))
        pixel_layer.name = name
        pixel_layer.opacity = opacity
        pixel_layer.blend_mode = blend_mode
        pixel_layer.visible = visible

    buf = io.BytesIO()
    psd.save(buf)
    return mark_merged_alpha(buf.getvalue())

def _extract_psd_layers(psd) -> dict:
    """PSDImageインスタンスからレイヤー配列(dataURL+メタデータ)を抽出する。
    グループ自体・ラスタ化できないレイヤー(調整レイヤー等)はスキップする。
    戻り値のlayersはImageタブのLayer配列規約(先頭=最前面)に合わせて並べる。"""
    from psd_tools.constants import BlendMode
    import io

    layers = [layer for layer in psd.descendants() if not layer.is_group()]
    budget = _PsdPixelBudget(psd.width, psd.height, len(layers))
    layers_out = []
    for layer in layers:
        budget.add(max(0, layer.width), max(0, layer.height))
        try:
            im = layer.topil()
        except Exception as e:
            print(f"[ccc] PSDインポート: レイヤー {layer.name!r} のラスタ化に失敗しました: {e}")
            continue
        if im is None:
            continue
        im = im.convert("RGBA")

        left, top, right, bottom = layer.bbox
        w, h = right - left, bottom - top
        if w <= 0 or h <= 0:
            continue

        buf = io.BytesIO()
        im.save(buf, format="PNG")
        data_url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

        blend_value = layer.blend_mode
        try:
            blend_name = BlendMode(blend_value.value if hasattr(blend_value, "value") else blend_value).name
        except ValueError:
            blend_name = "NORMAL"
        css_blend = _CSS_BLEND_MODE_REVERSE.get(blend_name, "source-over")

        layers_out.append({
            "name": layer.name or "Layer",
            "x": left, "y": top, "width": w, "height": h,
            "opacity": (layer.opacity if layer.opacity is not None else 255) / 255.0,
            "visible": bool(layer.visible),
            "blendMode": css_blend,
            "imageData": data_url,
        })

    if not layers_out:
        raise ValueError("インポート可能なレイヤーが見つかりませんでした")

    # descendants()は背面→前面(下から上)の順で返るため、
    # Imageタブのレイヤー配列規約(先頭=最前面)に合わせて反転する
    layers_out.reverse()

    return {"width": psd.width, "height": psd.height, "layers": layers_out}

def _import_psd_bytes(psd_bytes: bytes) -> dict:
    """アップロードされたPSDファイル(バイト列)をレイヤー配列(dataURL+メタデータ)に分解する。"""
    try:
        from psd_tools import PSDImage
    except ImportError as e:
        raise RuntimeError(
            "psd-tools がインストールされていません。ComfyUIのpython環境で "
            "`pip install psd-tools` を実行してください。"
        ) from e
    import io

    try:
        psd = PSDImage.open(io.BytesIO(psd_bytes))
    except Exception as e:
        raise ValueError(f"PSDファイルの読み込みに失敗しました: {e}") from e

    return _extract_psd_layers(psd)

# ─── Assets ──────────────────────────────────────────────────────────────────

def _generate_assets_json() -> dict:
    folders_data = []
    if ASSETS_DIR.is_dir():
        for folder_name in sorted(os.listdir(ASSETS_DIR)):
            folder_path = ASSETS_DIR / folder_name
            if folder_path.is_dir() and not folder_name.startswith('.'):
                assets = []
                for file_name in sorted(os.listdir(folder_path)):
                    if file_name.lower().endswith(VALID_EXTENSIONS):
                        asset_entry = {
                            "name": file_name,
                            "path": f"/ccc_assets/{folder_name}/{file_name}",
                        }
                        # Imageタブの「プロジェクト保存」: 同名の .json（レイヤー編集状態）が
                        # 存在する .png はプロジェクトアセットとして projectPath を付与する
                        if folder_name == "image" and file_name.lower().endswith(".png"):
                            json_name = file_name[:-4] + ".json"
                            if (folder_path / json_name).is_file():
                                asset_entry["projectPath"] = f"/ccc_assets/{folder_name}/{json_name}"
                        assets.append(asset_entry)
                folders_data.append({
                    "name": folder_name,
                    "displayName": folder_name.capitalize(),
                    "assets": assets,
                })
    result = {"folders": folders_data}
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    ASSETS_JSON.write_text(json.dumps(result, indent=4, ensure_ascii=False), encoding='utf-8')
    return result

# ─── HTTP handlers ────────────────────────────────────────────────────────────

async def serve_index(request):
    env = _get_jinja_env()
    if env:
        tmpl = env.get_template('index.html')
        return web.Response(text=tmpl.render(), content_type='text/html', charset='utf-8')
    html_path = TEMPLATES_DIR / 'index.html'
    if html_path.exists():
        return web.Response(text=html_path.read_text(encoding='utf-8'), content_type='text/html', charset='utf-8')
    return web.Response(text='<h1>Comic Creator - index.html not found</h1>', content_type='text/html')

async def handle_refresh_assets(request):
    data = _generate_assets_json()
    return web.json_response(data)

async def handle_nanobanana_key(request):
    # 設定済みかどうかだけを返す（キーの長さや末尾の文字も返さない）
    return web.json_response({'status': 'ok' if NANOBANANA_API_KEY else 'no_key'})

async def handle_save_nanobanana_image(request):
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        img_b64 = data.get('image', '')
        filename = data.get('filename', '')
        if not img_b64:
            return web.json_response({'status': 'error', 'message': 'image field required'}, status=400)
        if img_b64.startswith('data:'):
            img_b64 = img_b64.split(',', 1)[1]
        img_bytes = base64.b64decode(img_b64)
        OUTPUT_NANOBANANA_DIR.mkdir(parents=True, exist_ok=True)
        if not filename:
            filename = datetime.now().strftime('Nanobanana_%Y%m%d_%H%M%S_%f')[:-3] + '.png'
        # 同一オリジンで配信されるため、.html 等を置かせない（画像と、NB3レイヤー分解のSVGだけ）
        if os.path.splitext(filename)[1].lower() not in ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'):
            return web.json_response({'status': 'error', 'message': 'unsupported file type'}, status=400)
        dest = _safe_path(OUTPUT_NANOBANANA_DIR, filename)
        dest.write_bytes(img_bytes)
        return web.json_response({'status': 'ok', 'url': f'/ccc_nanobanana_output/{dest.name}'})
    except CCCError as e:
        return _error_response(e, status=413)
    except Exception as e:
        return web.json_response({'status': 'error', 'message': str(e)}, status=500)

async def handle_save_group_asset(request):
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        group_name = (data.get('group') or '').strip()
        svg_content = data.get('svg', '')
        image_data_url = data.get('image', '')
        filename = (data.get('filename') or '').strip()
        if not group_name:
            return web.json_response({'status': 'error', 'message': 'group field required'}, status=400)
        if not svg_content and not image_data_url:
            return web.json_response({'status': 'error', 'message': 'svg or image field required'}, status=400)
        safe_group = re.sub(r'[\\/:*?"<>|]', '_', group_name)
        if safe_group in ('', '.', '..'):
            return web.json_response({'status': 'error', 'message': 'invalid group name'}, status=400)
        out_dir = (ASSETS_DIR / safe_group).resolve()
        base = ASSETS_DIR.resolve()
        if out_dir != base and not str(out_dir).startswith(str(base) + os.sep):
            return web.json_response({'status': 'error', 'message': 'invalid group name'}, status=400)
        out_dir.mkdir(parents=True, exist_ok=True)

        if image_data_url:
            # レイヤーパネルで画像1件だけをチェックして登録した場合、SVGグループでラップせず
            # 画像そのものをラスター/SVGファイルとして直接保存する（コマへの挿入時、画像1枚だけ
            # なのに <g data-group-id> が余分に作られてしまうのを避けるため）
            mime = 'image/png'
            b64_part = image_data_url
            if image_data_url.startswith('data:'):
                header, _, b64_part = image_data_url.partition(',')
                m = re.match(r'data:([^;]+);base64', header)
                if m:
                    mime = m.group(1)
            ext = {
                'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg',
                'image/webp': '.webp', 'image/svg+xml': '.svg',
            }.get(mime, '.png')
            try:
                img_bytes = base64.b64decode(b64_part)
            except Exception:
                return web.json_response({'status': 'error', 'message': 'invalid image data'}, status=400)
            if not filename:
                filename = datetime.now().strftime('image_%Y%m%d_%H%M%S') + ext
            else:
                filename = re.sub(r'[\\/:*?"<>|]', '_', filename)
                if not filename.lower().endswith(ext):
                    filename += ext
            dest = _safe_path(out_dir, filename)
            dest.write_bytes(img_bytes)
        else:
            if not filename:
                filename = datetime.now().strftime('group_%Y%m%d_%H%M%S') + '.svg'
            else:
                filename = re.sub(r'[\\/:*?"<>|]', '_', filename)
                if not filename.lower().endswith('.svg'):
                    filename += '.svg'
            dest = _safe_path(out_dir, filename)
            dest.write_text(svg_content, encoding='utf-8')

        _generate_assets_json()
        return web.json_response({'status': 'ok', 'path': f'ccc_assets/{safe_group}/{dest.name}'})
    except CCCError as e:
        return _error_response(e, status=413)
    except Exception as e:
        return web.json_response({'status': 'error', 'message': str(e)}, status=500)

async def handle_save_image_project(request):
    """Imageタブのレイヤー編集状態（LayerManager.toJSON()）をサムネイルPNGとペアで
    assets/image/ に保存する。assets.json 生成時にこのペアが projectPath 付きの
    プロジェクトアセットとして認識される（_generate_assets_json 参照）。"""
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        filename    = (data.get('filename') or '').strip()
        thumb_b64   = data.get('thumbnail', '')
        project_str = data.get('project', '')
        if not thumb_b64:
            return web.json_response({'status': 'error', 'message': 'thumbnail field required'}, status=400)
        if not project_str:
            return web.json_response({'status': 'error', 'message': 'project field required'}, status=400)
        if thumb_b64.startswith('data:'):
            thumb_b64 = thumb_b64.split(',', 1)[1]
        img_bytes = base64.b64decode(thumb_b64)

        if not filename:
            filename = datetime.now().strftime('image_%Y%m%d_%H%M%S')
        safe_name = re.sub(r'[\\/:*?"<>|]', '_', filename)

        out_dir = ASSETS_DIR / "image"
        out_dir.mkdir(parents=True, exist_ok=True)
        png_path  = _safe_path(out_dir, safe_name + '.png')
        json_path = _safe_path(out_dir, safe_name + '.json')
        png_path.write_bytes(img_bytes)
        json_path.write_text(project_str, encoding='utf-8')

        _generate_assets_json()
        return web.json_response({'status': 'ok', 'path': f'ccc_assets/image/{safe_name}.png'})
    except CCCError as e:
        return _error_response(e, status=413)
    except Exception as e:
        return web.json_response({'status': 'error', 'message': str(e)}, status=500)

_psd_lock = asyncio.Lock()

async def handle_psd_import_layers(request):
    """POST /api/ccc/psd/import-layers - アップロードされたPSDをレイヤー配列(JSON)に分解して返す"""
    try:
        reader = await request.multipart()
        field = await reader.next()
        if field is None:
            return web.json_response({'status': 'error', 'message': 'file field required'}, status=400)

        # 数十MBになり得るため、一括read()ではなくチャンク読み込みでサイズ上限超過を早期検出する
        chunks = []
        size = 0
        while True:
            chunk = await field.read_chunk(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            if size > MAX_PSD_UPLOAD_BYTES:
                return _error_response(CCCError('psd_too_large', f'PSDファイルが大きすぎます（上限 {MAX_PSD_UPLOAD_BYTES // (1024 * 1024)}MB）', max_mb=MAX_PSD_UPLOAD_BYTES // (1024 * 1024)), status=413)
            chunks.append(chunk)
        psd_bytes = b''.join(chunks)

        # PSDのラスタ化はCPU負荷が高く同期実行するとイベントループ全体をブロックするため
        # executorで実行する
        loop = asyncio.get_event_loop()
        async with _psd_lock:
            # 返すJSONは数百MBになり得るので、組み立てもexecutorで行う
            body = await loop.run_in_executor(None, lambda: json.dumps({'status': 'ok', **_import_psd_bytes(psd_bytes)}).encode())
        return web.Response(body=body, content_type='application/json')
    except CCCError as e:
        return _error_response(e, status=413)
    except RuntimeError as e:
        return _error_response(CCCError('psd_dependency_missing', str(e)), status=500)
    except ValueError as e:
        return _error_response(CCCError('psd_invalid_file', str(e)), status=400)
    except Exception as e:
        return _error_response(e, status=500)

async def _read_psd_export_form(request) -> dict:
    """multipart の meta（JSON）・composite・layer0, layer1, … を、JSON版と同じ形の dict にする。
    ComfyUI の --max-upload-size は request.json() / post() にしか効かないので、ここで合計の上限を見る。"""
    reader = await request.multipart()
    parts, size = {}, 0
    while (field := await reader.next()) is not None:
        if len(parts) >= MAX_PSD_LAYERS + 2:
            raise _psd_too_big()
        if not re.fullmatch(r'meta|composite|layer\d{1,4}', field.name or '') or field.name in parts:
            raise ValueError('不正な項目が含まれています')
        chunks = []
        while chunk := await field.read_chunk(1024 * 1024):
            size += len(chunk)
            if size > MAX_PSD_EXPORT_BYTES:
                mb = MAX_PSD_EXPORT_BYTES // (1024 * 1024)
                raise CCCError('payload_too_large', f'リクエストサイズが大きすぎます（上限 {mb}MB）', max_mb=mb)
            chunks.append(chunk)
        parts[field.name] = b''.join(chunks)
    data = json.loads(parts.get('meta') or b'{}')
    data['composite'] = parts.get('composite')
    data['layers'] = [{**l, 'imageData': parts.get(f'layer{i}')} for i, l in enumerate(data.get('layers') or [])]
    return data

async def handle_psd_export_layers(request):
    """POST /api/ccc/psd/export-layers - レイヤーの画像を1つのPSDにして返す（ページのPSD出力とImageタブ）。
    multipart（psd-client.js）のほか、以前の形式（dataURL入りのJSON）も受け付ける。"""
    try:
        if request.content_type.startswith('multipart/'):
            data = await _read_psd_export_form(request)
        else:
            data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        width  = int(data.get('width', 0))
        height = int(data.get('height', 0))
        layers = data.get('layers', [])

        # PSD組み立て(PIL合成・保存)はCPU負荷が高く同期実行するとイベントループ全体を
        # ブロックするためexecutorで実行する
        loop = asyncio.get_event_loop()
        async with _psd_lock:       # 同時に何枚も展開しない
            psd_bytes = await loop.run_in_executor(None, _build_psd_from_layers, width, height, layers, data.get('composite'))

        return web.Response(
            body=psd_bytes,
            content_type='image/vnd.adobe.photoshop',
            headers={'Content-Disposition': 'attachment; filename="comic-creator-image.psd"'},
        )
    except CCCError as e:
        return _error_response(e, status=400 if e.code == 'psd_bad_layer' else 413)
    except RuntimeError as e:
        return _error_response(CCCError('psd_dependency_missing', str(e)), status=500)
    except ValueError as e:
        return _error_response(CCCError('psd_invalid_layers', str(e)), status=400)
    except Exception as e:
        return _error_response(e, status=500)

async def handle_upload_video(request):
    """POST /api/ccc/video/upload - MP4ファイルをアップロードし、参照用URLを返す。
    動画本体はIndexedDBへ複製保存せず、この保存先を唯一の永続化先としてURL参照する
    （レイアウトタブの動画ツール、SVG側のdata-video-src属性が指すURL）。"""
    try:
        reader = await request.multipart()
        field = await reader.next()
        if field is None or field.name != 'file':
            return web.json_response({'status': 'error', 'message': 'file field required'}, status=400)

        orig_name = field.filename or 'video.mp4'
        ext = os.path.splitext(orig_name)[1].lower()
        if ext not in VALID_VIDEO_EXTENSIONS:
            return web.json_response({'status': 'error', 'message': 'only .mp4 is supported'}, status=400)

        OUTPUT_VIDEO_DIR.mkdir(parents=True, exist_ok=True)
        safe_name = datetime.now().strftime('video_%Y%m%d_%H%M%S_%f')[:-3] + ext
        dest = _safe_path(OUTPUT_VIDEO_DIR, safe_name)

        # 数百MB級になり得るため、一括read()ではなくチャンク書き込みでサイズ上限超過を早期検出する
        size = 0
        try:
            with open(dest, 'wb') as f:
                while True:
                    chunk = await field.read_chunk(1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > MAX_VIDEO_UPLOAD_BYTES:
                        raise ValueError(f'file too large (max {MAX_VIDEO_UPLOAD_BYTES // (1024 * 1024)}MB)')
                    f.write(chunk)
        except ValueError as e:
            dest.unlink(missing_ok=True)
            return web.json_response({'status': 'error', 'message': str(e)}, status=413)

        return web.json_response({'status': 'ok', 'url': f'/ccc_video_assets/{dest.name}', 'filename': orig_name})
    except Exception as e:
        return web.json_response({'status': 'error', 'message': str(e)}, status=500)

async def handle_delete_asset(request):
    try:
        data = await request.json()
        folder_name = (data.get('folder') or '').strip()
        file_name = (data.get('name') or '').strip()
        if not folder_name or not file_name:
            return web.json_response({'status': 'error', 'message': 'folder and name fields required'}, status=400)

        # folder/name とも basename のみを許可し、ASSETS_DIR 外への到達を防ぐ
        safe_folder = os.path.basename(folder_name)
        folder_path = (ASSETS_DIR / safe_folder).resolve()
        base = ASSETS_DIR.resolve()
        if folder_path != base and not str(folder_path).startswith(str(base) + os.sep):
            return web.json_response({'status': 'error', 'message': 'invalid folder'}, status=400)

        target = _safe_path(folder_path, file_name)
        if not target.is_file():
            return web.json_response({'status': 'error', 'message': 'asset not found'}, status=404)

        target.unlink()
        _generate_assets_json()
        return web.json_response({'status': 'ok'})
    except Exception as e:
        return web.json_response({'status': 'error', 'message': str(e)}, status=500)

def _check_nb_mask(base_b64: str, mask_b64: str):
    """マスクが PNG で、元画像と同じ大きさかを確かめる（違うと API が 400 を返すため、送る前に分かるようにする）。"""
    from PIL import Image
    import io
    try:
        with Image.open(io.BytesIO(base64.b64decode(mask_b64))) as m, Image.open(io.BytesIO(base64.b64decode(base_b64))) as b:
            ok = m.format == 'PNG' and m.size == b.size
    except Exception:
        ok = False
    if not ok:
        raise CCCError('nanobanana_invalid_mask', 'マスクは元画像と同じ大きさの PNG にしてください')

async def handle_nanobanana_generate(request):
    try:
        if not NANOBANANA_API_KEY:
            return _error_response(CCCError('nanobanana_api_key_missing', 'Gemini APIキーが設定されていません。プラグインフォルダ直下の .env に NANOBANANA_API_KEY=... を記載し、ComfyUIを再起動してください。'), status=400)
        data = await request.json()
        model = _validate_gemini_model(data.get('model', 'gemini-3.1-flash-lite-image'))
        prompt = data.get('prompt', '')
        negative_prompt = data.get('negative_prompt', '')
        num_images = data.get('num_images', 1)
        width = data.get('width', 1024)
        height = data.get('height', 1024)
        # Gemini API の ImageConfig.imageSize（'1K'/'2K'/'4K'、未指定時は'1K'相当）。
        # aspectRatioは維持したまま出力解像度のみ引き上げる用途（例: 選択解像度を2倍で生成）。
        # 8K は gemini-nano-banana-3 のみ（実測: 8192x8192 のJPEGで約10MB・約35秒）。
        image_size = data.get('image_size')
        if image_size not in (None, '', '1K', '2K', '4K', '8K'):
            raise CCCError('nanobanana_invalid_image_size', f'不正な出力解像度です: {image_size!r}', image_size=str(image_size)[:20])
        # 思考レベル（generationConfig.thinkingConfig.thinkingLevel）。NB3 は MINIMAL/MEDIUM/HIGH（既定 MEDIUM、LOW は400）。
        # 未指定ならモデル既定のまま送らない。
        thinking_level = (data.get('thinking_level') or '').upper()
        if thinking_level and thinking_level not in ('MINIMAL', 'MEDIUM', 'HIGH'):
            raise CCCError('nanobanana_invalid_thinking_level', f'不正な思考レベルです: {thinking_level!r}', level=thinking_level[:20])
        # NB3 の追加機能（2026-12-09 実測。Interactions API 用とされる項目だが generateContent の imageConfig でも通る）
        #   background: 'transparent' → アルファ付きPNG（I2I＋「〜だけ切り抜いて」で切り抜きにもなる）
        #   task: 'svg_layering' → レイヤーごとのPNGを <g id="layer-*"> にまとめたSVG＋PNGプレビュー（レイヤー分解）
        #         'upscale'      → 入力画像を 2K/4K/8K へ拡大（aspectRatio を付けると400）
        background = data.get('background') or ''
        if background not in ('', 'transparent', 'opaque', 'auto'):
            raise CCCError('nanobanana_invalid_option', f'不正な背景指定です: {background!r}', value=str(background)[:20])
        task = data.get('task') or ''
        if task not in ('', 'svg_layering', 'upscale'):
            raise CCCError('nanobanana_invalid_option', f'不正なタスクです: {task!r}', value=str(task)[:20])
        # マスク編集（NB3のみ）: images の1枚目が元画像。白い所だけを編集する
        mask_data = (data.get('mask') or {}).get('data') or ''
        if mask_data and (model != 'gemini-nano-banana-3' or task):
            raise CCCError('nanobanana_invalid_option', 'マスク編集は gemini-nano-banana-3 の通常の生成でだけ使えます', value='mask')
        if task:
            num_images = 1   # レイヤー分解・拡大は1回分だけ（結果の組み合わせが曖昧になるため）
        if task == 'upscale' and image_size not in ('2K', '4K', '8K'):
            image_size = '2K'

        def get_aspect_ratio(w, h):
            ratio = w / h
            table = [("1:1",1.0),("2:3",2/3),("3:2",3/2),("3:4",3/4),("4:3",4/3),
                     ("9:16",9/16),("16:9",16/9),("21:9",21/9),("4:5",4/5),("5:4",5/4),
                     ("1:4",1/4),("4:1",4/1),("1:8",1/8),("8:1",8/1)]
            ar, rval = min(table, key=lambda x: abs(ratio - x[1]))   # いちばん近い比率（4:5 と 3:4 は差が小さい）
            return ar if abs(ratio - rval) < 0.05 else "1:1"

        aspect_ratio = get_aspect_ratio(width, height)

        i2i_images = []
        images_list = data.get('images')
        if images_list:
            for img_item in images_list:
                raw = img_item.get('data', '')
                mime = img_item.get('mime', 'image/png')
                if ',' in raw: raw = raw.split(',', 1)[1]
                if raw: i2i_images.append({'mime_type': mime, 'data': raw})
        else:
            image_b64 = data.get('image')
            if image_b64:
                if ',' in image_b64: image_b64 = image_b64.split(',', 1)[1]
                i2i_images.append({'mime_type': 'image/png', 'data': image_b64})

        images = []
        loop = asyncio.get_event_loop()

        if model.startswith('gemini-') or 'nano-banana' in model:
            # APIキーはURLクエリではなくヘッダーで送る（URLはログ・プロキシに残りやすいため）
            api_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            if task == 'upscale' and not i2i_images:
                raise CCCError('nanobanana_task_needs_image', '拡大する画像（I2I入力）がありません')
            if task == 'svg_layering' and not prompt.strip():
                prompt = ('Separate this image into layers: the background and each main subject.' if i2i_images
                          else 'Create an image and separate it into layers.')
            full_prompt = prompt + (f"\n\nNEGATIVE_PROMPT: {negative_prompt}" if negative_prompt else '')
            # 拡大は画像だけを送る（文字の指示は使われない）
            parts = [] if task == 'upscale' else [{"text": full_prompt}]
            for img in i2i_images:
                parts.insert(0, {"inline_data": {"mime_type": img['mime_type'], "data": img['data']}})
            if mask_data:
                mask_data = mask_data.split(',', 1)[-1]
                _check_nb_mask(i2i_images[0]['data'] if i2i_images else '', mask_data)
                # どの画像が元画像・マスクかは imageMetadata.referenceType で示す（2026-12-20 実測）
                def _img_part(img, ref=None):
                    part = {"inline_data": {"mime_type": img['mime_type'], "data": img['data']}}
                    if ref:
                        part["imageMetadata"] = {"referenceType": ref}
                    return part
                parts = [_img_part(i2i_images[0], 'BASE_IMAGE'),
                         _img_part({'mime_type': 'image/png', 'data': mask_data}, 'MASK'),
                         *(_img_part(i) for i in i2i_images[1:]), {"text": full_prompt}]
            if task:
                # 拡大は aspectRatio を付けると400。レイヤー分解も実測で通った形（aspectRatio なし）に合わせる
                image_config = {"task": task}
            else:
                image_config = {"aspectRatio": aspect_ratio}
                if background:
                    image_config["background"] = background
            if image_size and task != 'svg_layering':
                image_config["imageSize"] = image_size
            gen_config = {"imageConfig": image_config}
            if thinking_level:
                gen_config["thinkingConfig"] = {"thinkingLevel": thinking_level}
            payload = {
                "contents": [{"parts": parts}],
                "generationConfig": gen_config,
            }
            req_body = json.dumps(payload).encode('utf-8')
            # 4K/8K・思考HIGH・レイヤー分解/拡大は時間がかかるため長めに待つ（8Kの実測は約35秒、レイヤー分解は約45秒）
            call_timeout = 300 if (image_size in ('4K', '8K') or thinking_level == 'HIGH' or task or mask_data) else 120
            def _call():
                results, svg_results = [], []
                for _ in range(num_images):
                    req = urllib.request.Request(api_url, data=req_body, headers={'Content-Type': 'application/json', 'x-goog-api-key': NANOBANANA_API_KEY}, method='POST')
                    with _key_urlopen(req, timeout=call_timeout) as resp:
                        rd = json.loads(resp.read().decode('utf-8'))
                    for cand in rd.get('candidates', []):
                        for part in cand.get('content', {}).get('parts', []):
                            inline = part.get('inlineData') or part.get('inline_data')
                            if inline and inline.get('data'):
                                mime = inline.get('mimeType') or inline.get('mime_type') or ''
                                # SVG（レイヤー分解の本体）は画像の配列に混ぜない（従来の呼び出し側はラスター画像だけを想定）
                                (svg_results if mime == 'image/svg+xml' else results).append(inline['data'])
                return results, svg_results
            images, svgs = await loop.run_in_executor(None, _call)
            resp = {'status': 'ok', 'images': images}
            if svgs:
                resp['svgs'] = svgs   # base64 のSVG文字列の配列
            return web.json_response(resp)
        else:
            api_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:predict"
            instance = {"prompt": prompt}
            if i2i_images:
                instance["image"] = {"bytesBase64Encoded": i2i_images[0]['data']}
            if negative_prompt:
                instance["negativePrompt"] = negative_prompt
            payload = {"instances": [instance], "parameters": {"sampleCount": num_images, "aspectRatio": aspect_ratio}}
            req_body = json.dumps(payload).encode('utf-8')
            def _call():
                req = urllib.request.Request(api_url, data=req_body, headers={'Content-Type': 'application/json', 'x-goog-api-key': NANOBANANA_API_KEY}, method='POST')
                with _key_urlopen(req, timeout=120) as resp:
                    rd = json.loads(resp.read().decode('utf-8'))
                return [p['bytesBase64Encoded'] for p in rd.get('predictions', []) if p.get('bytesBase64Encoded')]
            images = await loop.run_in_executor(None, _call)

        return web.json_response({'status': 'ok', 'images': images})

    except CCCError as e:
        return _error_response(e, status=400)
    except urllib.error.HTTPError as e:
        error_body = e.read().decode('utf-8')
        return _error_response(Exception(f'Google API Error ({e.code}): {error_body}'), status=500)
    except Exception as e:
        return _error_response(e, status=500)

async def handle_nanobanana_list_models(request):
    url = "https://generativelanguage.googleapis.com/v1beta/models"
    try:
        if not NANOBANANA_API_KEY:
            return _error_response(CCCError('nanobanana_api_key_missing', 'Gemini APIキーが設定されていません。プラグインフォルダ直下の .env に NANOBANANA_API_KEY=... を記載し、ComfyUIを再起動してください。'), status=400)
        loop = asyncio.get_event_loop()
        def _get():
            req = urllib.request.Request(url, headers={'x-goog-api-key': NANOBANANA_API_KEY})
            with _key_urlopen(req, timeout=10) as resp:
                return json.loads(resp.read().decode('utf-8'))
        data = await loop.run_in_executor(None, _get)
        return web.json_response({'status': 'ok', 'models': data.get('models', [])})
    except Exception as e:
        return _error_response(e, status=500)

# ─── Nano Banana: ComfyUI ネイティブAPIノード経路 ───────────────────────
# ComfyUI本体のパートナーAPIノード（GeminiNanoBanana2V2 = "Nano Banana 2.1"）を、このプラグインから
# ComfyUI自身の /prompt へ投入して実行する（Gemini API直叩き経路とは別の、併用用の経路）。
# 認証はプラグインフォルダ直下の .env の COMFY_API_KEY（platform.comfy.org で発行するAPIキー。
# 課金はComfyクレジット）を extra_data.api_key_comfy_org としてサーバー側から渡す（ブラウザへは出さない）。
# 出力はSaveImageがプロンプト/設定をPNGへ埋め込むため、history.jsonl への記録は不要。
_NATIVE_NB_RESOLUTIONS = {
    'Gemini Nano Banana 2.1': ('1K', '2K', '4K'),
    'Nano Banana 2 (Gemini 3.1 Flash Image)': ('1K', '2K', '4K'),
    'Nano Banana 2 Lite': ('1K',),
}
_NATIVE_NB_THINKING = {   # 既定のthinking_level（ノード側の既定値に合わせる。MEDIUMは追加料金あり）
    'Gemini Nano Banana 2.1': 'MEDIUM',
    'Nano Banana 2 (Gemini 3.1 Flash Image)': 'MINIMAL',
    'Nano Banana 2 Lite': 'MINIMAL',
}
# 半自動マンガ・Autoタブ等は Gemini API のモデルIDで指定してくるため、ネイティブノードの選択肢へ対応づける。
# gemini-3-pro-image（Nano Banana Pro）は別ノード（GeminiImage2Node）になるため、現状は未対応。
# gemini-nano-banana-3 は 2026-12 時点で ComfyUI 本体にパートナーノードがまだ無いため未対応。
_NATIVE_NB_GEMINI_IDS = {
    'gemini-nano-banana-2.1': 'Gemini Nano Banana 2.1',
    'gemini-3.1-flash-image': 'Nano Banana 2 (Gemini 3.1 Flash Image)',
    'gemini-3.1-flash-lite-image': 'Nano Banana 2 Lite',
}
_NATIVE_NB_UNSUPPORTED_IDS = ('gemini-3-pro-image', 'gemini-nano-banana-3')
_NATIVE_NB_PREFIX = 'cc_nanobanana_native/NB'
_NATIVE_NB_MAX_REFS = 14
_NATIVE_NB_TIMEOUT_S = 300

def _native_comfy_key() -> str:
    return (os.getenv('COMFY_API_KEY') or '').strip()

def _comfy_local_base_url() -> str:
    """ComfyUI自身の /prompt 等へ接続するベースURL（起動引数の --listen / --port から組み立てる）。"""
    try:
        from comfy.cli_args import args as _a
        port = getattr(_a, 'port', None) or 8188
        host = str(getattr(_a, 'listen', '') or '127.0.0.1').split(',')[0].strip()
        if host in ('', '0.0.0.0', '::'):
            host = '127.0.0.1'
        elif ':' in host:
            host = f'[{host}]'
    except Exception:
        host, port = '127.0.0.1', 8188
    return f'http://{host}:{port}'

def _nb_aspect_ratio(w, h) -> str:
    try:
        ratio = w / h
    except Exception:
        return '1:1'
    for ar, rval in [("1:1", 1.0), ("2:3", 2/3), ("3:2", 3/2), ("3:4", 3/4), ("4:3", 4/3),
                     ("9:16", 9/16), ("16:9", 16/9), ("21:9", 21/9), ("4:5", 4/5), ("5:4", 5/4),
                     ("1:4", 1/4), ("4:1", 4/1), ("1:8", 1/8), ("8:1", 8/1)]:
        if abs(ratio - rval) < 0.05:
            return ar
    return "1:1"

def _native_nb_workflow(prompt, model, aspect_ratio, resolution, seed, ref_names, preview=False):
    """API形式のワークフロー（Nano Banana 2.1ノード + SaveImage）を組み立てる。
    DynamicComboの子入力は "model.<名前>"、参考画像（Autogrow）は "model.images.image_<n>" のドット結合キー。"""
    wf = {}
    inputs = {
        'prompt': prompt,
        'model': model,
        'model.aspect_ratio': aspect_ratio,
        'model.resolution': resolution,
        'model.thinking_level': _NATIVE_NB_THINKING[model],
        'seed': seed,
        'response_modalities': 'IMAGE',
    }
    for i, name in enumerate(ref_names, 1):
        node_id = str(100 + i)
        wf[node_id] = {'class_type': 'LoadImage', 'inputs': {'image': f'{name} [temp]'}}
        inputs[f'model.images.image_{i}'] = [node_id, 0]
    wf['1'] = {'class_type': 'GeminiNanoBanana2V2', 'inputs': inputs, '_meta': {'title': 'Nano Banana 2.1'}}
    if preview:
        # 呼び出し側が自前の保存先へ保存する用途（半自動マンガ・Auto等）。PreviewImageはtempへ書き出すだけで
        # 再起動で消えるため、outputに重複ファイルを残さない（埋め込みメタデータはSaveImageと同様に付く）
        wf['2'] = {'class_type': 'PreviewImage', 'inputs': {'images': ['1', 0]}, '_meta': {'title': 'Preview Image'}}
    else:
        wf['2'] = {'class_type': 'SaveImage', 'inputs': {'images': ['1', 0], 'filename_prefix': _NATIVE_NB_PREFIX},
                   '_meta': {'title': 'Save Image'}}
    return wf

def _native_nb_resolve_model(model):
    """GeminiモデルID または ネイティブノードの選択肢名 → ネイティブノードの選択肢名。"""
    model = model or 'Gemini Nano Banana 2.1'
    if model in _NATIVE_NB_RESOLUTIONS:
        return model
    if model in _NATIVE_NB_GEMINI_IDS:
        return _NATIVE_NB_GEMINI_IDS[model]
    if model in _NATIVE_NB_UNSUPPORTED_IDS:
        raise CCCError('nanobanana_native_unsupported_model', f'{model} はネイティブノード方式では未対応です', model=model)
    raise CCCError('nanobanana_native_invalid_model', f'不正なモデル名です: {model!r}', model=str(model)[:100])

async def _native_nb_fetch_b64(sess, base, im):
    params = {'filename': im['filename'], 'subfolder': im.get('subfolder', ''), 'type': im.get('type', 'output')}
    async with sess.get(f'{base}/api/view', params=params) as r:
        if r.status != 200:
            raise CCCError('nanobanana_native_failed', f'生成画像の取得に失敗しました (HTTP {r.status})', detail=f'view HTTP {r.status}')
        return base64.b64encode(await r.read()).decode('ascii')

async def _native_nb_upload_ref(sess, base, b64, mime, index):
    raw = base64.b64decode(b64)
    ext = {'image/jpeg': '.jpg', 'image/webp': '.webp'}.get(mime, '.png')
    form = aiohttp.FormData()
    form.add_field('image', raw, filename=f'cc_nb_ref_{uuid.uuid4().hex[:10]}_{index}{ext}', content_type=mime or 'image/png')
    form.add_field('type', 'temp')
    form.add_field('overwrite', 'true')
    async with sess.post(f'{base}/api/upload/image', data=form) as r:
        if r.status != 200:
            raise CCCError('nanobanana_native_failed', f'参考画像のアップロードに失敗しました (HTTP {r.status})', detail=f'upload HTTP {r.status}')
        return (await r.json(content_type=None))['name']

# ComfyUI のノード入力名 → 生成 API（MCP ツール）の引数名。無い入力はノード名つきで返す
_COMFY_INPUT_PARAMS = {'unet_name': 'unet', 'clip_name': 'clip', 'vae_name': 'vae', 'lora_name': 'lora', 'strength_model': 'lora_strength',
                       'sampler_name': 'sampler', 'scheduler': 'scheduler', 'steps': 'steps', 'cfg': 'cfg', 'seed': 'seed',
                       'width': 'width', 'height': 'height', 'adapter_name': 'character_reference.adapter'}

def _comfy_rejected_fields(body):
    """/prompt の 400 応答（node_errors）から、原因の引数・理由・渡した値を取り出す。"""
    out = []
    node_errors = body.get('node_errors') if isinstance(body, dict) else None
    for ne in (node_errors.values() if isinstance(node_errors, dict) else []):
        for e in ne.get('errors') or []:
            info = e.get('extra_info') or {}
            name = info.get('input_name') or ''
            param = _COMFY_INPUT_PARAMS.get(name) or '.'.join(v for v in (str(ne.get('class_type') or ''), name) if v)
            message = ': '.join(str(v)[:300] for v in (e.get('message'), e.get('details')) if v)
            out.append({'param': param, 'message': message, 'received': info.get('received_value')})
    # ノードが無いとき（missing_node_type）は node_errors ではなく error に入る
    err = body.get('error') if isinstance(body, dict) else None
    if not out and isinstance(err, dict):
        node = (err.get('extra_info') or {}).get('class_type')
        out.append({'param': node or 'workflow', 'message': str(err.get('message') or err.get('type') or '')[:300], 'received': None})
    return out[:10]

def _comfy_failure_hint(node_type, msg):
    """実行中の失敗について、見直すとよい引数。分からなければ None。"""
    if re.search(r'out of memory|OutOfMemory|allocat', msg, re.I):
        return 'Out of GPU memory: use a smaller width/height or fewer reference pictures, or free VRAM (prepare_vram).'
    return {'UNETLoader': 'Check unet (the file may be damaged or not a MOSS-Image model).',
            'CLIPLoader': 'Check clip: MOSS-Image needs its Qwen3.5 text encoder.',
            'VAELoader': 'Check vae: MOSS-Image needs the FLUX.2 VAE.', 'VAEDecode': 'Check vae: MOSS-Image needs the FLUX.2 VAE.',
            'LoraLoaderModelOnly': 'Check lora: it must be made for MOSS-Image.', 'TextGenerate': 'Try enhance_prompt=false.',
            'KSampler': 'Check that unet, clip and lora belong together.',
            _CHARREF_NODE: 'Check character_reference (adapter and pictures).'}.get(node_type)

async def _native_nb_run(sess, base, key, wf, out_node='2', client_id='ccc-nanobanana-native', timeout_s=None):
    """ワークフローを /prompt へ投入し、/history で完了を待って出力ノード(out_node)の画像情報を返す。
    keyが空ならパートナーAPIキーは付けない（ローカル生成のMOSS-Image等）。"""
    extra = {'extra_pnginfo': {'workflow': wf}}
    if key:
        extra['api_key_comfy_org'] = key
    payload = {'prompt': wf, 'client_id': client_id, 'extra_data': extra}
    # payload に Comfy APIキーが入るので、リダイレクト先へは送らない
    async with sess.post(f'{base}/api/prompt', json=payload, allow_redirects=False) as r:
        body = await r.json(content_type=None)
        if r.status != 200:
            detail = json.dumps(body, ensure_ascii=False)[:500]
            fields = _comfy_rejected_fields(body)
            if fields:   # どの入力が原因かを先に示す（MCP クライアントには fields をそのまま渡す）
                detail = ' / '.join(f"{f['param']}: {f['message']}" for f in fields)[:500]
            raise CCCError('nanobanana_native_failed', f'ComfyUIが実行要求を拒否しました: {detail}', detail=detail, fields=fields)
    pid = body['prompt_id']
    deadline = time.monotonic() + (timeout_s or _NATIVE_NB_TIMEOUT_S)
    while time.monotonic() < deadline:
        await asyncio.sleep(1.5)
        async with sess.get(f'{base}/api/history/{pid}') as r:
            hist = await r.json(content_type=None)
        entry = hist.get(pid)
        if not entry:
            continue
        st = entry.get('status') or {}
        if st.get('completed') and st.get('status_str') != 'error':
            return pid, (entry.get('outputs', {}).get(out_node, {}).get('images') or [])
        err = next((m[1] for m in st.get('messages', []) if m[0] == 'execution_error'), None) or {}
        msg = str(err.get('exception_message') or 'unknown error').strip()
        if 'unauthorized' in msg.lower() or 'login' in msg.lower():
            raise CCCError('nanobanana_native_unauthorized', f'Comfy APIキーが認証されませんでした: {msg}', detail=msg)
        node_type = str(err.get('node_type') or '')
        raise CCCError('nanobanana_native_failed', f'生成に失敗しました: {msg}' + (f' [{node_type}]' if node_type else ''),
                       detail=msg, node=node_type, hint=_comfy_failure_hint(node_type, f"{err.get('exception_type', '')} {msg}"))
    raise CCCError('nanobanana_native_failed', '生成がタイムアウトしました', detail='timeout')

async def handle_nanobanana_native_status(request):
    # 設定済みかどうかだけを返す（キーの長さや末尾の文字も返さない）
    return web.json_response({'status': 'ok' if _native_comfy_key() else 'no_key'})

async def handle_nanobanana_native_generate(request):
    try:
        key = _native_comfy_key()
        if not key:
            raise CCCError('nanobanana_native_key_missing', 'Comfy APIキーが設定されていません。プラグインフォルダ直下の .env に COMFY_API_KEY=... を記載し、ComfyUIを再起動してください。')
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        model = _native_nb_resolve_model(data.get('model'))
        return_b64 = bool(data.get('return_b64'))
        prompt = (data.get('prompt') or '').strip()
        if not prompt:
            raise CCCError('nanobanana_native_failed', 'プロンプトが空です', detail='empty prompt')
        negative = (data.get('negative_prompt') or '').strip()
        full_prompt = prompt + (f"\n\nNEGATIVE_PROMPT: {negative}" if negative else '')
        resolution = data.get('image_size') or '1K'
        if resolution not in _NATIVE_NB_RESOLUTIONS[model]:
            raise CCCError('nanobanana_native_resolution_unsupported', f'{model} は {resolution} に対応していません', model=model, resolution=str(resolution))
        aspect = _nb_aspect_ratio(data.get('width', 1024), data.get('height', 1024))
        num_images = min(max(int(data.get('num_images', 1) or 1), 1), 4)
        base_seed = data.get('seed')
        base_seed = int(base_seed) if isinstance(base_seed, (int, float)) and base_seed >= 0 else uuid.uuid4().int % 1_000_000

        refs = []
        for item in (data.get('images') or [])[:_NATIVE_NB_MAX_REFS]:
            raw = item.get('data', '')
            if ',' in raw:
                raw = raw.split(',', 1)[1]
            if raw:
                refs.append((raw, item.get('mime', 'image/png')))

        base = _comfy_local_base_url()
        results, prompt_ids = [], []
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, connect=10)) as sess:
            ref_names = [await _native_nb_upload_ref(sess, base, b64, mime, i) for i, (b64, mime) in enumerate(refs, 1)]
            for i in range(num_images):
                # seedはGeminiへは送られずComfyUIのキャッシュキーとして働く。同じ入力の再実行はキャッシュが返る
                # （新しい画像にならない）ため、枚数ごとにseedをずらす
                wf = _native_nb_workflow(full_prompt, model, aspect, resolution, base_seed + i, ref_names, preview=return_b64)
                pid, imgs = await _native_nb_run(sess, base, key, wf)
                prompt_ids.append(pid)
                for im in imgs:
                    if return_b64:
                        results.append(await _native_nb_fetch_b64(sess, base, im))   # Gemini直叩き経路と同じ「base64文字列の配列」
                    else:
                        results.append({'filename': im['filename'], 'subfolder': im.get('subfolder', ''), 'type': im.get('type', 'output')})
        if not results:
            raise CCCError('nanobanana_native_failed', '画像が生成されませんでした', detail='no images')
        return web.json_response({'status': 'ok', 'images': results, 'prompt_ids': prompt_ids,
                                  'model': model, 'seed': base_seed, 'resolution': resolution, 'aspect_ratio': aspect})
    except CCCError as e:
        return _error_response(e, status=400)
    except Exception as e:
        return _error_response(e, status=500)

# ─── MOSS-Image: ローカル生成（ComfyUIネイティブ対応済みのDiT。標準ノードで /prompt へ直接投入）────
# manga_base ワークフローと同じ構成: UNETLoader→(LoRA)→(SkipLayerGuidance)→KSampler、CLIPLoader(type=moss_image)。
# レイアウトJSON（物体/キャラ/文字をbboxで指定）は ComfyUI 標準の MOSSImageLayoutPrompt と同じ形式で自前生成する
# （bboxは「キャンバス中心原点・[y0,x0,y1,x1]・ピクセル」= abs_centralized / yxyx）。
_MOSS_PREFIX = 'cc_moss/MOSS'
_MOSS_TIMEOUT_S = 900          # 50step・4MPでも収まる余裕。生成中はComfyUIキューに積まれる
_MOSS_OUT_NODE = '10'
_MOSS_LABELS = ('object', 'panel', 'character', 'text')   # panel は学習時のlabel（公開コンパイラは object/character/text のみ）。コマの使い分け用
_MOSS_MAX_ITEMS = 200
_MOSS_VERTICAL_HINT = 'Vertical text, written top to bottom, columns from right to left.'

def _moss_layout_prompt(summary, items, width, height, meta=None, canvas=None):
    """レイアウト要素（ピクセル・左上原点の x,y,w,h）からMOSS-Imageのレイアウトプロンプト(JSON文字列)を作る。
    itemsの並びは「背景→前景」。要素が空なら通常のプロンプト文字列（summary）をそのまま返す。"""
    summary = (summary or '').strip()
    if not isinstance(items, list) or not items:
        return summary
    out = []
    for it in items[:_MOSS_MAX_ITEMS]:
        if not isinstance(it, dict):
            continue
        label = it.get('type') if it.get('type') in _MOSS_LABELS else 'object'
        try:
            x, y, w, h = (float(it.get(k, 0)) for k in ('x', 'y', 'w', 'h'))
        except (TypeError, ValueError):
            continue
        if w < 0:
            x, w = x + w, -w
        if h < 0:
            y, h = y + h, -h
        if w < 1 or h < 1:
            continue
        # 文字が空（空白のみ）の text item は送らない。モデルが「文字を書く領域」と解釈して、その領域に
        # 紙のようなものを描いてしまうため（公式コンパイラも空の text を拒否する）
        if label == 'text' and not str(it.get('text') or '').strip():
            continue
        item = {'label': label, 'caption': str(it.get('caption') or '').strip()}
        if label == 'text':
            item['text'] = str(it.get('text') or '')
            if it.get('vertical'):
                # レイアウト形式に書字方向の項目は無いため、captionの英文で縦書き（改行=列、右から左）を指示する
                item['caption'] = (item['caption'] + ' ' + _MOSS_VERTICAL_HINT).strip()
        palette = it.get('palette')
        if isinstance(palette, list) and palette:
            item['palette'] = [str(c)[:16] for c in palette[:5]]
        # 画像座標(左上原点) → 中心原点の整数ピクセル。外へはみ出す枠も許可（「両端で切れる」表現に使える）
        item['bbox'] = [math.floor(y) - height // 2, math.floor(x) - width // 2,
                        math.ceil(y + h) - height // 2, math.ceil(x + w) - width // 2]
        out.append(item)
    if not out:
        return summary
    head = {'caption': summary}
    if isinstance(meta, list) and meta:
        head = {'meta': [str(m)[:60] for m in meta[:12]], **({'canvas': str(canvas)[:30]} if canvas else {}), 'caption': summary}
    layout = {'summary': head, 'items': out, 'bbox_coord_space': 'abs_centralized', 'bbox_format': 'yxyx'}
    return json.dumps(layout, ensure_ascii=False, separators=(',', ':'))

# プロンプト拡張（enable_prompt_enhancer）: ComfyUI公式テンプレート「Text to Image (MOSS-Image)」のシステムプロンプト。
# テキストエンコーダ(Qwen3.5)をLLMとして使い、ユーザーの短い指示を1つの詳細なキャプションに書き換えてからCLIPTextEncodeへ渡す
_MOSS_ENHANCER_SYSTEM = '''You turn a user's image idea into one detailed caption for a text-to-image model. The model learned from captions that describe finished images, so write the caption as a description of the image itself, not as instructions.

Keep the request
- Keep everything the user specified: subjects, counts, actions, relationships, medium, style, mood, colors and anything they excluded. Never contradict or drop it.
- Fill in what they left open with concrete visual choices: setting, composition and framing, viewpoint, lighting, materials and textures, color palette, and the artistic medium.
- Describe only what can be seen. Leave out sounds, smells, backstory and intentions.
- Do not invent real-world facts the user did not give, such as specific dates, prices, names or specifications.

Text in the image
- Quote every piece of visible text exactly, in double quotes. Keep the user's wording, language, spelling, capitalization, punctuation and line breaks; never translate it.
- If the user asks for a designed image (poster, cover, menu, label, sign, infographic) without giving its text, write short, specific copy that fits instead of placeholders.
- Describe where each text sits and how it looks: position, reading order, alignment, line breaks, relative size, font style, color and spacing.
- Do not mention watermarks or artist signatures.

Writing
- Write in English, in plain prose: one to three paragraphs, usually 80 to 200 words, longer only when there is a lot of text to place.
- Open with the medium and the main subject, then the setting and composition, then lighting, colors and finer details.
- Give positions with words such as left, right, top, bottom, foreground and background. No coordinates, lists, headings, JSON or Markdown.
- No quality keywords such as "masterpiece", "best quality", "8k" or "highly detailed", and no negative prompt.

Reply with the caption only: no title, introduction, explanation or surrounding quotes.'''

# ─── キャラ参照（SnapRef Moss、任意機能） ───
# 第三者のアダプタ SnapRef Moss（ComfyUI-SnapRef-Moss、Apache-2.0）の SnapRefMossAdvanced を、
# UNET → LoRA → SnapRef → SLG → KSampler の位置へ挿入する。導入されていない環境では機能ごと使わない。
# 白黒ページ用に、参照画像を「線画＋トーン」へ変換してから渡せる（Manga2Anime_LineArt_Preprocessor → MangaFinish）。
# どちらかのノードが無ければ、参照画像をサーバー側でグレースケールにする（色は消えるが絵柄はセル塗り寄り）。
# 実測（2026-12-04、eagle_comic_creator_spa/snapref_test）: int8 Base・SFT+DMD 8step でも効く、時間は約1.1倍
_CHARREF_NODE = 'SnapRefMossAdvanced'
# 指定が無いときに使う重みの優先順（後の版ほど先）
_CHARREF_ADAPTER_PREFS = ('snapref_moss_v4.safetensors', 'snapref_moss_v4_fp8.safetensors', 'snapref_moss_v1_pre1.safetensors')
_CHARREF_MAX_IMAGES = 4
_CHARREF_MAX_PIXELS = 512 * 1024          # アダプタも 0.5MP 以下へ縮めて読むので、それ以上は送らない

_charref_meta_cache = {}

def _moss_charref_adapter_info(name):
    """重みファイルのヘッダー（safetensors のメタデータ）だけを読み、使い道を調べる。
    kind: 'moss'（SnapRef Moss）/ 'anima'（SnapRef v1〜v3。Anima 専用で MOSS-Image には使えない）/ 'unknown'
    style: 画風の参照を持つ（v4）、multi: 複数キャラの同時参照を持つ（v4）"""
    info = {'name': name, 'kind': 'unknown', 'style': False, 'multi': False}
    try:
        import folder_paths
        path = folder_paths.get_full_path('snapref_moss', name)
        st = os.stat(path)
        key = (path, st.st_mtime_ns, st.st_size)
        if key not in _charref_meta_cache:
            with open(path, 'rb') as f:
                n = int.from_bytes(f.read(8), 'little')
                if not 0 < n <= 16 * 1024 * 1024:
                    raise ValueError('bad safetensors header')
                _charref_meta_cache[key] = json.loads(f.read(n)).get('__metadata__') or {}
        meta = _charref_meta_cache[key]
        if 'snapref' in meta:
            m = json.loads(meta['snapref'])
            if str(m.get('format', '')).startswith('snapref-moss/'):
                info.update(kind='moss', style=m.get('arm') == 'v4_style', multi=bool(m.get('multi')))
        elif 'anima_ref_kv' in meta:
            info['kind'] = 'anima'
    except Exception:
        pass    # 読めないファイルは unknown のまま（選択肢に出さない）
    return info

def _moss_charref_caps():
    """キャラ参照で使えるノード・アダプタ（ComfyUI 本体と同じプロセスなので NODE_CLASS_MAPPINGS を直接見る）。
    adapters: 今のノードで使える重みの名前、adapter_info: 見つかった全ファイルの情報（usable 付き）"""
    try:
        import nodes as _nodes
        mapping = getattr(_nodes, 'NODE_CLASS_MAPPINGS', {}) or {}
    except Exception:
        mapping = {}
    available = _CHARREF_NODE in mapping
    infos, node_v4 = [], False
    if available:
        try:
            # v4 用のノード（4.x）は mode を持つ。PRE1 用の古いノードでは v4 の重みを正しく使えない
            node_v4 = 'mode' in (mapping[_CHARREF_NODE].INPUT_TYPES().get('optional') or {})
        except Exception:
            node_v4 = False
        try:
            import folder_paths
            infos = [_moss_charref_adapter_info(n) for n in (folder_paths.get_filename_list('snapref_moss') or [])]
        except Exception:
            infos = []
    for i in infos:
        i['usable'] = i['kind'] == 'moss' and (node_v4 or not (i['style'] or i['multi']))
    adapters = [i['name'] for i in infos if i['usable']]
    adapter = next((n for n in _CHARREF_ADAPTER_PREFS if n in adapters), adapters[0] if adapters else '')
    tone = 'Manga2Anime_LineArt_Preprocessor' in mapping and 'MangaFinish' in mapping
    return {'available': available, 'adapter': adapter, 'adapters': adapters, 'adapter_info': infos,
            'node_v4': node_v4, 'mono': 'tone' if tone else 'gray'}

def _moss_charref_prepare_image(b64, gray=False):
    """参照画像（base64）を検証し、0.5MP 以下・白背景の RGB PNG に整える。戻り値: (png_bytes, width, height)。
    透過部分は白にする（アダプタは背景を isnetis で読み飛ばすので、透明のまま渡す必要はない）。"""
    from PIL import Image
    import io
    raw = base64.b64decode(b64, validate=False)
    with Image.open(io.BytesIO(raw)) as im:
        im.load()
        if im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info):
            rgba = im.convert('RGBA')
            bg = Image.new('RGB', rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.getchannel('A'))
            img = bg
        else:
            img = im.convert('RGB')
    w, h = img.size
    if w < 16 or h < 16:
        raise CCCError('moss_failed', '参照画像が小さすぎます', detail=f'{w}x{h}')
    if w * h > _CHARREF_MAX_PIXELS:
        s = math.sqrt(_CHARREF_MAX_PIXELS / (w * h))
        img = img.resize((max(16, int(w * s)), max(16, int(h * s))), Image.LANCZOS)
    if gray:
        img = img.convert('L').convert('RGB')
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return buf.getvalue(), img.size[0], img.size[1]

def _moss_charref_parse(data, caps):
    """リクエストの char_ref を検証する。使わないときは None。
    images: 参照画像。separate が真なら 1 枚＝1 人の別々のキャラ（v4）、偽なら全部同じキャラ
    style: {data, strength} 画風だけを借りる画像（v4）。画像は style と合わせて最大 4 枚（ノードの入力数）"""
    cr = data.get('char_ref')
    if not isinstance(cr, dict):
        return None
    clamp = lambda v, lo, hi, d: min(max(float(v if isinstance(v, (int, float)) else d), lo), hi)
    images = [i for i in (cr.get('images') or []) if isinstance(i, dict) and isinstance(i.get('data'), str) and i['data']]
    style = cr.get('style') if isinstance(cr.get('style'), dict) else None
    if style and not (isinstance(style.get('data'), str) and style['data'] and clamp(style.get('strength'), 0.0, 2.0, 1.0) > 0):
        style = None
    if not images and not style:
        return None
    if not caps['available']:
        raise CCCError('moss_failed', 'キャラ参照には SnapRef Moss（ComfyUI-SnapRef-Moss）の導入が必要です', detail='SnapRefMossAdvanced missing')
    name = _moss_str(cr, 'adapter')
    info = next((i for i in caps['adapter_info'] if i['name'] == (name or caps['adapter'])), None)
    if info and info['kind'] == 'anima':
        raise CCCError('moss_failed', f'{name} は Anima 用の SnapRef です。MOSS-Image には SnapRef Moss（PRE1 / v4）の重みを使ってください', detail='anima adapter')
    if info and info['kind'] == 'moss' and not info['usable']:
        raise CCCError('moss_failed', 'SnapRef Moss v4 の重みには、v4 対応のノード（ComfyUI-SnapRef-Moss 4.x）が必要です', detail='old SnapRef Moss node')
    if not info or not info['usable']:
        raise CCCError('moss_failed', 'SnapRef Moss の重みファイルが見つかりません（models/snapref_moss/ に置いてください）', detail=f'no adapter: {name}')
    if style and not info['style']:
        raise CCCError('moss_failed', '画風の参照には SnapRef Moss v4 の重みが必要です', detail='adapter has no style branch')
    images = images[:_CHARREF_MAX_IMAGES - (1 if style else 0)]
    separate = bool(cr.get('separate')) and len(images) > 1
    if separate and not info['multi']:
        raise CCCError('moss_failed', '複数キャラの同時参照には SnapRef Moss v4 の重みが必要です', detail='adapter has no multi branch')
    bp = clamp(cr.get('mono_black_point'), 0.0, 0.7, 0.2)
    return {
        'images': [{'data': i['data'], 'weight': clamp(i.get('weight'), 0.0, 2.0, 1.0),
                    'black_point': clamp(i.get('mono_black_point'), 0.0, 0.7, bp)} for i in images],
        'strength': clamp(cr.get('strength'), 0.0, 2.0, 1.0),
        'fidelity': clamp(cr.get('fidelity'), 0.0, 1.0, 1.0),
        'separate': separate,
        'style': {'data': style['data'], 'strength': clamp(style.get('strength'), 0.0, 2.0, 1.0)} if style else None,
        'mono': bool(cr.get('mono')),
        'adapter': info['name'],
        'v4': caps['node_v4'],
        'mono_method': caps['mono'],
    }

async def _moss_charref_upload(sess, base, cr):
    """参照画像を ComfyUI の temp へアップロードし、ワークフロー用の情報を返す"""
    gray = cr['mono'] and cr['mono_method'] == 'gray'
    async def up(data, i, to_gray):
        png, w, h = _moss_charref_prepare_image(data, gray=to_gray)
        name = await _native_nb_upload_ref(sess, base, base64.b64encode(png).decode('ascii'), 'image/png', i)
        return {'name': name, 'w': w, 'h': h}
    refs = []
    for i, im in enumerate(cr['images'], 1):
        refs.append({**await up(im['data'], i, gray), 'weight': im['weight'], 'black_point': im['black_point']})
    # 画風の画像は線画＋トーンに変換しない（元の描き方が消えるため）。白黒のときは色だけ抜く
    style_ref = await up(cr['style']['data'], len(refs) + 1, cr['mono']) if cr['style'] else None
    return {**cr, 'refs': refs, 'style_ref': style_ref, 'tone': cr['mono'] and cr['mono_method'] == 'tone'}

def _moss_charref_tone_nodes(wf, src, w, h, black_point, nid):
    """参照画像を線画＋トーンへ変換するノード群を wf に足し、出力（IMAGE）の参照を返す。
    線画抽出は黒地に白線を出す。MangaFinish の pen_lines はその向きのまま受け取る（反転しない）"""
    res = max(512, (max(w, h) * 2 + 63) // 64 * 64)    # 参照は小さいので 2 倍の解像度で抽出してから戻す
    a, b, c = f'{nid}1', f'{nid}2', f'{nid}3'
    wf[a] = {'class_type': 'Manga2Anime_LineArt_Preprocessor', 'inputs': {'image': src, 'resolution': res}}
    wf[b] = {'class_type': 'ImageScale', 'inputs': {'image': [a, 0], 'upscale_method': 'lanczos',
                                                   'width': w, 'height': h, 'crop': 'disabled'}}
    wf[c] = {'class_type': 'MangaFinish', 'inputs': {
        'image': src, 'pen_lines': [b, 0], 'screen_lines': 120, 'white_point': 0.8, 'black_point': black_point,
        'light_tone': 0.18, 'dark_tone': 0.42, 'gradation': 1.0, 'pen_threshold': 0.3, 'white_lines': 0.4}}
    return [c, 0]

def _moss_charref_nodes(wf, model, vae, cr):
    """SnapRefMossAdvanced（と参照画像の読み込み・白黒変換）を wf に足し、新しい MODEL の参照を返す"""
    node = {'model': model, 'vae': vae, 'adapter': cr['adapter'], 'strength': cr['strength'],
            'fidelity': cr['fidelity'], 'background': 'auto'}
    refs, style = cr['refs'], cr['style_ref']
    weights = [r['weight'] for r in refs]
    if cr['v4']:
        # mode は必ず指定する。省略時の Auto は、v4 の重みでは「画風だけ」の参照になりキャラが反映されない
        node['mode'] = 'Mix' if refs and style else ('Style' if style else 'Character')
        node['multi_character'] = cr['separate']
        if refs and style:
            # Mix では全体の strength が画風にも掛かるので 1 にし、役割ごとの強さで分ける
            node.update(strength=1.0, style_share=-1.0, character_strength=cr['strength'], style_strength=cr['style']['strength'])
            if not cr['separate'] and max(weights) > 0:
                weights = [w / max(weights) for w in weights]    # mix_roles を渡すと最大の重みが強さに掛かるので打ち消す
        elif style:
            node['strength'] = cr['style']['strength']
        if refs and (style or cr['separate']):
            node['mix_roles'] = ','.join(['char'] * len(refs) + (['style'] if style else []))
    for i, ref in enumerate(refs, 1):
        load_id = f'4{i}'
        wf[load_id] = {'class_type': 'LoadImage', 'inputs': {'image': f"{ref['name']} [temp]"}}
        src = [load_id, 0]
        if cr['tone']:
            src = _moss_charref_tone_nodes(wf, src, ref['w'], ref['h'], ref['black_point'], f'5{i}')
        node[f'image_{i}'] = src
        node[f'weight_{i}'] = weights[i - 1]
    if style:
        i = len(refs) + 1
        wf[f'4{i}'] = {'class_type': 'LoadImage', 'inputs': {'image': f"{style['name']} [temp]"}}
        node[f'image_{i}'] = [f'4{i}', 0]
        node[f'weight_{i}'] = 1.0
    wf['30'] = {'class_type': _CHARREF_NODE, 'inputs': node}
    return ['30', 0]

async def handle_moss_charref_status(request):
    """キャラ参照（SnapRef Moss）が使えるか・白黒変換の方式・背景抜きの可否"""
    try:
        caps = _moss_charref_caps()
        matting = None
        if caps['available']:
            try:
                async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=5)) as sess:
                    async with sess.get(f'{_comfy_local_base_url()}/api/snapref_moss/status') as r:
                        if r.status == 200:
                            matting = (await r.json(content_type=None)).get('matting')
            except Exception:
                matting = None
        return web.json_response({'status': 'ok', **caps, 'matting': matting, 'max_images': _CHARREF_MAX_IMAGES})
    except Exception as e:
        return _error_response(e, status=500)

async def handle_moss_charref_mono_preview(request):
    """参照画像 1 枚を白黒用に変換した結果を返す（キャラ参照の管理画面のプレビュー用）。
    入力: {image: base64, black_point}。出力: {image: base64(PNG), method: 'tone'|'gray'}"""
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        b64 = data.get('image')
        if not isinstance(b64, str) or not b64:
            raise CCCError('moss_failed', '画像がありません', detail='no image')
        bp = min(max(float(data.get('black_point') if isinstance(data.get('black_point'), (int, float)) else 0.2), 0.0), 0.7)
        caps = _moss_charref_caps()
        if caps['mono'] != 'tone':
            png, _, _ = _moss_charref_prepare_image(b64, gray=True)
            return web.json_response({'status': 'ok', 'image': base64.b64encode(png).decode('ascii'), 'method': 'gray'})
        png, w, h = _moss_charref_prepare_image(b64)
        base = _comfy_local_base_url()
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, connect=10)) as sess:
            name = await _native_nb_upload_ref(sess, base, base64.b64encode(png).decode('ascii'), 'image/png', 1)
            wf = {'1': {'class_type': 'LoadImage', 'inputs': {'image': f'{name} [temp]'}}}
            out = _moss_charref_tone_nodes(wf, ['1', 0], w, h, bp, '5')
            wf['9'] = {'class_type': 'PreviewImage', 'inputs': {'images': out}}
            _, imgs = await _native_nb_run(sess, base, '', wf, out_node='9', client_id='ccc-moss-charref', timeout_s=300)
            if not imgs:
                raise CCCError('moss_failed', '変換結果がありません', detail='no images')
            img_b64 = await _native_nb_fetch_b64(sess, base, imgs[0])
        return web.json_response({'status': 'ok', 'image': img_b64, 'method': 'tone'})
    except CCCError as e:
        return _error_response(e, status=400)
    except (ValueError, TypeError, OSError) as e:
        return _error_response(CCCError('moss_failed', f'画像を読み込めませんでした: {e}', detail=str(e)), status=400)
    except Exception as e:
        return _error_response(e, status=500)

def _moss_workflow(p):
    """MOSS-Image T2Iの API形式ワークフロー。pは検証済みパラメータdict。出力ノードIDは _MOSS_OUT_NODE。"""
    wf = {
        '1': {'class_type': 'UNETLoader', 'inputs': {'unet_name': p['unet'], 'weight_dtype': 'default'}},
        '2': {'class_type': 'CLIPLoader', 'inputs': {'clip_name': p['clip'], 'type': 'moss_image', 'device': 'default'}},
        '3': {'class_type': 'VAELoader', 'inputs': {'vae_name': p['vae']}},
        '5': {'class_type': 'CLIPTextEncode', 'inputs': {'text': p['prompt'], 'clip': ['2', 0]}},
        '6': {'class_type': 'CLIPTextEncode', 'inputs': {'text': p['negative'], 'clip': ['2', 0]}},
        '7': {'class_type': 'EmptyFlux2LatentImage', 'inputs': {'width': p['width'], 'height': p['height'], 'batch_size': 1}},
    }
    if p.get('enhance'):
        wf['20'] = {'class_type': 'TextGenerate', 'inputs': {
            'clip': ['2', 0], 'prompt': p['prompt'], 'max_length': 4096,
            'sampling_mode': 'on', 'sampling_mode.temperature': 0.7, 'sampling_mode.top_k': 64, 'sampling_mode.top_p': 0.95,
            'sampling_mode.min_p': 0.05, 'sampling_mode.repetition_penalty': 1.0, 'sampling_mode.seed': p['seed'],
            'thinking': False, 'use_default_template': True, 'mtp': 'auto', 'system_prompt': _MOSS_ENHANCER_SYSTEM}}
        wf['5']['inputs']['text'] = ['20', 0]
    model = ['1', 0]
    if p.get('lora'):
        wf['4'] = {'class_type': 'LoraLoaderModelOnly',
                   'inputs': {'model': model, 'lora_name': p['lora'], 'strength_model': p['lora_strength']}}
        model = ['4', 0]
    if p.get('charref'):
        # キャラ参照: LoRA の後・SLG の前（参照はサンプリングと同じモデルでエンコードされる）
        model = _moss_charref_nodes(wf, model, ['3', 0], p['charref'])
    if p.get('slg'):
        # 公式既定: ネガ側ではなくモデル側のレイヤースキップ（single層22、前半50%）。CFG>1のときのみ意味を持つ
        wf['12'] = {'class_type': 'SkipLayerGuidanceDiTSimple',
                    'inputs': {'model': model, 'double_layers': '', 'single_layers': '22', 'start_percent': 0.0, 'end_percent': 0.5}}
        model = ['12', 0]
    wf['8'] = {'class_type': 'KSampler', 'inputs': {
        'model': model, 'seed': p['seed'], 'steps': p['steps'], 'cfg': p['cfg'],
        'sampler_name': p['sampler'], 'scheduler': p['scheduler'],
        'positive': ['5', 0], 'negative': ['6', 0], 'latent_image': ['7', 0], 'denoise': 1.0}}
    wf['9'] = {'class_type': 'VAEDecode', 'inputs': {'samples': ['8', 0], 'vae': ['3', 0]}}
    wf[_MOSS_OUT_NODE] = {'class_type': 'SaveImage', 'inputs': {'images': ['9', 0], 'filename_prefix': _MOSS_PREFIX}}
    return wf

def _moss_str(data, key, default='', limit=300):
    v = data.get(key)
    return (str(v).strip()[:limit] if v is not None else default) or default

async def handle_moss_generate(request):
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        width = min(max(int(data.get('width') or 1024), 256), 4096) // 16 * 16
        height = min(max(int(data.get('height') or 1024), 256), 4096) // 16 * 16
        has_layout = bool((data.get('layout') or {}).get('items'))
        if has_layout:
            lay = data['layout']
            prompt = _moss_layout_prompt(data.get('prompt'), lay.get('items'), width, height, lay.get('meta'), lay.get('canvas'))
        else:
            prompt = (data.get('prompt') or '').strip()
        if not prompt:
            raise CCCError('moss_failed', 'プロンプトが空です', detail='empty prompt')
        unet, clip, vae = (_moss_str(data, k) for k in ('unet', 'clip', 'vae'))
        if not (unet and clip and vae):
            raise CCCError('moss_failed', 'モデル（拡散モデル/テキストエンコーダ/VAE）を選択してください', detail='model missing')
        base_seed = data.get('seed')
        base_seed = int(base_seed) if isinstance(base_seed, (int, float)) and base_seed >= 0 else uuid.uuid4().int % (2 ** 32)
        num_images = min(max(int(data.get('num_images') or 1), 1), 4)
        params = {
            'prompt': prompt, 'negative': (data.get('negative_prompt') or '').strip(),
            'width': width, 'height': height, 'unet': unet, 'clip': clip, 'vae': vae,
            'steps': min(max(int(data.get('steps') or 50), 1), 150),
            'cfg': min(max(float(data.get('cfg') if data.get('cfg') is not None else 3.0), 0.0), 30.0),
            'sampler': _moss_str(data, 'sampler', 'euler'), 'scheduler': _moss_str(data, 'scheduler', 'simple'),
            'lora': _moss_str(data, 'lora'), 'lora_strength': min(max(float(data.get('lora_strength') if data.get('lora_strength') is not None else 1.0), -2.0), 2.0),
            'slg': bool(data.get('slg')),
            # レイアウトJSONは構造を壊すので拡張しない（通常のテキストプロンプトのときだけ有効）
            'enhance': bool(data.get('enhance_prompt')) and not has_layout,
        }
        charref = _moss_charref_parse(data, _moss_charref_caps())
        base = _comfy_local_base_url()
        results, prompt_ids = [], []
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, connect=10)) as sess:
            if charref:
                params['charref'] = await _moss_charref_upload(sess, base, charref)
            for i in range(num_images):
                wf = _moss_workflow({**params, 'seed': base_seed + i})
                pid, imgs = await _native_nb_run(sess, base, '', wf, out_node=_MOSS_OUT_NODE,
                                                 client_id='ccc-moss', timeout_s=_MOSS_TIMEOUT_S)
                prompt_ids.append(pid)
                for im in imgs:
                    # 画像本体は返さず /view 用の参照のみ（ブラウザは同一オリジンの /view?... から取得する）
                    results.append({'filename': im['filename'], 'subfolder': im.get('subfolder', ''),
                                    'type': im.get('type', 'output'), 'seed': base_seed + i})
        if not results:
            raise CCCError('moss_failed', '画像が生成されませんでした', detail='no images')
        return web.json_response({'status': 'ok', 'images': results, 'prompt_ids': prompt_ids, 'seed': base_seed,
                                  'width': width, 'height': height, 'prompt': prompt, 'enhanced': params['enhance'],
                                  # キャラ参照を使ったとき: 参照枚数・重み・使い方と白黒変換の方式（'tone' / 'gray' / null）
                                  'char_ref': ({'images': len(charref['images']), 'adapter': charref['adapter'],
                                                'separate': charref['separate'], 'style': bool(charref['style']),
                                                'mono': charref['mono_method'] if charref['mono'] else None}
                                               if charref else None)})
    except CCCError as e:
        return _error_response(e, status=400)
    except (ValueError, TypeError) as e:
        return _error_response(CCCError('moss_failed', f'パラメータが不正です: {e}', detail=str(e)), status=400)
    except Exception as e:
        return _error_response(e, status=500)

async def handle_moss_layout_prompt(request):
    """レイアウト要素 → レイアウトJSON文字列（生成せずプレビュー・コピー用）。"""
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        width, height = int(data.get('width') or 1024), int(data.get('height') or 1024)
        lay = data.get('layout') or {}
        text = _moss_layout_prompt(data.get('prompt'), lay.get('items'), width, height, lay.get('meta'), lay.get('canvas'))
        return web.json_response({'status': 'ok', 'prompt': text})
    except (ValueError, TypeError) as e:
        return _error_response(CCCError('moss_failed', f'パラメータが不正です: {e}', detail=str(e)), status=400)
    except Exception as e:
        return _error_response(e, status=500)

_NANOBANANA_HISTORY_FILENAME = 'history.jsonl'
_MAX_HISTORY_FIELD_CHARS = 4000
_MAX_HISTORY_FILENAMES = 50

def _nanobanana_history_path():
    return OUTPUT_NANOBANANA_DIR / _NANOBANANA_HISTORY_FILENAME

def _clip_history_field(value, max_chars: int) -> str:
    s = str(value or '').strip()
    return s if len(s) <= max_chars else s[:max_chars] + '…'

async def handle_nanobanana_history_get(request):
    """生成履歴（JSON Lines、1行1件）を読み、行ごとにパースしたentriesと生のテキストの両方を返す。
    手編集等で壊れた行は無視せず、parse_error付きでそのままentriesに含める（Workflow Studio等の
    外部連携で読み取りやすいよう、1行1エントリのJSONL形式を採用）。"""
    try:
        path = _nanobanana_history_path()
        text = path.read_text(encoding='utf-8') if path.is_file() else ''
        entries = []
        for i, line in enumerate(text.splitlines()):
            if not line.strip():
                continue
            try:
                entries.append(json.loads(line))
            except Exception as e:
                entries.append({'line': i + 1, 'raw': line, 'parse_error': str(e)})
        return web.json_response({'status': 'ok', 'text': text, 'entries': entries, 'path': str(path).replace('\\', '/')})
    except Exception as e:
        return _error_response(e, status=500)

async def handle_nanobanana_history_append(request):
    """生成1回分の記録をJSON Lines（history.jsonl）へ1行追記する
    （編集・削除はユーザーがファイルを直接操作する前提。1行=1件のJSONのため、該当行を削除するだけで良い）。"""
    try:
        data = await request.json()
        filenames = data.get('filenames')
        if not filenames and data.get('filename'):
            filenames = [data['filename']]
        if not filenames:
            return _error_response(CCCError('nanobanana_history_no_filename', 'ファイル名が指定されていません。'), status=400)

        entry = {
            'timestamp': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
            'engine': _clip_history_field(data.get('engine', 'gemini'), 20) or 'gemini',
            'model': _clip_history_field(data.get('model', ''), 100),
            'width': data.get('width'),
            'height': data.get('height'),
            'image_size': _clip_history_field(data.get('image_size', ''), 20),
            'seed': data.get('seed'),
        }
        for k in ('thinking_level', 'background', 'task'):   # NB3のみ。未指定の記録には項目を作らない
            v = _clip_history_field(data.get(k, ''), 20)
            if v:
                entry[k] = v
        entry |= {
            'filenames': [_clip_history_field(fn, 300) for fn in filenames[:_MAX_HISTORY_FILENAMES]],
            'prompt': _clip_history_field(data.get('prompt', ''), _MAX_HISTORY_FIELD_CHARS),
            'negative_prompt': _clip_history_field(data.get('negative_prompt', ''), _MAX_HISTORY_FIELD_CHARS),
        }

        OUTPUT_NANOBANANA_DIR.mkdir(parents=True, exist_ok=True)
        with open(_nanobanana_history_path(), 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + '\n')
        return web.json_response({'status': 'ok', 'entry': entry})
    except CCCError as e:
        return _error_response(e, status=400)
    except Exception as e:
        return _error_response(e, status=500)

# ─── Autoタブ（AIマンガ自動作成） ──────────────────────────────────────────────

async def handle_save_auto_image(request):
    """Autoタブで生成した画像を output/cc_auto に保存する（構成は cc_nanobanana の保存APIと同じ）。"""
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        img_b64 = data.get('image', '')
        filename = data.get('filename', '')
        if not img_b64:
            return web.json_response({'status': 'error', 'message': 'image field required'}, status=400)
        if img_b64.startswith('data:'):
            img_b64 = img_b64.split(',', 1)[1]
        img_bytes = base64.b64decode(img_b64)
        OUTPUT_AUTO_DIR.mkdir(parents=True, exist_ok=True)
        if not filename:
            filename = datetime.now().strftime('Auto_%Y%m%d_%H%M%S_%f')[:-3] + '.png'
        # 同一オリジンで配信されるため、画像以外（.html・.svg 等）を置かせない
        if os.path.splitext(filename)[1].lower() not in ('.png', '.jpg', '.jpeg', '.webp', '.gif'):
            return web.json_response({'status': 'error', 'message': 'unsupported file type'}, status=400)
        dest = _safe_path(OUTPUT_AUTO_DIR, filename)
        dest.write_bytes(img_bytes)
        return web.json_response({'status': 'ok', 'url': f'/ccc_auto_output/{dest.name}', 'filename': dest.name})
    except CCCError as e:
        return _error_response(e, status=413)
    except Exception as e:
        return web.json_response({'status': 'error', 'message': str(e)}, status=500)

# Gemini 4 の思考レベル（generationConfig.thinkingConfig.thinkingLevel）。Gemini 4 は thinkingBudget と MINIMAL を受け付けず、
# XHIGH は Hydrogen / Neon だけ（Carbon / Argon に送ると 400）。2026-11-23 に API で確認。Gemini 3.x 以前には送らない（従来どおり）
_GEMINI4_THINKING_LEVELS = ('LOW', 'MEDIUM', 'HIGH', 'XHIGH')

def _gemini_thinking_level(model, level):
    """送ってよい思考レベル（大文字）を返す。送らない場合は None（空・未知の値・Gemini 4 以外のモデル）"""
    level = str(level or '').strip().upper()
    if level not in _GEMINI4_THINKING_LEVELS or not str(model).startswith('gemini-4'):
        return None
    if level == 'XHIGH' and not any(k in model for k in ('hydrogen', 'neon')):
        return 'HIGH'
    return level

async def handle_auto_gemini_text(request):
    """Gemini APIでテキストを生成する（Autoタブのストーリー・脚本生成とChat用）。
    APIキーはサーバー側（NANOBANANA_API_KEY、Nanobananaタブと共通）にのみ置き、ブラウザへは出さない。
    body: { model, messages:[{role:'system'|'user'|'assistant', content}], json?:bool, temperature?, max_tokens?, thinking_level?, tools?, tool_choice?:'none' }
    tools（OpenAI形式の定義）を渡すと、応答の tool_calls に呼び出しが入る。parts は次の送信で gemini_parts としてそのまま返す
    thinking_level は Gemini 4 のときだけ送る（LOW/MEDIUM/HIGH/XHIGH、空ならモデル既定）"""
    try:
        if not NANOBANANA_API_KEY:
            return _error_response(CCCError('nanobanana_api_key_missing', 'Gemini APIキーが設定されていません。プラグインフォルダ直下の .env に NANOBANANA_API_KEY=... を記載し、ComfyUIを再起動してください。'), status=400)
        data = await request.json()
        model = _validate_gemini_model(data.get('model', ''))
        system_parts, contents = gemini_chat.to_contents(data.get('messages'))
        if not contents:
            return _error_response(CCCError('auto_gemini_no_messages', 'メッセージが空です'), status=400)

        generation_config = {}
        temperature = data.get('temperature')
        if isinstance(temperature, (int, float)):
            generation_config['temperature'] = temperature
        max_tokens = data.get('max_tokens')
        if isinstance(max_tokens, int) and max_tokens > 0:
            generation_config['maxOutputTokens'] = max_tokens
        if data.get('json'):
            generation_config['responseMimeType'] = 'application/json'
        thinking_level = _gemini_thinking_level(model, data.get('thinking_level'))
        if thinking_level:
            generation_config['thinkingConfig'] = {'thinkingLevel': thinking_level}
        payload = {'contents': contents, **gemini_chat.tool_config(data.get('tools'), data.get('tool_choice') != 'none')}
        if system_parts:
            payload['systemInstruction'] = {'parts': system_parts}
        if generation_config:
            payload['generationConfig'] = generation_config

        # APIキーはURLクエリではなくヘッダーで送る（URLはログ・プロキシに残りやすいため）
        api_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        req_body = json.dumps(payload).encode('utf-8')
        # Gemini 4 は深く考えると 180 秒を超えることがある（Carbon・HIGH の4コマで実測）ので長めに待つ
        timeout_s = 600 if model.startswith('gemini-4') else 180
        def _call():
            req = urllib.request.Request(api_url, data=req_body, headers={'Content-Type': 'application/json', 'x-goog-api-key': NANOBANANA_API_KEY}, method='POST')
            with _key_urlopen(req, timeout=timeout_s) as resp:
                return json.loads(resp.read().decode('utf-8'))
        loop = asyncio.get_event_loop()
        try:
            rd = await loop.run_in_executor(None, _call)
        except (TimeoutError, urllib.error.URLError) as e:
            if isinstance(e, TimeoutError) or isinstance(getattr(e, 'reason', None), TimeoutError):
                raise CCCError('auto_gemini_timeout', f'Gemini の応答が {timeout_s} 秒以内に返りませんでした', seconds=timeout_s)
            raise
        return web.json_response({'status': 'ok', **gemini_chat.parse_reply(rd)})
    except CCCError as e:
        return _error_response(e, status=400)
    except urllib.error.HTTPError as e:
        error_body = e.read().decode('utf-8')
        return _error_response(Exception(f'Google API Error ({e.code}): {error_body}'), status=500)
    except Exception as e:
        return _error_response(e, status=500)

# Unslothはローカルでも原則APIキー(UNSLOTH_API_KEY、.envから読込)が必要なため、ブラウザから直接叩かず
# サーバーが中継してAuthorizationヘッダーを付与する（キーをフロントへ渡さない）。
# キーが未設定ならヘッダー無しで中継する（Unsloth側の Keyless API access →「Chat and inference」が
# オンなら動く。Workflow Studio の unsloth_routes.py と同じ挙動）。
# /v1/systemone は意思決定モデル（Decision API、static/js/decision-client.js）。
# 宛先はループバックの決まったポートに限り、キーは Unsloth のポートにだけ付ける（SSRF・キー漏えい対策。net_guard.py）。
_AUTO_UNSLOTH_ALLOWED_PATHS = {'/v1/models', '/v1/chat/completions', '/v1/systemone'}
_AUTO_UNSLOTH_KEYLESS_REJECTED = (
    'Unsloth rejected the request without an API key (HTTP 401). Either add UNSLOTH_API_KEY=... to the .env '
    'file in the plugin folder and restart ComfyUI, or turn on Keyless API access -> "Chat and inference" '
    "in Unsloth Desktop's Settings -> API."
)

async def handle_auto_unsloth_proxy(request):
    """body: { baseUrl, path: '/v1/models'|'/v1/chat/completions'|'/v1/systemone', method: 'GET'|'POST', payload }"""
    try:
        body = await request.json()
        path = body.get('path') or '/v1/models'
        method = (body.get('method') or 'GET').upper()
        payload = body.get('payload')
        if path not in _AUTO_UNSLOTH_ALLOWED_PATHS or method not in ('GET', 'POST'):
            return web.json_response({'message': 'Unsupported proxy target'}, status=400)
        unsloth_port = net_guard.unsloth_port()
        try:
            base_url, port = net_guard.local_service_base(
                body.get('baseUrl') or f'http://localhost:{unsloth_port}', net_guard.LLM_PORTS | {unsloth_port}, 'baseUrl')
        except net_guard.BlockedUrl as e:
            return web.json_response({'message': str(e)}, status=400)
        api_key = os.environ.get('UNSLOTH_API_KEY', '').strip() if port == unsloth_port else ''

        def _fetch():
            data = json.dumps(payload).encode('utf-8') if payload is not None else None
            headers = {'Authorization': f'Bearer {api_key}'} if api_key else {}
            if data is not None:
                headers['Content-Type'] = 'application/json'
            req = urllib.request.Request(f'{base_url}{path}', data=data, headers=headers, method=method)
            with _local_urlopen(req, timeout=180) as resp:
                return json.loads(resp.read().decode('utf-8'))
        loop = asyncio.get_event_loop()
        result = await loop.run_in_executor(None, _fetch)
        return web.json_response(result)
    except urllib.error.HTTPError as e:
        if e.code == 401 and not os.environ.get('UNSLOTH_API_KEY', '').strip():
            return web.json_response({'message': _AUTO_UNSLOTH_KEYLESS_REJECTED}, status=401)
        # Unsloth自身のエラー本文の先頭も返す（Decision APIの質問形式エラーや
        # 「The Decision API is off」(404) はこれが無いとフロントから原因が分からない）
        detail = e.read().decode('utf-8', errors='replace') if e.fp else ''
        return web.json_response({'message': f'Unsloth API error: HTTP {e.code} {detail[:300]}'.strip()}, status=e.code)
    except urllib.error.URLError as e:
        return web.json_response({'message': f'Could not reach Unsloth: {e.reason}'}, status=502)
    except Exception as e:
        return web.json_response({'message': str(e)}, status=500)


async def handle_google_font_ttf(request):
    """Google Fonts の指定ファミリーのフォントバイナリを取得してそのまま返す。
    Google Fonts CSS2 API はリクエストの User-Agent によって返す形式を切り替えており、
    ブラウザ標準UAには woff2、非ブラウザ的なUA（本サーバーのように明示しない/独自UA）には
    ttf を返す。ブラウザの fetch() は User-Agent を偽装できないため、3Dテキスト機能で
    opentype.js が直接パースできる ttf を得るにはサーバー側で取得する必要がある。"""
    family = request.query.get('family', '').strip()
    if not family:
        return _error_response(CCCError('font_family_required', 'family パラメータが必要です'), status=400)
    try:
        weight = _validate_font_weight(request.query.get('weight', '400'))
    except CCCError as e:
        return _error_response(e, status=400)
    italic = request.query.get('italic', '0') == '1'

    try:
        loop = asyncio.get_event_loop()
        def _fetch():
            family_param = _urlquote(family)
            spec = f"{family_param}:ital,wght@{1 if italic else 0},{weight}"
            css_url = f"https://fonts.googleapis.com/css2?family={spec}&display=swap"
            req = urllib.request.Request(css_url, headers={'User-Agent': 'ComicCreator-FontFetch/1.0'})
            with urllib.request.urlopen(req, timeout=15) as resp:
                css_text = resp.read().decode('utf-8')
            m = re.search(r'url\((https://fonts\.gstatic\.com/[^)]+)\)', css_text)
            if not m:
                raise CCCError('font_not_found', f'フォントが見つかりません: {family}', family=family)
            font_url = m.group(1)
            req2 = urllib.request.Request(font_url, headers={'User-Agent': 'ComicCreator-FontFetch/1.0'})
            with urllib.request.urlopen(req2, timeout=15) as resp2:
                return resp2.read(), font_url

        font_bytes, font_url = await loop.run_in_executor(None, _fetch)
        if font_url.endswith('.woff2'):
            content_type = 'font/woff2'
        elif font_url.endswith('.ttf'):
            content_type = 'font/ttf'
        else:
            content_type = 'application/octet-stream'
        return web.Response(body=font_bytes, content_type=content_type)
    except CCCError as e:
        return _error_response(e, status=404)
    except urllib.error.HTTPError as e:
        return _error_response(Exception(f'Google Fonts取得エラー ({e.code})'), status=502)
    except Exception as e:
        return _error_response(e, status=500)

def _eagle_source(url) -> tuple:
    """Eagle に渡す画像の指定。Comic Creator が保存したファイルはパス、ComfyUI の画像は /view の URL、ほかは data URL だけ。
    任意の URL やファイルを渡せると、Eagle を経由した外部への接続や .env 等の持ち出しに使われるため、許可リストにする。"""
    if not isinstance(url, str):
        raise CCCError('eagle_source_not_allowed', 'この画像は Eagle に送れません')
    if url.startswith('data:image/'):
        return 'addFromURL', {'url': url}
    p = _urlparse(url)
    if p.path in ('/api/view', '/view'):
        # 接続先は要求の値を使わず、この ComfyUI 自身にする
        return 'addFromURL', {'url': f'{_comfy_local_base_url()}/api/view?{p.query}'}
    for prefix, base_dir in (('/ccc_nanobanana_output/', OUTPUT_NANOBANANA_DIR), ('/ccc_auto_output/', OUTPUT_AUTO_DIR)):
        if p.path.startswith(prefix):
            path = _safe_path(base_dir, _urlunquote(p.path[len(prefix):]))
            if path.suffix.lower() not in ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'):
                break
            if not path.is_file():
                raise CCCError('eagle_file_not_found', f'ファイルが見つかりません: {path.name}', path=path.name)
            return 'addFromPath', {'path': str(path)}
    raise CCCError('eagle_source_not_allowed', 'この画像は Eagle に送れません')

async def handle_eagle_add(request):
    try:
        data = await request.json()
        eagle_url = _local_service_base(data.get('eagleUrl') or 'http://localhost:41595', net_guard.EAGLE_PORTS, 'eagleUrl')
        action, item = _eagle_source(data.get('url', ''))
        item |= {'name': data.get('name', 'image.png'), 'tags': data.get('tags', [])}
        loop = asyncio.get_event_loop()
        def _post():
            endpoint = f'{eagle_url}/api/item/{action}'
            payload = json.dumps(item).encode('utf-8')
            req = urllib.request.Request(endpoint, data=payload, headers={'Content-Type': 'application/json'}, method='POST')
            with _local_urlopen(req, timeout=10) as resp:
                return json.loads(resp.read().decode('utf-8'))
        result = await loop.run_in_executor(None, _post)
        return web.json_response(result)
    except urllib.error.URLError as e:
        return _error_response(CCCError('eagle_connection_error', f'Eagle接続エラー: {e.reason}', reason=str(e.reason)), status=502)
    except CCCError as e:
        return _error_response(e, status=400)
    except Exception as e:
        return _error_response(e, status=500)

# ─── VRAM調整（Ollamaのモデルをアンロードして画像生成用の空きVRAMを作る） ───────────────
# ComfyUI-LiveChatStream の vram_prepare と同じ方式。ComfyUIの空きVRAM（get_free_memory / system_stats の
# vram_free）は、環境によってOllamaのロード/アンロードに反応しない（ComfyUI_5でも9Bモデルのロード前後で
# 8462MBのまま、nvidia-smiは6530→469MBと実測）。そのためドライバの実測（nvidia-smi）に
# ComfyUI自身のtorch未使用キャッシュ分を足して空きとし、取れなければ get_free_memory に戻す。

_MB = 1024 * 1024
_OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434'
_VRAM_MAX_URLS = 4                      # 既定URLを含む。1件ごとに接続待ちが発生するため上限を設ける
_vram_lock = asyncio.Lock()             # 同時に走らせない（アンロードと空きの計測が干渉するため）

def _smi_free_mb(ident):
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    out = subprocess.run(
        ['nvidia-smi', '-i', str(ident), '--query-gpu=memory.free', '--format=csv,noheader,nounits'],
        capture_output=True, text=True, timeout=5, creationflags=flags,
    )
    if out.returncode != 0:
        raise RuntimeError(out.stderr.strip() or 'nvidia-smi failed')
    return float(out.stdout.strip().splitlines()[0])

def _free_vram_mb():
    """画像生成で使える空きVRAM(MB)と取得元（'nvidia-smi' / 'comfy'）を返す。"""
    import torch
    import comfy.model_management as mm
    dev = mm.get_torch_device()
    if getattr(dev, 'type', 'cpu') == 'cuda':
        try:
            st = torch.cuda.memory_stats(dev)
            cached = max(0, st['reserved_bytes.all.current'] - st['active_bytes.all.current'])
            try:
                free = _smi_free_mb(f"GPU-{torch.cuda.get_device_properties(dev).uuid}")
            except Exception:
                free = _smi_free_mb(dev.index or 0)
            return free + cached / _MB, 'nvidia-smi'
        except Exception as e:
            print(f"[ccc] nvidia-smi free VRAM unavailable, falling back to ComfyUI: {e}")
    return mm.get_free_memory(dev) / _MB, 'comfy'

def _wait_vram_settled(prev_mb, timeout_s=6.0):
    """アンロード後、Ollamaのランナー終了で空きが増えて頭打ちになるまで待ち、実測の空き(MB)を返す。"""
    now = prev_mb
    last = None
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        time.sleep(0.4)
        now, _ = _free_vram_mb()
        if last is not None and abs(now - last) < 32 and now > prev_mb + 32:
            break
        last = now
    return now

def _ollama_json(base, path, payload=None, timeout=60):
    data = json.dumps(payload).encode('utf-8') if payload is not None else None
    req = urllib.request.Request(base + path, data=data, headers={'Content-Type': 'application/json'},
                                 method='POST' if data is not None else 'GET')
    with _local_urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read()

def _ollama_loaded_names(base):
    _, raw = _ollama_json(base, '/api/ps', timeout=5)
    return {m.get('name') for m in json.loads(raw.decode('utf-8')).get('models', [])}

def _ollama_unload(base, name):
    """keep_alive=0 でアンロード。意思決定モデルなど /api/generate を受け付けないモデルは /api/chat で再試行。
    応答がエラーでも、Ollamaは少し遅れてアンロードしていることがある（実機で1回発生）ため、
    最後に /api/ps でまだロードされているかを確かめて判定する。"""
    errors = []
    for path, payload in (('/api/generate', {'model': name, 'keep_alive': 0}),
                          ('/api/chat', {'model': name, 'messages': [], 'keep_alive': 0})):
        try:
            status, _ = _ollama_json(base, path, payload)
            if status == 200:
                return True
            errors.append(f"{path}: HTTP {status}")
        except Exception as e:
            errors.append(f"{path}: {e}")
    for _ in range(5):
        time.sleep(0.5)
        try:
            if name not in _ollama_loaded_names(base):
                return True
        except Exception:
            pass
    print(f"[ccc] vram: unload failed for {name}: {'; '.join(errors)}")
    return False

def _ollama_bases(urls):
    """検証済み・重複なしのOllama URL一覧。localhost / 127.0.0.1 / ::1 は同じサーバーとみなす。"""
    if urls is None:
        urls = []
    if not isinstance(urls, list):
        raise CCCError('vram_invalid_urls', 'urls は配列で指定')
    bases, seen = [], set()
    for raw in [_OLLAMA_DEFAULT_URL, *urls]:
        if not isinstance(raw, str) or not raw.strip():
            continue
        base = _local_service_base(raw, net_guard.LLM_PORTS, 'urls')
        p = _urlparse(base)
        key = (p.scheme, p.port or (443 if p.scheme == 'https' else 80))
        if key in seen:
            continue
        seen.add(key)
        bases.append(base)
        if len(bases) > _VRAM_MAX_URLS:
            raise CCCError('vram_too_many_urls', f'接続先は{_VRAM_MAX_URLS}件まで')
    return bases

def _vram_prepare(mode, target_mb, bases):
    free_before, free_src = _free_vram_mb()
    cands, unreachable, kept_cpu = [], [], []
    for base in bases:
        try:
            _, raw = _ollama_json(base, '/api/ps', timeout=5)
            for m in json.loads(raw.decode('utf-8')).get('models', []):
                if not m.get('name'):
                    continue
                # size_vram == 0: すべてメインメモリに載っているモデル（Workflow Studio のプロンプト翻訳の
                # CPU常駐モードなど）。外しても VRAM は空かず、次の翻訳で再読み込みが起きるだけなので残す。
                # キーが無い古い Ollama は従来どおり対象にする（WFS の vram_routes.py と同じ判定）
                if 'size_vram' in m and not m.get('size_vram'):
                    kept_cpu.append(m['name'])
                    continue
                cands.append({'base': base, 'name': m['name'], 'vram_mb': int(m.get('size_vram', 0) / _MB)})
        except Exception as e:
            # Ollamaが起動していない等。既定URLが無いのは普通なので失敗扱いにはしないが、原因はログに残す
            # 応答には理由を含めない（呼び出し側が指定したローカルホストのポートの状態を知らせないため）
            print(f"[ccc] vram: {base}/api/ps failed: {e!r}")
            unreachable.append({'url': base})
    unloaded, failed = [], []
    free_after = free_before
    if mode == 'auto':
        # Ollamaの size_vram はKVキャッシュ等を含まず実際に増える空きより小さい。見込みで選ぶと余分に
        # 解放しかねないので、大きいモデルから1台ずつアンロードし、そのつど実測の空きで止める
        cands.sort(key=lambda c: c['vram_mb'], reverse=True)
        for c in cands:
            if free_after >= target_mb:
                break
            if _ollama_unload(c['base'], c['name']):
                unloaded.append(c)
                free_after = _wait_vram_settled(free_after)
            else:
                failed.append(c)
    else:
        for c in cands:
            (unloaded if _ollama_unload(c['base'], c['name']) else failed).append(c)
        if unloaded:
            free_after = _wait_vram_settled(free_after)
    strip = lambda cs: [{'name': c['name'], 'vram_mb': c['vram_mb']} for c in cs]
    return {
        'status': 'ok', 'mode': mode, 'target_gb': target_mb / 1024, 'free_source': free_src,
        'free_before_mb': round(free_before), 'free_after_mb': round(free_after),
        'unloaded': strip(unloaded), 'failed': [c['name'] for c in failed],
        'unreachable': unreachable,
        'kept_cpu': kept_cpu,
        'reached': free_after >= target_mb,
    }

async def handle_vram_prepare(request):
    """POST {mode:'auto'|'all', target_gb, urls:[OllamaのURL]}。
    auto: 空きVRAMが target_gb 未満のときだけ、VRAM使用量の大きいモデルから必要な分だけアンロード。
    all: ロード中のモデルをすべてアンロード（「モデルをアンロード」ボタンもこれを使う）。
    VRAM を使っていないモデル（size_vram == 0、CPU常駐の翻訳モデルなど）はどちらでも外さず kept_cpu に返す。
    接続先はローカルホストに限る（既定の127.0.0.1:11434も常に対象）。"""
    # 他サイトからの単純リクエスト（text/plain等、CORSのプリフライト無し）でモデルを外されないよう、JSONのみ受け付ける
    if request.content_type != 'application/json':
        return _error_response(CCCError('vram_bad_content_type', 'Content-Type は application/json のみ'), status=415)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            raise CCCError('vram_invalid_body', '本文はJSONオブジェクトで指定')
        mode = data.get('mode')
        if mode not in ('auto', 'all'):
            raise CCCError('vram_invalid_mode', 'mode は auto / all のみ')
        target_gb = float(data.get('target_gb', 8) or 0)
        if not math.isfinite(target_gb):
            raise CCCError('vram_invalid_target', 'target_gb は有限の数値で指定')
        target_mb = min(max(target_gb, 0.0), 64.0) * 1024
        bases = _ollama_bases(data.get('urls'))
    except Exception as e:
        return _error_response(e, status=400)
    if _vram_lock.locked():
        return _error_response(CCCError('vram_busy', 'VRAM調整は実行中'), status=409)
    try:
        async with _vram_lock:
            loop = asyncio.get_event_loop()
            result = await loop.run_in_executor(None, _vram_prepare, mode, target_mb, bases)
        return web.json_response(result)
    except Exception as e:
        print(f"[ccc] vram prepare error: {e}")
        return _error_response(e, status=500)

async def handle_get_app_server_settings(request):
    return web.json_response({'status': 'ok', 'autoStart': _app_settings.get('appServerAutoStart', False)})

async def handle_post_app_server_settings(request):
    try:
        data = await request.json()
        _app_settings['appServerAutoStart'] = bool(data.get('autoStart', False))
        _save_settings()
        return web.json_response({'status': 'ok'})
    except Exception as e:
        return web.json_response({'detail': str(e)}, status=500)

async def handle_get_local_gmic_settings(request):
    gmic_path = _app_settings.get('gmicQtPath', '')
    return web.json_response({
        'status': 'ok',
        'gmicQtPath': gmic_path,
        'exists': bool(gmic_path) and os.path.isfile(gmic_path),
    })

async def handle_post_local_gmic_settings(request):
    try:
        _require_local_request(request)
        data = await request.json()
        gmic_path = str(data.get('gmicQtPath', '')).strip()
        _validate_gmic_qt_path(gmic_path)
        _app_settings['gmicQtPath'] = gmic_path
        _save_settings()
        return web.json_response({
            'status': 'ok',
            'exists': bool(gmic_path) and os.path.isfile(gmic_path),
        })
    except CCCError as e:
        return _error_response(e, status=403 if e.code == 'gmic_path_local_only' else 400, key='detail')
    except Exception as e:
        return web.json_response({'detail': str(e)}, status=500)

async def handle_local_gmic_open_b64(request):
    import mimetypes
    try:
        data = await _read_json_limited(request, MAX_JSON_IMAGE_UPLOAD_BYTES)
        image_b64 = data.get('image_b64', '')
        if not image_b64:
            return _error_response(CCCError('gmic_image_required', 'image_b64 フィールドがありません'), status=400, key='detail')
        ext = '.png'
        if image_b64.startswith('data:'):
            header, image_b64 = image_b64.split(',', 1)
            mime = header.split(';')[0].split(':')[1]
            guessed = mimetypes.guess_extension(mime)
            if guessed:
                ext = '.jpg' if guessed == '.jpe' else guessed
        img_bytes = base64.b64decode(image_b64)
        # MIMEより実バイトを信頼する（PNGを名乗るJPEG等への対策）
        sniffed = _sniff_image_ext(img_bytes)
        if sniffed:
            ext = sniffed
        # G'MIC-Qt(スタンドアロン)はPNG以外（JPEG含む）を開けず無音で即終了する
        # ため、PNG以外はPILでPNGに変換してから渡す
        if ext != '.png':
            try:
                import io
                from PIL import Image
                im = Image.open(io.BytesIO(img_bytes))
                if im.mode not in ('RGB', 'RGBA', 'L', 'LA', 'P'):
                    im = im.convert('RGB')
                buf = io.BytesIO()
                im.save(buf, format='PNG')
                img_bytes = buf.getvalue()
                ext = '.png'
            except Exception as conv_err:
                print(f"[ccc] gmic入力のPNG変換に失敗（そのまま渡します）: {conv_err}")
        GMIC_TEMP_DIR.mkdir(parents=True, exist_ok=True)
        fname = datetime.now().strftime(f'gmic_input_%Y%m%d_%H%M%S{ext}')
        input_path = str(GMIC_TEMP_DIR / fname)
        with open(input_path, 'wb') as f:
            f.write(img_bytes)
        ts = datetime.now().strftime('%Y%m%d_%H%M%S_%f')
        output_path = str(GMIC_TEMP_DIR / f'out_{ts}{ext}')
        job_id = str(uuid.uuid4())
        with _gmic_jobs_lock:
            _gmic_jobs[job_id] = {
                'status': 'pending', 'message': "G'MIC GUIを起動中...", 'message_code': 'gmic_starting',
                'result_path': None, 'error': None, 'error_code': None, 'error_params': {},
            }
        t = threading.Thread(target=_gmic_run_gui, args=(job_id, input_path, output_path), daemon=True)
        t.start()
        return web.json_response({'job_id': job_id, 'status': 'pending', 'message': '起動中'})
    except CCCError as e:
        return _error_response(e, status=413, key='detail')
    except Exception as e:
        return _error_response(e, status=500, key='detail')

async def handle_local_gmic_status(request):
    job_id = request.match_info['job_id']
    with _gmic_jobs_lock:
        job = _gmic_jobs.get(job_id)
    if job is None:
        return _error_response(CCCError('gmic_job_not_found', 'ジョブが見つかりません'), status=404, key='detail')
    return web.json_response({
        'job_id': job_id,
        'status': job['status'],
        'message': job.get('message', ''),
        'message_code': job.get('message_code'),
        'result_path': job.get('result_path'),
        'error': job.get('error'),
        'error_code': job.get('error_code'),
        'error_params': job.get('error_params', {}),
    })

async def handle_local_gmic_result_b64(request):
    import mimetypes
    try:
        data = await request.json()
        result_path = data.get('result_path', '')
        if not result_path:
            return _error_response(CCCError('gmic_result_path_required', '結果パスが必要です'), status=400, key='detail')
        # GMIC_TEMP_DIR 内のファイルのみ許可。
        # Windows では UNC パス(\\host\share)は resolve() した時点で相手ホストへ
        # Windows アカウントの資格情報付きで接続してしまうため、resolve() より前に
        # ファイルシステムに触れない文字列処理(normpath)だけで検査する
        try:
            if result_path.startswith(('\\\\', '//')):
                raise ValueError('UNC path')
            base = GMIC_TEMP_DIR.resolve()
            p = _Path(os.path.normpath(result_path))
            if '..' in p.parts or not p.is_absolute():
                raise ValueError('invalid path')
            p.relative_to(base)           # 文字列上の検査(解決しない)
            resolved = p.resolve()
            resolved.relative_to(base)    # 多層防御(シンボリックリンク等)
        except Exception:
            return _error_response(CCCError('gmic_invalid_path', '無効なパスです'), status=400, key='detail')
        if not resolved.exists():
            return _error_response(CCCError('gmic_result_file_not_found', f'結果ファイルが見つかりません: {result_path}', path=result_path), status=400, key='detail')
        with open(resolved, 'rb') as f:
            img_bytes = f.read()
        ext = os.path.splitext(result_path)[1].lower()
        mime_map = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.bmp':'image/bmp','.tiff':'image/tiff'}
        mime = mime_map.get(ext, 'image/png')
        b64 = base64.b64encode(img_bytes).decode('ascii')
        return web.json_response({'image_b64': f'data:{mime};base64,{b64}'})
    except Exception as e:
        return _error_response(e, status=500, key='detail')

_GMIC_SEGMENT_RE = re.compile(r'^[A-Za-z0-9._-]+$')

async def handle_proxy_gmic(request):
    rel = request.rel_url
    # rel.path はパーセントデコード済み。セグメント単位で許可文字＋トラバーサル(., ..)を検証し、
    # ローカルG'MICサーバーへの意図しないパスでの転送（open-proxy的形状）を防ぐ。
    sub_path = rel.path[len('/api/ccc/gmic'):]
    segments = [s for s in sub_path.split('/') if s]
    if any(s in ('.', '..') or not _GMIC_SEGMENT_RE.match(s) for s in segments):
        return _error_response(CCCError('gmic_invalid_path', "G'MIC API: 不正なパスです", path=sub_path), status=400, key='detail')
    normalized_path = ('/' + '/'.join(segments)) if segments else ''
    query = ('?' + rel.query_string) if rel.query_string else ''
    target_url = GMIC_SERVER_URL + '/api' + normalized_path + query
    try:
        body = await request.read() if request.method == 'POST' else None
        loop = asyncio.get_event_loop()
        def _do():
            req = urllib.request.Request(target_url, data=body, headers={'Content-Type': 'application/json'}, method=request.method)
            with _local_urlopen(req, timeout=310) as resp:
                return resp.read(), resp.status
        raw, status = await loop.run_in_executor(None, _do)
        return web.Response(body=raw, status=status, content_type='application/json')
    except urllib.error.HTTPError as e:
        return web.Response(body=e.read(), status=e.code, content_type='application/json')
    except Exception as e:
        return web.json_response({'detail': f"G'MICサーバーに接続できません: {e}"}, status=503)

# ─── API catch-all dispatchers ────────────────────────────────────────────────
# PlainResource が resource_index で見つからない場合の DynamicResource フォールバック

_DISPATCH_GET: dict = {}
_DISPATCH_POST: dict = {}

def _build_dispatch_tables():
    global _DISPATCH_GET, _DISPATCH_POST
    _DISPATCH_GET = {
        "refresh-assets":         handle_refresh_assets,
        "nanobanana/key":         handle_nanobanana_key,
        "nanobanana/native/status": handle_nanobanana_native_status,
        "nanobanana/models":      handle_nanobanana_list_models,
        "nanobanana/history":     handle_nanobanana_history_get,
        "app-server/settings":    handle_get_app_server_settings,
        "local-gmic/settings":    handle_get_local_gmic_settings,
    }
    _DISPATCH_POST = {
        "save-nanobanana-image":       handle_save_nanobanana_image,
        "save-auto-image":             handle_save_auto_image,
        "auto/gemini-text":            handle_auto_gemini_text,
        "auto/unsloth-proxy":          handle_auto_unsloth_proxy,
        "save-group-asset":            handle_save_group_asset,
        "save-image-project":          handle_save_image_project,
        "delete-asset":                handle_delete_asset,
        "psd/import-layers":           handle_psd_import_layers,
        "psd/export-layers":           handle_psd_export_layers,
        "nanobanana/generate":         handle_nanobanana_generate,
        "nanobanana/native/generate":  handle_nanobanana_native_generate,
        "moss/generate":               handle_moss_generate,
        "moss/layout-prompt":          handle_moss_layout_prompt,
        "nanobanana/history/append":   handle_nanobanana_history_append,
        "eagle/add":                   handle_eagle_add,
        "vram/prepare":                handle_vram_prepare,
        "app-server/settings":         handle_post_app_server_settings,
        "local-gmic/settings":         handle_post_local_gmic_settings,
        "local-gmic/open_in_gui_b64":  handle_local_gmic_open_b64,
        "local-gmic/result_b64":       handle_local_gmic_result_b64,
        "video/upload":                handle_upload_video,
    }

async def _api_get_dispatch(request):
    tail = request.match_info.get("tail", "")
    handler = _DISPATCH_GET.get(tail)
    if handler:
        return await handler(request)
    return web.HTTPNotFound(reason=f"[ccc] unknown GET /api/ccc/{tail}")

@net_guard.same_site
async def _api_post_dispatch(request):
    tail = request.match_info.get("tail", "")
    handler = _DISPATCH_POST.get(tail)
    if handler:
        return await handler(request)
    return web.HTTPNotFound(reason=f"[ccc] unknown POST /api/ccc/{tail}")

# ─── Route registration ───────────────────────────────────────────────────────

class ComicCreator:
    @classmethod
    def add_routes(cls):
        app = PromptServer.instance.app

        # Ensure directories exist
        for d in [STATIC_DIR, ASSETS_DIR, OUTPUT_NANOBANANA_DIR, OUTPUT_AUTO_DIR, GMIC_TEMP_DIR, OUTPUT_VIDEO_DIR]:
            d.mkdir(parents=True, exist_ok=True)

        # Static mounts
        app.router.add_static("/ccc_static",           str(STATIC_DIR))
        app.router.add_static("/ccc_assets",           str(ASSETS_DIR))
        app.router.add_static("/ccc_nanobanana_output", str(OUTPUT_NANOBANANA_DIR))
        app.router.add_static("/ccc_auto_output",       str(OUTPUT_AUTO_DIR))
        app.router.add_static("/ccc_gmic_temp",        str(GMIC_TEMP_DIR))
        app.router.add_static("/ccc_video_assets",     str(OUTPUT_VIDEO_DIR))
        # API から保存できるファイル（SVG 等）は、直接開かれてもスクリプトを動かさない
        user_files = ("/ccc_assets", "/ccc_nanobanana_output", "/ccc_auto_output", "/ccc_gmic_temp", "/ccc_video_assets")
        app.on_response_prepare.append(net_guard.harden_user_files(user_files))
        # API と保存ファイルは、許可したホスト名（localhost・IP・CCC_MCP_ALLOWED_HOSTS）でだけ応答する
        app.middlewares.append(net_guard.host_guard(("/api/ccc", *user_files)))

        # SPA entry
        app.router.add_get("/ccc", serve_index)

        # GET APIs
        app.router.add_get("/api/ccc/refresh-assets",         handle_refresh_assets)
        app.router.add_get("/api/ccc/nanobanana/key",         handle_nanobanana_key)
        app.router.add_get("/api/ccc/nanobanana/native/status", handle_nanobanana_native_status)
        app.router.add_get("/api/ccc/nanobanana/models",      handle_nanobanana_list_models)
        app.router.add_get("/api/ccc/nanobanana/history",     handle_nanobanana_history_get)
        app.router.add_get("/api/ccc/google-font-ttf",        handle_google_font_ttf)
        app.router.add_get("/api/ccc/app-server/settings",    handle_get_app_server_settings)
        app.router.add_get("/api/ccc/local-gmic/settings",    handle_get_local_gmic_settings)
        app.router.add_get("/api/ccc/local-gmic/status/{job_id}", handle_local_gmic_status)
        app.router.add_get("/api/ccc/gmic/{tail:.*}",         handle_proxy_gmic)

        # POST APIs（ほかのサイトのページからの要求は受け付けない）
        guard = net_guard.same_site
        app.router.add_post("/api/ccc/save-nanobanana-image",    guard(handle_save_nanobanana_image))
        app.router.add_post("/api/ccc/save-auto-image",          guard(handle_save_auto_image))
        app.router.add_post("/api/ccc/auto/gemini-text",         guard(handle_auto_gemini_text))
        app.router.add_post("/api/ccc/auto/unsloth-proxy",       guard(handle_auto_unsloth_proxy))
        app.router.add_post("/api/ccc/save-group-asset",         guard(handle_save_group_asset))
        app.router.add_post("/api/ccc/save-image-project",       guard(handle_save_image_project))
        app.router.add_post("/api/ccc/delete-asset",             guard(handle_delete_asset))
        app.router.add_post("/api/ccc/psd/import-layers",        guard(handle_psd_import_layers))
        app.router.add_post("/api/ccc/psd/export-layers",        guard(handle_psd_export_layers))
        app.router.add_post("/api/ccc/nanobanana/generate",      guard(handle_nanobanana_generate))
        app.router.add_post("/api/ccc/nanobanana/native/generate", guard(handle_nanobanana_native_generate))
        app.router.add_post("/api/ccc/moss/generate",            guard(handle_moss_generate))
        app.router.add_post("/api/ccc/moss/layout-prompt",       guard(handle_moss_layout_prompt))
        app.router.add_get("/api/ccc/moss/char-ref/status",      handle_moss_charref_status)
        app.router.add_post("/api/ccc/moss/char-ref/mono-preview", guard(handle_moss_charref_mono_preview))
        app.router.add_post("/api/ccc/nanobanana/history/append", guard(handle_nanobanana_history_append))
        app.router.add_post("/api/ccc/eagle/add",                guard(handle_eagle_add))
        app.router.add_post("/api/ccc/vram/prepare",             guard(handle_vram_prepare))
        app.router.add_post("/api/ccc/app-server/settings",      guard(handle_post_app_server_settings))
        app.router.add_post("/api/ccc/local-gmic/settings",      guard(handle_post_local_gmic_settings))
        app.router.add_post("/api/ccc/local-gmic/open_in_gui_b64", guard(handle_local_gmic_open_b64))
        app.router.add_post("/api/ccc/local-gmic/result_b64",    guard(handle_local_gmic_result_b64))
        app.router.add_post("/api/ccc/video/upload",              guard(handle_upload_video))
        app.router.add_post("/api/ccc/gmic/{tail:.*}",           guard(handle_proxy_gmic))

        # 組み込み MCP サーバー（POST /ccc/mcp と設定タブ用の /api/ccc/mcp/*）。py/mcp_routes.py
        # /ccc{tail} の GET catch-all より先に登録する（GET /ccc/mcp は 405 を返す）
        from .mcp_routes import setup_routes as _setup_mcp_routes
        _mcp_get, _mcp_post = _setup_mcp_routes(app)

        # DynamicResource catch-all フォールバック
        # PlainResource がリソースインデックスで見つからない場合、walk-up でここに到達する
        # /ccc{tail} は "/" にインデックスされるため walk-up が必ず到達できる
        _build_dispatch_tables()
        _DISPATCH_GET.update(_mcp_get)
        _DISPATCH_POST.update(_mcp_post)
        app.router.add_get(r"/ccc{tail:(?:/.*)?}", serve_index)
        # /api/ccc/{tail:.*} は "/api/ccc" にインデックスされる
        app.router.add_get("/api/ccc/{tail:.*}", _api_get_dispatch)
        app.router.add_post("/api/ccc/{tail:.*}", _api_post_dispatch)

        # Initial asset scan
        try:
            if ASSETS_DIR.is_dir():
                _generate_assets_json()
        except Exception as e:
            print(f"[ccc] assets scan error: {e}")

        # ポートは固定値ではなく、ComfyUI の起動引数（--listen / --port）から取得する
        try:
            from comfy.cli_args import args as _comfy_args
            _port = getattr(_comfy_args, "port", None) or 8188
            _host = str(getattr(_comfy_args, "listen", "") or "127.0.0.1").split(",")[0].strip()
            if _host in ("", "0.0.0.0", "::"):
                _host = "127.0.0.1"
            elif ":" in _host:
                _host = f"[{_host}]"
        except Exception:
            _host, _port = "127.0.0.1", 8188
        print(f"[ccc] Comic Creator loaded → http://{_host}:{_port}/ccc")
