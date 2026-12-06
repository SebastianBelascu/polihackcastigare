"""Behavioral tests for geometry, versions, pricing, immutable orders and access boundaries."""

from copy import deepcopy
from io import BytesIO, StringIO

import ezdxf
import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.services.commercial import accept_quote, create_quote, finish_estimate, prepare_estimate
from app.database.session import uid
from app.services.documents import csv_bytes, dxf_bytes, pdf_bytes
from app.domain.engines import derive_bom, nest, validate, wardrobe
from app.database.models import BOMItem, Project, ProjectVersion, User, ValidationResult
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
    doc = ezdxf.read(StringIO(dxf_bytes(items).decode()))
    assert len(doc.modelspace().query("LWPOLYLINE")) == len(items)
    assert doc.units == 4
    assert pdf_bytes("Test", ["Real generated report"]).startswith(b"%PDF-")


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


def test_move_furniture_is_validated_like_any_candidate(db, actor):
    from app.domain.schemas import Room
    from app.services.projects import propose_move
    room = Room(width_mm=3000, height_mm=2600, depth_mm=2000, measurements_status="confirmed")
    project = create_project(db, actor, "Move", Snapshot(room=room))
    first = propose_add(db, actor, project.id, project.current_version_id,
                        parameters().model_dump(mode="json"), [0, 0, 0], uid())
    version = commit(db, actor, first.id, "First wardrobe")
    second = propose_add(db, actor, project.id, version.id,
                         parameters().model_dump(mode="json"), [1500, 0, 0], uid())
    version = commit(db, actor, second.id, "Second wardrobe")
    moved_id = version.snapshot["furniture"][0]["id"]

    ok = propose_move(db, actor, project.id, version.id, moved_id, [500, 0, 0], uid())
    assert ok.status == "valid"
    moved = next(f for f in ok.proposed_snapshot["furniture"] if f["id"] == moved_id)
    original = version.snapshot["furniture"][0]
    assert moved["position_mm"] == [500.0, 0.0, 0.0]
    # Panels are local to the furniture: moving it leaves every component untouched.
    assert moved["components"] == original["components"]

    outside = propose_move(db, actor, project.id, version.id, moved_id, [2500, 0, 0], uid())
    assert outside.status == "invalid"
    overlap = propose_move(db, actor, project.id, version.id, moved_id, [1000, 0, 0], uid())
    assert overlap.status == "invalid"
    with pytest.raises(HTTPException) as exc:
        propose_move(db, actor, project.id, version.id, uid(), [0, 0, 0], uid())
    assert exc.value.status_code == 404
    with pytest.raises(HTTPException) as exc:
        propose_move(db, actor, project.id, version.id, moved_id, [0, 0, 0], uid())
    assert exc.value.status_code == 422


    # The REST edit path (drag in 3D) moves the parent of the selected component.
    door_id = original["components"][-1]["id"]
    dragged = propose_edit(db, actor, project.id, version.id, [door_id],
                           {"position_mm": [300, 0, 0]}, uid())
    assert dragged.status == "valid"
    assert dragged.proposed_snapshot["furniture"][0]["position_mm"] == [300.0, 0.0, 0.0]
    moved_version = commit(db, actor, dragged.id, "Moved")
    assert moved_version.snapshot["furniture"][0]["position_mm"] == [300.0, 0.0, 0.0]

def test_removing_furniture_is_a_new_version_that_undo_restores(db, actor):
    from app.services.projects import propose_remove
    project = create_project(db, actor, "Remove", Snapshot())
    added = propose_add(db, actor, project.id, project.current_version_id,
                        parameters().model_dump(mode="json"), [0, 0, 0], uid())
    version = commit(db, actor, added.id, "Wardrobe")
    furniture_id = version.snapshot["furniture"][0]["id"]
    removed = propose_remove(db, actor, project.id, version.id, furniture_id, uid())
    assert removed.status == "valid" and removed.proposed_snapshot["furniture"] == []
    empty = commit(db, actor, removed.id, "Furniture removed")
    assert empty.version_number == version.version_number + 1
    with pytest.raises(HTTPException) as exc:
        propose_remove(db, actor, project.id, empty.id, furniture_id, uid())
    assert exc.value.status_code == 404
    # undo = restoring the previous version, as POST /versions/restore does
    undo = candidate(db, actor, project.id, empty.id, Snapshot.model_validate(version.snapshot), uid())
    back = commit(db, actor, undo.id, "Restored", restored_from=version.id)
    assert [f["id"] for f in back.snapshot["furniture"]] == [furniture_id]


def test_one_order_per_project(db, actor):
    project, version = designed_project(db, actor)
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id), assessment())
    first = create_quote(db, actor, project.id, estimate.id, version.id, uid())
    second = create_quote(db, actor, project.id, estimate.id, version.id, uid())
    accept_quote(db, actor, first.id, uid())
    # A second quote of the same project cannot become a second order.
    with pytest.raises(HTTPException) as exc:
        accept_quote(db, actor, second.id, uid())
    assert exc.value.status_code == 409
    # Designing further is allowed, but quoting the new version is not.
    door_id = version.snapshot["furniture"][0]["components"][-1]["id"]
    record = propose_edit(db, actor, project.id, version.id, [door_id],
                          {"material_id": catalog_id("pal_oak")}, uid())
    newer = commit(db, actor, record.id, "After order")
    newer_estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, newer.id), assessment())
    with pytest.raises(HTTPException) as exc:
        create_quote(db, actor, project.id, newer_estimate.id, newer.id, uid())
    assert exc.value.status_code == 409


def test_price_accepts_rates_stored_as_text_or_float():
    from app.domain.engines import calculate_price
    nesting = {"sheets": [{"material_id": "m"}]}
    policy = {"cutting_per_panel_minor": "500", "assembly_per_panel_minor": 1000.0,
              "labor_hour_minor": "12000", "hardware_per_panel_minor": 0, "edge_banding_per_panel_minor": "250",
              "packaging_per_panel_minor": 100, "markup": "0.2", "tax_rate": 0.19}
    budget = {"includes_shipping": False, "includes_installation": False}
    result = calculate_price(nesting, {"m": {"price_minor": "30000"}}, 10,
                             {"labor_estimates": [{"person_hours": 1.5}], "missing_data": []},
                             policy, {"budget": budget})
    assert result["status"] == "complete"
    assert all(isinstance(v, int) for v in result["cost_breakdown"].values())
    assert result["cost_breakdown"]["cutting"] == 5000 and result["cost_breakdown"]["exceptional_labor"] == 18000
    assert result["total_minor"] == result["subtotal_minor"] + result["tax_minor"]


def _world_box(c):
    """Axis-aligned box of one panel in the furniture frame (the three rotations used)."""
    (px, py, pz), w, h, t = c.position_mm, c.outline_mm[1][0], c.outline_mm[2][1], c.thickness_mm
    if c.rotation_rad == (0, 0, 0):
        return (px, py, pz, px + w, py + h, pz + t)
    if abs(c.rotation_rad[1]) > 0:  # side: local x -> +z, thickness -> -x
        return (px - t, py, pz, px, py + h, pz + w)
    return (px, py - t, pz, px + w, py, pz + h)  # flat: local y -> +z, thickness -> -y


@pytest.mark.parametrize("kind", ["wardrobe", "bed", "nightstand", "dresser", "desk", "bookcase",
                                  "tv_unit"])
