"""One furniture agent as a standalone A2A server.

    python -m app.agents.server design                    # http://127.0.0.1:8101
    python -m app.agents.server pricing                   # http://127.0.0.1:8102
    python -m app.agents.server documentation_execution   # http://127.0.0.1:8103

The server only publishes its Agent Card and waits: work starts when LangGraph (the A2A client in
the API) sends a message, and each request gets its own model client and MCP session.
Only callers holding the internal service token can reach it.
"""

import logging
import sys
from urllib.parse import urlparse

from a2a.server.apps import A2AFastAPIApplication
from a2a.server.request_handlers import DefaultRequestHandler
from a2a.types import AgentCapabilities, AgentCard, AgentSkill
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.agents.executors import PROMPTS, FurnitureExecutor, PersistentTaskStore
from app.core.config import AGENT_URL_FIELDS, agent_url
from app.core.security import valid_service_credentials

CARD_PATH = "/.well-known/agent-card.json"


def agent_card(agent: str) -> AgentCard:
    return AgentCard(
        name=agent, description=PROMPTS[agent].split(".")[0], url=agent_url(agent),
        version="2.0.0", capabilities=AgentCapabilities(streaming=False),
        default_input_modes=["text/plain"], default_output_modes=["application/json"],
        skills=[AgentSkill(id=agent, name=agent, description=PROMPTS[agent], tags=["furniture"])],
    )


def create_agent_app(agent: str) -> FastAPI:
    if agent not in AGENT_URL_FIELDS:
        raise ValueError(f"Unknown agent {agent!r}; expected one of {sorted(AGENT_URL_FIELDS)}")
    app = FastAPI(title=f"{agent} agent (A2A)", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def internal_auth(request: Request, call_next):
        if request.url.path != "/health" and not valid_service_credentials(
                request.headers.get("authorization", "")):
            return JSONResponse({"detail": "Invalid service credentials"}, status_code=401)
        return await call_next(request)

    @app.get("/health")
    def health():
        return {"agent": agent, "status": "ok"}

    handler = DefaultRequestHandler(FurnitureExecutor(agent), PersistentTaskStore())
    A2AFastAPIApplication(agent_card(agent), handler).add_routes_to_app(
        app, agent_card_url=CARD_PATH, rpc_url="/",
        extended_agent_card_url="/agent/authenticatedExtendedCard")
    return app


def main():
    import uvicorn

    from app.cli.dev import load_env

    load_env()
    agent = sys.argv[1] if len(sys.argv) > 1 else ""
    if agent not in AGENT_URL_FIELDS:
        sys.exit(f"usage: python -m app.agents.server {{{'|'.join(AGENT_URL_FIELDS)}}}")
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    for noisy in ("httpx", "mcp.client.streamable_http"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    url = urlparse(agent_url(agent))
    uvicorn.run(create_agent_app(agent), host=url.hostname or "127.0.0.1", port=url.port or 80,
                log_level="warning")


if __name__ == "__main__":
    main()
