"""Deterministic LangGraph orchestration, real A2A delegation and explicit human approval."""

import asyncio
import json
import time
from typing import Any, TypedDict

import httpx
import inspect

from a2a.client.errors import A2AClientError, A2AClientHTTPError
from a2a.client.transports.jsonrpc import JsonRpcTransport
from a2a.types import (
    AgentCard, Message, MessageSendConfiguration, MessageSendParams, Part, Role as A2ARole,
    Task, TaskArtifactUpdateEvent, TaskQueryParams, TaskState, TaskStatusUpdateEvent, TextPart,
)
from fastapi import HTTPException
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt
from sqlalchemy import select

from app.services.commercial import finish_estimate, prepare_estimate
from app.core.config import agent_url, settings
from app.database.session import SessionLocal, now, uid
from app.database.models import AgentRun, AgentSession, DesignCandidate
from app.services.projects import commit
from app.domain.schemas import CommercialAssessment, DesignResult, TechnicalAssessment
from app.core.security import actor_from_db, project_access
from app.protocols.mcp import execution_grant


class WorkflowState(TypedDict, total=False):
    user_id: str
    project_id: str
    version_id: str
    thread_id: str
    run_id: str
    action: str
    message: str
    selected_component_ids: list[str]
    order_id: str
    prepared: dict
    agent_result: dict
    candidate_id: str | None
    rejected_candidate_id: str | None
    approved: bool
    response: str
    result: dict[str, Any]
    requested_action: str


AGENT_LABELS = {"design": "de design", "pricing": "de preț",
                "documentation_execution": "de documentație"}
# Worst case of one agent: max_agent_steps model calls of up to 90 s each, plus tools.
AGENT_DEADLINE_S = 600


class AgentUnavailable(RuntimeError):
    """The agent's A2A server is not reachable (process stopped or wrong URL)."""

    def __init__(self, agent: str):
        super().__init__(f"Agentul {AGENT_LABELS.get(agent, agent)} nu răspunde. "
                         "Verifică dacă procesul lui rulează.")


def agent_execution_key(state: WorkflowState, agent: str) -> str:
    key = f"{state['run_id']}:{agent}"
    if agent == "design" and (rejected_candidate_id := state.get("rejected_candidate_id")):
        return f"{key}:{rejected_candidate_id}"
    return key


def stream_emit(event: dict):
    """Publish a protocol event on the LangGraph custom stream (the API turns it into AG-UI)."""
    try:
        from langgraph.config import get_stream_writer
        get_stream_writer()(event)
    except Exception:
        # Outside a streamed graph run (tests, plain invoke) there is nobody to tell.
        pass


def data_parts(message) -> list[dict]:
    return [part.root.data for part in (message.parts if message else [])
            if isinstance(getattr(part.root, "data", None), dict)]


