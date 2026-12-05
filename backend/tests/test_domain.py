"""Behavioral tests for geometry, versions, pricing, immutable orders and access boundaries."""

from copy import deepcopy
from io import StringIO

import ezdxf
import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.services.commercial import accept_quote, create_quote, finish_estimate, prepare_estimate
from app.database.session import uid
from app.services.documents import csv_bytes, dxf_bytes, pdf_bytes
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


def test_commercial_documents_and_accounting_csv(db, actor):
    from app.database.models import PriceEstimate, Quote
    from app.services.commercial_docs import (
        cut_list_csv, offer_pdf, order_pdf, orders_csv, production_report_pdf,
    )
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
    cut = cut_list_csv(order, version, items, materials, client)
    assert cut.startswith(b"\xef\xbb\xbf")  # BOM so Excel opens ș/ț correctly
    lines = cut.decode("utf-8-sig").splitlines()
    assert lines[0].split(";")[:5] == ["Nr", "Comanda", "Client", "Corp", "Piesa"]
    assert len(lines) == len(items) + 1 and "Mobila Ana SRL" in lines[1]
    export = orders_csv([{"order": order, "quote": quote, "estimate": estimate, "client": client,
                          "products": ["Dulap 90 × 200 × 55 cm"], "paid_minor": 0,
                          "status": order.status}]).decode("utf-8-sig").splitlines()
    row = dict(zip(export[0].split(";"), export[1].split(";")))
    assert row["Tip client"] == "PJ" and row["CUI/CNP"] == "RO12345674"
    assert "," in row["Total cu TVA"] or row["Total cu TVA"].isdigit()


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
    from app.services.commercial_docs import cut_list_csv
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
    cut = cut_list_csv(order, version, items, materials_map(db), {}).decode("utf-8-sig").splitlines()
    assert cut[0].endswith("Raza colt (mm)") and sum(line.endswith(";150") for line in cut) == 1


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
