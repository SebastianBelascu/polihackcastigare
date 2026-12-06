"""SQLAlchemy sessions and database types shared by migrations and domain services."""

from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import JSON, DateTime, Uuid, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from app.core.config import settings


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
engine = create_engine(settings().database_url, pool_pre_ping=True)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


def session_dependency():
    with SessionLocal() as session:
        yield session
