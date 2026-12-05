"""Behavioral tests for geometry, versions, pricing, immutable orders and access boundaries."""

from copy import deepcopy
from io import StringIO
from math import pi

import ezdxf
import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.services.commercial import accept_quote, create_quote, finish_estimate, prepare_estimate
from app.database.session import uid
from app.services.documents import csv_bytes, dxf_bytes, pdf_bytes, saved_nesting
from app.domain.engines import derive_bom, nest, validate, wardrobe
from app.database.models import BOMItem, Project, ProjectVersion, User
from app.services.projects import (
    candidate, commit, construction_rules, create_project, materials_map, propose_add,
    propose_edit, public_snapshot,
)
from app.domain.schemas import CommercialAssessment, Snapshot, WardrobeParameters
from app.core.security import Actor, project_access
from app.cli.seed import catalog_id


def parameters(**overrides):
    return WardrobeParameters(width_mm=900, height_mm=2000, depth_mm=550, shelves=3,
                              doors=2, material_id=catalog_id("pal_white"),
                              back_material_id=catalog_id("hdf_back"), **overrides)


def designed_project(db, actor):
    project = create_project(db, actor, "Dressing", Snapshot())
    record = propose_add(db, actor, project.id, project.current_version_id,
                         parameters().model_dump(mode="json"), [0, 0, 0], uid())
    version = commit(db, actor, record.id, "Created wardrobe")
    return project, version


def assessment():
    return CommercialAssessment(complexity="standard", risk_level="low", confidence="high",
                                labor_estimates=[], assumptions=[], missing_data=[],
                                recommendations=[], requires_review=False)


def test_geometry_and_stable_component_ids(db):
    furniture_id = uid()
    first = wardrobe(parameters(), furniture_id)
    updated = parameters().model_copy(update={"height_mm": 2200})
    second = wardrobe(updated, furniture_id, previous=first)
    assert [c.id for c in first.components] == [c.id for c in second.components]
    assert len(first.components) == 10
    assert second.components[0].outline_mm[2][1] == 2200
    assert all(c.outline_mm[1][0] > 0 for c in second.components)


def test_impossible_design_is_not_committed(db, actor):
    project = create_project(db, actor, "Impossible", Snapshot())
    original = project.current_version_id
    p = parameters().model_copy(update={"width_mm": 100})
    record = propose_add(db, actor, project.id, original, p.model_dump(mode="json"), [0, 0, 0], uid())
    assert record.status == "invalid"
    with pytest.raises(HTTPException, match="422"):
        commit(db, actor, record.id, "Must not happen")
    assert db.get(Project, project.id).current_version_id == original


def test_version_conflict_and_idempotent_commit(db, actor):
    project, first = designed_project(db, actor)
    component_id = first.snapshot["furniture"][0]["components"][-1]["id"]
    one = propose_edit(db, actor, project.id, first.id, [component_id],
                       {"material_id": catalog_id("pal_oak")}, uid())
    two = propose_edit(db, actor, project.id, first.id, [component_id],
                       {"material_id": catalog_id("pal_dark_oak")}, uid())
    version = commit(db, actor, one.id, "Changed one door")
    assert commit(db, actor, one.id, "Replay").id == version.id
    with pytest.raises(HTTPException) as exc:
        commit(db, actor, two.id, "Stale")
    assert exc.value.status_code == 409
    db.expire_all()
    actual = db.get(ProjectVersion, version.id).snapshot
    before = first.snapshot["furniture"][0]["components"]
    after = actual["furniture"][0]["components"]
    assert [a["id"] for a in after] == [b["id"] for b in before]
    assert sum(a["material_id"] != b["material_id"] for a, b in zip(after, before)) == 1


def test_unknown_selection_and_wrong_material_are_rejected(db, actor):
    project, version = designed_project(db, actor)
    with pytest.raises(HTTPException) as exc:
        propose_edit(db, actor, project.id, version.id, [uid()],
                      {"material_id": catalog_id("pal_oak")}, uid())
    assert exc.value.status_code == 409
    door_id = version.snapshot["furniture"][0]["components"][-1]["id"]
    record = propose_edit(db, actor, project.id, version.id, [door_id],
                          {"material_id": catalog_id("hdf_back")}, uid())
    assert record.status == "invalid"


