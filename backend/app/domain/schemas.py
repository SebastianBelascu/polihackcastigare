"""Validated application contracts; transport SDKs retain their own wire schemas."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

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


FurnitureType = Literal["wardrobe", "bed", "nightstand", "dresser", "desk", "bookcase", "tv_unit"]


class FurnitureParameters(Contract):
    """Parameters shared by every template; each template allows its own ranges (templates.py)."""
    width_mm: Positive
    height_mm: Positive
    depth_mm: Positive
    shelves: int = Field(default=3, ge=0, le=30)
    doors: int = Field(default=2, ge=0, le=8)
    drawers: int = Field(default=0, ge=0, le=8)
    material_id: UUID
    back_material_id: UUID


# The original single template; kept so existing imports and stored snapshots stay valid.
WardrobeParameters = FurnitureParameters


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
    type: FurnitureType = "wardrobe"
    name: str = "Dulap"
    parameters: FurnitureParameters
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
    furniture_type: FurnitureType = "wardrobe"
    parameters: FurnitureParameters
    position_mm: Vector | None = None


class ComponentEdit(Mutation):
    # Structural dimensions must be changed on the parent parametric furniture.
    material_id: UUID | None = None
    furniture_parameters: FurnitureParameters | None = None
    # Moves the whole parent furniture (back-left-bottom corner, room frame, mm).
    position_mm: Vector | None = None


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


class ClientDetails(Contract):
    """Buyer identification printed on the order confirmation and needed for the invoice
    (Codul fiscal art. 319: name, address and, for a company, its CUI)."""
    type: Literal["person", "company"] = "person"
    name: str = Field(min_length=2, max_length=200)
    phone: str = Field(min_length=6, max_length=40)
    email: str = Field(default="", max_length=200)
    street: str = Field(default="", max_length=300)
    city: str = Field(min_length=2, max_length=120)
    county: str = Field(default="", max_length=120)
    postal_code: str = Field(default="", max_length=20)
    company_name: str = Field(default="", max_length=200)
    cui: str = Field(default="", max_length=20)
    reg_com: str = Field(default="", max_length=40)

    @model_validator(mode="after")
    def company_identity(self):
        if self.type == "company":
            from app.core.company import valid_cui
            if not self.company_name.strip():
                raise ValueError("company_name is required for a company")
            if not valid_cui(self.cui):
                raise ValueError("cui is not a valid Romanian CUI")
        return self


class ReviewInput(Contract):
    decision: Literal["approved", "rejected"]
    comments: str = Field(default="", max_length=10000)


class BlockerResolutionInput(Contract):
    blocker: str = Field(min_length=1, max_length=2000)
    note: str = Field(min_length=10, max_length=2000)