def test_bedroom_templates_build_valid_panels_inside_their_footprint(db, kind):
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import TEMPLATES, build, footprint
    defaults = TEMPLATES[kind]["defaults"]
    p = FurnitureParameters(**{"shelves": 0, "doors": 0, "drawers": 0, **defaults},
                            material_id=catalog_id("pal_white"),
                            back_material_id=catalog_id("hdf_back"))
    furniture = build(kind, p, uid())
    assert furniture.type == kind and furniture.name == TEMPLATES[kind]["name"]
    fw, fh, fd = footprint(furniture)
    for c in furniture.components:
        box = _world_box(c)
        assert all(v >= -0.01 for v in box[:3]), (kind, c.name, box)
        assert box[3] <= fw + 0.01 and box[4] <= fh + 0.01 and box[5] <= fd + 0.01, (kind, c.name, box)
    names = [c.name for c in furniture.components]
    assert len(names) == len(set(names))
    room = Room(width_mm=4000, height_mm=2700, depth_mm=4000, measurements_status="confirmed")
    result = validate(Snapshot(room=room, furniture=[furniture]), construction_rules(db), materials_map(db))
    assert result["status"] == "valid", result["issues"]
    assert len(derive_bom(Snapshot(furniture=[furniture]))) == len(furniture.components)
    if p.drawers:
        assert sum(c.type == "drawer_front" for c in furniture.components) == p.drawers


def _overlap(a, b):
    """Two panel boxes go into each other (touching faces do not count)."""
    return all(min(a[i + 3], b[i + 3]) - max(a[i], b[i]) > 0.01 for i in range(3))


@pytest.mark.parametrize("kind", ["bookcase", "wardrobe", "tv_unit"])
def test_columns_cut_shelves_between_dividers_without_overlap(db, kind):
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import build
    size = {"bookcase": (1200, 2000, 350), "wardrobe": (1500, 2200, 600),
            "tv_unit": (1800, 500, 400)}[kind]
    shelves = {"bookcase": [4, 0, 6], "wardrobe": [3, 0, 5], "tv_unit": [1, 0, 1]}[kind]
    p = FurnitureParameters(width_mm=size[0], height_mm=size[1], depth_mm=size[2], shelves=1,
                            doors=0, columns=3, column_shelves=shelves, column_widths_mm=[1, 2, 1],
                            material_id=catalog_id("pal_white"),
                            back_material_id=catalog_id("hdf_back"))
    furniture = build(kind, p, uid())
    parts = furniture.components
    assert sum(c.type == "divider" for c in parts) == 2
    assert sum(c.type == "shelf" for c in parts) == sum(shelves)
    inner = [_world_box(c) for c in parts if c.type in ("divider", "shelf")]
    for i, a in enumerate(inner):
        for b in inner[i + 1:]:
            assert not _overlap(a, b), (a, b)
    middle = [c for c in parts if c.name.startswith("shelf_1_")][0].outline_mm[1][0]
    assert middle == pytest.approx((size[0] - 4 * 18) / 4)  # widths 1:2:1 of the inner space
    room = Room(width_mm=4000, height_mm=2700, depth_mm=4000, measurements_status="confirmed")
    rules, mats = construction_rules(db), materials_map(db)
    assert validate(Snapshot(room=room, furniture=[furniture]), rules, mats)["status"] == "valid"
    # too many columns for the width is reported, not built into overlapping boards
    narrow = build(kind, p.model_copy(update={"columns": 12, "column_shelves": [],
                                              "column_widths_mm": []}), uid())
    issues = validate(Snapshot(room=room, furniture=[narrow]), rules, mats)["issues"]
    assert any(i["code"] == "TEMPLATE_OPTION" and "column" in i["message"] for i in issues)


def test_template_options_and_automatic_placement(db, actor):
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import build
    common = {"material_id": catalog_id("pal_white"), "back_material_id": catalog_id("hdf_back")}
    bed = build("bed", FurnitureParameters(width_mm=1636, height_mm=1000, depth_mm=2036,
                                           shelves=0, doors=2, drawers=0, **common), uid())
    issues = validate(Snapshot(furniture=[bed]), construction_rules(db), materials_map(db))["issues"]
    assert any(i["code"] == "TEMPLATE_OPTION" for i in issues)  # a bed has no doors
    stand = build("nightstand", FurnitureParameters(width_mm=450, height_mm=450, depth_mm=400,
                                                    shelves=1, doors=1, drawers=2, **common), uid())
    issues = validate(Snapshot(furniture=[stand]), construction_rules(db), materials_map(db))["issues"]
    assert any(i["code"] == "DRAWER_HEIGHT" for i in issues)  # 2 x 180 mm leave < 200 mm below

    room = Room(width_mm=3600, height_mm=2600, depth_mm=3500, measurements_status="confirmed")
    project = create_project(db, actor, "Dormitor", Snapshot(room=room))
    version_id = project.current_version_id
    for kind, size in (("bed", (1636, 1000, 2036)), ("nightstand", (450, 550, 400)),
                       ("dresser", (1000, 900, 500))):
        params = {"width_mm": size[0], "height_mm": size[1], "depth_mm": size[2], "shelves": 0,
                  "doors": 0, "drawers": 0 if kind == "bed" else 2, **{k: str(v) for k, v in common.items()}}
        record = propose_add(db, actor, project.id, version_id, params, None, uid(), kind)
        assert record.status == "valid", kind
        version_id = commit(db, actor, record.id, f"Add {kind}").id
    furniture = db.get(ProjectVersion, version_id).snapshot["furniture"]
    assert [f["type"] for f in furniture] == ["bed", "nightstand", "dresser"]
    assert furniture[1]["position_mm"][0] >= 1636  # placed next to the bed, not on top of it


def test_romanian_cui_check_digit_and_client_details():
    from pydantic import ValidationError
    from app.core.company import valid_cui
    from app.domain.schemas import ClientDetails
    assert valid_cui("RO14399840") and valid_cui("12345674")
    assert not valid_cui("12345675") and not valid_cui("RO") and not valid_cui("abc")
    person = ClientDetails(name="Ana Pop", phone="0722000000", city="Cluj-Napoca")
    assert person.type == "person"
    with pytest.raises(ValidationError):
        ClientDetails(type="company", name="Ana Pop", phone="0722000000", city="Cluj",
                      company_name="Mobila SRL", cui="12345675")
    company = ClientDetails(type="company", name="Ana Pop", phone="0722000000", city="Cluj",
                            company_name="Mobila SRL", cui="RO12345674")
    assert company.cui == "RO12345674"


def test_bom_lists_edge_banding_hardware_and_accessories():
    from uuid import uuid4
    from app.domain.hardware import hardware_lines, hinges_per_door, slide_length
    from app.domain.schemas import FurnitureParameters
    from app.domain.templates import build
    from app.services.commercial_docs import bom_xlsx
    from app.services.xlsx import read_table
    assert [hinges_per_door(h) for h in (700, 1200, 1900, 2200)] == [2, 3, 4, 5]
    assert slide_length(420) == 400 and slide_length(100) == 250
    mat, back = str(uuid4()), str(uuid4())
    dresser = build("dresser", FurnitureParameters(
        width_mm=1000, height_mm=900, depth_mm=450, doors=0, drawers=4, shelves=0,
        material_id=mat, back_material_id=back), str(uuid4()))
    wardrobe = build("wardrobe", FurnitureParameters(
        width_mm=1200, height_mm=2200, depth_mm=600, doors=2, shelves=3,
        material_id=mat, back_material_id=back), str(uuid4()))
    snapshot = {"furniture": [dresser.model_dump(mode="json"), wardrobe.model_dump(mode="json")]}
    lines = {line["code"]: line for line in hardware_lines(snapshot)}
    assert lines["FER-GLS-400"]["quantity"] == 4                     # one pair per drawer
    assert lines["FER-BAL-110"]["quantity"] == 2 * 5                 # 2196 mm doors: 5 hinges
    assert lines["ACC-SUP-POL"]["quantity"] == 4 * 3                 # 4 pins per shelf
    assert lines["FER-CONF-750"]["quantity"] == lines["ACC-CAP-CONF"]["quantity"] > 0
    assert lines["CANT-ABS-2"]["quantity"] > 0 and lines["CANT-ABS-08"]["quantity"] > 0
    assert lines["ACC-ANTI-RAS"]["quantity"] == 1                    # only the wardrobe is tall
    order = type("O", (), {"id": uuid4().hex, "accepted_at": None})()
    header, rows = read_table(bom_xlsx(order, [], {}, {}, {}, snapshot=snapshot))
    assert header[1] == "Categorie" and header[-1] == "Baza de calcul"
    assert {r["Categorie"] for r in rows} == {"Cant", "Feronerie", "Accesorii"}
    assert all(isinstance(r["Cantitate"], (int, float)) for r in rows)  # numbers, not text


