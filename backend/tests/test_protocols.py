"""Exercise real A2A/MCP/AG-UI transports with controlled OpenAI and storage substitutes."""

import asyncio
import json
import socket
import os
from contextlib import asynccontextmanager

import httpx
import pytest
import uvicorn
from ag_ui.core import RunAgentInput
from fastapi import FastAPI, HTTPException, Request
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langgraph.checkpoint.memory import InMemorySaver
from sqlalchemy import select

from app.core.config import settings
from app.database.session import session_dependency, uid
from app.database.models import (
    AgentEvent, AgentRun, AIUsageLog, Asset, ChatThread, DocumentationPackage, ProjectMember, ProjectVersion, Role,
)
from app.core.security import current_actor
from app.cli.seed import catalog_id
from app.domain.schemas import Snapshot
from app.services.projects import create_project


@pytest.mark.asyncio
async def test_checkpoint_reads_are_protected_by_the_thread_lease(session_factory, actor):
    from app.api.workflows import agent_endpoint, new_thread

    with session_factory() as db:
        project = create_project(db, actor, "Lease test", Snapshot())
        thread_id = new_thread(project.id, actor, db)["thread_id"]
        application = FastAPI()

        class UnavailableGraph:
            async def aget_state(self, config):
                with session_factory() as reader:
                    assert reader.get(ChatThread, thread_id).lease_until is not None
                raise HTTPException(503, "Checkpoint unavailable")

        application.state.graph = UnavailableGraph()
        request = Request({"type": "http", "app": application})
        body = RunAgentInput(
            thread_id=thread_id, run_id=uid(), messages=[], state={}, tools=[], context=[],
            forwarded_props={"project_id": project.id, "expected_version_id": project.current_version_id},
        )
        with pytest.raises(HTTPException) as error:
            await agent_endpoint(body, request, actor, db)
        assert error.value.status_code == 503

    with session_factory() as reader:
        assert reader.get(ChatThread, thread_id).lease_until is None


class ControlledModel(BaseChatModel):
    """Scripted chat model per agent run; tool execution and all application protocols stay real."""

    step: int = 0

    @property
    def _llm_type(self) -> str:
        return "controlled"

    def bind_tools(self, tools, **kwargs):
        return self

    def bind(self, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        raise NotImplementedError

    async def _agenerate(self, messages, stop=None, run_manager=None, **kwargs):
        system = messages[0].content
        user = json.loads(next(m for m in messages if isinstance(m, HumanMessage)).content)
        last = messages[-1]
        self.step += 1
        def call(name, args):
            return AIMessage(content="", tool_calls=[{"id": uid(), "name": name, "args": args}])

        def final(data):
            return AIMessage(content=json.dumps(data))
        if "professional furniture design agent" in system:
            if self.step == 1:
                message = call("get_project_state", {})
            elif self.step == 2:
                params = {"width_mm": 1000 if user.get("revision") else 900, "height_mm": 2000,
                          "depth_mm": 550, "shelves": 3, "doors": 2,
                          "material_id": catalog_id("pal_white"), "back_material_id": catalog_id("hdf_back")}
                message = call("propose_furniture", {"parameters": params})
            else:
                assert isinstance(last, ToolMessage) and last.status == "success", last
                data = json.loads(last.content)
                message = final({"message": "Dulapul a fost proiectat. Confirmă propunerea.",
                                 "candidate_id": data["candidate_id"], "clarification": None,
                                 "requires_confirmation": True})
        elif "commercial manufacturing assessment expert" in system:
            if self.step == 1:
                message = call("get_pricing_context", {})
            else:
                message = final({"complexity": "standard", "risk_level": "low", "confidence": "high",
                                 "labor_estimates": [], "assumptions": [], "missing_data": [],
                                 "recommendations": [], "requires_review": False})
        else:
            assessment = {"findings": ["Rectangular panel cabinet"],
                          "blockers": ["Hardware specification pending"], "assumptions": [],
                          "operation_plan": ["Cutting", "Edge banding", "Technical review"],
                          "explanation": "Preliminary documentation was generated for review."}
            if self.step == 1:
                message = call("get_approved_project", {})
            elif self.step == 2:
                message = call("generate_document_package", {"assessment": assessment})
            else:
                assert isinstance(last, ToolMessage) and last.status == "success", last
                message = final(assessment)
        message.usage_metadata = {"input_tokens": 200, "output_tokens": 100, "total_tokens": 300}
        return ChatResult(generations=[ChatGeneration(message=message)])


async def serve(app, sock):
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="on"))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    for _ in range(200):
        if server.started:
            break
        if task.done():
            await task
        await asyncio.sleep(.02)
    assert server.started
    return server, task, sock


def sse_events(response):
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


