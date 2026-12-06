"""Relational domain records; immutable design snapshots are the geometry authority."""

from datetime import datetime

from sqlalchemy import (
    BigInteger, CheckConstraint, DateTime, ForeignKey,
    Numeric, String, Text, UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database.session import Base, Created, Identity, Json, now


class User(Identity, Created, Base):
    __tablename__ = "users"
    name: Mapped[str] = mapped_column(default="")
    email: Mapped[str] = mapped_column(unique=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Role(Identity, Base):
    __tablename__ = "roles"
    name: Mapped[str] = mapped_column(unique=True)
    permissions: Mapped[dict] = mapped_column(Json, default=dict)


class UserRole(Base):
    __tablename__ = "user_roles"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), primary_key=True)
    role_id: Mapped[str] = mapped_column(ForeignKey("roles.id"), primary_key=True)


class ProjectMember(Base):
    __tablename__ = "project_members"
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), primary_key=True)
    role_id: Mapped[str] = mapped_column(ForeignKey("roles.id"), primary_key=True)


class Project(Identity, Created, Base):
    __tablename__ = "projects"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str]
    status: Mapped[str] = mapped_column(default="design_review")
    current_version_id: Mapped[str | None] = mapped_column(
        ForeignKey("project_versions.id", use_alter=True, name="fk_current_version")
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class ProjectVersion(Identity, Created, Base):
    __tablename__ = "project_versions"
    __table_args__ = (UniqueConstraint("project_id", "version_number"),)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), index=True)
    parent_version_id: Mapped[str | None] = mapped_column(ForeignKey("project_versions.id"))
    restored_from_version_id: Mapped[str | None] = mapped_column(ForeignKey("project_versions.id"))
    version_number: Mapped[int]
    schema_version: Mapped[int] = mapped_column(default=1)
    snapshot: Mapped[dict] = mapped_column(Json)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    source: Mapped[str] = mapped_column(default="user")
    change_description: Mapped[str] = mapped_column(Text, default="")


class DesignCandidate(Identity, Created, Base):
    __tablename__ = "design_candidates"
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), index=True)
    base_version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"))
    proposed_snapshot: Mapped[dict] = mapped_column(Json)
    status: Mapped[str] = mapped_column(default="pending")
    committed_version_id: Mapped[str | None] = mapped_column(ForeignKey("project_versions.id"))
    idempotency_key: Mapped[str] = mapped_column(unique=True)


class ValidationResult(Identity, Created, Base):
    __tablename__ = "validation_results"
    __table_args__ = (CheckConstraint(
        "(version_id IS NULL) <> (candidate_id IS NULL)", name="validation_exact_target"
    ),)
    version_id: Mapped[str | None] = mapped_column(ForeignKey("project_versions.id"), index=True)
    candidate_id: Mapped[str | None] = mapped_column(ForeignKey("design_candidates.id"), index=True)
    scope: Mapped[str] = mapped_column(default="preview")
    status: Mapped[str]
    rules_snapshot: Mapped[dict] = mapped_column(Json)
    issues: Mapped[list] = mapped_column(Json)


class Asset(Identity, Created, Base):
    __tablename__ = "assets"
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), index=True)
    version_id: Mapped[str | None] = mapped_column(ForeignKey("project_versions.id"))
    type: Mapped[str]
    storage_key: Mapped[str] = mapped_column(unique=True)
    mime_type: Mapped[str]
    file_size: Mapped[int] = mapped_column(BigInteger)
    checksum: Mapped[str | None]
    asset_metadata: Mapped[dict] = mapped_column("metadata", Json, default=dict)


class Material(Identity, Base):
    __tablename__ = "materials"
    name: Mapped[str]
    type: Mapped[str]
    decor: Mapped[str]
    thickness_mm: Mapped[float] = mapped_column(Numeric(10, 3))
    sheet_width_mm: Mapped[float] = mapped_column(Numeric(10, 3))
    sheet_length_mm: Mapped[float] = mapped_column(Numeric(10, 3))
    grain_required: Mapped[bool] = mapped_column(default=False)
    properties: Mapped[dict] = mapped_column(Json, default=dict)


class Supplier(Identity, Base):
    __tablename__ = "suppliers"
    name: Mapped[str]
    website: Mapped[str | None]
    contact: Mapped[dict] = mapped_column(Json, default=dict)


