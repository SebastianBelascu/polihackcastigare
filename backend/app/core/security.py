"""Supabase JWT verification and project-scoped role checks at trusted boundaries."""

import hmac

from dataclasses import dataclass
from functools import lru_cache
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.database.session import session_dependency
from app.database.models import Project, ProjectMember, Role, User, UserRole

bearer = HTTPBearer()


def valid_service_credentials(authorization: str) -> bool:
    """Constant-time check of the internal service bearer token (API /mcp and agent servers)."""
    expected = settings().service_token
    if not expected:
        return False
    supplied = authorization.encode("latin-1", errors="replace")
    return hmac.compare_digest(supplied, f"Bearer {expected}".encode())


@dataclass(frozen=True)
class Actor:
    id: str
    roles: frozenset[str] = frozenset()


def actor_from_db(db: Session, user_id: str) -> Actor:
    roles = db.scalars(select(Role.name).join(UserRole, UserRole.role_id == Role.id)
                       .where(UserRole.user_id == user_id)).all()
    return Actor(user_id, frozenset(roles))


@lru_cache
def jwks_client():
    return jwt.PyJWKClient(settings().supabase_url.rstrip("/") + "/auth/v1/.well-known/jwks.json")


def current_actor(credentials: HTTPAuthorizationCredentials = Depends(bearer),
                  db: Session = Depends(session_dependency)) -> Actor:
    if not settings().supabase_url:
        raise HTTPException(503, "Supabase Auth is not configured")
    try:
        key = jwks_client().get_signing_key_from_jwt(credentials.credentials)
        claims = jwt.decode(credentials.credentials, key.key, algorithms=["ES256", "RS256"],
                            audience="authenticated",
                            issuer=settings().supabase_url.rstrip("/") + "/auth/v1",
                            options={"require": ["exp", "sub", "iss", "aud"]},
                            # tolerate small clock skew with Supabase Auth: a freshly issued token
                            # otherwise fails as "not yet valid (iat)" on a host whose clock lags.
                            leeway=30)
        user_id = str(UUID(claims["sub"]))
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise HTTPException(401, "Invalid or expired access token") from exc
    # Only signed identity/profile data are accepted. Roles always come from our database.
    if not db.get(User, user_id):
        db.add(User(id=user_id, email=claims.get("email") or f"{user_id}@auth.local",
                    name=claims.get("user_metadata", {}).get("name", "")))
        db.commit()
    return actor_from_db(db, user_id)


def project_access(db: Session, actor: Actor, project_id: str,
                   required_roles: set[str] | None = None) -> Project:
    project = db.get(Project, project_id)
    if project is None:
        raise HTTPException(404, "Project not found")
    member_roles = set(db.scalars(
        select(Role.name).join(ProjectMember, ProjectMember.role_id == Role.id)
        .where(ProjectMember.project_id == project_id, ProjectMember.user_id == actor.id)
    ).all())
    admin = "admin" in actor.roles
    if not admin and project.user_id != actor.id and not member_roles:
        raise HTTPException(404, "Project not found")
    if required_roles and not admin and not member_roles.intersection(required_roles):
        raise HTTPException(403, "This operation requires an authorized project staff role")
    return project
