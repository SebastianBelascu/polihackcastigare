"""Alembic environment using the same metadata and credentials as the application."""

from alembic import context
from sqlalchemy import create_engine, pool

from app.core.config import settings
from app.database.models import Base

target_metadata = Base.metadata

if context.is_offline_mode():
    context.configure(url=settings().database_url, target_metadata=target_metadata,
                      literal_binds=True, dialect_opts={"paramstyle": "named"})
    with context.begin_transaction():
        context.run_migrations()
else:
    engine = create_engine(settings().database_url, poolclass=pool.NullPool)
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata,
                          include_object=lambda obj, name, kind, reflected, compare:
                          not (kind == "table" and reflected and compare is None))
        with context.begin_transaction():
            context.run_migrations()
