"""Built-in MCP (Model Context Protocol) server for Comic Creator.

The endpoint is POST /ccc/mcp on ComfyUI's own server (Streamable HTTP, JSON responses only,
no sessions). It is off by default and always requires the bearer token shown in the
Settings tab. Modeled on ComfyUI-Workflow-Studio's built-in MCP server.
"""
