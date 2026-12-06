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
from app.database.models import BOMItem, Material, MaterialOption, Project, ProjectVersion, SupplierOffer, User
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


def test_estimate_uses_available_supplier_and_documents_keep_the_rate(db, actor):
    from app.services.documents import order_sheet_rates

    project, version = designed_project(db, actor)
    material_id = str(parameters().material_id)
    available = db.scalar(select(SupplierOffer).where(SupplierOffer.material_id == material_id))
    unavailable = SupplierOffer(
        supplier_id=available.supplier_id, material_id=material_id, article_code="out-of-stock",
        price_minor=0, stock_quantity=0,
    )
    db.add(unavailable)
    db.commit()
    prepared = prepare_estimate(db, actor, project.id, version.id)
    rates = db.get(MaterialOption, prepared["material_option_id"]).supplier_price_snapshot
    assert rates[material_id]["offer_id"] == available.id
    estimate = finish_estimate(db, actor, prepared, assessment())
    accepted_price = available.price_minor

    available.price_minor *= 2
    db.commit()
    assert order_sheet_rates(db, estimate)[material_id]["price_minor"] == accepted_price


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
    material = db.get(Material, str(parameters().material_id))
    assert material.properties["display_name"] == "PAL alb"
    material.properties = {**material.properties, "display_name": "PAL alb atelier"}
    db.commit()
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
    lateral = next(item for item in items if item.specifications["name"] == "left")
    assert lateral.specifications["display_name"] == "Lateral stânga"
    lateral.specifications = {**lateral.specifications, "display_name": "Lateral stânga atelier"}
    db.commit()
    report = production_report_pdf(order, version, items, materials, client,
                                   {"explanation": "Verificat", "operation_plan": ["Debitare"]},
                                   ["Găurile pentru balamale trebuie definite"])
    assert report.startswith(b"%PDF-")
    cut = cut_list_csv(order, version, items, materials, client)
    assert cut.startswith(b"\xef\xbb\xbf")  # BOM so Excel opens ș/ț correctly
    lines = cut.decode("utf-8-sig").splitlines()
    assert lines[0].split(";")[:5] == ["Nr", "Comanda", "Client", "Corp", "Piesa"]
    assert len(lines) == len(items) + 1 and "Mobila Ana SRL" in lines[1]
    assert any(";Lateral stânga atelier;" in line and ";PAL alb atelier;" in line for line in lines[1:])
    export = orders_csv([{"order": order, "quote": quote, "estimate": estimate, "client": client,
                          "products": ["Dulap 90 × 200 × 55 cm"], "paid_minor": 0,
                          "status": order.status}]).decode("utf-8-sig").splitlines()
    row = dict(zip(export[0].split(";"), export[1].split(";")))
    assert row["Tip client"] == "PJ" and row["CUI/CNP"] == "RO12345674"
    assert "," in row["Total cu TVA"] or row["Total cu TVA"].isdigit()
