"""Customer and workshop documents built from the exact accepted data.

Offer (ofertă de preț), order confirmation (confirmare de comandă), production report and the Excel
tables (cut list, bill of materials, accounting export): numbers and dates are real Excel values,
so they sort, filter and sum, under a heading that says what the table is (see services/xlsx.py).
"""

from datetime import datetime
from decimal import Decimal

from reportlab.lib.units import mm
from reportlab.platypus import Spacer

from app.core.company import Company, company
from app.domain.hardware import edges_for, hardware_lines
from app.domain.templates import TEMPLATES
from app.services import pdf
from app.services.pdf import lei, p, ro_date
from app.services.xlsx import (
    DAY, DEC, INT, MM, MONEY, PCT, Col, Mark, add_sheet, new_workbook, to_bytes,
)

MATERIAL_RO = {"pal_white": "PAL alb", "pal_oak": "PAL stejar natur",
               "pal_dark_oak": "PAL stejar închis", "hdf_back": "HDF spate"}

PART_RO = {"left": "Lateral stânga", "right": "Lateral dreapta", "bottom": "Bază", "top": "Blat",
           "back": "Spate", "separator": "Separator sertare", "headboard": "Tăblie cap",
           "footboard": "Tăblie picioare", "rail_left": "Lonjeron stânga",
           "rail_right": "Lonjeron dreapta", "rail_center": "Lonjeron mijloc",
           "modesty": "Panou frontal"}

DOOR_STYLE_RO = {"glass": "uși de sticlă", "mirror": "uși cu oglindă"}
UNIT_RO = {"piece": "buc", "m2": "mp", "m": "m", "pair": "pereche", "set": "set"}
PART_CATEGORY = {"glass": "Accesorii", "mirror": "Accesorii", "hardware": "Feronerie"}


def material_name(materials: dict, material_id: str) -> str:
    m = materials.get(str(material_id))
    if not m:
        return "Material necunoscut"
    return (m.get("properties") or {}).get("display_name") or MATERIAL_RO.get(m["name"], m["name"])


def part_name(key: str) -> str:
    bits = key.split("_")
    if key in PART_RO:
        return PART_RO[key]
    if bits[0] == "shelf":
        return f"Poliță {bits[-1]}" + (f" (col. {bits[1]})" if len(bits) == 3 else "")
    if bits[0] == "door":
        return f"Ușă {bits[1]}"
    if bits[0] == "divider":
        return f"Montant {bits[1]}"
    if bits[0] == "drawer":
        sub = {"left": "lateral stânga", "right": "lateral dreapta", "back": "spate",
               "bottom": "fund"}
        return f"Sertar {bits[1]}" + (f" — {sub[bits[2]]}" if len(bits) == 3 else " — front")
    return key


def number(prefix: str, record_id: str, when: datetime | None) -> str:
    return f"{prefix}-{(when or datetime.now()).year}-{record_id[:8].upper()}"


def furniture_lines(snapshot: dict, materials: dict) -> list[dict]:
    """One customer-facing line per piece of furniture."""
    lines = []
    for f in snapshot.get("furniture", []):
        prm = f["parameters"]
        template = TEMPLATES.get(f.get("type", "wardrobe"), TEMPLATES["wardrobe"])
        cfg = []
        for key, one, many in (("doors", "ușă", "uși"), ("drawers", "sertar", "sertare"),
                               ("shelves", "poliță", "polițe")):
            if template[key][1]:
                n = prm.get(key, 0)
                if key == "shelves" and f.get("components"):
                    # with columns the shelves are cut per column: count the boards themselves
                    n = sum(1 for c in f["components"] if c.get("type") == "shelf")
                cfg.append(f"{n} {one if n == 1 else many}")
        dividers = sum(1 for c in f.get("components", []) if c.get("type") == "divider")
        if dividers:
            cfg.append(f"{dividers + 1} compartimente")
        if prm.get("door_style", "panel") != "panel" and prm.get("doors"):
            cfg.append(DOOR_STYLE_RO.get(prm["door_style"], prm["door_style"]))
        if prm.get("handle_id"):
            cfg.append("mânere")
        if prm.get("rounded_end"):
            cfg.append(f"colț rotunjit R{prm['rounded_end']['radius_mm']:g} mm")
        cm = lambda v: f"{v / 10:g}".replace(".", ",")  # noqa: E731
        lines.append({
            "name": f.get("name") or template["name"],
            "size": f"{cm(prm['width_mm'])} × {cm(prm['height_mm'])} × {cm(prm['depth_mm'])} cm",
            "config": ", ".join(cfg) or "—",
            "material": material_name(materials, prm["material_id"]),
            "panels": sum(1 for c in f.get("components", []) if c.get("kind", "board") == "board"),
        })
    return lines


