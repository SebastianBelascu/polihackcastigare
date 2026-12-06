"""MCP tools exposed to a LangChain agent, with the execution grant injected outside the LLM.

Each agent sees only the tools in its TOOL_RIGHTS, described by the schema the MCP server
publishes, minus `execution_token`: the short-lived grant is added to every call here and never
enters the conversation, the model output or the public event stream.
"""

import json
from copy import deepcopy

from langchain_core.tools import StructuredTool, ToolException
from mcp import ClientSession

from app.protocols.grants import TOOL_RIGHTS


class AgentStopped(RuntimeError):
    """The workflow run ended (client left, timeout, cancellation): stop instead of spending tokens."""


def _content(result) -> str:
    if result.structuredContent is not None:
        data = result.structuredContent
        # FastMCP wraps non-object returns as {"result": ...}
        if isinstance(data, dict) and set(data) == {"result"}:
            data = data["result"]
        return json.dumps(data, ensure_ascii=False, default=str)
    return "\n".join(getattr(part, "text", "") for part in result.content)


async def mcp_tools(session: ClientSession, agent: str, execution_token: str) -> list[StructuredTool]:
    listed = await session.list_tools()
    tools = []
    for tool in listed.tools:
        if tool.name not in TOOL_RIGHTS[agent]:
            continue
        schema = deepcopy(tool.inputSchema)
        schema.get("properties", {}).pop("execution_token", None)
        schema["required"] = [x for x in schema.get("required", []) if x != "execution_token"]

        def make(name: str):
            async def call(**arguments) -> str:
                result = await session.call_tool(name, {**arguments, "execution_token": execution_token})
                text = _content(result)
                if result.isError:
                    if "no longer active" in text:
                        raise AgentStopped(f"{name}: agent run is no longer active")
                    # Returned to the model as the tool result, so it can correct itself.
                    raise ToolException(text)
                return text
            return call

        tools.append(StructuredTool(
            name=tool.name, description=tool.description or tool.name, args_schema=schema,
            coroutine=make(tool.name), handle_tool_error=True))
    return tools