@pytest.mark.asyncio
async def test_real_agent_transports_and_human_resume(session_factory, actor, monkeypatch):
    from app.agents import executors as agent_module
    from app.agents.server import create_agent_app
    from app.api import commerce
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
    monkeypatch.setattr(agent_module, "make_model", lambda agent: ControlledModel())
    stored = {}

    async def storage_substitute(db, project_id, version_id, kind, mime_type, content, storage_key=None):
        stored[kind] = content
        asset = Asset(id=uid(), project_id=project_id, version_id=version_id, type=kind,
                      storage_key=storage_key or uid(), mime_type=mime_type,
                      file_size=len(content), asset_metadata={})
        db.add(asset)
        db.flush()
        return asset

    monkeypatch.setattr(commerce, "store_asset", storage_substitute)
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
    # Each agent is its own A2A server; the API's LangGraph reaches them as an A2A client.
    agents = {}
    try:
        for agent, field in (("design", "design_agent_url"), ("pricing", "pricing_agent_url"),
                             ("documentation_execution", "documentation_agent_url")):
            agent_sock = socket.socket()
            agent_sock.bind(("127.0.0.1", 0))
            monkeypatch.setattr(cfg, field, f"http://127.0.0.1:{agent_sock.getsockname()[1]}")
            agents[agent] = await serve(create_agent_app(agent), agent_sock)
        for _ in range(100):
            if server.started:
                break
            if task.done():
                await task
            await asyncio.sleep(.02)
        assert server.started
        async with httpx.AsyncClient(timeout=10) as raw:
            # Service endpoints are not callable by unauthenticated browsers.
            assert (await raw.get(cfg.design_agent_url + "/.well-known/agent-card.json")).status_code == 401
            assert (await raw.post(cfg.agent_base_url + "/mcp/", json={})).status_code == 401
            card = await raw.get(cfg.design_agent_url + "/.well-known/agent-card.json",
                                 headers={"Authorization": f"Bearer {cfg.service_token}"})
            assert card.status_code == 200 and card.json()["url"] == cfg.design_agent_url
            assert (await raw.get(cfg.pricing_agent_url + "/health")).json()["agent"] == "pricing"
        async with httpx.AsyncClient(base_url=cfg.agent_base_url, timeout=60) as client:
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
            fresh_run = await client.post("/agent", json={**run_input, "runId": uid()})
            assert fresh_run.status_code == 409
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
            client_details = {"type": "company", "name": "Ana Pop", "phone": "0722000000",
                              "city": "Cluj-Napoca", "street": "Str. Lungă 1",
                              "company_name": "Mobila Ana SRL", "cui": "RO12345674"}
            bad_cui = await client.post(f"/quotes/{quote_id}/accept", json={
                "accepted": True, "idempotency_key": uid(),
                "client": {**client_details, "cui": "RO12345675"}})
            assert bad_cui.status_code == 422
            accepted = await client.post(f"/quotes/{quote_id}/accept", json={
                "accepted": True, "idempotency_key": uid(), "client": client_details})
            assert accepted.status_code == 200, accepted.text
            order_id = accepted.json()["id"]
            assert accepted.json()["confirmation_asset_id"]
            assert stored["order_confirmation"].startswith(b"%PDF-")
            order = (await client.get(f"/orders/{order_id}")).json()
            assert order["client"]["cui"] == "RO12345674" and order["confirmation_asset_id"]
            assert [o["id"] for o in (await client.get("/orders")).json()] == [order_id]
            # The accounting export is for staff only.
            assert (await client.get("/accounting/orders.csv")).status_code == 403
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
            assert "Mobila Ana SRL" in stored["cut_list"].decode("utf-8-sig")
            export = await client.get("/accounting/orders.csv")
            assert export.status_code == 200 and export.headers["content-type"].startswith("text/csv")
            header, row = export.content.decode("utf-8-sig").splitlines()[:2]
            assert header.startswith("Nr comanda;") and "RO12345674" in row
            package_id = packages[0]["id"]
            review = await client.post(f"/documentation/{package_id}/review", json={"decision": "approved"})
            assert review.status_code == 422  # Missing manufacturing specs cannot be approved away.
            blockers = packages[0]["manifest"]["blockers"]
            assert blockers
            unknown = await client.post(f"/documentation/{package_id}/blockers/resolve",
                                        json={"blocker": "Not a blocker", "note": "Checked by hand today"})
            assert unknown.status_code == 404
            short = await client.post(f"/documentation/{package_id}/blockers/resolve",
                                      json={"blocker": blockers[0], "note": "ok"})
            assert short.status_code == 422  # A resolution needs a real note.
            for i, blocker in enumerate(blockers):
                resolved = await client.post(f"/documentation/{package_id}/blockers/resolve", json={
                    "blocker": blocker, "note": "Drilling 35 mm hinge cups, tolerance 0.5 mm"})
                assert resolved.status_code == 200, resolved.text
                assert len(resolved.json()["open_blockers"]) == len(blockers) - i - 1
            again = await client.post(f"/documentation/{package_id}/blockers/resolve", json={
                "blocker": blockers[0], "note": "Second note does not duplicate it"})
            assert len(again.json()["manifest"]["resolutions"]) == len(blockers)
            review = await client.post(f"/documentation/{package_id}/review", json={"decision": "approved"})
            assert review.status_code == 200, review.text
            late = await client.post(f"/documentation/{package_id}/blockers/resolve", json={
                "blocker": blockers[0], "note": "After approval nothing changes"})
            assert late.status_code == 409
            with session_factory() as db:
                # Another approved package can exist before the first release.
                package = db.get(DocumentationPackage, package_id)
                replacement = DocumentationPackage(
                    id=uid(), order_id=package.order_id, execution_assessment_id=package.execution_assessment_id,
                    bom_id=package.bom_id, nesting_job_id=package.nesting_job_id, manifest=package.manifest,
                )
                db.add(replacement)
                db.commit()
                replacement_id = replacement.id
            review = await client.post(f"/documentation/{replacement_id}/review", json={"decision": "approved"})
            assert review.status_code == 200
            release_path = f"/documentation/{package_id}/release"
            released = await client.post(release_path, json={"authorized": True})
            assert released.status_code == 200, released.text
            replay = await client.post(release_path, json={"authorized": True})
            assert replay.json()["production_job_id"] == released.json()["production_job_id"]
            rejected = await client.post(f"/documentation/{package_id}/review", json={"decision": "rejected"})
            assert rejected.status_code == 409
            duplicate = await client.post(f"/documentation/{replacement_id}/release", json={"authorized": True})
            assert duplicate.status_code == 409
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
        for agent_server, agent_task, agent_sock in agents.values():
            agent_server.should_exit = True
            await agent_task
            agent_sock.close()