def _vat_rate(estimate) -> Decimal:
    return Decimal(str(estimate.pricing_rules_snapshot.get("tax_rate", "0")))


def _deposit_pct(estimate) -> int | None:
    rules = estimate.pricing_rules_snapshot
    if not rules.get("payment_required"):
        return None
    return int(Decimal(str(rules.get("deposit_ratio", "1"))) * 100)


def _products_table(lines: list[dict]):
    rows = [["Nr.", "Produs", "Dimensiuni (L × Î × A)", "Configurație", "Material corp", "Buc."]]
    for i, line in enumerate(lines, 1):
        rows.append([str(i), line["name"], line["size"], line["config"], line["material"], "1"])
    return pdf.table(rows, [9 * mm, 30 * mm, 38 * mm, 42 * mm, 46 * mm, 15 * mm], numeric={5})


def _services(snapshot: dict) -> str:
    budget = snapshot.get("requirements", {}).get("budget", {})
    included = [name for key, name in (("includes_shipping", "transport"),
                                       ("includes_installation", "montaj")) if budget.get(key)]
    return ("Prețul include " + " și ".join(included) + "." if included
            else "Prețul nu include transportul și montajul; le putem oferta separat.")


def _totals(quote, seller: Company, vat_rate: Decimal):
    rows = [("Valoare fără TVA", lei(quote.subtotal_minor)),
            (f"TVA {int(vat_rate * 100)}%", lei(quote.tax_minor))] if seller.vat_payer or quote.tax_minor \
        else [("Valoare", lei(quote.subtotal_minor))]
    return pdf.totals(rows, ("Total de plată", lei(quote.total_minor)))


def offer_pdf(quote, version, estimate, materials: dict, customer: dict) -> bytes:
    """Ofertă de preț: what the client sees before accepting online."""
    s = pdf.styles()
    seller = company()
    # The quote's own snapshot: an offer variant lists the body material it was priced in.
    spec = quote.specifications_snapshot or version.snapshot
    lines = furniture_lines(spec, materials)
    vat_rate = _vat_rate(estimate)
    deposit = (int((Decimal(quote.total_minor) * Decimal(_deposit_pct(estimate)) / 100)
                   .quantize(Decimal("1"))) if _deposit_pct(estimate) else 0)
    story = [
        pdf.parties("Furnizor", seller.identity_lines(), "Către",
                    [customer.get("name") or "Client", customer.get("email", "")]),
        Spacer(1, 12),
        p("Produse", s["h2"]), _products_table(lines), Spacer(1, 6),
        p(f"{_services(spec)} Proiectul complet (versiunea {version.version_number}) "
          "rămâne disponibil în contul dumneavoastră, cu vizualizare 3D.", s["small"]),
        Spacer(1, 10), _totals(quote, seller, vat_rate), Spacer(1, 12),
        pdf.boxed([p("Cum accepți oferta", s["label"]), Spacer(1, 2),
                   p("Apeși „Accept oferta” în aplicație și completezi datele de livrare și "
                     "facturare. Primești imediat confirmarea comenzii, cu datele pentru plata "
                     "avansului.", s["body"])]),
        *pdf.consumer_terms(seller, deposit, _deposit_pct(estimate), vat_rate, seller.lead_time_days),
    ]
    return pdf.render("Ofertă de preț", number("OF", quote.id, quote.created_at),
                      [("Data", ro_date(quote.created_at)),
                       ("Valabilă până la", ro_date(quote.valid_until)),
                       ("Proiect", f"versiunea {version.version_number}"),
                       *([("Varianta", quote.variant["label"])]
                         if (quote.variant or {}).get("label") else []),
                       ("Monedă", quote.currency)], story)