def test_nesting_preserves_every_panel_and_has_no_overlap(db):
    snapshot = Snapshot(furniture=[wardrobe(parameters(), uid())])
    items = derive_bom(snapshot)
    for item in items:
        item["id"] = uid()
    mats = materials_map(db)
    packed = nest(items, mats)
    assert len(packed["placements"]) == len(items)
    by_id = {i["id"]: i for i in items}
    boxes = {}
    for placement in packed["placements"]:
        index = placement["sheet_index"]
        sheet = packed["sheets"][index]
        g = by_id[placement["bom_item_id"]]["geometry"]
        w, h = g["width_mm"], g["height_mm"]
        if placement["rotation_rad"]:
            w, h = h, w
        x, y = placement["position_mm"]
        assert x >= 10 and y >= 10
        assert x+w <= sheet["width_mm"]-10 and y+h <= sheet["length_mm"]-10
        for ox, oy, ow, oh in boxes.get(index, []):
            assert not (x < ox+ow and x+w > ox and y < oy+oh and y+h > oy)
        boxes.setdefault(index, []).append((x, y, w, h))


def test_quote_acceptance_freezes_version_and_new_design_stales_draft(db, actor):
    project, version = designed_project(db, actor)
    prepared = prepare_estimate(db, actor, project.id, version.id)
    estimate = finish_estimate(db, actor, prepared, assessment())
    assert estimate.total_minor > 0 and estimate.status == "complete"
    quote_key = uid()
    quote = create_quote(db, actor, project.id, estimate.id, version.id, quote_key)
    assert create_quote(db, actor, project.id, estimate.id, version.id, quote_key).id == quote.id
    with pytest.raises(HTTPException) as conflict:
        create_quote(db, actor, project.id, estimate.id, uid(), quote_key)
    assert conflict.value.status_code == 409
    accepted_snapshot = deepcopy(quote.specifications_snapshot)
    order = accept_quote(db, actor, quote.id, uid())
    assert accept_quote(db, actor, quote.id, uid()).id == order.id
    door_id = version.snapshot["furniture"][0]["components"][-1]["id"]
    record = propose_edit(db, actor, project.id, version.id, [door_id],
                          {"material_id": catalog_id("pal_oak")}, uid())
    commit(db, actor, record.id, "New revision")
    db.expire_all()
    assert quote.specifications_snapshot == accepted_snapshot
    assert quote.status == "accepted"
    assert estimate.status == "complete"  # Accepted historical price is not rewritten.
    assert public_snapshot(db, actor, project.id)["estimate"]["status"] == "pending"


def test_draft_price_becomes_stale(db, actor):
    project, version = designed_project(db, actor)
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id), assessment())
    changed = Snapshot.model_validate(version.snapshot)
    changed.requirements.description = "Another specification"
    record = candidate(db, actor, project.id, version.id, changed, uid())
    commit(db, actor, record.id, "Changed requirements")
    db.refresh(estimate)
    assert estimate.status == "stale"


def test_cross_user_and_cross_project_access_is_denied(db, actor):
    project, version = designed_project(db, actor)
    outsider = User(id=uid(), email="outsider@example.com")
    db.add(outsider)
    db.commit()
    with pytest.raises(HTTPException) as exc:
        project_access(db, Actor(outsider.id), project.id)
    assert exc.value.status_code == 404
    other_project = create_project(db, actor, "Other", Snapshot())
    from app.services.projects import exact_version
    with pytest.raises(HTTPException):
        exact_version(db, other_project.id, version.id)


def test_exports_are_real_inspectable_artifacts(db, actor):
    project, version = designed_project(db, actor)
    prepared = prepare_estimate(db, actor, project.id, version.id)
    items = db.scalars(select(BOMItem).where(BOMItem.bom_id == prepared["bom_id"])).all()
    csv = csv_bytes(items)
    assert csv.decode("utf-8-sig").count("\n") == len(items)+1
    nesting = saved_nesting(db, prepared["nesting_job_id"], prepared["bom_id"])
    doc = ezdxf.read(StringIO(dxf_bytes(items, nesting).decode()))
    assert len(doc.modelspace().query('LWPOLYLINE[layer=="CUT"]')) == sum(item.quantity for item in items)
    assert len(doc.modelspace().query('LWPOLYLINE[layer=="SHEETS"]')) == len(nesting["sheets"])
    assert doc.units == 4
    assert pdf_bytes("Test", ["Real generated report"]).startswith(b"%PDF-")