def test_commercial_documents_and_accounting_export(db, actor):
    from app.database.models import PriceEstimate, Quote
    from app.services.commercial_docs import (
        cut_list_xlsx, offer_pdf, order_pdf, orders_xlsx, production_report_pdf,
    )
    from openpyxl import load_workbook
    from app.services.xlsx import read_table
    project, version = designed_project(db, actor)
    prepared = prepare_estimate(db, actor, project.id, version.id)
    estimate = finish_estimate(db, actor, prepared, assessment())
    quote = create_quote(db, actor, project.id, estimate.id, version.id, uid())
    materials = materials_map(db)
    assert offer_pdf(quote, version, estimate, materials,
                     {"name": "Ana Pop", "email": "ana@example.com"}).startswith(b"%PDF-")
    client = {"type": "company", "name": "Ana Pop", "phone": "0722000000", "city": "Cluj-Napoca",
              "county": "Cluj", "street": "Str. Lungă 1", "company_name": "Mobila Ana SRL",
              "cui": "RO12345674", "reg_com": "J12/1/2020"}
    order = accept_quote(db, actor, quote.id, uid(), client)
    assert order.delivery_address["cui"] == "RO12345674"
    quote, estimate = db.get(Quote, quote.id), db.get(PriceEstimate, estimate.id)
    assert order_pdf(order, quote, version, estimate, materials, client,
                     "ana@example.com").startswith(b"%PDF-")
    items = db.scalars(select(BOMItem).where(BOMItem.bom_id == prepared["bom_id"])).all()
    report = production_report_pdf(order, version, items, materials, client,
                                   {"explanation": "Verificat", "operation_plan": ["Debitare"]},
                                   ["Găurile pentru balamale trebuie definite"])
    assert report.startswith(b"%PDF-")
    cut = cut_list_xlsx(order, version, items, materials, client)
    header, rows = read_table(cut)
    assert header[:3] == ["Nr", "Corp", "Piesă"] and len(rows) == len(items)
    assert sum(r["Buc."] for r in rows) == sum(i.quantity for i in items)
    sheet = load_workbook(BytesIO(cut))["Lista de debitare"]
    assert sheet["A1"].value == "Lista de debitare" and "Mobila Ana SRL" in sheet["A2"].value
    assert sheet.freeze_panes and sheet.print_title_rows
    totals = [c.value for row in sheet.iter_rows() for c in row
              if str(c.value).startswith("=SUBTOTAL(109,")]
    assert len(totals) == 2  # pieces and area, following the filters
    _, per_material = read_table(cut, 1)
    assert sum(r["Bucăți"] for r in per_material) == sum(r["Buc."] for r in rows)
    export = orders_xlsx([{"order": order, "quote": quote, "estimate": estimate, "client": client,
                           "products": ["Dulap 90 × 200 × 55 cm"], "paid_minor": 0,
                           "status": order.status}])
    _, (row,) = read_table(export)
    assert row["Tip client"] == "PJ" and row["CUI"] == "RO12345674"
    assert row["Total cu TVA"] == quote.total_minor / 100


def test_polygon_room_validation_and_rotated_placement(db, actor):
    from math import pi
    from pydantic import ValidationError
    from app.domain.geometry import convex_inside, footprint_rect, rotation_for_wall, walls
    from app.domain.schemas import Room
    from app.services.projects import propose_move
    # Walls that cross each other are not a room.
    with pytest.raises(ValidationError):
        Room(height_mm=2600, outline_mm=[(0, 0), (4000, 3000), (4000, 0), (0, 3000)])
    # L-shaped room: 5 m x 4 m with the front-right 2 m x 2 m cut away.
    l_room = Room(height_mm=2600, measurements_status="confirmed",
                  outline_mm=[(0, 0), (5000, 0), (5000, 2000), (3000, 2000), (3000, 4000), (0, 4000)])
    assert (l_room.width_mm, l_room.depth_mm) == (5000, 4000)
    rules, materials = construction_rules(db), materials_map(db)
    piece = wardrobe(parameters(), uid())
    piece.position_mm = (3500, 0, 2500)  # inside the bounding box, but in the missing corner
    codes = {i["code"] for i in validate(Snapshot(room=l_room, furniture=[piece]), rules, materials)["issues"]}
    assert "ROOM_BOUNDS" in codes
    piece.position_mm = (500, 0, 0)
    codes = {i["code"] for i in validate(Snapshot(room=l_room, furniture=[piece]), rules, materials)["issues"]}
    assert not codes & {"ROOM_BOUNDS", "DOOR_CLEARANCE", "COLLISION"}
    # A rectangle crossing the inner corner of the L has all corners inside yet is outside.
    assert not convex_inside(footprint_rect(2600, 2600, (2500, 0, 1500), 0), l_room.polygon())
    # Only a turn about the vertical axis is allowed.
    piece.rotation_rad = (0.3, 0, 0)
    codes = {i["code"] for i in validate(Snapshot(room=l_room, furniture=[piece]), rules, materials)["issues"]}
    assert "UNSUPPORTED_ROTATION" in codes

    # Room with a slanted right wall (about 30° off the vertical) and a door on the back wall.
    slanted = Room(height_mm=2600, measurements_status="confirmed",
                   outline_mm=[(0, 0), (4000, 0), (5500, 2600), (0, 2600)],
                   openings=[{"id": "door", "type": "door", "wall_index": 0, "offset_mm": 300,
                              "width_mm": 900, "height_mm": 2100}])
    project = create_project(db, actor, "Mansardă", Snapshot(room=slanted))
    on_slope = propose_add(db, actor, project.id, project.current_version_id,
                           parameters().model_dump(mode="json"), None, uid(), "wardrobe", 1, 600)
    assert on_slope.status == "valid"
    placed = on_slope.proposed_snapshot["furniture"][0]
    wall = walls(slanted.polygon())[1]
    assert abs(placed["rotation_rad"][1] - rotation_for_wall(wall)) < 1e-4
    assert 0 < abs(placed["rotation_rad"][1]) < pi  # really turned, not axis-aligned
    # Both back corners stand on the slanted wall line (distance below 1 mm).
    back = footprint_rect(900, 1, placed["position_mm"], placed["rotation_rad"][1])[:2]
    for x, z in back:
        assert abs((x - wall.a[0]) * wall.normal[0] + (z - wall.a[1]) * wall.normal[1]) < 1
    version = commit(db, actor, on_slope.id, "On the slanted wall")
    # Automatic placement keeps the room door free.
    auto = propose_add(db, actor, project.id, version.id, parameters().model_dump(mode="json"),
                       None, uid())
    assert auto.status == "valid"
    door_zone = footprint_rect(900, 900, (300, 0, 0), 0)
    auto_piece = auto.proposed_snapshot["furniture"][1]
    from app.domain.geometry import convex_overlap
    from app.domain.templates import footprint
    fw, _, fd = footprint(Snapshot.model_validate(auto.proposed_snapshot).furniture[1])
    assert not convex_overlap(footprint_rect(fw, fd, auto_piece["position_mm"],
                                             auto_piece["rotation_rad"][1]), door_zone)
    # Standing in front of the door is reported.
    blocked = propose_move(db, actor, project.id, version.id, str(placed["id"]), [250, 0, 0], uid(),
                           rotation_y=0.0)
    blocked_codes = {i["code"] for i in validate(Snapshot.model_validate(blocked.proposed_snapshot),
                                                 rules, materials)["issues"]}
    assert "BLOCKS_DOOR" in blocked_codes


