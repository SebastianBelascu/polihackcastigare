"""Exercise real A2A/MCP/AG-UI transports with controlled OpenAI and storage substitutes."""

import asyncio
import json
import socket
import os
from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
import pytest
import uvicorn
from langgraph.checkpoint.memory import InMemorySaver
from openai.types.chat import ChatCompletionMessage
from sqlalchemy import select

from app.core.config import settings
from app.database.session import session_dependency, uid
from app.database.models import AgentEvent, AgentRun, ProjectVersion, AIUsageLog, Asset, ProjectMember, Role
from app.core.security import current_actor
from app.cli.seed import catalog_id


class ControlledOpenAI:
    """Provider substitute, leaving tool execution and all application protocols real."""

    def __init__(self, **kwargs):
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))
        self.step = 0

    async def close(self):
        pass

    async def create(self, **kwargs):
        system = kwargs["messages"][0]["content"]
        self.step += 1
        if "professional furniture design agent" in system:
            if self.step == 1:
                message = ChatCompletionMessage(role="assistant", tool_calls=[{
                    "id": uid(), "type": "function", "function": {"name": "get_project_state", "arguments": "{}"}}])
            elif self.step == 2:
                revision = json.loads(kwargs["messages"][1]["content"]).get("revision")
                params = {"width_mm": 1000 if revision else 900, "height_mm": 2000, "depth_mm": 550,
                          "shelves": 3, "doors": 2, "material_id": catalog_id("pal_white"),
                          "back_material_id": catalog_id("hdf_back")}
                message = ChatCompletionMessage(role="assistant", tool_calls=[{
                    "id": uid(), "type": "function", "function": {"name": "propose_furniture",
                    "arguments": json.dumps({"parameters": params})}}])
            else:
                # MCP result wraps dictionary tool outputs in structuredContent.
                tool = json.loads(kwargs["messages"][-1]["content"])
                assert not tool["isError"], tool
                data = tool.get("structuredContent") or json.loads(tool["content"][0]["text"])
                message = ChatCompletionMessage(role="assistant", content=json.dumps({
                    "message": "Dulapul a fost proiectat. Confirmă propunerea.",
                    "candidate_id": data["candidate_id"], "clarification": None,
                    "requires_confirmation": True}))
        elif "commercial manufacturing assessment expert" in system:
            if self.step == 1:
                message = ChatCompletionMessage(role="assistant", tool_calls=[{
                    "id": uid(), "type": "function", "function": {"name": "get_pricing_context", "arguments": "{}"}}])
            else:
                message = ChatCompletionMessage(role="assistant", content=json.dumps({
                    "complexity": "standard", "risk_level": "low", "confidence": "high",
                    "labor_estimates": [], "assumptions": [], "missing_data": [],
                    "recommendations": [], "requires_review": False}))
        else:
            assessment = {"findings": ["Rectangular panel cabinet"],
                          "blockers": ["Hardware specification pending"], "assumptions": [],
                          "operation_plan": ["Cutting", "Edge banding", "Technical review"],
                          "explanation": "Preliminary documentation was generated for review."}
            if self.step <= 2:
                name = "get_approved_project" if self.step == 1 else "generate_document_package"
                arguments = {} if self.step == 1 else {"assessment": assessment}
                message = ChatCompletionMessage(role="assistant", tool_calls=[{
                    "id": uid(), "type": "function", "function": {"name": name,
                    "arguments": json.dumps(arguments)}}])
            else:
                result = json.loads(kwargs["messages"][-1]["content"])
                assert not result["isError"], result
                message = ChatCompletionMessage(role="assistant", content=json.dumps(assessment))
        return SimpleNamespace(choices=[SimpleNamespace(message=message)],
                               usage=SimpleNamespace(prompt_tokens=200, completion_tokens=100))


def sse_events(response):
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