class SupplierOffer(Identity, Base):
    __tablename__ = "supplier_offers"
    __table_args__ = (CheckConstraint("price_minor >= 0"),)
    supplier_id: Mapped[str] = mapped_column(ForeignKey("suppliers.id"), index=True)
    material_id: Mapped[str] = mapped_column(ForeignKey("materials.id"), index=True)
    article_code: Mapped[str]
    unit: Mapped[str] = mapped_column(default="sheet")
    price_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(default="RON")
    stock_quantity: Mapped[float | None] = mapped_column(Numeric)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ConstructionRule(Identity, Created, Base):
    __tablename__ = "construction_rules"
    furniture_type: Mapped[str]
    version: Mapped[int]
    rules: Mapped[dict] = mapped_column(Json)
    approved_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    active: Mapped[bool] = mapped_column(default=True)


class PricingRule(Identity, Created, Base):
    __tablename__ = "pricing_rules"
    version: Mapped[int] = mapped_column(unique=True)
    rules: Mapped[dict] = mapped_column(Json)
    active: Mapped[bool] = mapped_column(default=True)


class MaterialOption(Identity, Created, Base):
    __tablename__ = "material_options"
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"), index=True)
    material_assignments: Mapped[dict] = mapped_column(Json)
    supplier_price_snapshot: Mapped[dict] = mapped_column(Json)
    status: Mapped[str] = mapped_column(default="valid")


class BOM(Identity, Created, Base):
    __tablename__ = "boms"
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"), index=True)
    material_option_id: Mapped[str] = mapped_column(ForeignKey("material_options.id"))
    rules_snapshot: Mapped[dict] = mapped_column(Json)
    status: Mapped[str] = mapped_column(default="complete")


class BOMItem(Identity, Base):
    __tablename__ = "bom_items"
    __table_args__ = (CheckConstraint("quantity > 0"),)
    bom_id: Mapped[str] = mapped_column(ForeignKey("boms.id"), index=True)
    component_ref: Mapped[str]
    material_id: Mapped[str] = mapped_column(ForeignKey("materials.id"))
    quantity: Mapped[int] = mapped_column(default=1)
    geometry: Mapped[dict] = mapped_column(Json)
    specifications: Mapped[dict] = mapped_column(Json)


class NestingJob(Identity, Created, Base):
    __tablename__ = "nesting_jobs"
    bom_id: Mapped[str] = mapped_column(ForeignKey("boms.id"), index=True)
    algorithm: Mapped[str] = mapped_column(default="MaxRectsBssf")
    parameters: Mapped[dict] = mapped_column(Json)
    status: Mapped[str]
    utilization: Mapped[float] = mapped_column(Numeric)
    waste_metrics: Mapped[dict] = mapped_column(Json)


class NestingSheet(Identity, Base):
    __tablename__ = "nesting_sheets"
    nesting_job_id: Mapped[str] = mapped_column(ForeignKey("nesting_jobs.id"), index=True)
    material_id: Mapped[str] = mapped_column(ForeignKey("materials.id"))
    width_mm: Mapped[float] = mapped_column(Numeric)
    length_mm: Mapped[float] = mapped_column(Numeric)
    geometry: Mapped[dict] = mapped_column(Json)


class NestingPlacement(Identity, Base):
    __tablename__ = "nesting_placements"
    sheet_id: Mapped[str] = mapped_column(ForeignKey("nesting_sheets.id"), index=True)
    bom_item_id: Mapped[str] = mapped_column(ForeignKey("bom_items.id"))
    instance_number: Mapped[int]
    position_mm: Mapped[list] = mapped_column(Json)
    rotation_rad: Mapped[float] = mapped_column(Numeric)


class PricingAssessment(Identity, Created, Base):
    __tablename__ = "pricing_assessments"
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"), index=True)
    material_option_id: Mapped[str] = mapped_column(ForeignKey("material_options.id"))
    nesting_job_id: Mapped[str] = mapped_column(ForeignKey("nesting_jobs.id"))
    result: Mapped[dict] = mapped_column(Json)
    requires_review: Mapped[bool]
    review_status: Mapped[str] = mapped_column(default="pending")


