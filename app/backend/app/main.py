"""FastAPI composition root: PostgreSQL checkpoints, LangGraph (A2A client) and private MCP transport.

The agents are separate A2A server processes (app/agents/server.py); see app/cli/dev.py."""

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool
from sqlalchemy.exc import IntegrityError

from app.api.routes import router
from app.core.config import pooled_url, settings
from app.core.security import valid_service_credentials
from app.protocols.mcp import mcp
from app.workflows.graph import build_graph
from app.api.administration import router as administration_router
from app.api.operations import router as operations_router
from app.api.logistics import router as logistics_router
from app.api.alternatives import router as alternatives_router
from app.api.backoffice import router as backoffice_router
from app.api.plan_vision import router as plan_vision_router


@asynccontextmanager
async def lifespan(app):
    # Migrations/checkpointer setup run explicitly as deployment commands, not on each worker.
    # A pool, not one connection: hosted Postgres (Supabase pooler) drops idle connections, and a
    # single dropped connection would fail every agent run until restart. check= tests each
    # connection before handing it out and replaces a dead one.
    async with AsyncConnectionPool(
        pooled_url(settings().checkpoint_database_url), min_size=1, max_size=3, open=False,
        check=AsyncConnectionPool.check_connection, max_idle=120,
        kwargs={"autocommit": True, "prepare_threshold": None, "row_factory": dict_row},
    ) as pool:
        saver = AsyncPostgresSaver(pool)
        app.state.graph = build_graph(saver)
        async with mcp.session_manager.run():
            yield


def create_app() -> FastAPI:
    app = FastAPI(title="AI Furniture Manufacturing Platform", version="1.0.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=settings().cors_origins,
                       allow_credentials=True, allow_methods=["GET", "POST", "PATCH"],
                       allow_headers=["Authorization", "Content-Type", "Accept"])

    @app.middleware("http")
    async def internal_auth(request: Request, call_next):
        if request.url.path.startswith(("/internal/", "/mcp")):
            if not valid_service_credentials(request.headers.get("authorization", "")):
                return JSONResponse({"detail": "Invalid service credentials"}, status_code=401)
        return await call_next(request)

    @app.exception_handler(IntegrityError)
    async def conflict(request, exc):
        return JSONResponse({"detail": "Conflicting or invalid database operation"}, status_code=409)

    app.include_router(router)
    app.include_router(administration_router)
    app.include_router(operations_router)
    app.include_router(logistics_router)
    app.include_router(alternatives_router)
    app.include_router(backoffice_router)
    app.include_router(plan_vision_router)
    app.mount("/mcp", mcp.streamable_http_app())
    return app


app = create_app()