def test_bought_parts_rounded_corner_and_their_price(db, actor):
    from pydantic import ValidationError
    from app.domain.engines import derive_parts, price_parts
    from app.domain.schemas import FurnitureParameters
    from app.domain.templates import build
    from app.services.catalog import catalog_lookup
    from app.services.commercial_docs import cut_list_xlsx
    from app.services.xlsx import read_table
    handle, glass = catalog_id("accessory:handle_bar_160"), catalog_id("accessory:glass_door_4")
    base = {"material_id": catalog_id("pal_white"), "back_material_id": catalog_id("hdf_back")}
    with pytest.raises(ValidationError):
        FurnitureParameters(width_mm=800, height_mm=2000, depth_mm=350, door_style="glass", **base)
    desk = FurnitureParameters(width_mm=1200, height_mm=750, depth_mm=600, shelves=0, doors=0,
                               rounded_end={"side": "right", "radius_mm": 150}, **base)
    case = FurnitureParameters(width_mm=800, height_mm=2000, depth_mm=350, shelves=4, doors=2,
                               handle_id=handle, door_style="glass", door_accessory_id=glass, **base)
    built_desk, built_case = build("desk", desk, uid()), build("bookcase", case, uid())
    top = next(c for c in built_desk.components if c.name == "top")
    assert top.corner_radii_mm == [0, 0, 150, 0]  # front-right corner of the top
    doors = [c for c in built_case.components if c.type == "door"]
    handles = [c for c in built_case.components if c.kind == "hardware"]
    assert len(doors) == 2 and all(d.kind == "glass" and d.material_id is None for d in doors)
    assert len(handles) == 2 and all(h.catalog_ref == handle for h in handles)
    # Back to panel doors: the boards get the furniture material again.
    panel = build("bookcase", case.model_copy(update={"door_style": "panel"}), str(built_case.id),
                  previous=built_case)
    assert all(c.kind == "board" and c.material_id for c in panel.components if c.type == "door")

    snapshot = Snapshot(furniture=[built_desk, built_case.model_copy(update={"position_mm": (2000, 0, 0)})])
    catalog = catalog_lookup(db)
    assert validate(snapshot, construction_rules(db), materials_map(db), catalog)["status"] == "valid"
    bom = derive_bom(snapshot)
    assert all(b["specifications"]["type"] != "handle" for b in bom)
    assert len(bom) == sum(c.kind == "board" for f in snapshot.furniture for c in f.components)
    parts = {p["catalog_ref"]: p for p in price_parts(derive_parts(snapshot), catalog)}
    assert parts[handle]["quantity"] == 2 and parts[handle]["total_minor"] == 9000
    glass_area = sum(d.outline_mm[1][0] * d.outline_mm[2][1] for d in doors) / 1e6
    assert parts[glass]["unit"] == "m2" and abs(parts[glass]["quantity"] - glass_area) < 1e-3

    bad = built_case.model_copy(update={"parameters": case.model_copy(update={"handle_id": uid()})})
    bad = build("bookcase", bad.parameters, str(bad.id))
    issues = validate(Snapshot(furniture=[bad]), construction_rules(db), materials_map(db), catalog)
    assert "UNKNOWN_PART" in {i["code"] for i in issues["issues"]}
    rounded_wardrobe = build("wardrobe", parameters(rounded_end={"side": "left", "radius_mm": 100}), uid())
    issues = validate(Snapshot(furniture=[rounded_wardrobe]), construction_rules(db), materials_map(db))
    assert "TEMPLATE_OPTION" in {i["code"] for i in issues["issues"]}

    project = create_project(db, actor, "Birou", Snapshot())
    version_id = project.current_version_id
    for kind, p, position in (("desk", desk, [0, 0, 0]), ("bookcase", case, [2000, 0, 0])):
        record = propose_add(db, actor, project.id, version_id, p.model_dump(mode="json"),
                             position, uid(), kind)
        assert record.status == "valid"
        version_id = commit(db, actor, record.id, f"Added {kind}").id
    prepared = prepare_estimate(db, actor, project.id, version_id)
    estimate = finish_estimate(db, actor, prepared, assessment())
    costs = estimate.cost_breakdown
    assert costs["accessories"] == sum(p["total_minor"] for p in parts.values())
    assert costs["rounded_corners"] == 2500 and estimate.status == "complete"
    assert {p["catalog_ref"] for p in estimate.rates_snapshot["parts"]} == {handle, glass}

    items = db.scalars(select(BOMItem).where(BOMItem.bom_id == prepared["bom_id"])).all()
    doc = ezdxf.read(StringIO(dxf_bytes(items).decode()))
    bulges = [b for e in doc.modelspace().query("LWPOLYLINE") for *_, b in e.get_points("xyb") if b]
    assert len(bulges) == 1 and abs(bulges[0] - 0.4142) < 1e-3
    version = db.get(ProjectVersion, version_id)
    order = type("O", (), {"id": uid(), "accepted_at": None})()
    header, cut = read_table(cut_list_xlsx(order, version, items, materials_map(db), {}))
    assert header[-3:] == ["Rază colț (mm)", "Suprafață (mp)", "Placa"]
    assert [r["Rază colț (mm)"] for r in cut if r["Rază colț (mm)"]] == [150]


def test_kitchen_run_leaves_appliance_niches_and_prices_without_appliances(db, actor):
    from app.domain.engines import derive_parts, price_parts
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import build, footprint
    from app.services.catalog import catalog_lookup
    modules = [{"type": "fridge_tall", "width_mm": 650},
               {"type": "oven_base", "width_mm": 600, "upper": "cabinet"},
               {"type": "hob_base", "width_mm": 600, "upper": "hood"},
               {"type": "base_drawers", "width_mm": 450, "upper": "cabinet"},
               {"type": "sink_base", "width_mm": 800, "upper": "cabinet"},
               {"type": "dishwasher", "width_mm": 600}]
    p = FurnitureParameters(width_mm=3700, height_mm=2200, depth_mm=600, shelves=0, doors=0,
                            modules=modules, worktop_material_id=catalog_id("blat_38"),
                            handle_id=catalog_id("accessory:handle_bar_128"),
                            rounded_end={"side": "right", "radius_mm": 200},
                            material_id=catalog_id("pal_white"), back_material_id=catalog_id("hdf_back"))
    k = build("kitchen", p, uid())
    fw, fh, fd = footprint(k)
    for c in k.components:
        box = _world_box(c)
        assert all(v >= -0.01 for v in box[:3]), (c.name, box)
        assert box[3] <= fw + 0.01 and box[4] <= fh + 10.01 and box[5] <= fd + 0.01, (c.name, box)
    names = [c.name for c in k.components]
    assert len(names) == len(set(names))
    appliances = {c.catalog_ref: c for c in k.components if c.kind == "appliance"}
    assert set(appliances) == {"fridge", "oven", "hob", "hood", "sink", "dishwasher"}
    fridge = _world_box(appliances["fridge"])
    assert fridge[0] >= 18 and fridge[3] <= 650 - 18  # inside its niche, between the sides
    worktops = [c for c in k.components if c.type == "countertop"]
    assert [c.outline_mm[1][0] for c in worktops] == [3050]  # one run after the fridge column
    assert worktops[0].corner_radii_mm == [0, 0, 200, 0] and worktops[0].thickness_mm == 38

    room = Room(width_mm=4000, height_mm=2600, depth_mm=3000, measurements_status="confirmed")
    snapshot = Snapshot(room=room, furniture=[k])
    result = validate(snapshot, construction_rules(db), materials_map(db), catalog_lookup(db))
    assert result["status"] == "valid", result["issues"]
    bom = derive_bom(snapshot)
    assert all(b["specifications"]["type"] not in ("appliance", "leg", "handle") for b in bom)
    refs = {p_["catalog_ref"]: p_ for p_ in price_parts(derive_parts(snapshot), catalog_lookup(db))}
    assert "fridge" not in refs and refs["leg_100"]["total_minor"] == 800 * refs["leg_100"]["quantity"]
    assert refs[catalog_id("accessory:handle_bar_128")]["quantity"] > 0

    bad = p.model_copy(update={"modules": [*p.modules[:-1], p.modules[-1].model_copy(
        update={"width_mm": 500})], "width_mm": 3600})
    codes = [i["message"] for i in validate(Snapshot(room=room, furniture=[build("kitchen", bad, uid())]),
                                            construction_rules(db), materials_map(db))["issues"]]
    assert any("dishwasher niche" in m for m in codes)
    wrong_sum = p.model_copy(update={"width_mm": 3000})
    issues = validate(Snapshot(furniture=[build("kitchen", wrong_sum, uid())]),
                      construction_rules(db), materials_map(db))["issues"]
    assert any("add up to 3700" in i["message"] for i in issues)

    project = create_project(db, actor, "Bucătărie", Snapshot(room=room))
    record = propose_add(db, actor, project.id, project.current_version_id,
                         p.model_dump(mode="json"), None, uid(), "kitchen", 0, 0)
    assert record.status == "valid"
    version = commit(db, actor, record.id, "Kitchen")
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id),
                               assessment())
    assert estimate.status == "complete" and estimate.cost_breakdown["accessories"] > 0