class PriceEstimate(Identity, Created, Base):
    __tablename__ = "price_estimates"
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"), index=True)
    material_option_id: Mapped[str] = mapped_column(ForeignKey("material_options.id"))
    assessment_id: Mapped[str | None] = mapped_column(ForeignKey("pricing_assessments.id"))
    bom_id: Mapped[str] = mapped_column(ForeignKey("boms.id"))
    nesting_job_id: Mapped[str] = mapped_column(ForeignKey("nesting_jobs.id"))
    currency: Mapped[str] = mapped_column(default="RON")
    subtotal_minor: Mapped[int | None] = mapped_column(BigInteger)
    tax_minor: Mapped[int | None] = mapped_column(BigInteger)
    total_minor: Mapped[int | None] = mapped_column(BigInteger)
    cost_breakdown: Mapped[dict] = mapped_column(Json)
    rates_snapshot: Mapped[dict] = mapped_column(Json)
    pricing_rules_snapshot: Mapped[dict] = mapped_column(Json)
    missing_costs: Mapped[list] = mapped_column(Json)
    status: Mapped[str]
    # A body-material tier priced for the quote from another estimate's assessment: never the
    # project's own estimate, only the price of one offer variant.
    variant_of: Mapped[str | None] = mapped_column(ForeignKey("price_estimates.id"), index=True)


class Quote(Identity, Created, Base):
    __tablename__ = "quotes"
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"), index=True)
    estimate_id: Mapped[str] = mapped_column(ForeignKey("price_estimates.id"))
    status: Mapped[str] = mapped_column(default="sent")
    currency: Mapped[str]
    subtotal_minor: Mapped[int] = mapped_column(BigInteger)
    tax_minor: Mapped[int] = mapped_column(BigInteger)
    total_minor: Mapped[int] = mapped_column(BigInteger)
    specifications_snapshot: Mapped[dict] = mapped_column(Json)
    valid_until: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    pdf_asset_id: Mapped[str | None] = mapped_column(ForeignKey("assets.id"))
    idempotency_key: Mapped[str | None] = mapped_column(unique=True)
    # Offer variants of one quotation (same design, other body materials): group, label, swaps.
    variant: Mapped[dict | None] = mapped_column(Json)
    # Every attempt to e-mail the offer: recipient, time and outcome.
    email_log: Mapped[list] = mapped_column(Json, default=list)


class Order(Identity, Base):
    __tablename__ = "orders"
    quote_id: Mapped[str] = mapped_column(ForeignKey("quotes.id"), unique=True)
    accepted_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    status: Mapped[str] = mapped_column(default="documentation_pending")
    total_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str]
    deposit_required_minor: Mapped[int] = mapped_column(BigInteger, default=0)
    delivery_address: Mapped[dict] = mapped_column(Json, default=dict)
    idempotency_key: Mapped[str] = mapped_column(unique=True)
    accepted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    # The firm's confirmation of an order the client accepted online: decision ("accepted" or
    # "rejected"), who decided, when, the note and the promised delivery date. None = not yet.
    company_review: Mapped[dict | None] = mapped_column(Json, nullable=True)


class PurchaseOrder(Identity, Created, Base):
    """A replenishment order to a supplier, proposed from the stock shortfall and sent by a
    person. Receiving it adds its sheets to the warehouse inventory."""
    __tablename__ = "purchase_orders"
    supplier_id: Mapped[str] = mapped_column(ForeignKey("suppliers.id"), index=True)
    status: Mapped[str] = mapped_column(default="draft")  # draft, sent, received, cancelled
    lines: Mapped[list] = mapped_column(Json, default=list)
    total_minor: Mapped[int] = mapped_column(BigInteger, default=0)
    currency: Mapped[str] = mapped_column(default="RON")
    note: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    received_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ExecutionAssessment(Identity, Created, Base):
    __tablename__ = "execution_assessments"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    status: Mapped[str]
    findings: Mapped[list] = mapped_column(Json)
    blockers: Mapped[list] = mapped_column(Json)
    assumptions: Mapped[list] = mapped_column(Json)
    operation_plan: Mapped[list] = mapped_column(Json)


class DocumentationPackage(Identity, Created, Base):
    __tablename__ = "documentation_packages"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    execution_assessment_id: Mapped[str | None] = mapped_column(ForeignKey("execution_assessments.id"))
    bom_id: Mapped[str] = mapped_column(ForeignKey("boms.id"))
    nesting_job_id: Mapped[str] = mapped_column(ForeignKey("nesting_jobs.id"))
    status: Mapped[str] = mapped_column(default="preliminary")
    manifest: Mapped[dict] = mapped_column(Json)


