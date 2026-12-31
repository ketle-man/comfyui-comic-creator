"""Built-in MCP server endpoint and its Settings-tab management API.

POST /ccc/mcp              MCP Streamable HTTP endpoint (JSON responses, no sessions)
GET|DELETE /ccc/mcp        405 (no server-initiated SSE stream, no sessions)
GET  /api/ccc/mcp/status   enabled / allow_write / token hint for the Settings tab
POST /api/ccc/mcp/unlock   {} writes a one-time code to mcp_code.txt; {code} -> {session}
POST /api/ccc/mcp/config   {enabled?, allow_write?}   (config and token need the header X-CCC-MCP-Session)
POST /api/ccc/mcp/token    {action: "show" | "regenerate"} -> {token}

AI chat panel (works with the MCP server switched off, see mcp_server/chat_tools.py):
GET  /api/ccc/chat-tools        {tools: [{name, title, description, inputSchema}]}
POST /api/ccc/chat-tools/call   {name, arguments} -> {ok, text, count}
POST /api/ccc/chat-tools/app    {name, arguments} -> {ok, data | text}   (called by the panel's code, not by the model)
"""

import asyncio
import ipaddress
import json
import logging

from aiohttp import web

from .config import PLUGIN_DIR
from .mcp_server import chat_tools, protocol, security
from .mcp_server.tools import Api

logger = logging.getLogger(__name__)

ENDPOINT = "/ccc/mcp"


def setup_routes(app):
    """Register the routes. Returns {tail: handler} tables for ccc.py's /api/ccc/{tail} fallback dispatcher."""
    app.router.add_post(ENDPOINT, handle_mcp)
    app.router.add_get(ENDPOINT, handle_not_allowed)
    app.router.add_delete(ENDPOINT, handle_not_allowed)
    app.router.add_get("/api/ccc/mcp/status", handle_status)
    app.router.add_post("/api/ccc/mcp/config", handle_config)
    app.router.add_post("/api/ccc/mcp/token", handle_token)
    app.router.add_post("/api/ccc/mcp/unlock", handle_unlock)
    app.router.add_get("/api/ccc/chat-tools", handle_chat_tools)
    app.router.add_post("/api/ccc/chat-tools/call", handle_chat_tool_call)
    app.router.add_post("/api/ccc/chat-tools/app", handle_chat_app_call)
    return ({"mcp/status": handle_status, "chat-tools": handle_chat_tools},
            {"mcp/config": handle_config, "mcp/token": handle_token, "mcp/unlock": handle_unlock, "chat-tools/call": handle_chat_tool_call,
             "chat-tools/app": handle_chat_app_call})


def _rpc_error(status, code, message, headers=None):
    return web.json_response({"jsonrpc": "2.0", "id": None, "error": {"code": code, "message": message}},
                             status=status, headers=headers)


def _loopback_base(request) -> str:
    """Base URL for calling our own server: the socket this request arrived on, never the Host header."""
    sock = request.transport.get_extra_info("sockname") if request.transport else None
    host, port = "127.0.0.1", 8188
    if sock:
        port = sock[1]
        try:
            ip = ipaddress.ip_address(sock[0])
            if not ip.is_unspecified:
                host = f"[{ip}]" if ip.version == 6 else str(ip)
        except ValueError:
            pass
    return f"http://{host}:{port}"


async def handle_not_allowed(request):
    return web.Response(status=405, headers={"Allow": "POST"})


async def handle_mcp(request: web.Request) -> web.Response:
    enabled, allow_write = await asyncio.to_thread(security.load_flags)
    if not enabled:
        return web.json_response({"error": "MCP server is disabled (Comic Creator Settings tab)"}, status=404)
    if not security.origin_allowed(request.headers.get("Origin", "")):
        logger.warning("[CCC MCP] rejected Origin %s", request.headers.get("Origin"))
        return _rpc_error(403, -32600, "Origin not allowed")
    if not await asyncio.to_thread(security.check_token, request.headers.get("Authorization", "")):
        return _rpc_error(401, -32600, "Missing or invalid bearer token", {"WWW-Authenticate": "Bearer"})
    if request.content_type != "application/json":
        return _rpc_error(415, -32600, "Content-Type must be application/json")

    try:
        msg = json.loads(await request.text())
    except (ValueError, UnicodeDecodeError):
        return _rpc_error(400, protocol.PARSE_ERROR, "Parse error")
    if isinstance(msg, list):
        return _rpc_error(400, protocol.INVALID_REQUEST, "JSON-RPC batches are not supported")

    version = request.headers.get("MCP-Protocol-Version")
    if version and version not in protocol.SUPPORTED_VERSIONS and (not isinstance(msg, dict) or msg.get("method") != "initialize"):
        return _rpc_error(400, protocol.INVALID_REQUEST,
                          f"Unsupported MCP-Protocol-Version {version}; supported: {', '.join(protocol.SUPPORTED_VERSIONS)}")

    status, body = await protocol.handle(msg, Api(_loopback_base(request)), allow_write)
    if body is None:
        return web.Response(status=202)
    return web.json_response(body, status=status, dumps=lambda o: json.dumps(o, ensure_ascii=False))


