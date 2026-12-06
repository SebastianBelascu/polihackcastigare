"""LangChain middleware: AI quota around every model call, plus a step-by-step trace in the log.

Before each model call the token cost is reserved (conservative estimate) and settled afterwards
with the provider's real usage, exactly like the previous hand-written loop. The run must still be
active: if the client left or the workflow failed, the agent stops instead of spending tokens.
"""

import json
import logging
import time

import tiktoken
from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import AIMessage
from langchain_core.utils.function_calling import convert_to_openai_tool

from app.agents.tools import AgentStopped
from app.core.config import settings
from app.database.models import AgentRun
from app.database.session import SessionLocal
from app.services.quota import reserve, settle

_encoding = tiktoken.get_encoding("o200k_base")
O200K_MODELS = ("gpt-4o", "gpt-4.1", "gpt-5", "o1", "o3", "o4")


def short(value, limit: int = 220) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit] + "…"


def ensure_running(agent_run_id: str):
    with SessionLocal() as db:
        run = db.get(AgentRun, agent_run_id)
        if not run or run.status != "running":
            raise AgentStopped("Agent run is no longer active")


class QuotaAndTrace(AgentMiddleware):
    def __init__(self, agent: str, grant: dict, model_name: str, progress=None):
        super().__init__()
        self.agent, self.grant, self.model_name = agent, grant, model_name
        self.log = logging.getLogger(f"agent.{agent}")
        self.step = 0
        # Each tool call and its outcome is reported to the A2A task as a status update.
        self.progress = progress

    async def _report(self, data: dict):
        if not self.progress:
            return
        try:
            await self.progress(data)
        except Exception:
            # Progress is informative: a lost update must never stop the agent.
            self.log.debug("[%s] progress update dropped", self.agent, exc_info=True)

    def _estimate(self, request) -> int:
        messages = [m.model_dump(exclude_none=True) for m in request.messages]
        system = request.system_message.content if request.system_message else ""
        tools = [convert_to_openai_tool(t) for t in request.tools if not isinstance(t, dict)]
        serialized = json.dumps([system, messages, tools], ensure_ascii=False, default=str)
        tokens = len(_encoding.encode(serialized))
        if self.model_name.startswith(O200K_MODELS):
            # o200k is these models' own tokenizer: the count is exact up to message framing.
            return int(tokens * 1.1) + 1024
        # Unknown tokenizer: the UTF-8 byte length is a safe upper bound.
        return max(tokens, len(serialized.encode("utf-8"))) + 1024

    async def awrap_model_call(self, request, handler):
        self.step += 1
        ensure_running(self.grant["agent_run_id"])
        log_id = reserve(self.grant["project_id"], self.grant["agent_run_id"], self.model_name,
                         self._estimate(request) + settings().max_output_tokens)
        started = time.monotonic()
        try:
            response = await handler(request)
        except BaseException:
            settle(log_id, None, None)
            raise
        elapsed = time.monotonic() - started
        ai = next((m for m in reversed(response.result) if isinstance(m, AIMessage)), None)
        usage = ai.usage_metadata if ai else None
        settle(log_id, usage["input_tokens"] if usage else None,
               usage["output_tokens"] if usage else None)
        tokens = f"{usage['input_tokens']} in / {usage['output_tokens']} out" if usage else "?"
        if ai and ai.tool_calls:
            for call in ai.tool_calls:
                self.log.info("[%s] pas %d · model → %s %s", self.agent, self.step, call["name"],
                              short(call["args"]))
                await self._report({"kind": "tool_call", "id": call["id"], "name": call["name"],
                                    "args": short(call["args"], 400)})
        else:
            self.log.info("[%s] pas %d · model → răspuns final", self.agent, self.step)
        self.log.info("[%s] pas %d · tokeni %s · %.1f s", self.agent, self.step, tokens, elapsed)
        return response

    async def awrap_tool_call(self, request, handler):
        started = time.monotonic()
        result = await handler(request)
        elapsed = time.monotonic() - started
        name = request.tool_call["name"]
        status = getattr(result, "status", "success")
        mark = "←" if status == "success" else "← EROARE"
        self.log.info("[%s] %s %s (%.1f s) %s", self.agent, mark, name, elapsed,
                      short(getattr(result, "content", result)))
        # Only the outcome is public; the raw tool output stays inside the agent.
        await self._report({"kind": "tool_result", "id": request.tool_call["id"], "name": name,
                            "status": "success" if status == "success" else "error"})
        return result
