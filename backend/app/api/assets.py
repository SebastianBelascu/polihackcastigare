"""Upload validation and private asset downloads."""

from uuid import UUID

from fastapi import APIRouter, HTTPException, UploadFile
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB
from app.core.security import Actor, project_access
from app.database.models import (
    Asset,
)
from app.services.documents import signed_url, store_asset

router = APIRouter()


@router.post("/projects/{project_id}/assets")
async def upload_asset(project_id: UUID, file: UploadFile, actor: Actor = AUTH, db: Session = DB):
    project = project_access(db, actor, str(project_id))
    content = await file.read(20*1024*1024 + 1)
    if len(content) > 20*1024*1024:
        raise HTTPException(413, "Maximum asset size is 20 MiB")
    if file.content_type not in {"image/jpeg", "image/png", "application/pdf", "model/gltf-binary"}:
        raise HTTPException(415, "Unsupported asset type")
    if file.content_type == "application/pdf" and not content.startswith(b"%PDF-"):
        raise HTTPException(422, "Invalid PDF header")
    if file.content_type == "model/gltf-binary":
        import struct
        if (len(content) < 12 or content[:4] != b"glTF"
                or struct.unpack_from("<II", content, 4) != (2, len(content))):
            raise HTTPException(422, "Invalid binary glTF header")
    if file.content_type.startswith("image/"):
        from io import BytesIO

        from PIL import Image, UnidentifiedImageError
        try:
            with Image.open(BytesIO(content)) as image:
                image.verify()
        except (UnidentifiedImageError, OSError) as exc:
            raise HTTPException(422, "Invalid image") from exc
    asset = await store_asset(db, project.id, project.current_version_id, "upload", file.content_type, content)
    db.commit()
    return {"asset_id": asset.id, "type": asset.type, "file_size": asset.file_size}


@router.get("/assets/{asset_id}/download")
async def download_asset(asset_id: UUID, actor: Actor = AUTH, db: Session = DB):
    asset = db.get(Asset, str(asset_id))
    if not asset:
        raise HTTPException(404, "Asset not found")
    project_access(db, actor, asset.project_id)
    if asset.type not in {"upload", "quote", "order_confirmation"}:
        project_access(db, actor, asset.project_id, {"technical", "designer"})
    return {"url": await signed_url(asset), "expires_in": 300}
