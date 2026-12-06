"""Documentation packages and technical approvals."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB, record_dict
from app.core.security import Actor, project_access
from app.database.models import (
    DocumentationPackage,
    Order,
    Payment,
    ProductionFile,
    ProductionJob,
    TechnicalReview,
)
from app.database.session import now, uid
from app.domain.schemas import (
    BlockerResolutionInput,
    Contract,
    ReviewInput,
)
from app.services.commercial import order_details
from app.services.documents import open_blockers

router = APIRouter()


@router.get("/orders/{order_id}/documents")
def order_documents(order_id: UUID, actor: Actor = AUTH, db: Session = DB):
    ctx = order_details(db, actor, str(order_id))
    project_access(db, actor, ctx["version"].project_id, {"technical", "designer"})
    packages = db.scalars(select(DocumentationPackage).where(DocumentationPackage.order_id == str(order_id))).all()
    return [{**record_dict(p), "files": [record_dict(f) for f in db.scalars(select(ProductionFile)
             .where(ProductionFile.package_id == p.id))]} for p in packages]


@router.post("/documentation/{package_id}/review")
def technical_review(package_id: UUID, body: ReviewInput, actor: Actor = AUTH, db: Session = DB):
    package, _ = lock_technical_package(db, actor, package_id)
    db.scalar(select(Order.id).where(Order.id == package.order_id).with_for_update())
    if production_job(db, package.order_id):
        raise HTTPException(409, "Production has already been authorized for this order")
    if body.decision == "approved" and open_blockers(package.manifest):
        raise HTTPException(422, "Resolve manufacturing blockers before technical approval")
    db.add(TechnicalReview(package_id=package.id, reviewer_id=actor.id,
                            decision=body.decision, comments=body.comments))
    package.status = body.decision
    db.commit()
    return record_dict(package)


@router.post("/documentation/{package_id}/blockers/resolve")
def resolve_blocker(package_id: UUID, body: BlockerResolutionInput, actor: Actor = AUTH,
                    db: Session = DB):
    """A technician confirms they checked one manufacturing blocker by hand (e.g. defined the
    hardware drilling and joint tolerances). The note is kept with the package as evidence."""
    package, _ = lock_technical_package(db, actor, package_id)
    if package.status != "preliminary":
        raise HTTPException(409, "Only a package awaiting technical review can change")
    if body.blocker not in package.manifest.get("blockers", []):
        raise HTTPException(404, "Blocker not found in this package")
    if body.blocker in open_blockers(package.manifest):
        resolution = {"blocker": body.blocker, "note": body.note.strip(),
                      "resolved_by": actor.id, "resolved_at": now().isoformat()}
        # Reassign: the JSON column does not track in-place mutation.
        package.manifest = {**package.manifest,
                            "resolutions": [*package.manifest.get("resolutions", []), resolution]}
        db.commit()
    return {**record_dict(package), "open_blockers": open_blockers(package.manifest)}


def lock_technical_package(db: Session, actor: Actor, package_id: UUID):
    package = db.scalar(select(DocumentationPackage).where(
        DocumentationPackage.id == str(package_id)).with_for_update())
    if not package:
        raise HTTPException(404, "Package not found")
    ctx = order_details(db, actor, package.order_id)
    project_access(db, actor, ctx["version"].project_id, {"technical"})
    return package, ctx


def production_job(db: Session, order_id: str) -> ProductionJob | None:
    return db.scalar(select(ProductionJob).where(ProductionJob.order_id == order_id)
                     .order_by(ProductionJob.created_at, ProductionJob.id).limit(1))


class ReleaseInput(Contract):
    authorized: Literal[True]


@router.post("/documentation/{package_id}/release")
def release_production(package_id: UUID, body: ReleaseInput, actor: Actor = AUTH, db: Session = DB):
    package, ctx = lock_technical_package(db, actor, package_id)
    db.scalar(select(Order.id).where(Order.id == package.order_id).with_for_update())
    prior = db.scalar(select(ProductionJob).where(ProductionJob.package_id == package.id))
    if prior:
        return {"production_job_id": prior.id, "status": prior.status}
    if production_job(db, package.order_id):
        raise HTTPException(409, "Production has already been authorized for this order")
    review = db.scalar(select(TechnicalReview).where(TechnicalReview.package_id == package.id)
                       .order_by(TechnicalReview.created_at.desc()))
    if (package.status != "approved" or open_blockers(package.manifest)
            or not review or review.decision != "approved"):
        raise HTTPException(422, "Exact package must have a valid technical approval without blockers")
    paid = db.scalar(select(func.coalesce(func.sum(Payment.amount_minor), 0)).where(
        Payment.order_id == package.order_id, Payment.status == "confirmed",
        Payment.currency == ctx["order"].currency))
    if paid < ctx["order"].deposit_required_minor:
        raise HTTPException(422, "Required payment has not been verified")
    job = ProductionJob(id=uid(), order_id=package.order_id, package_id=package.id,
                        input_snapshot={"version_id": ctx["version"].id,
                                        "snapshot": ctx["version"].snapshot,
                                        "manifest": package.manifest},
                        authorized_by=actor.id, authorized_at=now())
    db.add(job)
    ctx["order"].status = "production_authorized"
    db.commit()
    return {"production_job_id": job.id, "status": job.status, "machine_started": False}