async def call_agent(state: WorkflowState, agent: str, payload: dict, *, key_suffix: str | None = None,
                     caller: str = "langgraph", emit=None) -> dict:
    """Delegate to one agent over A2A (message/stream) and return its structured result.

    `caller` is who speaks: LangGraph, or another agent consulting this one. Every A2A step
    (send, task state, the agent's tool calls) is passed to `emit` as it happens.
    """
    async def tell(event: dict):
        try:
            out = (emit or stream_emit)(event)
            if inspect.isawaitable(out):
                await out
        except Exception:
            pass

    key = agent_execution_key(state, agent)
    if key_suffix:
        key = f"{key}:{key_suffix}"
    with SessionLocal() as db:
        prior = db.scalar(select(AgentRun).where(AgentRun.idempotency_key == key))
        if prior and prior.status == "completed":
            return prior.result["output"]
        if prior:
            # Uncertain replay must never start another billable execution silently.
            raise HTTPException(409, "Agent execution already started; inspect task before retry")
        session = db.scalar(select(AgentSession).where(
            AgentSession.thread_id == state["thread_id"], AgentSession.agent_name == agent))
        if not session:
            session = AgentSession(id=uid(), thread_id=state["thread_id"], agent_name=agent)
            db.add(session)
            db.flush()
        run = AgentRun(id=uid(), workflow_run_id=state["run_id"], session_id=session.id,
                       version_id=state["version_id"], idempotency_key=key,
                       result={"input": payload}, a2a_message_id=uid())
        db.add(run)
        db.commit()
        run_id, message_id, context_id = run.id, run.a2a_message_id, session.a2a_context_id
    extra = {"selected_component_ids": state.get("selected_component_ids", [])}
    if state.get("order_id"):
        extra["order_id"] = state["order_id"]
    grant = execution_grant(agent, state["user_id"], state["project_id"],
                            state["version_id"], run_id, extra)
    ids = {"task_id": None, "context_id": context_id, "state": None}

    def a2a_event(method: str, direction: str, **more) -> dict:
        return {"type": "a2a", "from": caller, "to": agent, "method": method,
                "direction": direction, "task_id": ids["task_id"],
                "context_id": ids["context_id"], **more}

    def remember(task_id: str, new_context_id: str | None):
        if ids["task_id"]:
            return
        ids["task_id"], ids["context_id"] = task_id, new_context_id
        with SessionLocal() as db:
            record = db.get(AgentRun, run_id)
            record.a2a_task_id = task_id
            db.get(AgentSession, record.session_id).a2a_context_id = new_context_id
            db.commit()

    async def on_status(status):
        """One task status update: the state itself, plus what the agent reports it is doing."""
        for data in data_parts(status.message):
            kind = data.get("kind")
            if kind in ("tool_call", "tool_result"):
                await tell({"type": kind, "agent": agent, "task_id": ids["task_id"],
                            **{k: v for k, v in data.items() if k != "kind"}})
            elif kind == "a2a":
                # The agent consulted another agent: its own A2A exchange, passed along.
                await tell({k: v for k, v in data.items() if k != "kind"} | {"type": "a2a"})
        if status.state.value != ids["state"]:
            # "working" repeats with every step the agent reports: the state is told once.
            ids["state"] = status.state.value
            await tell(a2a_event("tasks/statusUpdate", "response", state=status.state.value))

    try:
        # Reads wait as long as one model call may take; a silent stream falls back to polling.
        async with httpx.AsyncClient(timeout=httpx.Timeout(30, read=240), headers={
            "Authorization": f"Bearer {settings().service_token}"}) as http:
            # Each agent is its own A2A server; only the configured URL is trusted.
            url = agent_url(agent)
            try:
                card_response = await http.get(url + "/.well-known/agent-card.json")
            except httpx.TransportError as exc:
                raise AgentUnavailable(agent) from exc
            card_response.raise_for_status()
            card = AgentCard.model_validate(card_response.json())
            if card.url != url:
                raise ValueError("Agent Card URL is not the configured allowlisted endpoint")
            client = JsonRpcTransport(http, agent_card=card, url=url)
            message = Message(role=A2ARole.user, message_id=message_id, context_id=context_id,
                              parts=[Part(root=TextPart(text=json.dumps({
                                  "execution_token": grant, "input": payload})))])
            params = MessageSendParams(message=message, configuration=MessageSendConfiguration(
                blocking=False, accepted_output_modes=["application/json"]))
            deadline = time.monotonic() + AGENT_DEADLINE_S
            task = None
            if card.capabilities.streaming:
                # message/stream: the agent's task updates arrive while it works.
                await tell(a2a_event("message/stream", "request"))
                try:
                    async with asyncio.timeout(AGENT_DEADLINE_S):
                        async for event in client.send_message_streaming(params):
                            if isinstance(event, Task):
                                remember(event.id, event.context_id)
                                task = event
                                await on_status(event.status)
                            elif isinstance(event, TaskStatusUpdateEvent):
                                remember(event.task_id, event.context_id)
                                await on_status(event.status)
                            elif isinstance(event, TaskArtifactUpdateEvent):
                                remember(event.task_id, event.context_id)
                                await tell(a2a_event("tasks/artifactUpdate", "response",
                                                     artifact=event.artifact.name))
                            else:
                                raise RuntimeError("Agent did not return an A2A task")
                except TimeoutError:
                    raise TimeoutError("A2A task deadline reached") from None
                except (httpx.TransportError, A2AClientError) as exc:
                    if not ids["task_id"]:
                        # Nothing was accepted: the agent is not reachable.
                        raise AgentUnavailable(agent) from exc
                    # The stream dropped after the task started: follow it by polling below.
                if not ids["task_id"]:
                    raise RuntimeError("Agent did not return an A2A task")
                # The stored task is the authority for the final state and the artifacts.
                task = None
            else:
                await tell(a2a_event("message/send", "request"))
                task = await client.send_message(params)
                if not isinstance(task, Task):
                    raise RuntimeError("Agent did not return an A2A task")
                remember(task.id, task.context_id)
            attempt = 0
            poll_failures = 0  # consecutive failed status polls
            result = None
            while True:
                if task is not None:
                    if task.status.state == TaskState.completed:
                        break
                    if task.status.state == TaskState.input_required:
                        # The agent needs the user: its question is the result of this turn. The
                        # answer continues in the same A2A context.
                        asked = data_parts(task.status.message)
                        if len(asked) == 1:
                            result = asked[0]
                            break
                    if task.status.state in (TaskState.failed, TaskState.canceled, TaskState.rejected,
                                              TaskState.input_required, TaskState.auth_required):
                        with SessionLocal() as db:
                            failed = db.get(AgentRun, run_id)
                            if failed.result.get("error_code") == "quota_exhausted":
                                raise HTTPException(429, "quota_exhausted")
                        raise RuntimeError(f"A2A task stopped: {task.status.state}")
                    if time.monotonic() > deadline:
                        raise TimeoutError("A2A task deadline reached")
                    await asyncio.sleep(min(0.5 + attempt * 0.1, 2))
                    attempt += 1
                try:
                    task = await client.get_task(TaskQueryParams(id=ids["task_id"]))
                    poll_failures = 0
                except (httpx.TransportError, A2AClientHTTPError) as exc:
                    # Polling is idempotent: a dropped keep-alive connection while the agent is
                    # busy is retried; only a lasting outage stops the run.
                    poll_failures += 1
                    if poll_failures >= 6:
                        raise AgentUnavailable(agent) from exc
                    await asyncio.sleep(1)
            if result is None:
                outputs = [part.root.data for artifact in task.artifacts or []
                           for part in artifact.parts if hasattr(part.root, "data")]
                if len(outputs) != 1:
                    raise RuntimeError("Missing structured agent result")
                result = outputs[0]
            await tell(a2a_event("tasks/get", "response", state=task.status.state.value))
        with SessionLocal() as db:
            run = db.get(AgentRun, run_id)
            run.status, run.ended_at, run.result = "completed", now(), {"input": payload, "output": result}
            db.commit()
        return result
    except BaseException:
        with SessionLocal() as db:
            run = db.get(AgentRun, run_id)
            run.status, run.ended_at = "failed", now()
            db.commit()
        raise


