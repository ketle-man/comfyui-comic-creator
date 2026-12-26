"""Request and outbound-connection guards (CSRF / SSRF / stored XSS).

- same_site(): state-changing routes accept only requests from the Comic Creator page itself
  (or from non-browser clients, which send neither Sec-Fetch-Site nor Origin).
- host_guard(): every API route and saved file checks the Host header first. A DNS-rebinding page
  looks same-origin to the browser, but reaches us under its own domain name.
- local_service_base(): the browser may name a local service (Ollama, Unsloth, Eagle ...), but the
  server only connects to loopback hosts on known ports. More ports can be added by the operator
  in the environment or .env (CCC_LOCAL_SERVICE_PORTS), never through the HTTP API.
- harden_user_files(): files saved through the API are served from ComfyUI's own origin, so scripts
  inside them (SVG) must not run when a file is opened directly.
"""

import functools
import os
from urllib.parse import urlsplit

from aiohttp import web

from .mcp_server import security

PORTS_ENV = "CCC_LOCAL_SERVICE_PORTS"
UNSLOTH_URL_ENV = "UNSLOTH_BASE_URL"
UNSLOTH_DEFAULT_PORT = 8888
EAGLE_PORTS = frozenset({41595})
LLM_PORTS = frozenset({11434, 1234, UNSLOTH_DEFAULT_PORT})   # Ollama / LM Studio / Unsloth

# The host in the URL we connect to always comes from this table, never from the request
_LOOPBACK = {"localhost": "localhost", "127.0.0.1": "127.0.0.1", "::1": "[::1]"}


class BlockedUrl(ValueError):
    def __init__(self, code, message, **params):
        self.code = code
        self.params = params
        super().__init__(message)


def _extra_ports() -> set:
    return {int(p) for p in os.environ.get(PORTS_ENV, "").replace(" ", "").split(",")
            if p.isascii() and p.isdigit() and 0 < int(p) < 65536}


def unsloth_port() -> int:
    """The only port UNSLOTH_API_KEY is ever sent to."""
    try:
        return urlsplit(os.environ.get(UNSLOTH_URL_ENV, "").strip()).port or UNSLOTH_DEFAULT_PORT
    except ValueError:
        return UNSLOTH_DEFAULT_PORT


def local_service_base(url, ports, param: str = "url") -> tuple:
    """Validate a local service URL. Returns (base URL rebuilt from checked parts, port)."""
    try:
        p = urlsplit(url.strip())
        scheme, host, port = p.scheme.lower(), (p.hostname or "").lower(), p.port
        credentials = p.username is not None or p.password is not None
        rest = p.path.strip("/") or p.query or p.fragment
    except (AttributeError, ValueError):
        raise BlockedUrl("url_invalid", f"{param}: invalid URL", param=param)
    if scheme not in ("http", "https"):
        raise BlockedUrl("url_invalid_scheme", f"{param}: only http/https is allowed", param=param)
    if credentials:
        raise BlockedUrl("url_has_credentials", f"{param}: URLs with credentials are not allowed", param=param)
    if host not in _LOOPBACK:
        raise BlockedUrl("url_not_localhost", f"{param}: only localhost is allowed", param=param)
    if rest:
        raise BlockedUrl("url_invalid", f"{param}: specify only the host and port", param=param)
    port = port or (443 if scheme == "https" else 80)
    if port not in ports and port not in _extra_ports():
        raise BlockedUrl("url_port_not_allowed",
                         f"{param}: port {port} is not allowed. Add {PORTS_ENV}={port} to the .env file in the "
                         "Comic Creator folder and restart ComfyUI", param=param, port=port)
    return f"{'https' if scheme == 'https' else 'http'}://{_LOOPBACK[host]}:{port}", port


def is_cross_site(request) -> bool:
    """True for a browser request started by another site. Sec-Fetch-Site cannot be forged by a page;
    it is missing on plain-http LAN addresses, where Origin is compared with Host instead."""
    site = request.headers.get("Sec-Fetch-Site")
    if site:
        return site not in ("same-origin", "none")
    origin = request.headers.get("Origin")
    if not origin:
        return False
    try:
        return urlsplit(origin).netloc.lower() != request.headers.get("Host", "").lower()
    except ValueError:
        return True


def host_guard(prefixes):
    """Middleware for the given path prefixes. Other paths (ComfyUI's own routes, the page itself) are untouched."""
    prefixes = tuple(p.rstrip("/") + "/" for p in prefixes)

    @web.middleware
    async def middleware(request, handler):
        if request.path.startswith(prefixes) and not security.host_allowed(request.headers.get("Host", "")):
            message = ("Host name not allowed. Open Comic Creator via localhost or an IP address, or add the host name "
                       "to CCC_MCP_ALLOWED_HOSTS in the .env file in the Comic Creator folder and restart ComfyUI")
            return web.json_response({"status": "error", "message": message, "detail": message,
                                      "error_code": "host_not_allowed", "error_params": {}}, status=403)
        return await handler(request)
    return middleware


def same_site(handler):
    @functools.wraps(handler)
    async def guarded(request):
        if is_cross_site(request):
            return web.json_response({"status": "error", "message": "Cross-site request blocked",
                                      "detail": "Cross-site request blocked"}, status=403)
        return await handler(request)
    return guarded


# <img> and fetch() are unaffected; only opening the file as a page is restricted
_FILE_CSP = ("default-src 'none'; img-src 'self' data:; media-src 'self'; font-src data:; "
             "style-src 'unsafe-inline'; sandbox")


def harden_user_files(prefixes):
    prefixes = tuple(p.rstrip("/") + "/" for p in prefixes)

    async def on_prepare(request, response):
        if request.path.startswith(prefixes):
            response.headers["Content-Security-Policy"] = _FILE_CSP
            response.headers["X-Content-Type-Options"] = "nosniff"
    return on_prepare
