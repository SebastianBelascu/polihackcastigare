"""Explicit deployment command to initialize the SDK-managed LangGraph checkpoint schema."""

import asyncio
import sys

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.core.config import settings


async def setup():
    async with AsyncPostgresSaver.from_conn_string(settings().checkpoint_database_url) as saver:
        await saver.setup()
        # Checkpoint payloads contain private workflow data and must not be exposed via PostgREST.
        async with saver.conn.cursor() as cursor:
            for table in ("checkpoints", "checkpoint_blobs", "checkpoint_writes", "checkpoint_migrations"):
                await cursor.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")


if __name__ == "__main__":
    loop_factory = asyncio.SelectorEventLoop if sys.platform == "win32" else None
    asyncio.run(setup(), loop_factory=loop_factory)