def test_dxf_places_every_bom_instance_with_its_nesting_rotation():
    item = BOMItem(id=uid(), component_ref=uid(), material_id=uid(), quantity=2,
                   geometry={"width_mm": 100, "height_mm": 50, "thickness_mm": 18})
    nesting = {"sheets": [{
        "id": uid(), "material_id": item.material_id, "width_mm": 300, "length_mm": 200,
        "placements": [
            {"bom_item_id": item.id, "instance_number": 1, "position_mm": [10, 20], "rotation_rad": 0},
            {"bom_item_id": item.id, "instance_number": 2, "position_mm": [130, 20], "rotation_rad": pi / 2},
        ],
    }]}
    doc = ezdxf.read(StringIO(dxf_bytes([item], nesting).decode()))
    cuts = doc.modelspace().query('LWPOLYLINE[layer=="CUT"]')
    assert all(cut.closed for cut in cuts)
    assert [cut.get_points("xy") for cut in cuts] == [
        [(10, 20), (110, 20), (110, 70), (10, 70)],
        [(130, 20), (180, 20), (180, 120), (130, 120)],
    ]
    nesting["sheets"][0]["placements"].pop()
    with pytest.raises(HTTPException, match="missing BOM instances"):
        dxf_bytes([item], nesting)


def test_room_collision_and_clearance_rules(db):
    from app.domain.schemas import Room
    one, two = wardrobe(parameters(), uid()), wardrobe(parameters(), uid())
    snapshot = Snapshot(room=Room(width_mm=2000, height_mm=2500, depth_mm=900,
                                  measurements_status="confirmed"), furniture=[one, two])
    result = validate(snapshot, construction_rules(db), materials_map(db))
    codes = {i["code"] for i in result["issues"]}
    assert {"COLLISION", "DOOR_CLEARANCE"} <= codes


def test_restore_creates_new_version(db, actor):
    project, version = designed_project(db, actor)
    initial = db.scalar(select(ProjectVersion).where(ProjectVersion.project_id == project.id,
                                                     ProjectVersion.version_number == 1))
    record = candidate(db, actor, project.id, version.id, Snapshot.model_validate(initial.snapshot), uid())
    restored = commit(db, actor, record.id, "Restore", restored_from=initial.id)
    assert restored.id not in (initial.id, version.id)
    assert restored.version_number == 3
    assert restored.snapshot == initial.snapshot


def test_finite_budget_alternatives_require_selection_and_reestimate(db, actor):
    from app.api.alternatives import AlternativeInput, budget_alternatives
    project, first = designed_project(db, actor)
    panels = [c["id"] for c in first.snapshot["furniture"][0]["components"] if c["thickness_mm"] == 18]
    record = propose_edit(db, actor, project.id, first.id, panels,
                          {"material_id": catalog_id("pal_oak")}, uid())
    version = commit(db, actor, record.id, "Premium decor")
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id), assessment())
    request = AlternativeInput(expected_version_id=version.id, idempotency_key=uid(),
                                allowed_material_ids=[catalog_id("pal_white")],
                                selected_component_ids=panels)
    from uuid import UUID
    result = budget_alternatives(UUID(project.id), request, actor, db)
    assert len(result["alternatives"]) == 1
    option = result["alternatives"][0]
    assert option["total_minor"] < estimate.total_minor
    assert option["requires_reassessment_after_commit"]
    db.refresh(project)
    assert project.current_version_id == version.id  # Comparison never silently modifies design.


def test_missing_costs_are_not_treated_as_zero(db, actor):
    project, version = designed_project(db, actor)
    prepared = prepare_estimate(db, actor, project.id, version.id)
    prepared["pricing_rules"].pop("hardware_per_panel_minor")
    estimate = finish_estimate(db, actor, prepared, assessment())
    assert estimate.status == "incomplete" and estimate.total_minor is None
    assert "hardware" in estimate.missing_costs
    with pytest.raises(HTTPException):
        create_quote(db, actor, project.id, estimate.id, version.id)
