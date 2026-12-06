"""Opt-in PostgreSQL concurrency tests in a disposable schema, never in production tables."""

import os
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

from app.database.session import uid
from app.database.models import AIQuota, Base, User
from app.core.security import Actor
from app.cli.seed import seed
from app.services.quota import reserve
from test_quota import agent_execution


@pytest.mark.skipif(not os.environ.get("TEST_POSTGRES_URL"), reason="TEST_POSTGRES_URL is not set")
def test_concurrent_reservations_cannot_exceed_quota(monkeypatch):
    from app.services import quota
    url = os.environ["TEST_POSTGRES_URL"]
    schema = "test_furniture_" + uid().replace("-", "")
    control = create_engine(url)
    with control.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(url, connect_args={"options": f"-csearch_path={schema}"}, pool_size=10)
    try:
        Base.metadata.create_all(engine)
        factory = sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(quota, "SessionLocal", factory)
        with factory() as db:
            seed(db)
            user = User(id=uid(), email="concurrency@example.com")
            db.add(user)
            db.commit()
            project, run = agent_execution(db, Actor(user.id))
            quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project.id))
            quota.limit_tokens = 1000
            db.commit()
            project_id, run_id = project.id, run.id

        def attempt(_):
            try:
                reserve(project_id, run_id, "test", 300)
                return True
            except HTTPException as exc:
                assert exc.status_code == 429
                return False

        with ThreadPoolExecutor(max_workers=10) as pool:
            outcomes = list(pool.map(attempt, range(10)))
        assert sum(outcomes) == 3
        with factory() as db:
            quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project_id))
            assert quota.reserved_tokens == 900 and quota.used_tokens == 0
    finally:
        engine.dispose()
        with control.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        control.dispose()
