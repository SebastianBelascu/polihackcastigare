"""Authorized REST domain API and AG-UI workflow streaming for the separate frontend."""

import asyncio
import logging
from datetime import timedelta
from typing import Literal
from uuid import UUID, uuid5

from ag_ui.core import (
    CustomEvent, Interrupt, RunAgentInput, RunErrorEvent, RunFinishedEvent,
    RunFinishedInterruptOutcome, RunStartedEvent, StateSnapshotEvent, StepFinishedEvent,
    StepStartedEvent, TextMessageContentEvent, TextMessageEndEvent, TextMessageStartEvent,
    ToolCallArgsEvent, ToolCallEndEvent, ToolCallResultEvent, ToolCallStartEvent,
)
from ag_ui.encoder import EventEncoder
from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from langgraph.types import Command
from pydantic import Field
from pydantic import ValidationError
import jsonpatch
from ag_ui.core import StateDeltaEvent
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.protocols.a2ui import agent_surface, confirmation_surface
from app.services.commercial import accept_quote, create_quote, quote_group
from app.services.offer_email import head_of
from app.database.session import now, session_dependency, uid, SessionLocal
from app.services.documents import open_blockers, order_context, signed_url, store_asset
from app.database.models import (
    AIAccessRequest, AIQuota, AIQuotaAdjustment, Asset, ChatThread,
    DocumentationPackage, Message, PriceEstimate, PricingAssessment,
    ProductionFile, Project, ProjectMember, ProjectVersion, TechnicalReview, WorkflowRun,
    Quote, DesignCandidate, Order, Payment, Role, User,
)
from app.services.commercial_docs import furniture_lines, offer_pdf, order_pdf, orders_xlsx
from app.services.xlsx import XLSX_MIME
from app.services.projects import (
    candidate, commit, create_project, exact_version, materials_map,
    project_summary, propose_add, propose_edit, propose_remove, public_snapshot,
)
from app.domain.schemas import (
    AccessRequestInput, AddFurniture, BlockerResolutionInput, ClientDetails, ComponentEdit, Contract, CreateProject,
    RequirementsUpdate, Restore, ReviewInput, RoomUpdate, Snapshot, Mutation,
)
from app.core.security import Actor, current_actor, project_access

router = APIRouter()
DB = Depends(session_dependency)
AUTH = Depends(current_actor)


def record_dict(record, exclude=()) -> dict:
    return {col.key: getattr(record, col.key) for col in record.__table__.columns
            if col.key not in exclude}


@router.get("/health")
def health():
    return {"status": "ok", "service": "furniture-backend"}


@router.get("/me")
def me(actor: Actor = AUTH):
    return {"user_id": actor.id, "roles": sorted(actor.roles)}


@router.get("/projects")
def list_projects(actor: Actor = AUTH, db: Session = DB):
    query = select(Project)
    if "admin" not in actor.roles:
        member_ids = select(ProjectMember.project_id).where(ProjectMember.user_id == actor.id)
        query = query.where(or_(Project.user_id == actor.id, Project.id.in_(member_ids)))
    # Each project carries a summary for the history: design, room, offers and order.
    return [{**record_dict(p), "summary": project_summary(db, p)}
            for p in db.scalars(query.order_by(Project.updated_at.desc()))]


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
                         body.furniture_type, body.wall_index, body.offset_mm)
    return apply_candidate(db, actor, record, "Furniture added")


@router.post("/projects/{project_id}/furniture/{furniture_id}/remove")
def remove_furniture(project_id: UUID, furniture_id: UUID, body: Mutation, actor: Actor = AUTH,
                     db: Session = DB):
    """Takes one furniture out of the design (a new version: undo restores it)."""
    project_access(db, actor, str(project_id))
    record = propose_remove(db, actor, str(project_id), str(body.expected_version_id),
                            str(furniture_id), body.idempotency_key)
    return apply_candidate(db, actor, record, "Furniture removed")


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