@pytest.mark.asyncio
async def test_real_agent_transports_and_human_resume(session_factory, actor, monkeypatch):
    from app.agents import executors as agent_module
    from app.api import routes as api_module
    from app.services import documents as document_module
    from app.main import create_app
    from app.protocols.mcp import mcp
    from app.workflows.graph import build_graph

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    cfg = settings()
    monkeypatch.setattr(cfg, "service_token", "test-service-secret-" + "x"*40)
    monkeypatch.setattr(cfg, "openai_api_key", "test-provider-substitute")
    monkeypatch.setattr(cfg, "agent_base_url", f"http://127.0.0.1:{port}")
    monkeypatch.setattr(agent_module, "AsyncOpenAI", ControlledOpenAI)
    stored = {}

    async def storage_substitute(db, project_id, version_id, kind, mime_type, content, storage_key=None):
        stored[kind] = content
        asset = Asset(id=uid(), project_id=project_id, version_id=version_id, type=kind,
                      storage_key=storage_key or uid(), mime_type=mime_type,
                      file_size=len(content), asset_metadata={})
        db.add(asset)
        db.flush()
        return asset

    monkeypatch.setattr(api_module, "store_asset", storage_substitute)
    monkeypatch.setattr(document_module, "store_asset", storage_substitute)
    app = create_app()

    def db_dependency():
        with session_factory() as session:
            yield session

    app.dependency_overrides[session_dependency] = db_dependency
    app.dependency_overrides[current_actor] = lambda: actor

    @asynccontextmanager
    async def lifespan(application):
        if os.environ.get("TEST_CHECKPOINT_URL"):
            from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
            async with AsyncPostgresSaver.from_conn_string(os.environ["TEST_CHECKPOINT_URL"]) as saver:
                await saver.setup()
                application.state.graph = build_graph(saver)
                async with mcp.session_manager.run():
                    yield
        else:
            application.state.graph = build_graph(InMemorySaver())
            async with mcp.session_manager.run():
                yield

    app.router.lifespan_context = lifespan
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="on"))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        for _ in range(100):
            if server.started:
                break
            if task.done():
                await task
            await asyncio.sleep(.02)
        assert server.started
        async with httpx.AsyncClient(base_url=cfg.agent_base_url, timeout=60) as client:
            # Service endpoints are not callable by unauthenticated browsers.
            assert (await client.get("/internal/agents/design/.well-known/agent-card.json")).status_code == 401
            response = await client.post("/projects", json={"name": "Integration"})
            assert response.status_code == 201, response.text
            project = response.json()
            response = await client.post(f"/projects/{project['project_id']}/threads")
            thread_id = response.json()["thread_id"]
            run_input = {"threadId": thread_id, "runId": uid(), "state": {},
                         "messages": [{"id": uid(), "role": "user", "content": "Creează un dulap"}],
                         "tools": [], "context": [], "forwardedProps": {
                             "project_id": project["project_id"],
                             "expected_version_id": project["version_id"]}}
            response = await client.post("/agent", json=run_input)
            assert response.status_code == 200, response.text
            events = sse_events(response)
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            assert events[0]["type"] == "RUN_STARTED" and events[-1]["type"] == "RUN_FINISHED"
            snapshot = [e["snapshot"] for e in events if e["type"] == "STATE_SNAPSHOT"][-1]
            assert snapshot["furniture"] == []  # No mutation before explicit approval.
            assert any(e.get("name") == "a2ui" for e in events)
            interaction = snapshot["pending_interaction"]
            run_input["runId"] = uid()
            run_input["resume"] = [{"interruptId": interaction["id"], "status": "resolved",
                                     "payload": {"approved": False}}]
            revised = await client.post("/agent", json=run_input)
            assert revised.status_code == 200, revised.text
            events = sse_events(revised)
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            assert any(e.get("name") == "workflow.stage" and e["value"]["stage"] == "design" for e in events)
            snapshot = [e["snapshot"] for e in events if e["type"] == "STATE_SNAPSHOT"][-1]
            assert snapshot["version_id"] == project["version_id"] and snapshot["furniture"] == []
            replacement = snapshot["pending_interaction"]
            assert replacement["id"] != interaction["id"]
            assert replacement["candidate_id"] != interaction["candidate_id"]
            assert (await client.post("/agent", json=run_input)).status_code == 409

            run_input["runId"] = uid()
            run_input["resume"] = [{"interruptId": replacement["id"], "status": "resolved",
                                     "payload": {"approved": True}}]
            resumed = await client.post("/agent", json=run_input)
            events = sse_events(resumed)
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            snapshot = [e["snapshot"] for e in events if e["type"] == "STATE_SNAPSHOT"][-1]
            assert len(snapshot["furniture"]) == 1 and snapshot["version_number"] == 2
            # Pricing workflow invokes a distinct agent through A2A and MCP.
            run_input.pop("resume")
            run_input["runId"] = uid()
            run_input["forwardedProps"].update(expected_version_id=snapshot["version_id"], action="estimate")
            priced = await client.post("/agent", json=run_input)
            events = sse_events(priced)
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            snapshot = [e["snapshot"] for e in events if e["type"] == "STATE_SNAPSHOT"][-1]
            assert snapshot["estimate"]["total_minor"] > 0
            assert snapshot["ai_usage"]["used_tokens"] > 0
            assert snapshot["ai_usage"]["reserved_tokens"] == 0
            quote_response = await client.post(f"/projects/{project['project_id']}/quotes", json={
                "estimate_id": snapshot["estimate"]["id"], "expected_version_id": snapshot["version_id"],
                "idempotency_key": uid()})
            assert quote_response.status_code == 200, quote_response.text
            quote_id = quote_response.json()["id"]
            accepted = await client.post(f"/quotes/{quote_id}/accept", json={"accepted": True, "idempotency_key": uid()})
            assert accepted.status_code == 200, accepted.text
            order_id = accepted.json()["id"]
            run_input["runId"] = uid()
            run_input["forwardedProps"].update(action="documentation", order_id=order_id)
            documented = await client.post("/agent", json=run_input)
            events = sse_events(documented)
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            assert {"quote", "cut_list", "dxf", "report"} <= stored.keys()
            assert stored["report"].startswith(b"%PDF-")
            # Technical exports remain unavailable to ordinary clients.
            assert (await client.get(f"/orders/{order_id}/documents")).status_code == 403
            with session_factory() as db:
                technical = db.scalar(select(Role).where(Role.name == "technical"))
                db.add(ProjectMember(project_id=project["project_id"], user_id=actor.id, role_id=technical.id))
                db.commit()
            packages = (await client.get(f"/orders/{order_id}/documents")).json()
            assert packages[0]["status"] == "preliminary"
            package_id = packages[0]["id"]
            review = await client.post(f"/documentation/{package_id}/review", json={"decision": "approved"})
            assert review.status_code == 422  # Missing manufacturing specs cannot be approved away.
        with session_factory() as db:
            runs = db.scalars(select(AgentRun)).all()
            assert len(runs) == 4 and all(r.status == "completed" for r in runs)
            assert all(r.a2a_task_id for r in runs)
            assert len(db.scalars(select(ProjectVersion)).all()) == 2
            assert db.scalars(select(AgentEvent).where(AgentEvent.protocol == "MCP")).all()
            assert all(log.status == "settled" for log in db.scalars(select(AIUsageLog)))
    finally:
        server.should_exit = True
        await task
        sock.close()