def plan_of(packed: dict) -> dict:
    """A nesting result in the shape nesting_plan() reads back from the database."""
    sheets = [{**sheet, "placements": []} for sheet in packed["sheets"]]
    for p in packed["placements"]:
        sheets[p["sheet_index"]]["placements"].append(
            {k: v for k, v in p.items() if k != "sheet_index"})
    return {"sheets": sheets}


def test_dxf_is_the_cutting_plan_with_every_instance(db):
    from app.services.commercial_docs import sheet_numbers
    items = derive_bom(Snapshot(furniture=[wardrobe(parameters(), uid())]))
    for item in items:
        item["id"] = uid()
    items[0]["quantity"] = 3  # Three identical shelves: the drawing must show all three.
    mats = materials_map(db)
    packed = nest(items, mats)
    plan = plan_of(packed)
    instances = sum(i["quantity"] for i in items)
    assert len(packed["placements"]) == instances
    doc = ezdxf.read(StringIO(dxf_bytes(items, plan, mats).decode()))
    space = doc.modelspace()
    sheets = space.query('LWPOLYLINE[layer=="PLACI"]')
    pieces = space.query('LWPOLYLINE[layer!="PLACI"]')
    assert len(sheets) == len(packed["sheets"]) and len(pieces) == instances
    # Every piece lies inside a sheet outline of its material, at its planned offset.
    boxes = []
    for sheet in sheets:
        xs, ys = zip(*[(x, y) for x, y, *_ in sheet.get_points()])
        boxes.append((min(xs), min(ys), max(xs), max(ys)))
    for piece in pieces:
        xs, ys = zip(*[(x, y) for x, y, *_ in piece.get_points()])
        assert any(bx <= min(xs) and by <= min(ys) and max(xs) <= bX and max(ys) <= bY
                   for bx, by, bX, bY in boxes)
    labels = [t.dxf.text for t in space.query("TEXT")]
    assert sum("#" in label and "/3" in label for label in labels) == 3
    assert sum("placa" in label for label in labels) == len(packed["sheets"])
    # Without a plan every instance is still drawn, once per unit of quantity.
    flat = ezdxf.read(StringIO(dxf_bytes(items).decode()))
    assert len(flat.modelspace().query('LWPOLYLINE[layer!="PLACI"]')) == instances
    # The cut list names the sheet of every instance.
    on_sheet = sheet_numbers(plan)
    assert len(on_sheet[items[0]["id"]]) == 3
    assert sum(len(v) for v in on_sheet.values()) == instances


def test_stored_cutting_plan_feeds_the_dxf(db, actor):
    from app.services.documents import nesting_plan
    project, version = designed_project(db, actor)
    prepared = prepare_estimate(db, actor, project.id, version.id)
    items = db.scalars(select(BOMItem).where(BOMItem.bom_id == prepared["bom_id"])).all()
    plan = nesting_plan(db, prepared["nesting_job_id"])
    assert len(plan["sheets"]) == prepared["summary"]["sheet_count"]
    doc = ezdxf.read(StringIO(dxf_bytes(items, plan, materials_map(db)).decode()))
    assert len(doc.modelspace().query('LWPOLYLINE[layer!="PLACI"]')) == len(items)
    assert len(doc.modelspace().query('LWPOLYLINE[layer=="PLACI"]')) == len(plan["sheets"])


def test_offer_has_three_material_tiers_and_one_is_accepted(db, actor):
    from app.database.models import PriceEstimate, Quote
    from app.services.commercial import quote_group
    from app.services.documents import order_context
    project, version = designed_project(db, actor)  # Body in white PAL, the cheapest board.
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id),
                               assessment())
    quote = create_quote(db, actor, project.id, estimate.id, version.id, uid())
    group = quote_group(db, quote)
    assert [q.variant["label"] for q in group] == ["Economic", "Standard", "Premium"]
    assert [q.total_minor for q in group] == sorted(q.total_minor for q in group)
    assert len({q.total_minor for q in group}) == 3
    economic, standard, premium = group
    assert economic.id == quote.id and economic.variant["design"]
    # Premium is the dearest 18 mm board the catalog sells (whichever the shop has added).
    from app.cli.seed import MATERIALS
    dearest = catalog_id(max((m for m in MATERIALS if m[1] == 18), key=lambda m: m[2])[0])
    assert premium.variant["body_material_ids"] == [dearest]
    boards = [c for f in premium.specifications_snapshot["furniture"] for c in f["components"]
              if c["material_id"] in (catalog_id("pal_white"), dearest)]
    assert boards and all(c["material_id"] == dearest for c in boards)
    back = catalog_id("hdf_back")
    assert any(c["material_id"] == back for f in premium.specifications_snapshot["furniture"]
               for c in f["components"])  # Backs keep their material.
    # Tier estimates never replace the project's own price.
    assert db.get(PriceEstimate, premium.estimate_id).variant_of == estimate.id
    assert public_snapshot(db, actor, project.id)["estimate"]["id"] == estimate.id
    assert public_snapshot(db, actor, project.id)["quote_id"] == quote.id
    # Accepting the premium tier orders it at its price and declines the others.
    order = accept_quote(db, actor, premium.id, uid())
    assert order.total_minor == premium.total_minor
    db.expire_all()
    assert [db.get(Quote, q.id).status for q in group] == ["superseded", "superseded", "accepted"]
    items = order_context(db, actor, order.id)["items"]
    assert {str(i.material_id) for i in items} <= {dearest, back}
    assert public_snapshot(db, actor, project.id)["order_id"] == order.id


def test_offer_email_lists_every_tier_with_its_pdf(db, actor, monkeypatch):
    import asyncio
    from app.services import mailer
    from app.services.offer_email import email_offer
    project, version = designed_project(db, actor)
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id),
                               assessment())
    quote = create_quote(db, actor, project.id, estimate.id, version.id, uid())
    # Without SMTP nothing leaves; the attempt is still recorded for the client to see.
    monkeypatch.setattr(mailer, "configured", lambda: False)
    entry = asyncio.run(email_offer(db, quote, "ana@example.com", {"name": "Ana"}))
    assert entry["status"] == "not_configured"
    sent = []
    monkeypatch.setattr(mailer, "send", sent.append)
    entry = asyncio.run(email_offer(db, quote, "ana@example.com", {"name": "Ana"}))
    assert entry["status"] == "sent" and entry["to"] == "ana@example.com"
    message = sent[0]
    assert message["To"] == "ana@example.com" and "Oferta OF-" in message["Subject"]
    pdfs = [a for a in message.iter_attachments() if a.get_content_type() == "application/pdf"]
    assert len(pdfs) == 3 and all(a.get_content().startswith(b"%PDF-") for a in pdfs)
    text = message.get_body(("plain",)).get_content()
    assert "Economic" in text and "Standard" in text and "Premium" in text
    assert [e["status"] for e in db.get(type(quote), quote.id).email_log] == ["not_configured", "sent"]


