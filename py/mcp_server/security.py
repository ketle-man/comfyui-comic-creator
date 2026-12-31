"""Token storage and request checks for the MCP endpoint.

The token and the on/off switches live in their own files next to settings.json (both git-ignored),
not in settings.json itself: /api/ccc/app-server/settings and friends have no Origin check, so only
the Origin/Host-checked management API (/api/ccc/mcp/*) may read the token or switch MCP on.
"""

import hmac
import ipaddress
import json
import os
import secrets
import threading
import time
from urllib.parse import urlsplit

from ..config import PLUGIN_DIR

TOKEN_FILE = PLUGIN_DIR / "mcp_token.txt"
CONFIG_FILE = PLUGIN_DIR / "mcp_config.json"
CODE_FILE = PLUGIN_DIR / "mcp_code.txt"
_lock = threading.Lock()


def _write_private(path, text: str) -> None:
    """Write text so that only the owner can read it (0600 on POSIX), replacing the file atomically.

    The temporary file is created fresh with O_EXCL (a stale one is removed first), so an existing
    file with looser permissions is never reused. On Windows the mode bits are ignored and the file
    inherits the folder's ACL, as before.
    """
    tmp = path.with_suffix(".tmp")
    try:
        tmp.unlink()
    except FileNotFoundError:
        pass
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise
    os.replace(tmp, path)


def _restrict_existing(path) -> None:
    """Tighten a file written by an older version (v1.74.0 used the default mode, often 0644)."""
    if os.name != "posix":
        return
    try:
        if os.stat(path).st_mode & 0o077:
            os.chmod(path, 0o600)
    except OSError:
        pass


def load_flags() -> tuple:
    """(enabled, allow_write). Both default to False."""
    try:
        data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError, OSError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    return bool(data.get("enabled") is True), bool(data.get("allow_write") is True)


def save_flags(enabled=None, allow_write=None) -> tuple:
    with _lock:
        cur_enabled, cur_write = load_flags()
        data = {"enabled": cur_enabled if enabled is None else bool(enabled),
                "allow_write": cur_write if allow_write is None else bool(allow_write)}
        _write_private(CONFIG_FILE, json.dumps(data))
        return data["enabled"], data["allow_write"]


def get_token(create: bool = True) -> str:
    """Return the current token, creating one on first use."""
    with _lock:
        try:
            tok = TOKEN_FILE.read_text(encoding="utf-8").strip()
            _restrict_existing(TOKEN_FILE)
        except FileNotFoundError:
            tok = ""
        if not tok and create:
            tok = _write_new_token()
        return tok


def regenerate_token() -> str:
    with _lock:
        return _write_new_token()


def _write_new_token() -> str:
    tok = "ccc_" + secrets.token_urlsafe(32)
    _write_private(TOKEN_FILE, tok)
    return tok


def check_token(auth_header: str) -> bool:
    """Constant-time comparison of 'Authorization: Bearer <token>'."""
    if not auth_header:
        return False
    scheme, _, value = auth_header.strip().partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        return False
    expected = get_token(create=False)
    if not expected:
        return False
    return hmac.compare_digest(value.strip().encode("utf-8"), expected.encode("utf-8"))


def _is_loopback_host(host: str) -> bool:
    host = (host or "").strip().strip("[]").lower()
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


# ── confirmation code for the Settings tab ────────────────────────────────
# Showing the token and changing the switches need a code that only a person who can open the plugin folder can read.
# Peer addresses and headers cannot prove that: a relay on this machine (reverse proxy, tailscale serve) looks local.
# Not on the console: ComfyUI serves its console output to anyone at /internal/logs, and launchers may drop lines.

_CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"   # no 0/O, 1/I
CODE_TTL = 300
SESSION_TTL = 600
_code = None        # (code, expiry)
_sessions = {}      # session -> expiry


def request_code() -> bool:
    """Write a one-time code to CODE_FILE. A code that is still valid is written again rather than replaced, so other
    clients cannot invalidate it by asking. False when the file cannot be written."""
    global _code
    with _lock:
        now = time.monotonic()
        if not _code or _code[1] <= now:
            _code = ("".join(secrets.choice(_CODE_CHARS) for _ in range(8)), now + CODE_TTL)
        try:
            _write_private(CODE_FILE, f"{_code[0][:4]}-{_code[0][4:]}\n")
        except OSError:
            return False
        return True


def redeem_code(value) -> str:
    """The right code (usable once) -> a session for the management API, else ''. 32^8 codes and 5 minutes: guessing
    is hopeless, so wrong tries do not cancel the code (that would let others block it)."""
    global _code
    given = "".join(c for c in str(value or "")[:40].upper() if c.isalnum())
    with _lock:
        now = time.monotonic()
        if not _code or _code[1] <= now or not hmac.compare_digest(given.encode("utf-8"), _code[0].encode("utf-8")):
            return ""
        _code = None
        try:
            CODE_FILE.unlink(missing_ok=True)
        except OSError:
            pass   # the code in it no longer works
        for k in [k for k, exp in _sessions.items() if exp <= now]:
            del _sessions[k]
        session = secrets.token_urlsafe(32)
        _sessions[session] = now + SESSION_TTL
        return session


def session_valid(session: str) -> bool:
    with _lock:
        return bool(session) and _sessions.get(session, 0) > time.monotonic()


def _allowed_host_names() -> set:
    raw = os.environ.get("CCC_MCP_ALLOWED_HOSTS", "")
    return {h.strip().lower() for h in raw.split(",") if h.strip()}


def host_allowed(host_header: str) -> bool:
    """Host header check against DNS rebinding: a rebinding attack reaches us under the
    attacker's domain name, so accept only loopback names, IP literals (LAN access with
    --listen) and names listed in CCC_MCP_ALLOWED_HOSTS (comma-separated)."""
    try:
        host = urlsplit("//" + (host_header or "")).hostname or ""
    except ValueError:
        return False
    if not host:
        return False
    if _is_loopback_host(host):
        return True
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        pass
    return host in _allowed_host_names()


def same_origin_or_loopback(origin: str, host_header: str) -> bool:
    """For the Settings-tab management API (token show/regenerate, enable switch).
    ComfyUI may run with --enable-cors-header, which lets any website call its API, so a
    browser request must come from the Comic Creator page itself (same origin) or from loopback.
    The Host must also pass host_allowed(), or a DNS-rebinding page (Origin == Host ==
    attacker's domain, resolving to 127.0.0.1) would count as same origin."""
    if not host_allowed(host_header):
        return False
    if not origin:
        return True  # not a browser cross-site request
    if origin_allowed(origin):
        return True
    try:
        return urlsplit(origin).netloc.lower() == (host_header or "").lower()
    except ValueError:
        return False


def origin_allowed(origin: str) -> bool:
    """MCP spec: servers MUST validate Origin to stop DNS rebinding.
    No Origin header (non-browser clients) is fine; a browser Origin must be loopback."""
    if not origin:
        return True
    if origin == "null":
        return False
    try:
        host = urlsplit(origin).hostname or ""
    except ValueError:
        return False
    return _is_loopback_host(host)
