"""Exercise real A2A/MCP/AG-UI transports with controlled OpenAI and storage substitutes."""

import asyncio
import json
import socket
import os
from contextlib import asynccontextmanager

import httpx
import pytest
import uvicorn
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langgraph.checkpoint.memory import InMemorySaver
from sqlalchemy import select

from app.core.config import settings
from app.database.session import session_dependency, uid
from app.database.models import AgentEvent, AgentRun, ProjectVersion, AIUsageLog, Asset, ProjectMember, Role
from app.core.security import current_actor
from app.cli.seed import catalog_id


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
        call = lambda name, args: AIMessage(content="", tool_calls=[{"id": uid(), "name": name, "args": args}])
        final = lambda data: AIMessage(content=json.dumps(data))
        if "design agent of a custom furniture workshop" in system and "vag" in user["message"]:
            # nothing says which piece: the agent asks, and chooses the form itself (A2UI)
            message = final({"message": "Ce piesă îți dorești?", "candidate_id": None,
                             "clarification": "Ce piesă îți dorești?", "requires_confirmation": False,
                             "ui": {"component": "WardrobeBrief", "note": "Alege piesa și cotele.",
                                    "furniture_type": "bookcase"}})
        elif "design agent of a custom furniture workshop" in system and self.step == 2 \
                and "ieftin" in user["message"]:
            # the client talks about money: the design agent consults the pricing agent (A2A)
            assert isinstance(last, ToolMessage) and last.status == "success", last
            message = call("consult_pricing_agent", {
                "question": "Ce scumpește dulapul?", "candidate_id": json.loads(last.content)["candidate_id"]})
        elif "design agent of a custom furniture workshop" in system and self.step == 3:
            assert isinstance(last, ToolMessage) and last.status == "success", last
            advice = json.loads(last.content)
            assert advice["cost_drivers"] == ["PAL alb, 2 uși"] and advice["fits_budget"] is None
            proposed = next(m for m in messages if isinstance(m, ToolMessage)
                            and "candidate_id" in m.content)
            message = final({"message": "Dulapul e gata; ușile îl scumpesc cel mai mult.",
                             "candidate_id": json.loads(proposed.content)["candidate_id"],
                             "clarification": None, "requires_confirmation": True})
        elif "pricing agent of a custom furniture workshop, consulted" in system:
            if self.step == 1:
                message = call("get_pricing_context", {})
            else:
                asked = json.loads(last.content)
                assert asked["consultation"] is True and asked["proposed_furniture"][0]["parameters"]
                message = final({"message": "Ușile sunt partea scumpă.", "fits_budget": None,
                                 "cost_drivers": ["PAL alb, 2 uși"],
                                 "cheaper_alternatives": ["O singură ușă"]})
        elif "design agent of a custom furniture workshop" in system:
            if self.step == 1:
                # the project, catalog and limits arrive with the request: propose straight away
                context = user["context"]
                assert context["project"]["version_id"] and context["catalog"]["materials"]
                assert "components" not in json.dumps(context["project"]["furniture"])
                assert context["templates"]["wardrobe"]["limits_mm"]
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


def a2a_events(events):
    return [e["value"] for e in events if e["type"] == "CUSTOM" and e.get("name") == "a2a.task"]


def a2ui_messages(events):
    return [e["value"] for e in events if e["type"] == "CUSTOM" and e.get("name") == "a2ui"]