class TechnicalReview(Identity, Created, Base):
    __tablename__ = "technical_reviews"
    package_id: Mapped[str] = mapped_column(ForeignKey("documentation_packages.id"), index=True)
    reviewer_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    decision: Mapped[str]
    comments: Mapped[str] = mapped_column(Text)


class ProductionFile(Identity, Created, Base):
    __tablename__ = "production_files"
    package_id: Mapped[str] = mapped_column(ForeignKey("documentation_packages.id"), index=True)
    asset_id: Mapped[str] = mapped_column(ForeignKey("assets.id"))
    type: Mapped[str]
    validation_status: Mapped[str] = mapped_column(default="preliminary")


class ChatThread(Identity, Created, Base):
    __tablename__ = "chat_threads"
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    langgraph_thread_id: Mapped[str] = mapped_column(unique=True)
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Message(Identity, Created, Base):
    __tablename__ = "messages"
    thread_id: Mapped[str] = mapped_column(ForeignKey("chat_threads.id"), index=True)
    role: Mapped[str]
    content: Mapped[dict] = mapped_column(Json)


class WorkflowRun(Identity, Base):
    __tablename__ = "workflow_runs"
    thread_id: Mapped[str] = mapped_column(ForeignKey("chat_threads.id"), index=True)
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"))
    status: Mapped[str] = mapped_column(default="running")
    stage: Mapped[str] = mapped_column(default="design")
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentSession(Identity, Created, Base):
    __tablename__ = "agent_sessions"
    __table_args__ = (UniqueConstraint("thread_id", "agent_name"),)
    thread_id: Mapped[str] = mapped_column(ForeignKey("chat_threads.id"))
    agent_name: Mapped[str]
    a2a_context_id: Mapped[str | None]


class AgentRun(Identity, Base):
    __tablename__ = "agent_runs"
    workflow_run_id: Mapped[str] = mapped_column(ForeignKey("workflow_runs.id"), index=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("agent_sessions.id"))
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"))
    a2a_task_id: Mapped[str | None]
    a2a_message_id: Mapped[str | None]
    status: Mapped[str] = mapped_column(default="running")
    idempotency_key: Mapped[str] = mapped_column(unique=True)
    result: Mapped[dict] = mapped_column(Json, default=dict)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentEvent(Identity, Created, Base):
    __tablename__ = "agent_events"
    workflow_run_id: Mapped[str] = mapped_column(ForeignKey("workflow_runs.id"), index=True)
    agent_run_id: Mapped[str | None] = mapped_column(ForeignKey("agent_runs.id"))
    protocol: Mapped[str]
    event_type: Mapped[str]
    payload: Mapped[dict] = mapped_column(Json)


class AIQuota(Identity, Base):
    __tablename__ = "ai_quotas"
    __table_args__ = (
        UniqueConstraint("user_id", "project_id"),
        CheckConstraint("used_tokens >= 0 AND reserved_tokens >= 0 AND limit_tokens >= 0"),
        CheckConstraint("used_tokens + reserved_tokens <= limit_tokens", name="quota_within_limit"),
    )
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"))
    limit_tokens: Mapped[int] = mapped_column(BigInteger)
    used_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    reserved_tokens: Mapped[int] = mapped_column(BigInteger, default=0)
    status: Mapped[str] = mapped_column(default="available")


class AIUsageLog(Identity, Created, Base):
    __tablename__ = "ai_usage_logs"
    quota_id: Mapped[str] = mapped_column(ForeignKey("ai_quotas.id"), index=True)
    agent_run_id: Mapped[str] = mapped_column(ForeignKey("agent_runs.id"))
    request_id: Mapped[str] = mapped_column(unique=True)
    model: Mapped[str]
    reserved_tokens: Mapped[int] = mapped_column(BigInteger)
    input_tokens: Mapped[int | None] = mapped_column(BigInteger)
    output_tokens: Mapped[int | None] = mapped_column(BigInteger)
    metering_status: Mapped[str] = mapped_column(default="reserved")
    status: Mapped[str] = mapped_column(default="reserved")
    reconciled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AIAccessRequest(Identity, Created, Base):
    __tablename__ = "ai_access_requests"
    __table_args__ = (CheckConstraint("requested_tokens > 0"),)
    quota_id: Mapped[str] = mapped_column(ForeignKey("ai_quotas.id"), index=True)
    requested_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    requested_tokens: Mapped[int] = mapped_column(BigInteger)
    reason: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(default="pending")
    reviewed_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AIQuotaAdjustment(Identity, Created, Base):
    __tablename__ = "ai_quota_adjustments"
    quota_id: Mapped[str] = mapped_column(ForeignKey("ai_quotas.id"))
    access_request_id: Mapped[str] = mapped_column(ForeignKey("ai_access_requests.id"), unique=True)
    actor_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    delta_tokens: Mapped[int] = mapped_column(BigInteger)
    reason: Mapped[str] = mapped_column(Text)