def test_project_history_summary(db, actor):
    from app.services.projects import project_summary
    project, version = designed_project(db, actor)
    summary = project_summary(db, project)
    assert summary["furniture"] and summary["offers"] == 0 and summary["order"] is None
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id),
                               assessment())
    quote = create_quote(db, actor, project.id, estimate.id, version.id, uid())
    summary = project_summary(db, project)
    assert summary["offers"] == 1 and summary["latest_quote"]["id"] == quote.id
    assert summary["latest_quote"]["variants"] == 3
    order = accept_quote(db, actor, quote.id, uid())
    assert project_summary(db, project)["order"]["id"] == order.id


def test_modern_l_kitchen_units_come_from_the_catalog(db, actor):
    """Corner unit, oven tower, open shelves, two-tone fronts and a Gola profile, all read from
    the catalog rows the seed writes (role kitchen_module, accessories, appliance sizes)."""
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import build
    from app.services.catalog import catalog_lookup
    catalog = catalog_lookup(db)
    assert {"corner_base", "oven_tower", "dishwasher"} <= {
        r["properties"]["module"] for r in catalog["component_types"].values()
        if r["role"] == "kitchen_module"}
    modules = [{"type": "oven_tower", "width_mm": 600},
               {"type": "base_drawers", "width_mm": 600, "upper": "shelves"},
               {"type": "sink_base", "width_mm": 800, "upper": "cabinet"},
               {"type": "corner_base", "width_mm": 1000, "upper": "cabinet"}]
    gola = catalog_id("accessory:handle_gola_black")
    p = FurnitureParameters(width_mm=3000, height_mm=2200, depth_mm=600, shelves=0, doors=0,
                            modules=modules, worktop_material_id=catalog_id("blat_piatra_alba"),
                            handle_id=gola, material_id=catalog_id("pal_alb_mat"),
                            front_material_id=catalog_id("pal_salvie"),
                            upper_front_material_id=catalog_id("pal_nuc"),
                            back_material_id=catalog_id("hdf_back"))
    k = build("kitchen", p, uid(), catalog=catalog)
    by = {c.name: c for c in k.components}
    assert {"m1_oven", "m1_microwave"} <= set(by)               # eye-level oven + microwave
    assert by["m1_oven"].position_mm[1] >= 800
    assert str(by["m2_open_shelf_1"].material_id) == catalog_id("pal_nuc")
    assert str(by["m2_drawer_1"].material_id) == catalog_id("pal_salvie")   # two-tone fronts
    assert str(by["m3_upper_door_1"].material_id) == catalog_id("pal_nuc")
    assert str(by["m3_left"].material_id) == catalog_id("pal_alb_mat")      # body stays white
    filler = by["m4_filler"]                                           # blind side at the corner
    assert filler.position_mm[0] > by["m4_door_1"].position_mm[0]
    handles = [c for c in k.components if c.type == "handle"]
    assert handles and all(c.catalog_ref == str(gola) for c in handles)
    assert by["m2_drawer_1_handle"].outline_mm[1][0] == by["m2_drawer_1"].outline_mm[1][0]
    room = Room(width_mm=4000, height_mm=2600, depth_mm=3000, measurements_status="confirmed")
    rules, mats = construction_rules(db), materials_map(db)
    result = validate(Snapshot(room=room, furniture=[k]), rules, mats, catalog)
    assert result["status"] == "valid", result["issues"]
    # a corner unit in the middle of a run, or a type the catalog does not have, is reported
    bad = p.model_copy(update={"modules": [p.modules[3], p.modules[1], p.modules[2],
                                           p.modules[0].model_copy(update={"type": "spaceship"})]})
    messages = [i["message"] for i in validate(Snapshot(room=room, furniture=[
        build("kitchen", bad, uid(), catalog=catalog)]), rules, mats, catalog)["issues"]]
    assert any("unknown unit type 'spaceship'" in m for m in messages)
    middle = p.model_copy(update={"modules": [p.modules[1], p.modules[3], p.modules[2],
                                              p.modules[0]]})
    messages = [i["message"] for i in validate(Snapshot(room=room, furniture=[
        build("kitchen", middle, uid(), catalog=catalog)]), rules, mats, catalog)["issues"]]
    assert any("corner unit goes at the start or the end" in m for m in messages)


@pytest.mark.parametrize("family", ["nisa_deschisa", "biblioteca_modulara", "comoda_tv_suspendata",
                                    "dressing_modular", "comoda_modulara"])
def test_modular_segments_continue_each_other_and_turn_the_corner(db, family):
    """Every catalog family as left end + every middle + right end, and as corner + middle +
    right end: boards never go into each other, the piece is valid in a room."""
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import build, footprint, modular_defs
    from app.services.catalog import catalog_lookup
    catalog = catalog_lookup(db)
    families, segments = modular_defs(catalog)
    fam = families[family]
    own = {k: v for k, v in segments.items() if v["family"] == family}
    pick = lambda part: [k for k, v in own.items() if v["part"] == part]  # noqa: E731
    rooms = Room(width_mm=7000, height_mm=2700, depth_mm=5000, measurements_status="confirmed")
    rules, mats = construction_rules(db), materials_map(db)
    for order in ([pick("left")[0], *pick("middle"), pick("right")[0]],
                  [pick("corner")[0], pick("middle")[0], pick("right")[0]]):
        modules = [{"type": k, "width_mm": own[k]["width_mm"]} for k in order]
        p = FurnitureParameters(width_mm=sum(m["width_mm"] for m in modules),
                                height_mm=fam["height_mm"], depth_mm=fam["depth_mm"],
                                lift_mm=fam["lift_mm"], shelves=0, doors=0, family=family,
                                modules=modules, material_id=catalog_id("pal_cashmere"),
                                accent_material_id=catalog_id("pal_nuc"),
                                back_material_id=catalog_id("hdf_back"),
                                handle_id=catalog_id("accessory:handle_gola_black"))
        piece = build("modular", p, uid(), catalog=catalog)
        assert piece.name == fam["name"]
        boards = [c for c in piece.components if c.kind == "board" and c.type != "back"]
        boxes = [(c.name, _world_box(c)) for c in boards]
        for i, (na, a) in enumerate(boxes):
            for nb, b in boxes[i + 1:]:
                assert not _overlap(a, b), (family, na, nb)
        fw, fh, fd = footprint(piece)
        for c in piece.components:
            box = _world_box(c)
            assert box[3] <= fw + 0.01 and box[4] <= fh + 0.01 and box[5] <= fd + 0.01, (c.name, box)
        result = validate(Snapshot(room=rooms, furniture=[piece]), rules, mats, catalog)
        assert result["status"] == "valid", (family, result["issues"])
        if order[0].endswith("corner") and not fam["open"]:
            assert any(c.type == "filler" for c in piece.components)  # blind part at the corner
    # a middle at an end, or another family's segment, is reported
    bad = p.model_copy(update={"modules": [p.modules[1], p.modules[0], p.modules[2]]})
    messages = [i["message"] for i in validate(Snapshot(room=rooms, furniture=[
        build("modular", bad, uid(), catalog=catalog)]), rules, mats, catalog)["issues"]]
    assert any("left end or a corner" in m for m in messages)


