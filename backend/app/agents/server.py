"""Uvicorn application factory for a single furniture agent."""

from fastapi import FastAPI

from app.agents.executors import PROMPTS, mount_agent
from app.core.config import settings
from app.core.internal_auth import protect_internal_routes


def create_agent_app() -> FastAPI:
    role = settings().agent_role
    if role not in PROMPTS:
        raise ValueError(f"Set AGENT_ROLE to one of: {', '.join(PROMPTS)}")

    app = FastAPI(title=f"Furniture agent: {role}")
    protect_internal_routes(app, "/internal/agents")

    @app.get("/health")
    async def health():
        return {"status": "ok", "agent": role}

    mount_agent(app, role)
    return app