@pytest.mark.asyncio
async def test_real_agent_transports_and_human_resume(session_factory, actor, monkeypatch):
    from app.agents import executors as agent_module
    from app.agents.server import create_agent_app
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
            # A vague request: the agent ends its A2A task in input-required and chooses the form.
            vague = {**run_input, "runId": uid(),
                     "messages": [{"id": uid(), "role": "user", "content": "ceva vag"}]}
            events = sse_events(await client.post("/agent", json=vague))
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            assert "input-required" in [e.get("state") for e in a2a_events(events)]
            assert events[-1]["result"]["needs_details"] is True and "outcome" not in events[-1]
            update, begin = a2ui_messages(events)
            from app.protocols.a2ui import CATALOG_ID, agent_surface
            assert begin["beginRendering"]["catalogId"] == CATALOG_ID
            assert update["surfaceUpdate"]["components"] == [{"id": "root", "component": {"WardrobeBrief": {
                "note": {"literalString": "Alege piesa și cotele."},
                "furnitureType": {"literalString": "bookcase"},
                "submitAction": {"name": "submit_brief"}, "skipAction": {"name": "skip"}}}}]
            # A component outside the catalog never reaches the client.
            assert agent_surface("s", {"component": "Script", "note": "x"}) == []

            # A request about money: design consults pricing, agent to agent, over A2A.
            other_thread = (await client.post(f"/projects/{project['project_id']}/threads")).json()["thread_id"]
            cheap = {**run_input, "runId": uid(), "threadId": other_thread,
                     "messages": [{"id": uid(), "role": "user", "content": "Un dulap ieftin"}]}
            events = sse_events(await client.post("/agent", json=cheap))
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            peer = [e for e in a2a_events(events) if e["from"] == "design" and e["to"] == "pricing"]
            assert {"message/stream", "tasks/statusUpdate", "tasks/get"} <= {e["method"] for e in peer}
            assert peer[-1]["state"] == "completed" and peer[-1]["task_id"]
            assert "consult_pricing_agent" in [e["toolCallName"] for e in events
                                               if e["type"] == "TOOL_CALL_START"]
            with session_factory() as db:
                runs = db.scalars(select(AgentRun).where(AgentRun.idempotency_key.contains(":consult:"))).all()
                assert len(runs) == 1 and runs[0].status == "completed" and runs[0].a2a_task_id
            pending = events[-1]["outcome"]["interrupts"][0]
            dismiss = {**cheap, "runId": uid(), "resume": [{"interruptId": pending["id"], "status": "cancelled"}]}
            events = sse_events(await client.post("/agent", json=dismiss))
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            assert "outcome" not in events[-1]

            response = await client.post("/agent", json=run_input)
            assert response.status_code == 200, response.text
            events = sse_events(response)
            assert not [e for e in events if e["type"] == "RUN_ERROR"], events
            assert events[0]["type"] == "RUN_STARTED" and events[-1]["type"] == "RUN_FINISHED"
            snapshot = [e["snapshot"] for e in events if e["type"] == "STATE_SNAPSHOT"][-1]
            assert snapshot["furniture"] == []  # No mutation before explicit approval.
            assert any(e.get("name") == "a2ui" for e in events)
            interaction = snapshot["pending_interaction"]
            # AG-UI: real steps, the agent's tool calls, and the interrupt as the run outcome.
            types = [e["type"] for e in events]
            started = [e["stepName"] for e in events if e["type"] == "STEP_STARTED"]
            finished = [e["stepName"] for e in events if e["type"] == "STEP_FINISHED"]
            assert started == ["authorize", "design", "approve"] and sorted(started) == sorted(finished)
            tool = next(e for e in events if e["type"] == "TOOL_CALL_START")
            assert tool["toolCallName"] == "propose_furniture"
            assert types.index("TOOL_CALL_START") < types.index("TOOL_CALL_ARGS") < types.index("TOOL_CALL_END")
            result = next(e for e in events if e["type"] == "TOOL_CALL_RESULT")
            assert result["toolCallId"] == tool["toolCallId"] and result["content"] == "success"
            assert "execution_token" not in response.text
            outcome = events[-1]["outcome"]
            assert outcome["type"] == "interrupt" and outcome["interrupts"][0]["id"] == interaction["id"]
            assert outcome["interrupts"][0]["metadata"]["candidate_id"] == interaction["candidate_id"]
            # A2A: streamed task updates with the real task id, ending in completed.
            trace = a2a_events(events)
            assert trace[0]["method"] == "message/stream" and trace[0]["to"] == "design"
            states = [e["state"] for e in trace if e["method"] == "tasks/statusUpdate"]
            assert states[0] == "submitted" and "working" in states and states[-1] == "completed"
            with session_factory() as db:
                assert trace[-1]["task_id"] in {r.a2a_task_id for r in db.scalars(select(AgentRun))}
            # State: the first snapshot plus the delta is exactly the final snapshot.
            import jsonpatch
            snapshots = [e["snapshot"] for e in events if e["type"] == "STATE_SNAPSHOT"]
            delta = [op for e in events if e["type"] == "STATE_DELTA" for op in e["delta"]]
            assert jsonpatch.apply_patch(snapshots[0], delta) == snapshots[-1]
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
            listed = (await client.get("/orders")).json()
            assert [o["id"] for o in listed] == [order_id]
            # the list carries the quote and the confirmation, so the page needs no extra requests
            assert listed[0]["quote"]["id"] == quote_id and listed[0]["paid_minor"] == 0
            assert listed[0]["confirmation_asset_id"] == order["confirmation_asset_id"]
            asked = await client.post(f"/projects/{project['project_id']}/ai-access-requests",
                                      json={"requested_tokens": 1000, "reason": "demo"})
            assert asked.status_code < 300, asked.text
            requests = (await client.get("/ai-access-requests")).json()
            assert [r["project_id"] for r in requests] == [project["project_id"]]
            assert requests[0]["limit_tokens"] > 0 and requests[0]["status"] == "pending"
            # The accounting export is for staff only.
            assert (await client.get("/accounting/orders.xlsx")).status_code == 403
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
            from io import BytesIO
            from openpyxl import load_workbook
            from app.services.xlsx import XLSX_MIME, read_table
            assert "Mobila Ana SRL" in load_workbook(BytesIO(stored["cut_list"])).active["A2"].value
            export = await client.get("/accounting/orders.xlsx")
            assert export.status_code == 200 and export.headers["content-type"] == XLSX_MIME
            header, rows = read_table(export.content)
            assert header[0] == "Nr comandă" and rows[0]["CUI"] == "RO12345674"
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
            runs = db.scalars(select(AgentRun)).all()
            # two proposals, the estimate, the documentation; plus the question, the budget
            # proposal and the pricing agent consulted by the design agent
            assert len(runs) == 7 and all(r.status == "completed" for r in runs)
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
