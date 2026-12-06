"""SQLAlchemy sessions and database types shared by migrations and domain services."""

import os
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import JSON, DateTime, Uuid, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from app.core.config import pooled_url, settings, transaction_pooled


def now() -> datetime:
    return datetime.now(timezone.utc)


def uid() -> str:
    return str(uuid4())


class Base(DeclarativeBase):
    pass


class Identity:
    # Native PostgreSQL UUIDs remain string-valued in Python and portable in SQLite tests.
    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True, default=uid)


class Created:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


Json = JSON().with_variant(JSONB(), "postgresql")


def pool_options(url: str) -> dict:
    """A small pool per process: the hosted pooler (Supabase, session mode) allows 15 clients in
    all, shared by the API, its checkpointer and the three agent processes. A request that finds
    the pool busy waits for a connection instead of opening one more and being refused."""
    if not url.startswith("postgresql"):
        return {}
    # The wait is short: these sessions are synchronous, so a long wait inside an async route
    # would stop the whole server, not just one request.
    return {"pool_size": int(os.getenv("DB_POOL_SIZE", "5")),
            "max_overflow": int(os.getenv("DB_MAX_OVERFLOW", "4")),
            "pool_timeout": 10, "pool_recycle": 300}


DATABASE_URL = pooled_url(settings().database_url)
engine = create_engine(
    DATABASE_URL, pool_pre_ping=True, **pool_options(DATABASE_URL),
    # Behind a transaction pooler each statement may reach another server connection.
    **({"connect_args": {"prepare_threshold": None}} if transaction_pooled(DATABASE_URL) else {}))
SessionLocal = sessionmaker(engine, expire_on_commit=False)


def session_dependency():
    with SessionLocal() as session:
        yield session
