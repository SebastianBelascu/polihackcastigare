"""Project snapshots, geometry updates and version history."""

from uuid import UUID

from fastapi import APIRouter, HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB, record_dict
from app.core.security import Actor, project_access
from app.database.models import (
    DesignCandidate,
    Project,
    ProjectMember,
    ProjectVersion,
)
from app.domain.schemas import (
    AddFurniture,
    ComponentEdit,
    CreateProject,
    RequirementsUpdate,
    Restore,
    RoomUpdate,
    Snapshot,
)
from app.services.projects import (
    candidate,
    commit,
    create_project,
    exact_version,
    materials_map,
    propose_add,
    propose_edit,
    public_snapshot,
)

router = APIRouter()


@router.get("/projects")
def list_projects(actor: Actor = AUTH, db: Session = DB):
    query = select(Project)
    if "admin" not in actor.roles:
        member_ids = select(ProjectMember.project_id).where(ProjectMember.user_id == actor.id)
        query = query.where(or_(Project.user_id == actor.id, Project.id.in_(member_ids)))
    return [record_dict(p) for p in db.scalars(query.order_by(Project.updated_at.desc()))]


@router.post("/projects", status_code=201)
def new_project(body: CreateProject, actor: Actor = AUTH, db: Session = DB):
    project = create_project(db, actor, body.name, Snapshot(requirements=body.requirements))
    return public_snapshot(db, actor, project.id)


@router.get("/projects/{project_id}")
def get_project(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    return public_snapshot(db, actor, str(project_id))


@router.get("/materials")
def catalog(actor: Actor = AUTH, db: Session = DB):
    return list(materials_map(db).values())


def apply_candidate(db, actor, record, description):
    if record.status == "invalid":
        from app.database.models import ValidationResult
        validation = db.scalar(select(ValidationResult).where(ValidationResult.candidate_id == record.id))
        raise HTTPException(422, {"candidate_id": record.id, "issues": validation.issues})
    commit(db, actor, record.id, description)
    return public_snapshot(db, actor, record.project_id)


@router.post("/projects/{project_id}/furniture")
def add_furniture(project_id: UUID, body: AddFurniture, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    record = propose_add(db, actor, str(project_id), str(body.expected_version_id),
                         body.parameters.model_dump(mode="json"), body.position_mm, body.idempotency_key,
                         body.furniture_type)
    return apply_candidate(db, actor, record, "Furniture added")


@router.patch("/projects/{project_id}/components/{component_id}")
def edit_component(project_id: UUID, component_id: UUID, body: ComponentEdit,
                    actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    changes = body.model_dump(mode="json", exclude_none=True,
                               exclude={"expected_version_id", "idempotency_key"})
    record = propose_edit(db, actor, str(project_id), str(body.expected_version_id),
                          [str(component_id)], changes, body.idempotency_key)
    return apply_candidate(db, actor, record, f"Component {component_id} modified")


@router.post("/projects/{project_id}/room/confirm")
def update_room(project_id: UUID, body: RoomUpdate, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    snapshot = Snapshot.model_validate(exact_version(db, str(project_id), str(body.expected_version_id)).snapshot)
    snapshot.room = body.room
    record = candidate(db, actor, str(project_id), str(body.expected_version_id), snapshot, body.idempotency_key)
    return apply_candidate(db, actor, record, "Room measurements updated")


@router.patch("/projects/{project_id}/requirements")
def update_requirements(project_id: UUID, body: RequirementsUpdate,
                         actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    snapshot = Snapshot.model_validate(exact_version(db, str(project_id), str(body.expected_version_id)).snapshot)
    snapshot.requirements = body.requirements
    record = candidate(db, actor, str(project_id), str(body.expected_version_id), snapshot, body.idempotency_key)
    return apply_candidate(db, actor, record, "Requirements updated")


@router.get("/projects/{project_id}/versions")
def versions(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    return [record_dict(v, {"snapshot"}) for v in db.scalars(select(ProjectVersion).where(
        ProjectVersion.project_id == str(project_id)).order_by(ProjectVersion.version_number.desc()))]


@router.get("/projects/{project_id}/versions/{version_id}")
def version_snapshot(project_id: UUID, version_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    return record_dict(exact_version(db, str(project_id), str(version_id)))


@router.post("/projects/{project_id}/versions/restore")
def restore(project_id: UUID, body: Restore, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    target = exact_version(db, str(project_id), str(body.target_version_id))
    record = candidate(db, actor, str(project_id), str(body.expected_version_id),
                       Snapshot.model_validate(target.snapshot), body.idempotency_key)
    commit(db, actor, record.id, f"Restored version {target.version_number}", restored_from=target.id)
    return public_snapshot(db, actor, str(project_id))


@router.get("/projects/{project_id}/candidates/{candidate_id}")
def preview_candidate(project_id: UUID, candidate_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    record = db.get(DesignCandidate, str(candidate_id))
    if not record or record.project_id != str(project_id):
        raise HTTPException(404, "Candidate not found")
    return {"candidate_id": record.id, "base_version_id": record.base_version_id,
            "snapshot": record.proposed_snapshot, "status": record.status}
