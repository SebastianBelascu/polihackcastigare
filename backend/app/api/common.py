"""Dependencies and response serialization shared by the API routers."""

from fastapi import Depends

from app.core.security import current_actor
from app.database.session import session_dependency

AUTH = Depends(current_actor)
DB = Depends(session_dependency)


def record_dict(record, exclude=()) -> dict:
    return {col.key: getattr(record, col.key) for col in record.__table__.columns
            if col.key not in exclude}

