from pathlib import Path
import folder_paths

PLUGIN_DIR = Path(__file__).resolve().parent.parent

TEMPLATES_DIR = PLUGIN_DIR / "templates"
STATIC_DIR    = PLUGIN_DIR / "static"
ASSETS_DIR    = PLUGIN_DIR / "assets"
ASSETS_JSON   = ASSETS_DIR / "assets.json"

# Nanobananaタブの生成画像は、プラグイン内ではなくComfyUI本体のoutputフォルダ配下に保存する
# （例: .../ComfyUI/output/cc_nanobanana）。ComfyUI起動時に無ければ自動作成される。
OUTPUT_NANOBANANA_DIR = Path(folder_paths.get_output_directory()) / "cc_nanobanana"
GMIC_TEMP_DIR         = PLUGIN_DIR / "output" / "gmic-temp"

# Autoタブ（AIマンガ自動作成）のチャットから生成した画像は、ComfyUI本体のoutputフォルダ配下に
# 保存する（例: .../ComfyUI/output/cc_auto）。ComfyUI起動時に無ければ自動作成される。
OUTPUT_AUTO_DIR = Path(folder_paths.get_output_directory()) / "cc_auto"

# 動画ツール（PixiJS FXと違いComfyUI外部ノードではなく本体機能）の動画ファイルは、
# IndexedDBに複製保存せず常にこのフォルダ上のファイルをURL参照する
# （例: .../ComfyUI/output/cc_video_assets）。ComfyUI起動時に無ければ自動作成される。
OUTPUT_VIDEO_DIR = Path(folder_paths.get_output_directory()) / "cc_video_assets"

SETTINGS_FILE = PLUGIN_DIR / "settings.json"

VALID_EXTENSIONS = ('.jpg', '.jpeg', '.png', '.webp', '.svg')
VALID_VIDEO_EXTENSIONS = ('.mp4',)
MAX_VIDEO_UPLOAD_BYTES = 300 * 1024 * 1024  # 300MB（暫定値。実運用のファイルサイズに応じて調整）

# base64画像を含むJSONボディ（nanobanana画像保存、Imageプロジェクトサムネイル、G'MIC入力画像）の上限。
# 無制限のbase64.b64decodeによるメモリDoSを防ぐ。高解像度PNGでも十分な余裕を見込んだ値。
# Nano Banana 3 の 8K 出力（8192x8192 JPEG、単純な絵でも約10MB→base64で約14MB）を保存できるよう 64MB にした
# （ComfyUI本体の --max-upload-size 既定 100MB 以内）。
MAX_JSON_IMAGE_UPLOAD_BYTES = 64 * 1024 * 1024  # 64MB
# PSDインポート（multipart）の上限。A4 600dpi のページをPSDで書き出すと140〜180MBになる（実測）。
# 読み込んだ画像は base64 のJSONで返すので、ブラウザーの文字列の上限（約512MB）を超えない範囲にする。
MAX_PSD_UPLOAD_BYTES = 250 * 1024 * 1024  # 250MB
# PSD書き出し（multipart、レイヤーのPNG）の合計の上限。A4 600dpi の絵2枚＋フキダシ・文字で百数十MBになり得る。
MAX_PSD_EXPORT_BYTES = 1024 * 1024 * 1024  # 1GB
# PSDの書き出し・読み込みで扱う画素数の上限（PNGやPSDは、小さなファイルでも展開すると巨大になり得る）。
# 1枚の上限は、PIL が画像を開くのを拒む大きさ（既定値の2倍）と同じ。A4 600dpi（5657×8000）は約4,500万画素。
MAX_PSD_SIDE = 30000
MAX_PSD_CANVAS_PIXELS = 178_956_970
MAX_PSD_TOTAL_PIXELS = 3_000_000_000  # 全レイヤーの合計（A4 600dpi の全面レイヤーで約66枚分）
MAX_PSD_LAYERS = 1000

GMIC_SERVER_URL = 'http://127.0.0.1:8005'