def client_lines(client: dict) -> list[str]:
    if not client:
        return ["Datele clientului nu au fost completate"]
    out = []
    if client.get("type") == "company":
        out += [client.get("company_name", ""),
                f"CUI: {client.get('cui', '—')}" + (f" · Reg. Com.: {client['reg_com']}"
                                                   if client.get("reg_com") else ""),
                f"Persoană de contact: {client.get('name', '')}"]
    else:
        out.append(client.get("name", ""))
    address = ", ".join(x for x in (client.get("street"), client.get("city"), client.get("county"),
                                    client.get("postal_code")) if x)
    out += [address and f"Adresă: {address}",
            " · ".join(x for x in (client.get("phone"), client.get("email")) if x)]
    return [x for x in out if x]


def order_pdf(order, quote, version, estimate, materials: dict, client: dict,
              accepted_by_email: str) -> bytes:
    """Confirmare de comandă: the durable record of the online acceptance (OUG 34/2014 art. 12)."""
    s = pdf.styles()
    seller = company()
    vat_rate = _vat_rate(estimate)
    nr = number("CMD", order.id, order.accepted_at)
    story = [
        pdf.parties("Furnizor", seller.identity_lines(),
                    "Client" + (" (persoană juridică)" if client.get("type") == "company" else ""),
                    client_lines(client)),
        Spacer(1, 12),
        p("Produse comandate", s["h2"]),
        _products_table(furniture_lines(quote.specifications_snapshot or version.snapshot, materials)),
        Spacer(1, 6), p(_services(quote.specifications_snapshot or version.snapshot), s["small"]),
        Spacer(1, 10), _totals(quote, seller, vat_rate), Spacer(1, 12),
    ]
    if order.deposit_required_minor:
        story.append(pdf.boxed([
            p("Plata avansului", s["label"]), Spacer(1, 2),
            p(f"Suma: {lei(order.deposit_required_minor)}", s["h2"]),
            p(f"Beneficiar: {seller.display_name} · CUI {seller.fiscal_code}", s["body"]),
            p(f"IBAN: {seller.iban or '—'}" + (f" · {seller.bank}" if seller.bank else ""), s["body"]),
            p(f"Detalii plată: {nr}", s["body"]),
        ]))
        story.append(Spacer(1, 10))
    story.append(p(f"Comanda a fost acceptată online din contul {accepted_by_email} la "
                   f"{order.accepted_at:%d.%m.%Y, ora %H:%M} (UTC), pe baza ofertei "
                   f"{number('OF', quote.id, quote.created_at)} și a versiunii "
                   f"{version.version_number} a proiectului. Acest document confirmă încheierea "
                   "contractului la distanță, pe suport durabil.", s["small"]))
    deposit_pct = _deposit_pct(estimate)
    story += pdf.consumer_terms(seller, order.deposit_required_minor, deposit_pct, vat_rate,
                                seller.lead_time_days)
    return pdf.render("Confirmare de comandă", nr,
                      [("Data", ro_date(order.accepted_at)), ("Oferta",
                       number("OF", quote.id, quote.created_at)),
                       ("Total", lei(order.total_minor)), ("Status", "Așteaptă avansul"
                       if order.deposit_required_minor else "Confirmată")], story)


