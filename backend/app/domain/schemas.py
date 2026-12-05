"""Validated application contracts; transport SDKs retain their own wire schemas."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

Positive = Annotated[float, Field(gt=0, allow_inf_nan=False)]
Vector = tuple[float, float, float]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Budget(Contract):
    amount_minor: int | None = Field(default=None, ge=0)
    currency: Literal["RON"] = "RON"
    strict: bool = False
    includes_tax: bool = True
    includes_shipping: bool = False
    includes_installation: bool = False


class Requirements(Contract):
    description: str = Field(default="", max_length=10000)
    mandatory_requirements: list[str] = []
    flexible_preferences: list[str] = []
    budget: Budget = Field(default_factory=Budget)


class Room(Contract):
    width_mm: Positive
    height_mm: Positive
    depth_mm: Positive
    measurements_status: Literal["unconfirmed", "confirmed"] = "unconfirmed"
    model_url: str | None = None


class WardrobeParameters(Contract):
    width_mm: Positive
    height_mm: Positive
    depth_mm: Positive
    shelves: int = Field(default=3, ge=0, le=30)
    doors: int = Field(default=2, ge=0, le=8)
    material_id: UUID
    back_material_id: UUID


class Component(Contract):
    id: UUID
    type: str
    name: str
    outline_mm: list[tuple[float, float]]
    thickness_mm: Positive
    position_mm: Vector
    rotation_rad: Vector = (0, 0, 0)
    material_id: UUID
    edge_banding: list[int] = []
    drillings: list[dict] = []


class Furniture(Contract):
    id: UUID
    type: Literal["wardrobe"] = "wardrobe"
    name: str = "Dulap"
    parameters: WardrobeParameters
    position_mm: Vector = (0, 0, 0)
    rotation_rad: Vector = (0, 0, 0)
    components: list[Component]


class Snapshot(Contract):
    requirements: Requirements = Field(default_factory=Requirements)
    room: Room | None = None
    furniture: list[Furniture] = []


class CreateProject(Contract):
    name: str = Field(min_length=1, max_length=200)
    requirements: Requirements = Field(default_factory=Requirements)


class Mutation(Contract):
    expected_version_id: UUID
    idempotency_key: str = Field(min_length=8, max_length=200)


class AddFurniture(Mutation):
    parameters: WardrobeParameters
    position_mm: Vector = (0, 0, 0)
    component_materials: dict[str, UUID] = Field(default_factory=dict)


class ComponentEdit(Mutation):
    # Structural dimensions must be changed on the parent parametric furniture.
    material_id: UUID | None = None
    furniture_parameters: WardrobeParameters | None = None


class Restore(Mutation):
    target_version_id: UUID


class RoomUpdate(Mutation):
    room: Room


class RequirementsUpdate(Mutation):
    requirements: Requirements


class LaborEstimate(Contract):
    operation: Literal["manual_fitting", "special_assembly", "technical_preparation"]
    person_hours: float = Field(ge=0, le=80)
    basis: str = Field(min_length=1)
    evidence: list[str] = Field(min_length=1)


class CommercialAssessment(Contract):
    complexity: Literal["standard", "medium", "complex", "special"]
    risk_level: Literal["low", "medium", "high"]
    confidence: Literal["low", "medium", "high"]
    labor_estimates: list[LaborEstimate]
    assumptions: list[str]
    missing_data: list[str]
    recommendations: list[str]
    requires_review: bool


class DesignResult(Contract):
    message: str
    candidate_id: UUID | None = None
    clarification: str | None = None
    requires_confirmation: bool = False
    requested_action: Literal["none", "estimate"] = "none"


class TechnicalAssessment(Contract):
    findings: list[str]
    blockers: list[str]
    assumptions: list[str]
    operation_plan: list[str]
    explanation: str


class AccessRequestInput(Contract):
    requested_tokens: int = Field(gt=0, le=10000000)
    reason: str = Field(default="", max_length=2000)


class ReviewInput(Contract):
    decision: Literal["approved", "rejected"]
    comments: str = Field(default="", max_length=10000)