def test_kitchen_niche_and_island(db):
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import build, footprint
    from app.services.catalog import catalog_lookup
    catalog = catalog_lookup(db)
    common = dict(height_mm=2220, depth_mm=600, shelves=0, doors=0,
                  material_id=catalog_id("pal_cashmere"), back_material_id=catalog_id("hdf_back"),
                  worktop_material_id=catalog_id("blat_piatra_alba"),
                  accent_material_id=catalog_id("pal_nuc"),
                  handle_id=catalog_id("accessory:handle_gola_black"))
    # the kitchen of the reference picture: towers at both ends, an oak niche under the cabinets
    modules = [{"type": "tall_pantry", "width_mm": 600}, {"type": "oven_tower", "width_mm": 600},
               {"type": "base_doors", "width_mm": 900, "upper": "niche"},
               {"type": "sink_base", "width_mm": 900, "upper": "niche"},
               {"type": "hob_base", "width_mm": 900, "upper": "hood"},
               {"type": "base_drawers", "width_mm": 600, "upper": "niche"},
               {"type": "fridge_tall", "width_mm": 700}]
    k = build("kitchen", FurnitureParameters(width_mm=5200, modules=modules, **common), uid(),
              catalog=catalog)
    niche = [c for c in k.components if "niche" in c.name]
    assert {c.name for c in niche} >= {"k_niche_bottom_1", "k_niche_back_1", "k_niche_top_2"}
    assert all(str(c.material_id) == catalog_id("pal_nuc") for c in niche if "back" in c.name)
    room = Room(width_mm=6000, height_mm=2700, depth_mm=4000, measurements_status="confirmed")
    rules, mats = construction_rules(db), materials_map(db)
    assert validate(Snapshot(room=room, furniture=[k]), rules, mats, catalog)["status"] == "valid"
    island = build("kitchen", FurnitureParameters(
        width_mm=1800, island=True, overhang_mm=300,
        modules=[{"type": "base_drawers", "width_mm": 900}, {"type": "base_doors", "width_mm": 900}],
        **common), uid(), catalog=catalog)
    fw, fh, fd = footprint(island)
    assert fd == 600 + 300 + 18 and fh == 900
    tops = [c for c in island.components if c.type == "countertop"]
    # worktop over the stools: too deep for one 640 mm slab, so two strips joined lengthwise
    assert sum(c.outline_mm[2][1] for c in tops) == 600 + 300 + 18
    assert len(tops) == 2 and all(c.outline_mm[2][1] <= 620 for c in tops)
    assert any(c.name == "island_back" for c in island.components)
    island = island.model_copy(update={"position_mm": (2000, 0, 1500)})
    assert validate(Snapshot(room=room, furniture=[island]), rules, mats, catalog)["status"] == "valid"
    tall = FurnitureParameters.model_validate({
        **island.parameters.model_dump(mode="json"),
        "modules": [{"type": "base_drawers", "width_mm": 900},
                    {"type": "fridge_tall", "width_mm": 900}]})
    messages = [i["message"] for i in validate(Snapshot(room=room, furniture=[build(
        "kitchen", tall, uid(), catalog=catalog)]), rules, mats, catalog)["issues"]]
    assert any("island has base units only" in m for m in messages)


def test_l_kitchen_runs_meet_at_the_corner_without_blocking_doors(db):
    """The two runs of an L as the kitchen form sends them: the run on the next wall starts at the
    corner with corner_base, the other run stops 650 mm short of it, in front of the corner unit's
    blind strip (which needs no free space). The corner unit at the far end is reported."""
    from app.domain.schemas import FurnitureParameters, Room
    from app.domain.templates import build
    from app.services.catalog import catalog_lookup
    from app.services.projects import put_on_wall
    catalog = catalog_lookup(db)
    room = Room(width_mm=5000, height_mm=2600, depth_mm=4500, measurements_status="confirmed")
    walls = room.walls()
    rules, mats = construction_rules(db), materials_map(db)
    common = dict(height_mm=2200, depth_mm=600, shelves=0, doors=0,
                  material_id=catalog_id("pal_alb_mat"), back_material_id=catalog_id("hdf_back"),
                  worktop_material_id=catalog_id("blat_piatra_alba"),
                  front_material_id=catalog_id("pal_cashmere"),
                  accent_material_id=catalog_id("pal_nuc"))
    main = [{"type": "fridge_tall", "width_mm": 650, "upper": "none"},
            {"type": "oven_tower", "width_mm": 600, "upper": "none"},
            {"type": "sink_base", "width_mm": 800, "upper": "niche"},
            {"type": "dishwasher", "width_mm": 600, "upper": "niche"},
            {"type": "hob_base", "width_mm": 650, "upper": "hood"}]
    rest = [{"type": "base_drawers", "width_mm": 700, "upper": "niche"},
            {"type": "base_doors", "width_mm": 700, "upper": "niche"}]
    corner = {"type": "corner_base", "width_mm": 1000, "upper": "niche"}

    def kitchen(modules, wall, offset):
        p = FurnitureParameters.model_validate({**common, "width_mm": sum(m["width_mm"] for m in modules),
                                                "modules": modules})
        f = build("kitchen", p, uid(), catalog=catalog)
        put_on_wall(f, walls[wall], offset)
        return f

    def check(second_wall, corner_first):
        a = walls[0]
        after = second_wall == 1                    # the corner is the end of wall 0
        b = walls[second_wall]
        runs = [corner, *rest] if corner_first else [*rest, corner]
        pieces = [kitchen(main, 0, a.length - 650 - 3300 if after else 650),
                  kitchen(runs, second_wall, 0 if after else b.length - 2400)]
        return validate(Snapshot(room=room, furniture=pieces), rules, mats, catalog)

    # which end of the second run is at the corner follows the wall's direction (as in the form)
    for second_wall in (1, 3):
        b = walls[second_wall]
        forward = b.normal[1] * b.dir[0] - b.normal[0] * b.dir[1] > 0
        right = forward == (second_wall == 1)
        result = check(second_wall, right)
        assert result["status"] == "valid", (second_wall, result["issues"])
        wrong = check(second_wall, not right)
        assert any(i["code"] == "DOOR_CLEARANCE" for i in wrong["issues"]), second_wall


def test_pieces_on_two_walls_slide_out_of_the_shared_corner(db, actor):
    """Two walls picked on the plan, both pieces asked for at the corner they share: the second
    slides along its wall to the nearest free spot instead of overlapping the first."""
    from math import cos, sin
    from app.domain.schemas import Room
    room = Room(width_mm=3000, height_mm=2600, depth_mm=2500, measurements_status="confirmed")
    project = create_project(db, actor, "Corner", Snapshot(room=room))
    walls = room.walls()
    params = parameters().model_dump(mode="json")
    first = propose_add(db, actor, project.id, project.current_version_id, params, None, uid(),
                        wall_index=0, offset_mm=walls[0].length - 900)        # ends in the corner
    assert first.status == "valid"
    second = propose_add(db, actor, project.id, project.current_version_id, params, None, uid(),
                         wall_index=1, offset_mm=0, add_to_candidate_id=first.id)
    assert second.status == "valid"
    # its occupied stretch of wall 1 now starts past the first wardrobe's depth
    moved = Snapshot.model_validate(second.proposed_snapshot).furniture[1]
    w = walls[1]
    along = (moved.position_mm[0] - w.a[0]) * w.dir[0] + (moved.position_mm[2] - w.a[1]) * w.dir[1]
    forward = cos(moved.rotation_rad[1]) * w.dir[0] - sin(moved.rotation_rad[1]) * w.dir[1] > 0
    start = along if forward else along - 900
    assert start >= 550, start


