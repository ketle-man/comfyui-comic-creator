"""Tools offered to the AI chat panel: an allow-list over the MCP tool registry.

The panel runs the same handlers as the MCP server (and works with the server switched off), but
local LLMs need fewer tools and much smaller results. Adding a tool to tools.py does not expose it
here; it has to be listed in CHAT_TOOL_NAMES. Only read tools are allowed: pictures and page edits
are made by the browser side of the panel, which can ask the user first.
"""

import asyncio
import json
import logging

from . import tools as T

logger = logging.getLogger(__name__)

CHAT_TOOL_NAMES = ("get_status", "get_queue_status", "list_assets", "list_moss_models")

MAX_CHAT_TEXT = 12_000  # characters per result
TIMEOUT = 60            # seconds per call
MAX_ASSETS = 40         # assets per result, over all folders


def _build():
    out = {}
    for name in CHAT_TOOL_NAMES:
        tool = T.TOOL_MAP[name]
        if tool["group"] != "read":
            raise ValueError(f"chat tool '{name}' must be a read tool")
        out[name] = tool
    return out


CHAT_TOOLS = _build()


def descriptors():
    return [{k: t[k] for k in ("name", "title", "description", "inputSchema")} for t in CHAT_TOOLS.values()]


def _trim_assets(data):
    """Keep every folder name and count, but only the first MAX_ASSETS entries. -> (data, number found)"""
    folders = data.get("folders") or []
    total = sum(f.get("count") or 0 for f in folders)
    left, out = MAX_ASSETS, []
    for f in folders:
        items = f["assets"][:left]
        left -= len(items)
        if f.get("count") or len(folders) == 1:
            out.append({**f, "assets": items})
    res = {"total": total, "folders": out}
    if total > MAX_ASSETS:
        res["note"] = f"Only {MAX_ASSETS} of {total} assets are listed. Narrow with folder or search (file names)."
    return res, total


async def call(name, args, api):
    """Return {ok, text, count}. Failures are text for the model, not exceptions."""
    tool = CHAT_TOOLS.get(name)
    if tool is None:
        return {"ok": False, "text": f"Unknown tool: {name}", "count": None}
    if isinstance(args, dict):
        args = {k: v for k, v in args.items() if v is not None}  # LLMs send nulls for omitted options
    problem = T.validate(tool["inputSchema"], args)
    if problem:
        return {"ok": False, "text": f"Invalid arguments: {problem}", "count": None}
    count = None
    try:
        data = await asyncio.wait_for(tool["handler"](api, args), TIMEOUT)
        if name == "list_assets":
            data, count = _trim_assets(data)
        text = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
    except T.ToolError as e:
        return {"ok": False, "text": str(e), "count": None}
    except (TimeoutError, asyncio.TimeoutError):
        return {"ok": False, "text": f"Timed out after {TIMEOUT}s", "count": None}
    except Exception as e:  # unexpected bug: report it to the model instead of failing the chat
        logger.exception("[CCC Chat] %s crashed", name)
        return {"ok": False, "text": f"Internal error: {e}", "count": None}
    if len(text) > MAX_CHAT_TEXT:
        text = text[:MAX_CHAT_TEXT] + f"\n... [truncated: {len(text) - MAX_CHAT_TEXT} more characters]"
    return {"ok": True, "text": text, "count": count}
