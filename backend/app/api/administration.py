"""Admin catalog management and staff workspaces with explicit authorization and validation."""

from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import ConfigDict, ValidationError, create_model
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB, record_dict
from app.core.security import Actor, project_access
from app.database.models import (
    Accessory,
    AIAccessRequest,
    AIQuota,
    ConstructionRule,
    Inventory,
    LaborRate,
    MachineCapability,
    MachineRate,
    Material,
    MaterialRemnant,
    PriceEstimate,
    PricingAssessment,
    PricingRule,
    ProjectMember,
    ProjectVersion,
    Role,
    ShippingProvider,
    Supplier,
    SupplierOffer,
    User,
    UserRole,
)
from app.database.session import uid
from app.domain.schemas import Contract

router = APIRouter()
RESOURCES = {
    "materials": Material, "suppliers": Supplier, "supplier_offers": SupplierOffer,
    "accessories": Accessory, "inventory": Inventory, "material_remnants": MaterialRemnant,
    "construction_rules": ConstructionRule, "pricing_rules": PricingRule,
    "machine_capabilities": MachineCapability, "labor_rates": LaborRate,
    "machine_rates": MachineRate, "shipping_providers": ShippingProvider,
}


def require_admin(actor):
    """Verifică dacă utilizatorul autentificat are rolul global `admin`.

    Ridică HTTP 403 când rolul lipsește. Rutele administrative apelează
    verificarea înainte de a citi sau modifica datele.
    """
    if "admin" not in actor.roles:
        raise HTTPException(403, "Administrator role required")


@router.get("/admin/catalog/{resource}")
def list_catalog(resource: str, actor: Actor = AUTH, db: Session = DB):
    """Returnează cel mult 500 de înregistrări din resursa de catalog cerută.

    `resource` este cheia resursei din `RESOURCES`, de exemplu `materials`
    sau `pricing_rules`. Rezultatul conține coloanele serializate ale fiecărei
    înregistrări. Accesul cere rolul global `admin` (403), iar o resursă
    necunoscută primește 404.
    """
    require_admin(actor)
    if resource not in RESOURCES:
        raise HTTPException(404, "Unknown catalog resource")
    return [record_dict(row) for row in db.scalars(select(RESOURCES[resource]).limit(500))]


@router.post("/admin/catalog/{resource}", status_code=201)
def add_catalog(resource: str, body: dict, actor: Actor = AUTH, db: Session = DB):
    """Inserează în catalog o înregistrare validată și o returnează cu HTTP 201.

    `resource` selectează modelul din `RESOURCES`. Câmpurile din `body`
    sunt validate după coloanele modelului. Serverul generează identificatorul
    și, pentru regulile de construcție, salvează administratorul care le-a aprobat.
    Regulile de construcție cer limite numerice coerente. Regulile de preț
    cer tarifele obligatorii, sume întregi pentru câmpurile în bani mărunți
    și un raport de avans între 0 și 1.

    Accesul cere rolul global `admin` (403). O resursă necunoscută primește
    404, iar datele respinse de validare primesc 422.
    """
    require_admin(actor)
    model = RESOURCES.get(resource)
    if not model:
        raise HTTPException(404, "Unknown catalog resource")
    # Validate allowed fields/types instead of forwarding arbitrary JSON into ORM constructors.
    fields = {}
    for column in model.__table__.columns:
        if column.primary_key or column.name in {"created_at", "updated_at", "approved_by"}:
            continue
        annotation = UUID if column.foreign_keys else column.type.python_type
        if column.nullable:
            annotation = annotation | None
        default = None if column.nullable or column.default is not None else ...
        fields[column.key] = (annotation, default)
    schema = create_model("CatalogInput", __config__=ConfigDict(extra="forbid"), **fields)
    try:
        values = schema.model_validate(body).model_dump(exclude_unset=True)
    except ValidationError as exc:
        raise HTTPException(422, str(exc)) from exc
    for key, value in list(values.items()):
        if isinstance(value, UUID):
            values[key] = str(value)
        if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool) and value < 0:
            raise HTTPException(422, f"{key} cannot be negative")
    if resource == "construction_rules":
        # Check required validator keys and range consistency before activating a rule version.
        required = {"min_width_mm", "max_width_mm", "min_height_mm", "max_height_mm",
                    "min_depth_mm", "max_depth_mm", "max_shelf_span_mm",
                    "min_compartment_height_mm", "door_clearance_mm"}
        rules = values["rules"]
        if not required <= rules.keys() or any(not isinstance(rules[k], (int, float)) or rules[k] < 0 for k in required):
            raise HTTPException(422, "Construction rules need all documented numeric limits")
        if any(rules[f"min_{axis}_mm"] > rules[f"max_{axis}_mm"] for axis in ("width", "height", "depth")):
            raise HTTPException(422, "Construction minimums cannot exceed maximums")
        values["approved_by"] = actor.id
    if resource == "pricing_rules":
        policy = values["rules"]
        required = {"markup", "tax_rate", "cutting_per_panel_minor", "assembly_per_panel_minor", "labor_hour_minor"}
        if not required <= policy.keys():
            raise HTTPException(422, "Pricing policy lacks required rates")
        try:
            if any(not Decimal(str(policy[k])).is_finite() or Decimal(str(policy[k])) < 0 for k in required):
                raise ValueError()
        except (ValueError, ArithmeticError) as exc:
            raise HTTPException(422, "Pricing rates must be finite and nonnegative") from exc
        for key, value in policy.items():
            if key.endswith("_minor"):
                try:
                    amount = Decimal(str(value))
                    if not amount.is_finite() or amount < 0 or amount != amount.to_integral_value():
                        raise ValueError()
                except (ValueError, ArithmeticError) as exc:
                    raise HTTPException(422, "Minor-unit rates must be nonnegative integers") from exc
        if not 0 <= Decimal(str(policy.get("deposit_ratio", 1))) <= 1:
            raise HTTPException(422, "Deposit ratio must be between zero and one")
    row = model(id=uid(), **values)
    db.add(row)
    db.commit()
    return record_dict(row)


