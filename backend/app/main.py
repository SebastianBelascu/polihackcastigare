"""FastAPI composition root for the public API, LangGraph and private MCP transport."""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from sqlalchemy.exc import IntegrityError

from app.api.routes import router
from app.core.config import settings
from app.core.internal_auth import protect_internal_routes
from app.protocols.mcp import mcp
from app.workflows.graph import build_graph
from app.api.administration import router as administration_router
from app.api.operations import router as operations_router
from app.api.logistics import router as logistics_router
from app.api.alternatives import router as alternatives_router


@asynccontextmanager
async def lifespan(app):
    # Migrations/checkpointer setup run explicitly as deployment commands, not on each worker.
    async with AsyncPostgresSaver.from_conn_string(settings().checkpoint_database_url) as saver:
        app.state.graph = build_graph(saver)
        async with mcp.session_manager.run():
            yield


def create_app() -> FastAPI:
    app = FastAPI(title="AI Furniture Manufacturing Platform", version="1.0.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=settings().cors_origins,
                       allow_credentials=True, allow_methods=["GET", "POST", "PATCH"],
                       allow_headers=["Authorization", "Content-Type", "Accept"])

    protect_internal_routes(app, "/mcp")

    @app.exception_handler(IntegrityError)
    async def conflict(request, exc):
        return JSONResponse({"detail": "Conflicting or invalid database operation"}, status_code=409)

    app.include_router(router)
    app.include_router(administration_router)
    app.include_router(operations_router)
    app.include_router(logistics_router)
    app.include_router(alternatives_router)
    app.mount("/mcp", mcp.streamable_http_app())
    app.mount("/material-swatches", StaticFiles(directory=Path(__file__).parent / "static" / "material-swatches"))
    return app


app = create_app()