# ── Settings tab API ──────────────────────────────────────────────────────

def _token_hint(tok: str) -> str:
    return "ccc_…" if tok else ""   # only that a token exists, no part of it


def _management_denied(request):
    if not security.same_origin_or_loopback(request.headers.get("Origin", ""), request.headers.get("Host", "")):
        logger.warning("[CCC MCP] management API rejected Origin %s / Host %s",
                       request.headers.get("Origin"), request.headers.get("Host"))
        return web.json_response({"error": "Origin or Host not allowed (open Comic Creator via localhost or an IP "
                                           "address, or list the host name in CCC_MCP_ALLOWED_HOSTS)"}, status=403)
    return None


def _unconfirmed(request):
    """Token and switches: only after the one-time code was entered (see handle_unlock)."""
    denied = _management_denied(request)
    if denied:
        return denied
    if not security.session_valid(request.headers.get("X-CCC-MCP-Session", "")):
        return web.json_response({"error": "Confirmation code required", "code": "confirm_required"}, status=401)
    return None


async def handle_unlock(request):
    denied = _management_denied(request)
    if denied:
        return denied
    body, err = await _read_json_object(request)
    if err:
        return err
    if "code" not in body:
        if not await asyncio.to_thread(security.request_code):
            return web.json_response({"error": "The confirmation code could not be saved. Edit mcp_config.json and "
                                               "mcp_token.txt in the plugin folder instead", "code": "code_not_saved"}, status=503)
        return web.json_response({"status": "code_saved", "file": str(security.CODE_FILE)})
    session = security.redeem_code(body["code"])
    if not session:
        return web.json_response({"error": "Wrong or expired code", "code": "wrong_code"}, status=403)
    return web.json_response({"session": session})


async def handle_status(request):
    denied = _management_denied(request)
    if denied:
        return denied
    enabled, allow_write = await asyncio.to_thread(security.load_flags)
    tok = await asyncio.to_thread(security.get_token, False)
    return web.json_response({"enabled": enabled, "allow_write": allow_write, "endpoint": ENDPOINT,
                              "has_token": bool(tok), "token_hint": _token_hint(tok),
                              "protocol_versions": protocol.SUPPORTED_VERSIONS,
                              "bridge_script": str(PLUGIN_DIR / "tools" / "ccc_mcp_stdio.py")})


async def _read_json_object(request):
    # JSON only, so another site cannot trigger these with a simple (preflight-free) form post.
    if request.content_type != "application/json":
        return None, web.json_response({"error": "Content-Type must be application/json"}, status=415)
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        return None, web.json_response({"error": "invalid JSON"}, status=400)
    return body, None


async def handle_config(request):
    denied = _unconfirmed(request)
    if denied:
        return denied
    body, err = await _read_json_object(request)
    if err:
        return err
    patch = {}
    for key in ("enabled", "allow_write"):
        if key in body:
            if not isinstance(body[key], bool):
                return web.json_response({"error": f"{key} must be a boolean"}, status=400)
            patch[key] = body[key]
    if patch:
        await asyncio.to_thread(security.save_flags, patch.get("enabled"), patch.get("allow_write"))
    if patch.get("enabled"):
        await asyncio.to_thread(security.get_token, True)  # make sure a token exists
    return await handle_status(request)


async def handle_token(request):
    denied = _unconfirmed(request)
    if denied:
        return denied
    body, err = await _read_json_object(request)
    if err:
        return err
    action = body.get("action")
    if action == "show":
        tok = await asyncio.to_thread(security.get_token, True)
    elif action == "regenerate":
        tok = await asyncio.to_thread(security.regenerate_token)
        logger.info("[CCC MCP] token regenerated")
    else:
        return web.json_response({"error": "action must be 'show' or 'regenerate'"}, status=400)
    return web.json_response({"token": tok, "token_hint": _token_hint(tok)})


# ── AI chat panel ─────────────────────────────────────────────────────────

async def handle_chat_tools(request):
    return _management_denied(request) or web.json_response({"tools": chat_tools.descriptors()})


async def handle_chat_tool_call(request):
    denied = _management_denied(request)
    if denied:
        return denied
    body, err = await _read_json_object(request)
    if err:
        return err
    if body.get("name") not in chat_tools.CHAT_TOOLS:
        return web.json_response({"error": f"Unknown tool: {body.get('name')}"}, status=404)
    args = body.get("arguments")
    return web.json_response(await chat_tools.call(body["name"], {} if args is None else args,
                                                   Api(_loopback_base(request))))


async def handle_chat_app_call(request):
    denied = _management_denied(request)
    if denied:
        return denied
    body, err = await _read_json_object(request)
    if err:
        return err
    if body.get("name") not in chat_tools.APP_TOOL_NAMES:
        return web.json_response({"error": f"Unknown tool: {body.get('name')}"}, status=404)
    if not isinstance(body.get("arguments") or {}, dict):
        return web.json_response({"error": "arguments must be an object"}, status=400)
    return web.json_response(await chat_tools.call_app(body["name"], body.get("arguments"), Api(_loopback_base(request))))
