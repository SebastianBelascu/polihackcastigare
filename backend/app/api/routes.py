"""Public API router and service identity endpoints."""

from fastapi import APIRouter

from app.api import access, assets, commerce, design, production, workflows
from app.api.common import AUTH
from app.core.security import Actor

router = APIRouter()


@router.get("/health")
def health():
    return {"status": "ok", "service": "furniture-backend"}


@router.get("/me")
def me(actor: Actor = AUTH):
    return {"user_id": actor.id, "roles": sorted(actor.roles)}



for feature in (design, workflows, commerce, production, access, assets):
    router.include_router(feature.router)
