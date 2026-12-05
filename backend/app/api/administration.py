"""Admin catalog management and staff workspaces with explicit authorization and validation."""

from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import ConfigDict, ValidationError, create_model
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import session_dependency, uid
from app.database.models import (
    Accessory, AIAccessRequest, AIQuota, ComponentType, ConstructionRule, Inventory, LaborRate,
    MachineCapability, MachineRate, Material, MaterialRemnant, PriceEstimate,
    PricingAssessment, PricingRule, ProjectMember, ProjectVersion, Role, ShippingProvider,
    Supplier, SupplierOffer, User, UserRole,
)
from app.domain.schemas import Contract
from app.core.security import Actor, current_actor, project_access

router = APIRouter()
DB, AUTH = Depends(session_dependency), Depends(current_actor)
RESOURCES = {
    "materials": Material, "suppliers": Supplier, "supplier_offers": SupplierOffer,
    "accessories": Accessory, "inventory": Inventory, "material_remnants": MaterialRemnant,
    "construction_rules": ConstructionRule, "pricing_rules": PricingRule,
    "machine_capabilities": MachineCapability, "labor_rates": LaborRate,
    "machine_rates": MachineRate, "shipping_providers": ShippingProvider,
    "component_types": ComponentType,
}
# Rows an admin may edit in place (prices, names, visibility); the rest stay insert-only versions.
EDITABLE = {"component_types", "accessories"}
COMPONENT_ROLES = {"leg", "door", "shelf", "side", "top", "back", "drawer_front", "plinth",
                   "countertop", "appliance", "other"}
ACCESSORY_CATEGORIES = {"handle", "glass_door", "glass_panel", "mirror", "other"}


def require_admin(actor):
    if "admin" not in actor.roles:
        raise HTTPException(403, "Administrator role required")


def serialize(record):
    return {col.key: getattr(record, col.key) for col in record.__table__.columns}


@router.get("/admin/catalog/{resource}")
def list_catalog(resource: str, actor: Actor = AUTH, db: Session = DB):
    require_admin(actor)
    if resource not in RESOURCES:
        raise HTTPException(404, "Unknown catalog resource")
    return [serialize(row) for row in db.scalars(select(RESOURCES[resource]).limit(500))]


def catalog_values(model, body: dict, partial: bool = False) -> dict:
    """Validate allowed fields/types instead of forwarding arbitrary JSON into ORM constructors."""
    fields = {}
    for column in model.__table__.columns:
        if column.primary_key or column.name in {"created_at", "updated_at", "approved_by"}:
            continue
        annotation = UUID if column.foreign_keys else column.type.python_type
        if column.nullable:
            annotation = annotation | None
        required = not (partial or column.nullable or column.default is not None
                        or column.server_default is not None)
        fields[column.key] = (annotation, ... if required else None)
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
    return values


def check_part(resource: str, values: dict) -> None:
    if resource == "component_types":
        if "role" in values and values["role"] not in COMPONENT_ROLES:
            raise HTTPException(422, f"role must be one of {sorted(COMPONENT_ROLES)}")
        if any(values.get(k) is not None and values[k] <= 0 for k in ("width_mm", "height_mm", "depth_mm")):
            raise HTTPException(422, "Component dimensions must be positive")
        color = values.get("color_hex")
        if color and not (len(color) == 7 and color.startswith("#")
                          and all(c in "0123456789abcdefABCDEF" for c in color[1:])):
            raise HTTPException(422, "color_hex must look like #A9C8E8")
    if resource == "accessories" and "category" in values \
            and values["category"] not in ACCESSORY_CATEGORIES:
        raise HTTPException(422, f"category must be one of {sorted(ACCESSORY_CATEGORIES)}")


@router.patch("/admin/catalog/{resource}/{row_id}")
def edit_catalog(resource: str, row_id: UUID, body: dict, actor: Actor = AUTH, db: Session = DB):
    """Edit a component type or an accessory in place (price, name, size, active)."""
    require_admin(actor)
    if resource not in EDITABLE:
        raise HTTPException(404, "This catalog resource is versioned; add a new row instead")
    model = RESOURCES[resource]
    row = db.get(model, str(row_id))
    if not row:
        raise HTTPException(404, "Catalog row not found")
    values = catalog_values(model, body, partial=True)
    check_part(resource, values)
    for key, value in values.items():
        setattr(row, key, value)
    db.commit()
    return serialize(row)


@router.post("/admin/catalog/{resource}", status_code=201)
def add_catalog(resource: str, body: dict, actor: Actor = AUTH, db: Session = DB):
    require_admin(actor)
    model = RESOURCES.get(resource)
    if not model:
        raise HTTPException(404, "Unknown catalog resource")
    values = catalog_values(model, body)
    check_part(resource, values)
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
    return serialize(row)


class RoleAssignment(Contract):
    user_id: UUID
    role: Literal["client", "designer", "commercial", "technical", "admin"]


@router.post("/admin/roles")
def assign_role(body: RoleAssignment, actor: Actor = AUTH, db: Session = DB):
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
    project_access(db, actor, str(project_id), {"commercial"})
    versions = select(ProjectVersion.id).where(ProjectVersion.project_id == str(project_id))
    return {"estimates": [serialize(row) for row in db.scalars(select(PriceEstimate).where(
        PriceEstimate.version_id.in_(versions)))],
        "assessments": [serialize(row) for row in db.scalars(select(PricingAssessment).where(
            PricingAssessment.version_id.in_(versions)))]}


@router.get("/projects/{project_id}/ai-access-requests")
def access_requests(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    return [serialize(row) for row in db.scalars(select(AIAccessRequest).join(
        AIQuota, AIQuota.id == AIAccessRequest.quota_id).where(AIQuota.project_id == str(project_id)))]


def part_dict(row) -> dict:
    out = serialize(row)
    for key in ("width_mm", "height_mm", "depth_mm"):
        if key in out and out[key] is not None:
            out[key] = float(out[key])
    return out


@router.get("/catalog/parts")
def catalog_parts(actor: Actor = AUTH, db: Session = DB):
    """Active component types and accessories with their prices, for the editor and the agent."""
    return {"component_types": [part_dict(r) for r in db.scalars(
                select(ComponentType).where(ComponentType.active.is_(True)).order_by(ComponentType.role, ComponentType.name))],
            "accessories": [part_dict(r) for r in db.scalars(
                select(Accessory).where(Accessory.active.is_(True)).order_by(Accessory.category, Accessory.name))]}