def production_report_pdf(order, version, items: list, materials: dict, client: dict,
                          assessment: dict, blockers: list[str], parts: list | None = None) -> bytes:
    """Raport tehnic de producție (intern): pieces per furniture, blockers, operations."""
    s = pdf.styles()
    by_ref = {str(c["id"]): (f.get("name", "Corp"), c["name"])
              for f in version.snapshot.get("furniture", []) for c in f["components"]}
    rows = [["Nr.", "Corp", "Piesă", "Material", "Lungime", "Lățime", "Gros.", "Buc."]]
    for i, item in enumerate(sorted(items, key=lambda x: by_ref.get(x.component_ref, ("", ""))), 1):
        corp, key = by_ref.get(item.component_ref, ("—", item.specifications.get("name", "")))
        g = item.geometry
        rows.append([str(i), corp, part_name(key), material_name(materials, item.material_id),
                     f"{g['height_mm']:.0f}", f"{g['width_mm']:.0f}", f"{g['thickness_mm']:.0f}",
                     str(item.quantity)])
    rounded = []
    for item in items:
        radii = item.specifications.get("corner_radii_mm") or []
        if any(radii):
            corp, key = by_ref.get(item.component_ref, ("—", item.specifications.get("name", "")))
            rounded.append((corp, part_name(key), max(radii)))
    story = [
        pdf.parties("Comandă", [number("CMD", order.id, order.accepted_at),
                                f"Versiunea proiectului: {version.version_number}",
                                f"Total comandă: {lei(order.total_minor)}"],
                    "Client", client_lines(client)),
        Spacer(1, 10),
        p("Evaluarea agentului tehnic", s["h2"]), p(assessment.get("explanation", ""), s["body"]),
    ]
    if blockers:
        story += [Spacer(1, 6), pdf.boxed(
            [p("Blocaje de fabricație — se verifică de tehnician înainte de aprobare", s["label"]),
             Spacer(1, 3)] + [p(f"• {b}", s["body"]) for b in blockers],
            background=pdf.WARN_SOFT)]
    if assessment.get("operation_plan"):
        story += [p("Plan de operații", s["h2"])] + [
            p(f"{i}. {op}", s["body"]) for i, op in enumerate(assessment["operation_plan"], 1)]
    story += [p(f"Lista de piese ({len(items)})", s["h2"]),
              pdf.table(rows, [9 * mm, 28 * mm, 40 * mm, 35 * mm, 18 * mm, 18 * mm, 14 * mm, 14 * mm],
                        numeric={4, 5, 6, 7}),
              Spacer(1, 8)]
    if rounded:
        story += [p("Colțuri rotunjite (frezare după debitare)", s["h2"])] + [
            p(f"• {corp} — {name}: rază {radius:g} mm", s["body"]) for corp, name, radius in rounded]
    if parts:
        part_rows = [["Nr.", "Accesoriu", "UM", "Cantitate"]] + [
            [str(i), line["name"], UNIT_RO.get(line["unit"], line["unit"]), _num(line["quantity"])]
            for i, line in enumerate(parts, 1)]
        story += [p("Accesorii de montat", s["h2"]),
                  pdf.table(part_rows, [9 * mm, 110 * mm, 20 * mm, 25 * mm], numeric={3}),
                  Spacer(1, 8)]
    story += [p("Cotele sunt în mm (lungime = pe direcția fibrei unde materialul o cere). DXF-ul "
                "este planul de debitare: fiecare placă, cu toate bucățile așezate cum au fost "
                "nestate (coloana „Placa” din lista de debitare); nu este program CNC.", s["small"])]
    return pdf.render("Raport tehnic de producție", number("CMD", order.id, order.accepted_at),
                      [("Data", ro_date(datetime.now())), ("Piese", str(len(items))),
                       ("Corpuri", str(len(version.snapshot.get("furniture", [])))),
                       ("Status", "preliminar")], story, internal=True)


# ---------- Excel ----------

def _num(value) -> str:
    """Decimal comma for text in Romanian documents: 1234.5 -> '1234,5'."""
    text = f"{float(value):.2f}".rstrip("0").rstrip(".")
    return text.replace(".", ",")


def _day(when):
    return when.date() if isinstance(when, datetime) else when


def sheet_numbers(nesting: dict | None) -> dict[str, list[str]]:
    """BOM item id -> the sheet each of its instances is cut from, numbered per material
    in plan order ("2/3" = second of three sheets of that material)."""
    out: dict[str, list[str]] = {}
    sheets = (nesting or {}).get("sheets") or []
    totals: dict[str, int] = {}
    for sheet in sheets:
        totals[str(sheet["material_id"])] = totals.get(str(sheet["material_id"]), 0) + 1
    seen: dict[str, int] = {}
    for sheet in sheets:
        material = str(sheet["material_id"])
        seen[material] = seen.get(material, 0) + 1
        for placed in sorted(sheet.get("placements", []), key=lambda x: x.get("instance_number", 1)):
            out.setdefault(str(placed["bom_item_id"]), []).append(
                f"{seen[material]}/{totals[material]}")
    return out


