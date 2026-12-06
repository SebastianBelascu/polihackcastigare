"""Isolated database fixtures; no test mutates the configured Supabase database."""

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database.session import uid
from app.database.models import Base, User
from app.core.security import Actor
from app.cli.seed import seed


@pytest.fixture
def session_factory(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)

    @event.listens_for(engine, "connect")
    def foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    # Patch each imported factory: external boundaries and graph nodes use their own sessions.
    from app.database import session as database_session
    from app.agents import executors, middleware
    from app.api import workflows
    from app.services import quota
    from app.protocols import mcp
    from app.workflows import graph
    for module in (database_session, executors, middleware, workflows, quota, mcp, graph):
        monkeypatch.setattr(module, "SessionLocal", factory)
    with factory() as db:
        seed(db)
    yield factory
    engine.dispose()


@pytest.fixture
def db(session_factory):
    with session_factory() as session:
        yield session


@pytest.fixture
def actor(db):
    user = User(id=uid(), email="client@example.com", name="Test client")
    db.add(user)
    db.commit()
    return Actor(user.id)
