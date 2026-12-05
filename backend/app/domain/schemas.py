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


class RoomOpening(Contract):
    """A door or window on wall ``wall_index`` (outline corner i to i+1), ``offset_mm`` from corner i."""
    id: str = Field(min_length=1, max_length=64)
    type: Literal["door", "window"]
    wall_index: int = Field(ge=0)
    offset_mm: float = Field(ge=0, allow_inf_nan=False)
    width_mm: Positive
    height_mm: Positive
    sill_mm: float | None = Field(default=None, ge=0, allow_inf_nan=False)


class Room(Contract):
    """The room's floor plan. Without ``outline_mm`` it is the rectangle width × depth (older
    projects); with it, any simple polygon, walls at any angle. width/depth then hold its bounds."""
    width_mm: Positive | None = None
    height_mm: Positive
    depth_mm: Positive | None = None
    outline_mm: list[tuple[float, float]] | None = Field(default=None, min_length=3, max_length=40)
    openings: list[RoomOpening] = []
    measurements_status: Literal["unconfirmed", "confirmed"] = "unconfirmed"
    model_url: str | None = None

    @model_validator(mode="after")
    def plan(self):
        from app.domain.geometry import area, bounds, is_simple, walls
        if self.outline_mm is None:
            if self.width_mm is None or self.depth_mm is None:
                raise ValueError("A room needs width_mm and depth_mm, or an outline_mm polygon")
        else:
            if not is_simple(self.outline_mm):
                raise ValueError("Room outline walls cross each other or repeat a corner")
            x0, z0, x1, z1 = bounds(self.outline_mm)
            # Anchor the plan at (0, 0): positions stay non-negative and match the 3D view.
            self.outline_mm = [(round(x - x0, 1), round(z - z0, 1)) for x, z in self.outline_mm]
            self.width_mm, self.depth_mm = round(x1 - x0, 1), round(z1 - z0, 1)
            if not (1000 <= self.width_mm <= 20000 and 1000 <= self.depth_mm <= 20000):
                raise ValueError("Room plan must measure between 1 m and 20 m on each side")
            if area(self.outline_mm) < 1_000_000:
                raise ValueError("Room floor area must be at least 1 m²")
            if min(w.length for w in walls(self.outline_mm)) < 200:
                raise ValueError("Every wall must be at least 200 mm long")
        plan_walls = self.walls()
        for o in self.openings:
            if o.wall_index >= len(plan_walls):
                raise ValueError(f"Opening {o.id} refers to a wall that does not exist")
            if o.offset_mm + o.width_mm > plan_walls[o.wall_index].length + 1:
                raise ValueError(f"Opening {o.id} does not fit on its wall")
            if o.height_mm + (o.sill_mm or 0) > self.height_mm:
                raise ValueError(f"Opening {o.id} is taller than the room")
        return self

    def polygon(self) -> list[tuple[float, float]]:
        if self.outline_mm:
            return [tuple(p) for p in self.outline_mm]
        return [(0, 0), (self.width_mm, 0), (self.width_mm, self.depth_mm), (0, self.depth_mm)]

    def walls(self):
        from app.domain.geometry import walls
        return walls(self.polygon())


FurnitureType = Literal["wardrobe", "bed", "nightstand", "dresser", "desk", "bookcase", "tv_unit",
                        "kitchen"]

KitchenModuleType = Literal["base_doors", "base_drawers", "sink_base", "dishwasher", "oven_base",
                            "hob_base", "fridge_tall", "tall_pantry"]


class KitchenModule(Contract):
    """One unit of a kitchen run, left to right. Base units carry the worktop and may have a
    wall cabinet or the cooker hood above them; tall units (fridge, pantry) go floor to top."""
    type: KitchenModuleType
    width_mm: Positive
    upper: Literal["none", "cabinet", "hood"] = "none"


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
    # Ready-made parts from the catalog (accessories table) and visible finishing options.
    handle_id: UUID | None = None
    door_style: Literal["panel", "glass", "mirror"] = "panel"
    door_accessory_id: UUID | None = None
    rounded_end: "RoundedEnd | None" = None
    # Kitchen only: the units left to right and the worktop material (a 38 mm countertop).
    modules: list[KitchenModule] = Field(default=[], max_length=24)
    worktop_material_id: UUID | None = None

    @model_validator(mode="after")
    def door_part(self):
        if self.door_style != "panel" and self.door_accessory_id is None:
            raise ValueError("door_accessory_id is required for glass or mirror doors")
        return self


class RoundedEnd(Contract):
    """Rounded front corner of the top (or worktop) at the open end of a piece."""
    side: Literal["left", "right"] = "right"
    radius_mm: float = Field(ge=50, le=300, allow_inf_nan=False)


FurnitureParameters.model_rebuild()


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
    # board: cut from a sheet material; appliance: placeholder the client brings (not priced);
    # glass/mirror/hardware: bought ready-made, priced from the catalog through catalog_ref.
    kind: Literal["board", "appliance", "glass", "mirror", "hardware"] = "board"
    catalog_ref: str | None = Field(default=None, max_length=64)
    material_id: UUID | None = None
    edge_banding: list[int] = []
    drillings: list[dict] = []
    # One radius per outline corner (0 = square); only boards are rounded.
    corner_radii_mm: list[float] = []

    @model_validator(mode="after")
    def part_source(self):
        if self.kind == "board" and self.material_id is None:
            raise ValueError("Board components need a material")
        if self.kind in ("glass", "mirror", "hardware") and not self.catalog_ref:
            raise ValueError("Bought parts need a catalog_ref")
        if self.corner_radii_mm:
            if self.kind != "board" or len(self.corner_radii_mm) != len(self.outline_mm):
                raise ValueError("corner_radii_mm must match the outline of a board")
            if any(r < 0 for r in self.corner_radii_mm):
                raise ValueError("Corner radii cannot be negative")
        return self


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
    # Or stand it against a wall of the room, offset_mm from that wall's first corner.
    wall_index: int | None = Field(default=None, ge=0)
    offset_mm: float | None = Field(default=None, ge=0)


class ComponentEdit(Mutation):
    # Structural dimensions must be changed on the parent parametric furniture.
    material_id: UUID | None = None
    furniture_parameters: FurnitureParameters | None = None
    # Moves the whole parent furniture (back-left-bottom corner, room frame, mm).
    position_mm: Vector | None = None
    # Turns it about the vertical axis through that corner; only (0, θ, 0) is valid.
    rotation_rad: Vector | None = None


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