def _count(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def _client_name(client: dict) -> str:
    return (client.get("company_name") if client.get("type") == "company" else client.get("name")) \
        or "—"


CUT_COLUMNS = [
    Col("Nr", 5, INT, center=True), Col("Corp", 18), Col("Piesă", 24), Col("Cod piesă", 11),
    Col("Material", 22), Col("Cod material", 14), Col("Grosime (mm)", 9, MM),
    Col("Lungime (mm)", 10, MM), Col("Lățime (mm)", 10, MM), Col("Buc.", 7, INT, total=True),
    Col("Fibră", 7, center=True), Col("Cant L1", 7, center=True), Col("Cant L2", 7, center=True),
    Col("Cant l1", 7, center=True), Col("Cant l2", 7, center=True),
    Col("Rază colț (mm)", 9, MM), Col("Suprafață (mp)", 11, DEC, total=True), Col("Placa", 12),
]


def cut_list_xlsx(order, version, items: list, materials: dict, client: dict,
                  nesting: dict | None = None) -> bytes:
    """Lista de debitare: one row per panel, in the column order cutting services expect; the
    last column names the plan sheet(s) each panel is cut from. A second sheet sums it up per
    material, with the sheets of the cutting plan and how well they are used."""
    seller = company()
    on_sheet = sheet_numbers(nesting)
    by_ref = {str(c["id"]): (f.get("name", "Corp"), c["name"],
                             edges_for(c["type"], c.get("edge_banding")))
              for f in version.snapshot.get("furniture", []) for c in f["components"]}
    nr = number("CMD", order.id, order.accepted_at)
    rows, per_material = [], {}
    for i, item in enumerate(sorted(items, key=lambda x: by_ref.get(x.component_ref, ("", ""))[:2]), 1):
        corp, key, edges = by_ref.get(item.component_ref, ("—", item.specifications.get("name", ""), []))
        g = item.geometry
        m = materials.get(str(item.material_id), {})
        radius = max((item.specifications or {}).get("corner_radii_mm") or [0])
        length, width, qty = float(g["height_mm"]), float(g["width_mm"]), int(item.quantity)
        area = length * width * qty / 1e6
        rows.append([i, corp, part_name(key), item.component_ref[:8],
                     material_name(materials, item.material_id), m.get("name", ""),
                     float(g["thickness_mm"]), length, width, qty,
                     "da" if m.get("grain_required") else "nu",
                     # Cant L1/L2 along the length (outline edges 1, 3), l1/l2 along the width (0, 2)
                     *("✓" if k in edges else "" for k in (1, 3, 0, 2)),
                     Mark(float(radius)) if radius else "", round(area, 3),
                     ", ".join(on_sheet.get(str(item.id), []))])
        entry = per_material.setdefault(str(item.material_id), {
            "name": material_name(materials, item.material_id), "code": m.get("name", ""),
            "thickness": float(g["thickness_mm"]), "rows": 0, "pieces": 0, "area": 0.0})
        entry["rows"] += 1
        entry["pieces"] += qty
        entry["area"] += area
    plan: dict[str, dict] = {}
    for sheet in (nesting or {}).get("sheets") or []:
        p = plan.setdefault(str(sheet["material_id"]), {"sheets": 0, "area": 0.0})
        p["sheets"] += 1
        p["area"] += float(sheet["width_mm"]) * float(sheet["length_mm"]) / 1e6
    pieces = sum(r[9] for r in rows)
    total_area = sum(e["area"] for e in per_material.values())
    total_sheets = sum(p["sheets"] for p in plan.values())
    info = [f"Comanda {nr} · versiunea {version.version_number} a proiectului · client "
            f"{_client_name(client)}",
            f"{len(rows)} repere, {pieces} bucăți, {_num(total_area)} mp de plăci"
            + (f" · {total_sheets} plăci în planul de debitare" if total_sheets else ""),
            f"{seller.display_name} · CUI {seller.fiscal_code}"]
    wb = new_workbook(f"Lista de debitare {nr}", seller.display_name)
    add_sheet(wb, "Lista de debitare", "Lista de debitare", info, CUT_COLUMNS, rows, notes=[
        "Cotele sunt în mm. Lungimea este pe direcția fibrei acolo unde materialul o cere "
        "(coloana Fibră).",
        "Cant L1/L2 = pe lungime, l1/l2 = pe lățime. Colțurile rotunjite se frezează după "
        "debitare. Coloana Placa spune din ce placă a planului de debitare (DXF) se taie "
        "fiecare bucată."], author=seller.display_name)
    summary = []
    for material_id, e in per_material.items():
        p = plan.get(material_id)
        use = e["area"] / p["area"] if p and p["area"] else None
        summary.append([e["name"], e["code"], e["thickness"], e["rows"], e["pieces"],
                        round(e["area"], 3), p["sheets"] if p else "",
                        (Mark(use) if use < 0.6 else use) if use is not None else ""])
    add_sheet(wb, "Pe materiale", "Rezumat pe materiale", info[:2], [
        Col("Material", 26), Col("Cod material", 16), Col("Grosime (mm)", 10, MM),
        Col("Repere", 9, INT, total=True), Col("Bucăți", 9, INT, total=True),
        Col("Suprafață (mp)", 12, DEC, total=True), Col("Plăci în plan", 11, INT, total=True),
        Col("Grad de utilizare", 12, PCT)], summary, notes=[
        "Gradul de utilizare = suprafața pieselor / suprafața plăcilor din plan; sub 60% e "
        "marcat, merită verificat planul."], author=seller.display_name)
    return to_bytes(wb)


BOM_COLUMNS = [
    Col("Nr", 5, INT, center=True), Col("Categorie", 14), Col("Cod articol", 14),
    Col("Denumire", 34, wrap=True), Col("Grosime (mm)", 9, MM), Col("UM", 7, center=True),
    Col("Cantitate", 10, DEC), Col("Suprafață (mp)", 11, DEC), Col("Furnizor", 20),
    Col("CUI furnizor", 13), Col("Preț unitar fără TVA", 13, MONEY),
    Col("Valoare fără TVA", 14, MONEY, total=True), Col("Monedă", 9, center=True),
    Col("Baza de calcul", 24, wrap=True),
]


def bom_xlsx(order, sheets: list, materials: dict, offers: dict, suppliers: dict,
             seller: Company | None = None, parts: list | None = None,
             snapshot: dict | None = None) -> bytes:
    """Lista de materiale: sheets to buy per material, priced from the supplier offers, then the
    bought parts (handles, glass, mirrors, legs) at the prices frozen in the estimate, then the
    edge banding, fittings and assembly hardware derived from the accepted design (unpriced:
    the offer covers them through the per-panel allowances)."""
    seller = seller or company()
    nr = number("CMD", order.id, order.accepted_at)
    per_material: dict[str, dict] = {}
    for sheet in sheets:
        entry = per_material.setdefault(str(sheet.material_id), {"sheets": 0, "area": 0.0})
        entry["sheets"] += 1
        entry["area"] += float(sheet.width_mm) * float(sheet.length_mm) / 1e6
    rows = []
    for i, (material_id, entry) in enumerate(per_material.items(), 1):
        m = materials.get(material_id, {})
        offer = offers.get(material_id)
        supplier = suppliers.get(offer.supplier_id) if offer else None
        contact = (supplier.contact if supplier else None) or {}
        unit = offer.price_minor if offer else None
        rows.append([i, "Plăci (lemn)", offer.article_code if offer else "",
                     material_name(materials, material_id), float(m.get("thickness_mm", 0)),
                     "placă", entry["sheets"], round(entry["area"], 3),
                     supplier.name if supplier else Mark("fără ofertă"), contact.get("cui", ""),
                     unit / 100 if unit is not None else "",
                     unit * entry["sheets"] / 100 if unit is not None else "", "RON",
                     "plan de debitare (nesting)"])
    for line in parts or []:
        unit_price, total = line.get("unit_price_minor"), line.get("total_minor")
        rows.append([len(rows) + 1, PART_CATEGORY.get(line.get("kind"), "Accesorii"),
                     line.get("article_code") or line["catalog_ref"][:8], line["name"], "",
                     UNIT_RO.get(line["unit"], line["unit"]), float(line["quantity"]),
                     float(line["area_m2"]) if line["unit"] == "m2" else "", "", "",
                     unit_price / 100 if unit_price is not None else "",
                     total / 100 if total is not None else "", "RON", "preț înghețat în ofertă"])
    for line in hardware_lines(snapshot or {}, lambda mid: material_name(materials, mid)):
        rows.append([len(rows) + 1, line["category"], line["code"], line["name"], "",
                     UNIT_RO.get(line["unit"], line["unit"]), float(line["quantity"]), "", "", "",
                     "", "", "RON", line["basis"]])
    wb = new_workbook(f"Lista de materiale {nr}", seller.display_name)
    add_sheet(wb, "Lista de materiale", "Lista de materiale", [
        f"Comanda {nr} · beneficiar {seller.display_name}, CUI {seller.fiscal_code}",
        f"{len(per_material)} materiale în plăci, {sum(e['sheets'] for e in per_material.values())} "
        f"plăci · {_count(len(parts or []), 'accesoriu cumpărat', 'accesorii cumpărate')} · "
        "prețuri fără TVA"], BOM_COLUMNS, rows,
        notes=["Plăcile se cumpără după planul de debitare, la cea mai bună ofertă curentă a "
               "furnizorilor. Accesoriile cumpărate au prețul înghețat în oferta acceptată.",
               "Cantul, balamalele, glisierele și feroneria de montaj sunt calculate din "
               "proiect; costul lor e inclus în ofertă prin adaosul pe placă, de aceea nu au "
               "preț aici."], author=seller.display_name)
    return to_bytes(wb)


ORDER_STATUS_RO = {"documentation_pending": "În documentare", "production_authorized":
                   "În producție", "rejected": "Refuzată", "delivered": "Livrată",
                   "approved": "Aprobată tehnic", "suspended": "Suspendată"}

ORDER_COLUMNS = [
    Col("Nr comandă", 20), Col("Data comenzii", 11, DAY, center=True),
    Col("Tip client", 7, center=True), Col("Denumire client", 24), Col("CUI", 12),
    Col("Reg. Com.", 14), Col("Adresă", 26, wrap=True), Col("Județ", 12), Col("Localitate", 14),
    Col("Țara", 9), Col("Email", 24), Col("Telefon", 13), Col("Produse", 40, wrap=True),
    Col("Valoare fără TVA", 13, MONEY, total=True), Col("Cota TVA", 8, PCT, center=True),
    Col("Valoare TVA", 12, MONEY, total=True), Col("Total cu TVA", 13, MONEY, total=True),
    Col("Monedă", 9, center=True), Col("Avans solicitat", 12, MONEY, total=True),
    Col("Avans încasat", 12, MONEY, total=True), Col("Status", 15),
]


def orders_xlsx(entries: list[dict], seller: Company | None = None) -> bytes:
    """Export pentru contabilitate (SmartBill/SAGA se importă din coloanele astea). An advance
    not yet cashed is marked."""
    seller = seller or company()
    rows = []
    for e in entries:
        order, quote, estimate, client = e["order"], e["quote"], e["estimate"], e["client"] or {}
        company_client = client.get("type") == "company"
        required, paid = order.deposit_required_minor / 100, e["paid_minor"] / 100
        rows.append([
            number("CMD", order.id, order.accepted_at), _day(order.accepted_at),
            "PJ" if company_client else "PF", _client_name(client),
            client.get("cui", "") if company_client else "",
            client.get("reg_com", "") if company_client else "",
            client.get("street", ""), client.get("county", ""), client.get("city", ""), "România",
            client.get("email", ""), client.get("phone", ""), "; ".join(e["products"]),
            quote.subtotal_minor / 100, float(_vat_rate(estimate)), quote.tax_minor / 100,
            quote.total_minor / 100, order.currency, required,
            (Mark(paid) if paid < required else Mark(paid, "ok")) if required else paid,
            ORDER_STATUS_RO.get(e["status"], e["status"].replace("_", " ")),
        ])
    days = [r[1] for r in rows if r[1]]
    period = (f"{min(days):%d.%m.%Y} – {max(days):%d.%m.%Y}" if days else "fără comenzi")
    wb = new_workbook("Export comenzi pentru contabilitate", seller.display_name)
    add_sheet(wb, "Comenzi", "Comenzi — export pentru contabilitate", [
        f"{seller.display_name} · CUI {seller.fiscal_code}"
        + (f" · Reg. Com. {seller.reg_com}" if seller.reg_com else ""),
        f"Perioada {period} · {len(rows)} {'comandă' if len(rows) == 1 else 'comenzi'} · sume în RON"],
        ORDER_COLUMNS, rows, notes=[
        "Avansul încasat e marcat cu portocaliu cât timp e mai mic decât cel solicitat și cu "
        "verde când e încasat integral.",
        "PF = persoană fizică, PJ = persoană juridică (cu CUI și Reg. Com.)."],
        author=seller.display_name)
    return to_bytes(wb)