def test_island_without_a_position_faces_the_kitchen_across_an_aisle(db, actor):
    """The agent gives only the island's size: it lands centred in front of the kitchen run, its
    fronts towards the run over a 1000-1200 mm aisle, the stools' overhang on the far side."""
    from math import cos, pi, sin
    from app.domain.schemas import Room
    from app.domain.templates import footprint
    room = Room(width_mm=5000, height_mm=2600, depth_mm=4500, measurements_status="confirmed")
    project = create_project(db, actor, "Island", Snapshot(room=room))
    common = dict(height_mm=2200, depth_mm=600, shelves=0, doors=0, drawers=0,
                  material_id=catalog_id("pal_alb_mat"), back_material_id=catalog_id("hdf_back"),
                  worktop_material_id=catalog_id("blat_piatra_alba"))
    run = [{"type": "fridge_tall", "width_mm": 650, "upper": "none"},
           {"type": "sink_base", "width_mm": 800}, {"type": "dishwasher", "width_mm": 600},
           {"type": "base_drawers", "width_mm": 650}, {"type": "hob_base", "width_mm": 600, "upper": "hood"}]
    for wall in (0, 1):                                  # the run on two different walls
        kitchen = propose_add(db, actor, project.id, project.current_version_id,
                              {**common, "width_mm": 3300, "modules": run}, None, uid(), "kitchen",
                              wall_index=wall, offset_mm=500)
        assert kitchen.status == "valid"
        island = propose_add(db, actor, project.id, project.current_version_id,
                             {**common, "width_mm": 1800, "island": True, "overhang_mm": 300,
                              "modules": [{"type": "base_drawers", "width_mm": 900, "upper": "none"},
                                          {"type": "base_doors", "width_mm": 900, "upper": "none"}]},
                             None, uid(), "kitchen", add_to_candidate_id=kitchen.id)
        assert island.status == "valid"
        k, i = Snapshot.model_validate(island.proposed_snapshot).furniture
        kw, _, kd = footprint(k)
        iw, _, idp = footprint(i)
        r = k.rotation_rad[1]
        lx, lz = (cos(r), -sin(r)), (sin(r), cos(r))
        def centre(f, w, d):                              # footprint centre in the plan
            c, s_ = cos(f.rotation_rad[1]), sin(f.rotation_rad[1])
            return (f.position_mm[0] + w / 2 * c + d / 2 * s_, f.position_mm[2] - w / 2 * s_ + d / 2 * c)
        kc, ic = centre(k, kw, kd), centre(i, iw, idp)
        delta = (ic[0] - kc[0], ic[1] - kc[1])
        assert abs(delta[0] * lx[0] + delta[1] * lx[1]) < 1               # centred on the run
        aisle = delta[0] * lz[0] + delta[1] * lz[1] - kd / 2 - idp / 2
        assert 900 <= aisle <= 1200
        assert abs(abs(i.rotation_rad[1] - r) - pi) < 1e-3                 # fronts face the run


def _worktops(f):
    """Each worktop slab of a kitchen piece as an (x0, z0, x1, z1) box in the room plan."""
    from app.domain.geometry import to_world
    out = []
    for c in f.components:
        if c.type != "countertop":
            continue
        x, _, z = c.position_mm
        w, d = c.outline_mm[2]
        pts = [to_world(p, f.position_mm, f.rotation_rad[1]) for p in ((x, z), (x + w, z), (x + w, z + d), (x, z + d))]
        xs, zs = [p[0] for p in pts], [p[1] for p in pts]
        out.append((min(xs), min(zs), max(xs), max(zs)))
    return out


def _gap(a, b):
    """Distance between two boxes (0 = touching), negative when they overlap."""
    dx = max(a[0] - b[2], b[0] - a[2])
    dz = max(a[1] - b[3], b[1] - a[3])
    return max(dx, dz)


@pytest.mark.parametrize("walls", [[0, 1], [1, 0], [0, 3], [3, 0, 1], [0, 1, 2]])
def test_kitchen_layout_runs_meet_in_the_corners_with_one_worktop(db, actor, walls):
    """Straight walls picked as an L or a U: one candidate, a corner unit in each corner, the
    other run stopping in front of it, and the worktops touching there (no gap, no overlap)."""
    from app.domain.schemas import Room
    from app.services.projects import propose_kitchen
    room = Room(width_mm=4200, height_mm=2600, depth_mm=3600, measurements_status="confirmed")
    project = create_project(db, actor, "Layout", Snapshot(room=room))
    # an island fits next to an L here; between the arms of a U (3 m apart) it would block doors
    island = len(walls) == 2
    layout = {"walls": walls, "upper": "niche", "island_width_mm": 1800 if island else None,
              "material_id": catalog_id("pal_alb_mat"), "back_material_id": catalog_id("hdf_back"),
              "worktop_material_id": catalog_id("blat_piatra_alba"),
              "front_material_id": catalog_id("pal_cashmere"), "accent_material_id": catalog_id("pal_nuc"),
              "handle_id": catalog_id("accessory:handle_gola_black")}
    record = propose_kitchen(db, actor, project.id, project.current_version_id, layout, uid())
    snap = Snapshot.model_validate(record.proposed_snapshot)
    assert record.status == "valid", [
        i["message"] for i in db.scalar(select(ValidationResult).where(
            ValidationResult.candidate_id == record.id)).issues]
    runs = [f for f in snap.furniture if not f.parameters.island]
    assert len(runs) == len(walls) and sum(f.parameters.island for f in snap.furniture) == island
    # one corner unit per corner, always at an end of its run
    corners = [m for f in runs for m in f.parameters.modules if m.type == "corner_base"]
    assert len(corners) == len(walls) - 1
    for f in runs:
        types = [m.type for m in f.parameters.modules]
        assert all(i in (0, len(types) - 1) for i, t in enumerate(types) if t == "corner_base")
    # every pair of neighbouring runs: the worktops touch (gap 0) and do not overlap
    for a, b in zip(runs, runs[1:]):
        gap = min(_gap(x, y) for x in _worktops(a) for y in _worktops(b))
        assert abs(gap) < 1, (walls, gap)
    # all appliances on one run, the fridge at its open end
    with_fridge = [f for f in runs if any(m.type == "fridge_tall" for m in f.parameters.modules)]
    assert len(with_fridge) == 1
    types = [m.type for m in with_fridge[0].parameters.modules]
    assert types.index("fridge_tall") in (0, len(types) - 1)


def test_kitchen_layout_stops_before_a_door_and_explains_what_does_not_fit(db, actor):
    from app.domain.kitchen_layout import plan_kitchen
    from app.domain.schemas import Room
    room = Room(width_mm=4200, height_mm=2600, depth_mm=3600, measurements_status="confirmed",
                openings=[{"id": "door", "type": "door", "wall_index": 1, "offset_mm": 2200,
                           "width_mm": 900, "height_mm": 2100}])
    apps = {"fridge", "oven", "hob", "sink", "dishwasher", "hood"}
    runs = plan_kitchen(room.walls(), [0, 1], [], apps, openings=room.openings)
    on_door_wall = next(r for r in runs if r.wall_index == 1)
    end = on_door_wall.offset_mm + on_door_wall.width_mm + sum(on_door_wall.worktop_ends_mm)
    assert end <= 2200 - 100 + 1                      # stops 100 mm before the door
    with pytest.raises(ValueError, match="do not meet in a corner"):
        plan_kitchen(room.walls(), [0, 2], [], apps)
    with pytest.raises(ValueError, match="do not fit"):
        plan_kitchen(room.walls(), [0], [1500], apps)


@pytest.mark.parametrize("walls", [[0], [0, 1], [3, 0], [0, 1, 2]])
@pytest.mark.parametrize("accent", ["pal_oak", "pal_nuc"])
def test_kitchen_with_a_long_niche_can_be_priced(db, actor, walls, accent):
    """A niche over a long run is cut in pieces that fit a sheet, back board included: the
    kitchen the agent proposes must always reach an estimate."""
    from app.domain.schemas import Room
    from app.services.projects import propose_kitchen
    room = Room(width_mm=4200, height_mm=2600, depth_mm=3600, measurements_status="confirmed")
    project = create_project(db, actor, "Niche", Snapshot(room=room))
    layout = {"walls": walls, "upper": "niche", "tall_oven": True,
              "material_id": catalog_id("pal_alb_mat"), "back_material_id": catalog_id("hdf_back"),
              "worktop_material_id": catalog_id("blat_piatra_alba"),
              "front_material_id": catalog_id("pal_cashmere"), "accent_material_id": catalog_id(accent),
              "handle_id": catalog_id("accessory:handle_gola_black")}
    record = propose_kitchen(db, actor, project.id, project.current_version_id, layout, uid())
    assert record.status == "valid"
    version = commit(db, actor, record.id, "kitchen", source="agent")
    prepared = prepare_estimate(db, actor, project.id, version.id)
    assert prepared["summary"]["sheet_count"] > 0