# The design agent sees the last turns of the chat, each cut to its gist: enough to know what
# "it", "make it wider" or "yes" refer to, without resending every earlier proposal in full.
HISTORY_MESSAGES = 10
HISTORY_CHARS = 600


def clip(text: str | None) -> str:
    text = text or ""
    return text if len(text) <= HISTORY_CHARS else text[:HISTORY_CHARS] + "…"


def build_graph(checkpointer):
    def authorize(state):
        with SessionLocal() as db:
            project_access(db, actor_from_db(db, state["user_id"]), state["project_id"])
        return {}

    async def design(state):
        from app.database.models import Message as ChatMessage
        with SessionLocal() as db:
            history = db.scalars(select(ChatMessage).where(ChatMessage.thread_id == state["thread_id"])
                                 .order_by(ChatMessage.created_at.desc()).limit(HISTORY_MESSAGES)).all()
            history = [{"role": m.role, "content": clip(m.content)} for m in reversed(history)]
        payload = {
            "message": state["message"], "history": history,
            "selected_component_ids": state.get("selected_component_ids", []),
        }
        if state.get("rejected_candidate_id"):
            payload["revision"] = {
                "rejected_proposal": state["response"],
                "instructions": "The user declined the previous proposal. Offer a different design "
                                "for the original request, or ask for clarification if needed.",
            }
        result = DesignResult.model_validate(await call_agent(state, "design", payload))
        if result.candidate_id:
            with SessionLocal() as db:
                candidate = db.get(DesignCandidate, str(result.candidate_id))
                if (not candidate or candidate.project_id != state["project_id"]
                        or candidate.base_version_id != state["version_id"]):
                    raise HTTPException(409, "Agent returned an unrelated candidate")
                run = db.scalar(select(AgentRun).where(
                    AgentRun.idempotency_key == agent_execution_key(state, "design")))
                if not candidate.idempotency_key.startswith(run.id + ":"):
                    raise HTTPException(409, "Agent returned a candidate from another execution")
                if candidate.status != "valid":
                    from app.database.models import ValidationResult
                    validation = db.scalar(select(ValidationResult).where(
                        ValidationResult.candidate_id == candidate.id))
                    return {"response": result.message, "candidate_id": None,
                            "requested_action": "none", "result": {
                                "candidate_id": candidate.id, "status": candidate.status,
                                "validation": {"status": validation.status,
                                               "issues": validation.issues}}}
        update = {"response": result.message, "candidate_id": str(result.candidate_id)
                  if result.candidate_id else None, "requested_action": result.requested_action}
        if not result.candidate_id and result.clarification:
            # The client can answer with a structured form (A2UI) instead of free text.
            update["result"] = {"needs_details": True, "clarification": result.clarification}
            if result.ui:
                # The agent chose the form itself; the API sends it to the client as A2UI.
                update["result"]["ui"] = result.ui.model_dump(mode="json", exclude_none=True)
        return update

    def approve(state):
        # This node has no effects before interrupt; replay cannot create duplicate versions.
        decision = interrupt({"kind": "confirm_candidate", "candidate_id": state["candidate_id"],
                              "expected_version_id": state["version_id"], "message": state["response"]})
        if not isinstance(decision, dict) or type(decision.get("approved")) is not bool:
            raise ValueError("Resume must provide an explicit boolean approved field")
        if decision.get("dismissed") is True:
            return {"approved": False, "rejected_candidate_id": None,
                    "response": "Propunerea nu a fost aplicată."}
        if decision["approved"]:
            return {"approved": True, "rejected_candidate_id": None}
        return {"approved": False, "rejected_candidate_id": state["candidate_id"]}

    def apply(state):
        if not state["approved"]:
            return {"response": "Propunerea nu a fost aplicată."}
        with SessionLocal() as db:
            try:
                version = commit(db, actor_from_db(db, state["user_id"]), state["candidate_id"],
                                 state["message"], source="agent")
            except HTTPException as exc:
                if exc.status_code != 409:
                    raise
                # Another edit was saved meanwhile: the proposal is based on an old version.
                return {"approved": False, "result": {"status": "stale"},
                        "response": "Proiectul s-a schimbat între timp, așa că propunerea nu "
                                    "mai poate fi aplicată. Spune-mi din nou ce vrei și fac una nouă."}
            return {"version_id": version.id, "result": {"version_id": version.id},
                    "response": f"Am salvat modificarea: versiunea {version.version_number}."}

    def prepare(state):
        with SessionLocal() as db:
            return {"prepared": prepare_estimate(db, actor_from_db(db, state["user_id"]),
                                                  state["project_id"], state["version_id"])}

    async def pricing(state):
        prepared = state["prepared"]
        result = await call_agent(state, "pricing", {
            "version_id": state["version_id"], "summary": prepared["summary"],
            "pricing_rules": prepared["pricing_rules"],
            "instructions": "Assess only exceptional labor. No historical evidence is supplied."})
        return {"agent_result": CommercialAssessment.model_validate(result).model_dump()}

    def price(state):
        with SessionLocal() as db:
            estimate = finish_estimate(db, actor_from_db(db, state["user_id"]), state["prepared"],
                                       CommercialAssessment.model_validate(state["agent_result"]))
            return {"result": {"estimate_id": estimate.id, "status": estimate.status,
                               "total_minor": estimate.total_minor},
                    "response": "Estimarea a fost calculată pentru versiunea proiectului."}

    async def documentation(state):
        result = await call_agent(state, "documentation_execution", {
            "order_id": state["order_id"], "version_id": state["version_id"],
            "instructions": "Read accepted project and generate preliminary document package."})
        assessment = TechnicalAssessment.model_validate(result)
        # A real persisted package is required; text saying it was generated is insufficient.
        from app.database.models import DocumentationPackage
        with SessionLocal() as db:
            package = db.scalar(select(DocumentationPackage).where(
                DocumentationPackage.order_id == state["order_id"])
                .order_by(DocumentationPackage.created_at.desc()))
            if not package:
                raise RuntimeError("Technical agent did not generate the required artifacts")
            return {"response": assessment.explanation,
                    "result": {"package_id": package.id, "status": package.status}}

    def stepped(name, function):
        """The node, announcing its start on the stream (AG-UI STEP_STARTED)."""
        if inspect.iscoroutinefunction(function):
            async def run(state):
                stream_emit({"type": "step_started", "step": name})
                return await function(state)
        else:
            def run(state):
                stream_emit({"type": "step_started", "step": name})
                return function(state)
        run.__name__ = name
        return run

    graph = StateGraph(WorkflowState)
    for name, function in (("authorize", authorize), ("design", design), ("approve", approve),
                            ("apply", apply), ("prepare", prepare), ("pricing", pricing),
                            ("price", price), ("documentation", documentation)):
        graph.add_node(name, stepped(name, function))
    graph.add_edge(START, "authorize")
    graph.add_conditional_edges("authorize", lambda s: s["action"],
                                {"design": "design", "estimate": "prepare",
                                 "documentation": "documentation"})
    graph.add_conditional_edges("design", lambda s: "approve" if s.get("candidate_id")
                                else "prepare" if s.get("requested_action") == "estimate" else END)
    graph.add_conditional_edges("approve", lambda s: "apply" if s["approved"]
                                else "design" if s.get("rejected_candidate_id") else END,
                                ["apply", "design", END])
    graph.add_conditional_edges("apply", lambda s: "prepare" if s.get("approved")
                                and s.get("requested_action") == "estimate" else END)
    graph.add_edge("prepare", "pricing")
    graph.add_edge("pricing", "price")
    graph.add_edge("price", END)
    graph.add_edge("documentation", END)
    return graph.compile(checkpointer=checkpointer)