class A2ATaskRecord(Base):
    __tablename__ = "a2a_tasks"
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    payload: Mapped[dict] = mapped_column(Json)


class Accessory(Identity, Base):
    """Ready-made, priced part fitted to furniture: handles, glass doors/shelves, mirrors."""
    __tablename__ = "accessories"
    supplier_id: Mapped[str | None] = mapped_column(ForeignKey("suppliers.id"), index=True)
    manufacturer: Mapped[str]
    article_code: Mapped[str]
    name: Mapped[str]
    category: Mapped[str] = mapped_column(default="other", server_default="other")
    price_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(default="RON")
    specifications: Mapped[dict] = mapped_column(Json, default=dict)
    compatibility_rules: Mapped[dict] = mapped_column(Json, default=dict)
    drilling_template: Mapped[dict] = mapped_column(Json, default=dict)
    # How it is drawn: colour, opacity, thickness_mm, size (width/height/depth mm).
    visual: Mapped[dict] = mapped_column(Json, default=dict, server_default="{}")
    active: Mapped[bool] = mapped_column(default=True, server_default="true")
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class ComponentType(Identity, Base):
    """A named box the templates build furniture from: leg, plinth, countertop, or an appliance
    placeholder (hob, oven, fridge) drawn in pastel blue to reserve its space."""
    __tablename__ = "component_types"
    __table_args__ = (CheckConstraint("price_minor IS NULL OR price_minor >= 0"),)
    key: Mapped[str] = mapped_column(unique=True)
    name: Mapped[str]
    role: Mapped[str]
    width_mm: Mapped[float] = mapped_column(Numeric)
    height_mm: Mapped[float] = mapped_column(Numeric)
    depth_mm: Mapped[float] = mapped_column(Numeric)
    material_id: Mapped[str | None] = mapped_column(ForeignKey("materials.id"))
    color_hex: Mapped[str | None]
    price_minor: Mapped[int | None] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(default="RON")
    properties: Mapped[dict] = mapped_column(Json, default=dict)
    active: Mapped[bool] = mapped_column(default=True)


class Inventory(Identity, Base):
    __tablename__ = "inventory"
    material_id: Mapped[str] = mapped_column(ForeignKey("materials.id"), index=True)
    quantity: Mapped[float] = mapped_column(Numeric)
    unit: Mapped[str]
    location: Mapped[str]
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class MaterialRemnant(Identity, Base):
    __tablename__ = "material_remnants"
    material_id: Mapped[str] = mapped_column(ForeignKey("materials.id"), index=True)
    geometry: Mapped[dict] = mapped_column(Json)
    grain_direction: Mapped[dict] = mapped_column(Json)
    status: Mapped[str]
    location: Mapped[str]


class MachineCapability(Identity, Base):
    __tablename__ = "machine_capabilities"
    name: Mapped[str]
    profile_version: Mapped[int]
    capabilities: Mapped[dict] = mapped_column(Json)
    postprocessor_config: Mapped[dict] = mapped_column(Json)
    active: Mapped[bool] = mapped_column(default=True)


class LaborRate(Identity, Base):
    __tablename__ = "labor_rates"
    operation_type: Mapped[str]
    rate_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str]
    unit: Mapped[str]
    valid_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MachineRate(Identity, Base):
    __tablename__ = "machine_rates"
    machine_id: Mapped[str | None] = mapped_column(ForeignKey("machine_capabilities.id"))
    operation_type: Mapped[str]
    rate_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str]
    unit: Mapped[str]
    standard_time_seconds: Mapped[float | None] = mapped_column(Numeric)
    valid_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class LaborEstimateRecord(Identity, Base):
    __tablename__ = "labor_estimates"
    assessment_id: Mapped[str] = mapped_column(ForeignKey("pricing_assessments.id"), index=True)
    operation: Mapped[str]
    person_hours: Mapped[float] = mapped_column(Numeric)
    basis: Mapped[str] = mapped_column(Text)
    evidence: Mapped[list] = mapped_column(Json)