class RoleAssignment(Contract):
    """Utilizatorul și rolul cerut pentru o atribuire globală sau pe proiect."""

    user_id: UUID
    role: Literal["client", "designer", "commercial", "technical", "admin"]


@router.post("/admin/roles")
def assign_role(body: RoleAssignment, actor: Actor = AUTH, db: Session = DB):
    """Atribuie unui utilizator înregistrat un rol global al aplicației.

    `body` conține UUID-ul utilizatorului și numele rolului. Dacă atribuirea
    există deja, returnează aceeași pereche utilizator–rol. Altfel, o salvează.
    Accesul cere rolul global `admin` (403). Un utilizator care încă nu s-a
    autentificat primește 404, iar un rol neinițializat primește 422.
    """
    require_admin(actor)
    if not db.get(User, str(body.user_id)):
        raise HTTPException(404, "User must authenticate before role assignment")
    role = db.scalar(select(Role).where(Role.name == body.role))
    if not role:
        raise HTTPException(422, "Initialize application roles first")
    record = db.get(UserRole, (str(body.user_id), role.id))
    if not record:
        db.add(UserRole(user_id=str(body.user_id), role_id=role.id))
        db.commit()
    return {"user_id": body.user_id, "role": body.role}


@router.post("/projects/{project_id}/members")
def assign_member(project_id: UUID, body: RoleAssignment, actor: Actor = AUTH, db: Session = DB):
    """Atribuie rolul din `body` utilizatorului indicat, în proiectul dat.

    Salvează asocierea proiect–utilizator–rol dacă lipsește și returnează
    identificatorii aceleiași asocieri la o cerere repetată. Accesul cere rolul
    global `admin` (403). Un proiect, utilizator sau rol inexistent primește 404.
    """
    require_admin(actor)
    project_access(db, actor, str(project_id))
    role = db.scalar(select(Role).where(Role.name == body.role))
    if not role or not db.get(User, str(body.user_id)):
        raise HTTPException(404, "User or role not found")
    key = (str(project_id), str(body.user_id), role.id)
    if not db.get(ProjectMember, key):
        db.add(ProjectMember(project_id=key[0], user_id=key[1], role_id=key[2]))
        db.commit()
    return {"project_id": project_id, "user_id": body.user_id, "role": body.role}


@router.get("/projects/{project_id}/commercial")
def commercial_workspace(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    """Returnează estimările și evaluările comerciale pentru toate versiunile proiectului.

    Răspunsul conține listele `estimates` și `assessments`, cu detaliile interne
    ale fiecărei înregistrări. Accesul este permis membrilor cu rolul `commercial`
    în proiect și administratorilor globali. Verificarea de acces poate răspunde
    cu 403 sau 404.
    """
    project_access(db, actor, str(project_id), {"commercial"})
    versions = select(ProjectVersion.id).where(ProjectVersion.project_id == str(project_id))
    return {"estimates": [record_dict(row) for row in db.scalars(select(PriceEstimate).where(
        PriceEstimate.version_id.in_(versions)))],
        "assessments": [record_dict(row) for row in db.scalars(select(PricingAssessment).where(
            PricingAssessment.version_id.in_(versions)))]}


@router.get("/projects/{project_id}/ai-access-requests")
def access_requests(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    """Listează cererile de extindere a cotei AI asociate proiectului.

    Caută cererile prin cotele proiectului și returnează toate stările
    existente. Accesul este permis proprietarului, membrilor proiectului și
    administratorilor globali. Un proiect inexistent sau inaccesibil primește 404.
    """
    project_access(db, actor, str(project_id))
    return [record_dict(row) for row in db.scalars(select(AIAccessRequest).join(
        AIQuota, AIQuota.id == AIAccessRequest.quota_id).where(AIQuota.project_id == str(project_id)))]