@router.post("/projects/{project_id}/threads", status_code=201)
def new_thread(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    thread = ChatThread(id=uid(), project_id=str(project_id), user_id=actor.id, langgraph_thread_id=uid())
    db.add(thread)
    db.commit()
    return {"thread_id": thread.id}


def authorized_thread(db, actor, thread_id):
    thread = db.get(ChatThread, thread_id)
    if not thread or thread.user_id != actor.id:
        raise HTTPException(404, "Thread not found")
    project_access(db, actor, thread.project_id)
    return thread


@router.get("/threads/{thread_id}")
async def thread_history(thread_id: UUID, request: Request, actor: Actor = AUTH, db: Session = DB):
    thread = authorized_thread(db, actor, str(thread_id))
    state = await request.app.state.graph.aget_state({"configurable": {"thread_id": thread.langgraph_thread_id}})
    return {"thread_id": thread.id,
            "messages": [record_dict(m) for m in db.scalars(select(Message).where(
                Message.thread_id == thread.id).order_by(Message.created_at))],
            "pending_interactions": [{"id": i.id, "value": i.value} for i in state.interrupts]}


class WorkflowInput(Contract):
    project_id: UUID
    expected_version_id: UUID
    action: Literal["design", "estimate", "documentation"] = "design"
    selected_component_ids: list[UUID] = []
    order_id: UUID | None = None


def refusal_text(detail) -> str:
    """One line from an HTTPException detail: a validation result lists its blocking issues."""
    if isinstance(detail, dict) and "issues" in detail:
        errors = [i["message"] for i in detail["issues"] if i.get("severity") == "error"]
        return "; ".join(errors) or "Project validation failed"
    return detail if isinstance(detail, str) else str(detail)


def protocol_events(event, open_steps: list[str]) -> list:
    """One event of the workflow's custom stream as AG-UI events.

    Steps come from the graph nodes; tool calls and A2A task updates come from the agents, over
    A2A streaming. Only names, short arguments and outcomes are public: no prompts, no tool output.
    """
    if not isinstance(event, dict):
        return []
    kind = event.get("type")
    if kind == "step_started":
        open_steps.append(event["step"])
        return [StepStartedEvent(step_name=event["step"])]
    if kind == "tool_call":
        call_id = str(event.get("id") or uid())
        return [ToolCallStartEvent(tool_call_id=call_id, tool_call_name=str(event.get("name"))),
                ToolCallArgsEvent(tool_call_id=call_id, delta=str(event.get("args") or "{}")),
                ToolCallEndEvent(tool_call_id=call_id)]
    if kind == "tool_result":
        return [ToolCallResultEvent(message_id=uid(), tool_call_id=str(event.get("id") or uid()),
                                    content=str(event.get("status") or "success"))]
    if kind == "a2a":
        return [CustomEvent(name="a2a.task", value={k: v for k, v in event.items() if k != "type"})]
    return []


@router.post("/agent")
async def agent_endpoint(body: RunAgentInput, request: Request, actor: Actor = AUTH, db: Session = DB):
    try:
        props = WorkflowInput.model_validate(body.forwarded_props)
        UUID(body.thread_id)
        UUID(body.run_id)
    except (ValidationError, ValueError) as exc:
        raise HTTPException(422, "Invalid workflow context or UUID identifiers") from exc
    thread = authorized_thread(db, actor, body.thread_id)
    if thread.project_id != str(props.project_id):
        raise HTTPException(409, "Thread belongs to another project")
    project = project_access(db, actor, thread.project_id)
    graph = request.app.state.graph
    config = {"configurable": {"thread_id": thread.langgraph_thread_id}, "recursion_limit": 30}
    prior = await graph.aget_state(config)
    if body.resume:
        if len(body.resume) != 1 or len(prior.interrupts) != 1:
            raise HTTPException(409, "No matching suspended interaction")
        entry = body.resume[0]
        if (entry.interrupt_id != prior.interrupts[0].id
                or prior.values.get("user_id") != actor.id
                or str(props.expected_version_id) != prior.values.get("version_id")):
            raise HTTPException(409, "Resume interaction or version mismatch")
        decision = entry.payload if entry.status == "resolved" else {"approved": False, "dismissed": True}
        graph_input = Command(resume={entry.interrupt_id: decision})
        run_id = prior.values["run_id"]
    else:
        prior_run = db.get(WorkflowRun, prior.values.get("run_id")) if prior.values.get("run_id") else None
        lease = thread.lease_until
        if lease is not None and lease.tzinfo is None:
            lease = lease.replace(tzinfo=now().tzinfo)
        if (prior.next and not prior.interrupts and prior_run and prior_run.status == "running"
                and (lease is None or lease < now())):
            # The process died mid-run (no lease, nothing to resume): mark it abandoned.
            prior_run.status, prior_run.ended_at = "failed", now()
            db.commit()
        if prior.next and (prior.interrupts or not prior_run or prior_run.status != "failed"):
            raise HTTPException(409, "Resolve the existing pending workflow first")
        if project.current_version_id != str(props.expected_version_id) and props.action != "documentation":
            raise HTTPException(409, "Project version changed")
        user_messages = [m for m in body.messages if m.role == "user"]
        message = user_messages[-1].content if user_messages else ""
        if not isinstance(message, str) or len(message) > 16000:
            raise HTTPException(422, "Expected a text message of at most 16000 characters")
        if props.action == "documentation":
            if not props.order_id:
                raise HTTPException(422, "order_id is required")
            ctx = order_context(db, actor, str(props.order_id))
            if ctx["version"].id != str(props.expected_version_id) or ctx["version"].project_id != thread.project_id:
                raise HTTPException(409, "Order does not match project/version")
        if db.get(WorkflowRun, body.run_id):
            raise HTTPException(409, "runId was already used")
        run_id = body.run_id
        db.add(WorkflowRun(id=run_id, thread_id=thread.id, version_id=str(props.expected_version_id), stage=props.action))
        db.add(Message(thread_id=thread.id, role="user", content={"text": message}))
        graph_input = {"user_id": actor.id, "project_id": thread.project_id,
                       "version_id": str(props.expected_version_id), "thread_id": thread.id,
                       "run_id": run_id, "message": message, "action": props.action,
                       "order_id": str(props.order_id) if props.order_id else None,
                       "selected_component_ids": [str(x) for x in props.selected_component_ids],
                       "candidate_id": None, "rejected_candidate_id": None, "result": {},
                       "response": "", "approved": False,
                       "requested_action": "none"}
    # A lease prevents concurrent runs from racing on one LangGraph thread.
    acquired = db.execute(update(ChatThread).where(ChatThread.id == thread.id,
        or_(ChatThread.lease_until.is_(None), ChatThread.lease_until < now()))
        .values(lease_until=now()+timedelta(minutes=15)))
    if acquired.rowcount != 1:
        db.rollback()
        raise HTTPException(409, "Thread already has an active execution")
    if body.resume:
        current = await graph.aget_state(config)
        if len(current.interrupts) != 1 or current.interrupts[0].id != entry.interrupt_id:
            db.rollback()
            raise HTTPException(409, "No matching suspended interaction")
    db.commit()
    thread_id, project_id = thread.id, thread.project_id
    initial_snapshot = public_snapshot(db, actor, project_id)
    # The stream can run for minutes and uses its own short sessions: give this request's
    # connection back to the pool now instead of holding it until the stream ends.
    db.close()
    encoder = EventEncoder(accept=request.headers.get("accept"))

    async def stream():
        try:
            yield encoder.encode(RunStartedEvent(thread_id=thread_id, run_id=body.run_id))
            yield encoder.encode(StateSnapshotEvent(snapshot=initial_snapshot))
            open_steps: list[str] = []
            async with asyncio.timeout(600):
                async for mode, chunk in graph.astream(graph_input, config,
                                                       stream_mode=["updates", "custom"]):
                    if mode == "custom":
                        for event in protocol_events(chunk, open_steps):
                            yield encoder.encode(event)
                        continue
                    for node in chunk:
                        if node != "__interrupt__":
                            yield encoder.encode(CustomEvent(name="workflow.stage", value={"stage": node}))
                            if node in open_steps:
                                open_steps.remove(node)
                                yield encoder.encode(StepFinishedEvent(step_name=node))
            # A node suspended by an interrupt has started but not finished: close its step.
            for node in open_steps:
                yield encoder.encode(StepFinishedEvent(step_name=node))
            state = await graph.aget_state(config)
            with SessionLocal() as session:
                snapshot = public_snapshot(session, actor, project_id)
                run = session.get(WorkflowRun, run_id)
                run.status = "suspended" if state.interrupts else "completed"
                if not state.interrupts:
                    run.ended_at = now()
                text = state.values.get("response", "")
                if text:
                    session.add(Message(thread_id=thread_id, role="assistant", content={"text": text}))
                session.commit()
            interrupts = []
            for item in state.interrupts:
                snapshot["pending_interaction"] = {"id": item.id, **item.value}
                for message in confirmation_surface(item.id, item.value["message"], item.value["expected_version_id"]):
                    yield encoder.encode(CustomEvent(name="a2ui", value=message))
                interrupts.append(Interrupt(
                    id=item.id, reason=item.value["kind"], message=item.value["message"],
                    response_schema={"type": "object", "required": ["approved"],
                                     "properties": {"approved": {"type": "boolean"}}},
                    metadata={"candidate_id": item.value["candidate_id"],
                              "expected_version_id": item.value["expected_version_id"]}))
            result = state.values.get("result") or {}
            if not interrupts and result.get("needs_details") and result.get("ui"):
                # The form the design agent chose for its question, checked against the catalog.
                for message in agent_surface(f"ui_{run_id}", result["ui"]):
                    yield encoder.encode(CustomEvent(name="a2ui", value=message))
            delta = jsonpatch.make_patch(initial_snapshot, snapshot).patch
            if delta:
                yield encoder.encode(StateDeltaEvent(delta=delta))
            yield encoder.encode(StateSnapshotEvent(snapshot=snapshot))
            if text:
                message_id = uid()
                yield encoder.encode(TextMessageStartEvent(message_id=message_id, role="assistant"))
                yield encoder.encode(TextMessageContentEvent(message_id=message_id, delta=text))
                yield encoder.encode(TextMessageEndEvent(message_id=message_id))
            yield encoder.encode(RunFinishedEvent(
                thread_id=thread_id, run_id=body.run_id, result=state.values.get("result", {}),
                outcome=RunFinishedInterruptOutcome(type="interrupt", interrupts=interrupts)
                if interrupts else None))
        except (asyncio.CancelledError, GeneratorExit):
            with SessionLocal() as session:
                run = session.get(WorkflowRun, run_id)
                if run:
                    run.status, run.ended_at = "failed", now()
                    session.commit()
            raise
        except Exception as exc:
            logging.getLogger(__name__).exception("Workflow failed: %s", run_id)
            with SessionLocal() as session:
                run = session.get(WorkflowRun, run_id)
                if run:
                    run.status, run.ended_at = "failed", now()
                    session.commit()
            from app.workflows.graph import AgentUnavailable
            unavailable = next((e for e in (exc, exc.__cause__, exc.__context__)
                                if isinstance(e, AgentUnavailable)), None)
            if unavailable:
                yield encoder.encode(RunErrorEvent(message=str(unavailable), code="agent_unavailable"))
            elif isinstance(exc, HTTPException) and exc.status_code == 429:
                yield encoder.encode(RunErrorEvent(message="Execuția nu a putut fi finalizată.",
                                                   code="quota_exhausted"))
            elif isinstance(exc, HTTPException) and 400 <= exc.status_code < 500:
                # a refusal the user can act on (panel too large, stale version, no prices):
                # say why instead of a generic failure
                yield encoder.encode(RunErrorEvent(message=refusal_text(exc.detail),
                                                   code="rejected"))
            else:
                yield encoder.encode(RunErrorEvent(message="Execuția nu a putut fi finalizată.",
                                                   code="workflow_failed"))
        finally:
            with SessionLocal() as session:
                session.execute(update(ChatThread).where(ChatThread.id == thread_id).values(lease_until=None))
                session.commit()

    return StreamingResponse(stream(), media_type=encoder.get_content_type(),
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


class WorkflowOperation(Mutation):
    thread_id: UUID


@router.post("/projects/{project_id}/estimate")
async def estimate_project(project_id: UUID, body: WorkflowOperation, request: Request,
                            actor: Actor = AUTH, db: Session = DB):
    """Convenience route using the identical authorized AG-UI execution path."""
    context = RunAgentInput(thread_id=str(body.thread_id),
        run_id=str(uuid5(project_id, body.idempotency_key)), messages=[], tools=[], context=[],
        forwarded_props={"project_id": str(project_id),
                         "expected_version_id": str(body.expected_version_id), "action": "estimate"})
    return await agent_endpoint(context, request, actor, db)


@router.post("/orders/{order_id}/documentation")
async def document_order(order_id: UUID, body: WorkflowOperation, request: Request,
                          actor: Actor = AUTH, db: Session = DB):
    ctx = order_context(db, actor, str(order_id))
    context = RunAgentInput(thread_id=str(body.thread_id),
        run_id=str(uuid5(order_id, body.idempotency_key)), messages=[], tools=[], context=[],
        forwarded_props={"project_id": ctx["version"].project_id,
                         "expected_version_id": str(body.expected_version_id),
                         "action": "documentation", "order_id": str(order_id)})
    return await agent_endpoint(context, request, actor, db)


@router.get("/projects/{project_id}/candidates/{candidate_id}")
def preview_candidate(project_id: UUID, candidate_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    record = db.get(DesignCandidate, str(candidate_id))
    if not record or record.project_id != str(project_id):
        raise HTTPException(404, "Candidate not found")
    return {"candidate_id": record.id, "base_version_id": record.base_version_id,
            "snapshot": record.proposed_snapshot, "status": record.status}


@router.get("/runs/{run_id}")
def get_run(run_id: UUID, actor: Actor = AUTH, db: Session = DB):
    run = db.get(WorkflowRun, str(run_id))
    if not run:
        raise HTTPException(404, "Workflow run not found")
    authorized_thread(db, actor, run.thread_id)
    return record_dict(run)


class QuoteInput(Mutation):
    estimate_id: UUID


def quote_payload(db, quote: Quote) -> dict:
    """A quote with every variant of its offer, cheapest first."""
    head = head_of(db, quote)
    out = record_dict(quote, {"idempotency_key"})
    out["variants"] = [record_dict(q, {"idempotency_key", "specifications_snapshot"})
                       for q in quote_group(db, head)]
    return out


@router.post("/projects/{project_id}/quotes")
async def issue_quote(project_id: UUID, body: QuoteInput, actor: Actor = AUTH, db: Session = DB):
    quote = create_quote(db, actor, str(project_id), str(body.estimate_id),
                          str(body.expected_version_id), body.idempotency_key)
    user = db.get(User, actor.id)
    customer = {"name": user.name if user else "", "email": user.email if user else ""}
    version = db.get(ProjectVersion, quote.version_id)
    materials = materials_map(db)
    # One PDF per offer variant; a retried request only fills in what is missing.
    for q in quote_group(db, quote):
        if q.pdf_asset_id:
            continue
        content = offer_pdf(q, version, db.get(PriceEstimate, q.estimate_id), materials, customer)
        asset = await store_asset(db, str(project_id), q.version_id, "quote", "application/pdf",
                                  content)
        q.pdf_asset_id = asset.id
    db.commit()
    return quote_payload(db, quote)


class Acceptance(Contract):
    idempotency_key: str = Field(min_length=8, max_length=200)
    accepted: Literal[True]
    client: ClientDetails | None = None


def confirmation_key(project_id: str, order_id: str) -> str:
    return f"{project_id}/orders/{order_id}/confirmation"


@router.post("/quotes/{quote_id}/accept")
async def accept(quote_id: UUID, body: Acceptance, actor: Actor = AUTH, db: Session = DB):
    order = accept_quote(db, actor, str(quote_id), body.idempotency_key,
                         body.client.model_dump() if body.client else None)
    result = record_dict(order)
    # The order confirmation is the contract's durable record (OUG 34/2014 art. 12). The order
    # itself is already committed: a storage outage must not undo the client's acceptance.
    try:
        quote = db.get(Quote, order.quote_id)
        version = db.get(ProjectVersion, quote.version_id)
        user = db.get(User, order.accepted_by)
        content = order_pdf(order, quote, version, db.get(PriceEstimate, quote.estimate_id),
                            materials_map(db), order.delivery_address or {}, user.email if user else "")
        asset = await store_asset(db, version.project_id, version.id, "order_confirmation",
                                  "application/pdf", content,
                                  confirmation_key(version.project_id, order.id))
        db.commit()
        result["confirmation_asset_id"] = asset.id
    except Exception:
        db.rollback()
        logging.getLogger(__name__).exception("Order confirmation PDF failed for %s", order.id)
        result["confirmation_asset_id"] = None
    return result


@router.get("/projects/{project_id}/quotes")
def list_quotes(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    return [record_dict(q, {"idempotency_key"}) for q in db.scalars(select(Quote).where(Quote.version_id.in_(
        select(ProjectVersion.id).where(ProjectVersion.project_id == str(project_id))))
        .order_by(Quote.created_at.desc()))]


@router.get("/orders/{order_id}")
def get_order(order_id: UUID, actor: Actor = AUTH, db: Session = DB):
    ctx = order_context(db, actor, str(order_id))
    order = ctx["order"]
    confirmation = db.scalar(select(Asset.id).where(
        Asset.storage_key == confirmation_key(ctx["version"].project_id, order.id)))
    return {**record_dict(order, {"delivery_address"}), "version_id": ctx["version"].id,
            "client": order.delivery_address or None, "confirmation_asset_id": confirmation}


def visible_orders(db: Session, actor: Actor, staff_only: bool = False):
    """(order, quote, version, project) rows the actor may see: every order for admins, orders of
    projects where they are commercial/technical staff, and (unless staff_only) their own."""
    query = (select(Order, Quote, ProjectVersion, Project).join(Quote, Quote.id == Order.quote_id)
             .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
             .join(Project, Project.id == ProjectVersion.project_id)
             .order_by(Order.accepted_at.desc()))
    if "admin" not in actor.roles:
        staff = (select(ProjectMember.project_id).join(Role, Role.id == ProjectMember.role_id)
                 .where(ProjectMember.user_id == actor.id,
                        Role.name.in_(["commercial", "technical"])))
        allowed = Project.id.in_(staff)
        query = query.where(allowed if staff_only else or_(allowed, Project.user_id == actor.id))
    return db.execute(query).all()


def paid_minor(db: Session, order_id: str) -> int:
    return sum(p.amount_minor for p in db.scalars(select(Payment).where(
        Payment.order_id == order_id, Payment.status == "confirmed")))


@router.get("/orders")
def list_orders(actor: Actor = AUTH, db: Session = DB):
    """Orders list for the workshop (and a client's own orders), with each order's quote, so the
    page needs no request per order. Packages, payments and confirmations are read in one query
    each: the database is remote and every round trip counts."""
    rows = visible_orders(db, actor)
    ids = [order.id for order, *_ in rows]
    packages: dict[str, DocumentationPackage] = {}
    paid: dict[str, int] = {}
    confirmations: dict[str, str] = {}
    if ids:
        for package in db.scalars(select(DocumentationPackage).where(
                DocumentationPackage.order_id.in_(ids)).order_by(DocumentationPackage.created_at)):
            packages[package.order_id] = package  # the newest one wins
        for payment in db.scalars(select(Payment).where(Payment.order_id.in_(ids),
                                                        Payment.status == "confirmed")):
            paid[payment.order_id] = paid.get(payment.order_id, 0) + payment.amount_minor
        keys = {confirmation_key(project.id, order.id): order.id for order, _, _, project in rows}
        for asset_id, key in db.execute(select(Asset.id, Asset.storage_key).where(
                Asset.storage_key.in_(list(keys)))):
            confirmations[keys[key]] = asset_id
    out = []
    for order, quote, version, project in rows:
        package = packages.get(order.id)
        out.append({**record_dict(order, {"delivery_address", "idempotency_key"}),
                    "version_id": version.id, "project_id": project.id, "project_name": project.name,
                    "client": order.delivery_address or None, "paid_minor": paid.get(order.id, 0),
                    "package_id": package.id if package else None,
                    "package_status": package.status if package else None,
                    "confirmation_asset_id": confirmations.get(order.id),
                    "quote": record_dict(quote, {"idempotency_key"})})
    return out


@router.get("/ai-access-requests")
def all_access_requests(actor: Actor = AUTH, db: Session = DB):
    """Every AI access request on the projects the actor can open (all of them for an admin), with
    the project and its quota usage: one query instead of one request per project."""
    query = (select(AIAccessRequest, AIQuota).join(AIQuota, AIQuota.id == AIAccessRequest.quota_id)
             .order_by(AIAccessRequest.created_at.desc()))
    if "admin" not in actor.roles:
        member_ids = select(ProjectMember.project_id).where(ProjectMember.user_id == actor.id)
        own = select(Project.id).where(Project.user_id == actor.id)
        query = query.where(or_(AIQuota.project_id.in_(member_ids), AIQuota.project_id.in_(own)))
    return [{**record_dict(request), "project_id": quota.project_id,
             "used_tokens": quota.used_tokens, "reserved_tokens": quota.reserved_tokens,
             "limit_tokens": quota.limit_tokens} for request, quota in db.execute(query).all()]


@router.get("/accounting/orders.xlsx")
def export_orders(actor: Actor = AUTH, db: Session = DB):
    """Orders export for the accountant: client identity (CUI for companies), VAT split and
    deposit status. Admins see every order; commercial and technical staff see their projects."""
    rows = visible_orders(db, actor, staff_only=True)
    if not rows and "admin" not in actor.roles and not actor.roles & {"commercial", "technical"}:
        raise HTTPException(403, "This export requires a commercial, technical or admin role")
    materials = materials_map(db)
    entries = []
    for order, quote, version, _ in sorted(rows, key=lambda row: row[0].accepted_at):
        paid = paid_minor(db, order.id)
        entries.append({"order": order, "quote": quote, "client": order.delivery_address,
                        "estimate": db.get(PriceEstimate, quote.estimate_id),
                        "products": [f"{line['name']} {line['size']}" for line in
                                     furniture_lines(quote.specifications_snapshot or version.snapshot,
                                                     materials)],
                        "paid_minor": paid, "status": order.status})
    return Response(orders_xlsx(entries), media_type=XLSX_MIME,
                    headers={"Content-Disposition": 'attachment; filename="comenzi.xlsx"'})


@router.get("/orders/{order_id}/documents")
def order_documents(order_id: UUID, actor: Actor = AUTH, db: Session = DB):
    ctx = order_context(db, actor, str(order_id))
    project_access(db, actor, ctx["version"].project_id, {"technical", "designer"})
    packages = db.scalars(select(DocumentationPackage).where(DocumentationPackage.order_id == str(order_id))).all()
    return [{**record_dict(p), "files": [record_dict(f) for f in db.scalars(select(ProductionFile)
             .where(ProductionFile.package_id == p.id))]} for p in packages]


@router.post("/documentation/{package_id}/review")
def technical_review(package_id: UUID, body: ReviewInput, actor: Actor = AUTH, db: Session = DB):
    package = db.get(DocumentationPackage, str(package_id))
    if not package:
        raise HTTPException(404, "Package not found")
    ctx = order_context(db, actor, package.order_id)
    project_access(db, actor, ctx["version"].project_id, {"technical"})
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
    package = db.scalar(select(DocumentationPackage).where(
        DocumentationPackage.id == str(package_id)).with_for_update())
    if not package:
        raise HTTPException(404, "Package not found")
    ctx = order_context(db, actor, package.order_id)
    project_access(db, actor, ctx["version"].project_id, {"technical"})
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


@router.post("/assessments/{assessment_id}/review")
def commercial_review(assessment_id: UUID, body: ReviewInput, actor: Actor = AUTH, db: Session = DB):
    record = db.get(PricingAssessment, str(assessment_id))
    if not record:
        raise HTTPException(404, "Assessment not found")
    version = db.get(ProjectVersion, record.version_id)
    project_access(db, actor, version.project_id, {"commercial"})
    record.review_status = body.decision
    db.commit()
    return {"assessment_id": record.id, "review_status": record.review_status}


@router.get("/projects/{project_id}/estimates")
def estimates(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project = project_access(db, actor, str(project_id))
    records = db.scalars(select(PriceEstimate).where(PriceEstimate.version_id.in_(
        select(ProjectVersion.id).where(ProjectVersion.project_id == project.id)),
        PriceEstimate.variant_of.is_(None))
        .order_by(PriceEstimate.created_at.desc())).all()
    return [{"id": e.id, "version_id": e.version_id, "status": e.status,
             "total_minor": e.total_minor, "subtotal_minor": e.subtotal_minor,
             "tax_minor": e.tax_minor, "currency": e.currency} for e in records]


@router.get("/projects/{project_id}/ai-usage")
def ai_usage(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    return public_snapshot(db, actor, str(project_id))["ai_usage"]


@router.post("/projects/{project_id}/ai-access-requests")
def request_access(project_id: UUID, body: AccessRequestInput, actor: Actor = AUTH, db: Session = DB):
    project = project_access(db, actor, str(project_id))
    quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project.id, AIQuota.user_id == project.user_id))
    record = AIAccessRequest(quota_id=quota.id, requested_by=actor.id, **body.model_dump())
    db.add(record)
    db.commit()
    return record_dict(record)


@router.post("/ai-access-requests/{access_id}/review")
def review_access(access_id: UUID, body: ReviewInput, actor: Actor = AUTH, db: Session = DB):
    record = db.scalar(select(AIAccessRequest).where(AIAccessRequest.id == str(access_id)).with_for_update())
    if not record:
        raise HTTPException(404, "Request not found")
    quota = db.get(AIQuota, record.quota_id)
    project_access(db, actor, quota.project_id, {"designer"})
    if record.requested_by == actor.id:
        raise HTTPException(403, "Cannot approve your own quota request")
    if record.status != "pending":
        return record_dict(record)
    record.status, record.reviewed_by, record.reviewed_at = body.decision, actor.id, now()
    if body.decision == "approved":
        db.execute(update(AIQuota).where(AIQuota.id == quota.id)
                   .values(limit_tokens=AIQuota.limit_tokens+record.requested_tokens))
        db.add(AIQuotaAdjustment(quota_id=quota.id, access_request_id=record.id, actor_id=actor.id,
                                 delta_tokens=record.requested_tokens, reason=body.comments))
    db.commit()
    return record_dict(record)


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
        from PIL import Image, UnidentifiedImageError
        from io import BytesIO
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