class QuoteItem(Identity, Base):
    __tablename__ = "quote_items"
    quote_id: Mapped[str] = mapped_column(ForeignKey("quotes.id"), index=True)
    furniture_ref: Mapped[str | None]
    description: Mapped[str] = mapped_column(Text)
    quantity: Mapped[float] = mapped_column(Numeric)
    unit_price_minor: Mapped[int] = mapped_column(BigInteger)
    total_minor: Mapped[int] = mapped_column(BigInteger)
    cost_breakdown: Mapped[dict] = mapped_column(Json, default=dict)


class Payment(Identity, Base):
    __tablename__ = "payments"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    provider_reference: Mapped[str] = mapped_column(unique=True)
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str]
    status: Mapped[str]
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    verification_evidence: Mapped[dict] = mapped_column(Json, default=dict)


class Invoice(Identity, Created, Base):
    __tablename__ = "invoices"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    external_invoice_id: Mapped[str] = mapped_column(unique=True)
    type: Mapped[str]
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str]
    pdf_asset_id: Mapped[str | None] = mapped_column(ForeignKey("assets.id"))


class ProductionJob(Identity, Created, Base):
    __tablename__ = "production_jobs"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    package_id: Mapped[str] = mapped_column(ForeignKey("documentation_packages.id"), unique=True)
    status: Mapped[str] = mapped_column(default="authorized")
    input_snapshot: Mapped[dict] = mapped_column(Json)
    authorized_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    authorized_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ProductionOperation(Identity, Base):
    __tablename__ = "production_operations"
    job_id: Mapped[str] = mapped_column(ForeignKey("production_jobs.id"), index=True)
    machine_id: Mapped[str | None] = mapped_column(ForeignKey("machine_capabilities.id"))
    type: Mapped[str]
    status: Mapped[str]
    quantity: Mapped[float] = mapped_column(Numeric)
    unit: Mapped[str]
    estimated_person_hours: Mapped[float | None] = mapped_column(Numeric)
    actual_person_hours: Mapped[float | None] = mapped_column(Numeric)
    planned_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    planned_end: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    actual_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    actual_end: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    findings: Mapped[dict] = mapped_column(Json, default=dict)


class ActualProductionCost(Identity, Base):
    __tablename__ = "actual_production_costs"
    job_id: Mapped[str] = mapped_column(ForeignKey("production_jobs.id"), index=True)
    operation_id: Mapped[str | None] = mapped_column(ForeignKey("production_operations.id"))
    category: Mapped[str]
    quantity: Mapped[float | None] = mapped_column(Numeric)
    unit: Mapped[str | None]
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str]
    details: Mapped[dict] = mapped_column(Json)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class ShippingProvider(Identity, Base):
    __tablename__ = "shipping_providers"
    name: Mapped[str]
    service_config: Mapped[dict] = mapped_column(Json)


class ShippingQuote(Identity, Base):
    __tablename__ = "shipping_quotes"
    version_id: Mapped[str] = mapped_column(ForeignKey("project_versions.id"), index=True)
    material_option_id: Mapped[str | None] = mapped_column(ForeignKey("material_options.id"))
    order_id: Mapped[str | None] = mapped_column(ForeignKey("orders.id"))
    provider_id: Mapped[str] = mapped_column(ForeignKey("shipping_providers.id"))
    package_specifications: Mapped[dict] = mapped_column(Json)
    service_type: Mapped[str]
    price_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str]
    estimated_delivery: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Shipment(Identity, Base):
    __tablename__ = "shipments"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    shipping_quote_id: Mapped[str] = mapped_column(ForeignKey("shipping_quotes.id"))
    status: Mapped[str]
    tracking_number: Mapped[str | None]
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# Index every remaining FK: ownership checks and joins must not require table scans.
for _table in Base.metadata.tables.values():
    for _column in _table.columns:
        if _column.foreign_keys and not _column.primary_key and not _column.index:
            from sqlalchemy import Index
            if not any(list(index.columns) == [_column] for index in _table.indexes):
                Index(f"ix_{_table.name}_{_column.name}", _column)
