"""Conversation history and AG-UI execution."""

import asyncio
import logging
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID, uuid5

import jsonpatch
from ag_ui.core import (
    CustomEvent,
    RunAgentInput,
    RunErrorEvent,
    RunFinishedEvent,
    RunStartedEvent,
    StateDeltaEvent,
    StateSnapshotEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
)
from ag_ui.encoder import EventEncoder
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from langgraph.types import Command, StateSnapshot
from pydantic import ValidationError
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB, record_dict
from app.core.security import Actor, project_access
from app.database.models import (
    ChatThread,
    Message,
    WorkflowRun,
)
from app.database.session import SessionLocal, now, uid
from app.domain.schemas import (
    Contract,
    Mutation,
)
from app.protocols.a2ui import confirmation_surface
from app.services.commercial import order_details
from app.services.projects import (
    public_snapshot,
)

router = APIRouter()


@router.post("/projects/{project_id}/threads", status_code=201)
def new_thread(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    thread = ChatThread(id=uid(), project_id=str(project_id), user_id=actor.id, langgraph_thread_id=uid())
    db.add(thread)
    db.commit()
    return {"thread_id": thread.id}


def authorized_thread(db: Session, actor: Actor, thread_id: str) -> ChatThread:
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


def acquire_thread(db: Session, thread_id: str) -> datetime:
    timestamp = now()
    lease_until = timestamp + timedelta(minutes=15)
    acquired = db.execute(update(ChatThread).where(
        ChatThread.id == thread_id,
        or_(ChatThread.lease_until.is_(None), ChatThread.lease_until < timestamp),
    ).values(lease_until=lease_until))
    if acquired.rowcount != 1:
        db.rollback()
        raise HTTPException(409, "Thread already has an active execution")
    db.commit()
    return lease_until


def release_thread(thread_id: str, lease_until: datetime) -> None:
    with SessionLocal() as session:
        session.execute(update(ChatThread).where(
            ChatThread.id == thread_id, ChatThread.lease_until == lease_until,
        ).values(lease_until=None))
        session.commit()


def fail_run(run_id: str) -> None:
    with SessionLocal() as session:
        run = session.get(WorkflowRun, run_id)
        if run:
            run.status, run.ended_at = "failed", now()
            session.commit()


def resume_workflow(body: RunAgentInput, props: WorkflowInput, prior: StateSnapshot, actor: Actor):
    if len(body.resume) != 1 or len(prior.interrupts) != 1:
        raise HTTPException(409, "No matching suspended interaction")
    entry = body.resume[0]
    if (entry.interrupt_id != prior.interrupts[0].id
            or prior.values.get("user_id") != actor.id
            or str(props.expected_version_id) != prior.values.get("version_id")):
        raise HTTPException(409, "Resume interaction or version mismatch")
    decision = entry.payload if entry.status == "resolved" else {"approved": False, "dismissed": True}
    return Command(resume={entry.interrupt_id: decision}), prior.values["run_id"]


def prepare_workflow(db, body, props, prior, thread, project, actor):
    prior_run = db.get(WorkflowRun, prior.values.get("run_id")) if prior.values.get("run_id") else None
    if prior.next and not prior.interrupts and prior_run and prior_run.status == "running":
        prior_run.status, prior_run.ended_at = "failed", now()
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
        ctx = order_details(db, actor, str(props.order_id))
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
    return graph_input, run_id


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
    thread_id = thread.id
    graph = request.app.state.graph
    config = {"configurable": {"thread_id": thread.langgraph_thread_id}, "recursion_limit": 30}
    lease_until = acquire_thread(db, thread_id)
    try:
        # Read the checkpoint after acquiring the lease so it reflects the previous execution.
        prior = await graph.aget_state(config)
        project = project_access(db, actor, thread.project_id)
        if body.resume:
            graph_input, run_id = resume_workflow(body, props, prior, actor)
            run = db.get(WorkflowRun, run_id)
            run.status, run.ended_at = "running", None
        else:
            graph_input, run_id = prepare_workflow(db, body, props, prior, thread, project, actor)
        initial_snapshot = public_snapshot(db, actor, project.id)
        encoder = EventEncoder(accept=request.headers.get("accept"))
        db.commit()
    except BaseException:
        db.rollback()
        release_thread(thread_id, lease_until)
        raise

    async def stream():
        finished = False
        try:
            yield encoder.encode(RunStartedEvent(thread_id=thread.id, run_id=body.run_id))
            yield encoder.encode(StateSnapshotEvent(snapshot=initial_snapshot))
            async with asyncio.timeout(600):
                async for update_value in graph.astream(graph_input, config, stream_mode="updates"):
                    for node in update_value:
                        if node != "__interrupt__":
                            yield encoder.encode(CustomEvent(name="workflow.stage", value={"stage": node}))
            state = await graph.aget_state(config)
            snapshot, text = complete_run(run_id, thread, actor, state)
            finished = True
            for event in completion_events(thread.id, body.run_id, initial_snapshot, snapshot, state, text):
                yield encoder.encode(event)
        except (asyncio.CancelledError, GeneratorExit):
            if not finished:
                fail_run(run_id)
            raise
        except Exception as exc:
            logging.getLogger(__name__).exception("Workflow failed: %s", run_id)
            if not finished:
                fail_run(run_id)
            yield encoder.encode(workflow_error(exc))
        finally:
            release_thread(thread_id, lease_until)

    return StreamingResponse(stream(), media_type=encoder.get_content_type(),
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def complete_run(run_id: str, thread: ChatThread, actor: Actor, state: StateSnapshot) -> tuple[dict, str]:
    text = state.values.get("response", "")
    with SessionLocal() as session:
        snapshot = public_snapshot(session, actor, thread.project_id)
        run = session.get(WorkflowRun, run_id)
        run.status = "suspended" if state.interrupts else "completed"
        if not state.interrupts:
            run.ended_at = now()
        if text:
            session.add(Message(thread_id=thread.id, role="assistant", content={"text": text}))
        session.commit()
    return snapshot, text


def completion_events(thread_id, run_id, initial_snapshot, snapshot, state, text):
    for item in state.interrupts:
        snapshot["pending_interaction"] = {"id": item.id, **item.value}
        surface = confirmation_surface(item.id, item.value["message"], item.value["expected_version_id"])
        for message in surface:
            yield CustomEvent(name="a2ui", value=message)
    delta = jsonpatch.make_patch(initial_snapshot, snapshot).patch
    if delta:
        yield StateDeltaEvent(delta=delta)
    yield StateSnapshotEvent(snapshot=snapshot)
    if text:
        message_id = uid()
        yield TextMessageStartEvent(message_id=message_id, role="assistant")
        yield TextMessageContentEvent(message_id=message_id, delta=text)
        yield TextMessageEndEvent(message_id=message_id)
    yield RunFinishedEvent(thread_id=thread_id, run_id=run_id, result=state.values.get("result", {}))


def workflow_error(exc: Exception) -> RunErrorEvent:
    from app.workflows.graph import AgentUnavailable

    for error in (exc, exc.__cause__, exc.__context__):
        if isinstance(error, AgentUnavailable):
            return RunErrorEvent(message=str(error), code="agent_unavailable")
    code = "quota_exhausted" if isinstance(exc, HTTPException) and exc.status_code == 429 else "workflow_failed"
    return RunErrorEvent(message="Execu?ia nu a putut fi finalizat?.", code=code)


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
    ctx = order_details(db, actor, str(order_id))
    context = RunAgentInput(thread_id=str(body.thread_id),
        run_id=str(uuid5(order_id, body.idempotency_key)), messages=[], tools=[], context=[],
        forwarded_props={"project_id": ctx["version"].project_id,
                         "expected_version_id": str(body.expected_version_id),
                         "action": "documentation", "order_id": str(order_id)})
    return await agent_endpoint(context, request, actor, db)


@router.get("/runs/{run_id}")
def get_run(run_id: UUID, actor: Actor = AUTH, db: Session = DB):
    run = db.get(WorkflowRun, str(run_id))
    if not run:
        raise HTTPException(404, "Workflow run not found")
    authorized_thread(db, actor, run.thread_id)
    return record_dict(run)
