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
from urllib.parse import urlsplit

from ..config import PLUGIN_DIR

TOKEN_FILE = PLUGIN_DIR / "mcp_token.txt"
CONFIG_FILE = PLUGIN_DIR / "mcp_config.json"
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


_FORWARD_HEADERS = ("Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Real-IP", "Via")


def from_this_machine(peer: str, own: str, headers) -> bool:
    """True when the request comes from a browser on the ComfyUI machine itself: a loopback peer, or a peer with the
    same address as our end of the socket (--listen 192.168.x.x opened on the same machine).
    A relay on this machine (reverse proxy, tailscale serve) also looks like a loopback peer, so forwarding headers
    are refused and the Host must be loopback, our own address, or a name listed in CCC_MCP_ALLOWED_HOSTS."""
    def ip(value):
        try:
            a = ipaddress.ip_address((value or "").split("%")[0])
        except ValueError:
            return None
        return getattr(a, "ipv4_mapped", None) or a
    a = ip(peer)
    if a is None or not (a.is_loopback or a == ip(own)) or any(h in headers for h in _FORWARD_HEADERS):
        return False
    try:
        host = urlsplit("//" + headers.get("Host", "")).hostname or ""
    except ValueError:
        return False
    return _is_loopback_host(host) or host in _allowed_host_names() or (ip(host) is not None and ip(host) == ip(own))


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
