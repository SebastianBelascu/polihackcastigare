"""Documents of a project's folder, written on request from the stored data.

For the client and the installers: fișa de montaj, procesul-verbal de predare-primire, the
warranty certificate with care instructions. Internal: the material issue slip (bon de consum)
and the folder summary. Plus the purchase order sent to a supplier. Same visual system and seller
identity as the offer and the order confirmation (app/services/pdf.py)."""

from collections import Counter
from datetime import datetime

from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Spacer, Table, TableStyle

from app.core.company import company
from app.domain.hardware import hardware_lines
from app.domain.templates import TEMPLATES
from app.services import pdf
from app.services.commercial_docs import (
    UNIT_RO, client_lines, furniture_lines, material_name, number,
)
from app.services.pdf import lei, p, ro_date

# Installation steps per template; every piece of furniture gets its own list.
STEPS = {
    "wardrobe": [
        "Verifică piesele după etichete și lista de debitare; pune deoparte feroneria pe corpuri.",
        "Montează excentricele și cepurile în laterale, bază și blat.",
        "Asamblează carcasa culcată pe spate, pe o suprafață protejată (carton, pătură).",
        "Prinde spatele din HDF și verifică diagonalele: carcasa trebuie să fie la echer.",
        "Ridică corpul pe poziție, reglează nivelul și ancorează-l de perete cu colțare.",
        "Montează montanții, polițele și bara de haine.",
        "Montează glisierele și sertarele; reglează fronturile.",
        "Agață ușile pe balamale și reglează rosturile la 2–3 mm, egale pe toată înălțimea.",
        "Montează mânerele și accesoriile; curăță rumegușul și ambalajele.",
    ],
    "bed": [
        "Verifică piesele: tăblii, lonjeroane, lonjeron central, feroneria de prindere.",
        "Prinde lonjeroanele laterale de tăblia de la cap, apoi de cea de la picioare.",
        "Montează lonjeronul central și picioarele de sprijin; verifică diagonalele.",
        "Așază somiera și verifică faptul că stă pe toate reazemele, fără joc.",
        "Dacă tăblia se fixează de perete, folosește dibluri potrivite peretelui.",
        "Verifică stabilitatea (fără scârțâit la apăsare) și dimensiunea saltelei.",
    ],
    "nightstand": [
        "Asamblează carcasa (laterale, bază, blat) cu excentrice; prinde spatele.",
        "Montează glisierele și sertarele, apoi reglează fronturile.",
        "Montează mânerele; verifică stabilitatea pe pardoseală.",
    ],
    "dresser": [
        "Asamblează carcasa culcată pe spate și prinde spatele din HDF, la echer.",
        "Montează glisierele, apoi sertarele; reglează fronturile pe orizontală.",
        "Ancorează comoda de perete cu dispozitivul anti-răsturnare (obligatoriu cu sertare).",
        "Montează mânerele și verifică închiderea fiecărui sertar.",
    ],
    "desk": [
        "Asamblează lateralele (sau picioarele) cu blatul; montează panoul frontal.",
        "Verifică orizontalitatea blatului și reglează picioarele.",
        "Montează sertarele sau corpurile auxiliare; trece cablurile prin decupaje.",
    ],
    "bookcase": [
        "Asamblează carcasa culcată și prinde spatele, verificând diagonalele.",
        "Ridică biblioteca și ancoreaz-o obligatoriu de perete (corp înalt, risc de răsturnare).",
        "Montează suporții și polițele; verifică încărcarea uniformă.",
    ],
    "tv_unit": [
        "Asamblează carcasa și prinde spatele; montează ușile sau sertarele.",
        "Poziționează comoda, verifică nivelul și ancoreaz-o de perete dacă e suspendată.",
        "Trece cablurile prin decupaje; montează mânerele.",
    ],
    "kitchen": [
        "Verifică instalațiile față de proiect: apă, scurgere, prize, gaz, hotă; marchează linia de nivel.",
        "Montează picioarele corpurilor de jos, așază corpurile și aduce-le la nivel.",
        "Prinde corpurile între ele, apoi de perete; verifică frontul la nivel pe toată lungimea.",
        "Montează șina și corpurile suspendate la înălțimea din proiect.",
        "Croiește și montează blatul; fă decupajele pentru chiuvetă și plită după șabloanele aparatelor.",
        "Etanșează îmbinările blatului și racordul la perete cu silicon sanitar.",
        "Montează plinta, fronturile și mânerele; reglează rosturile.",
        "Aparatele pe gaz și racordurile se montează doar de personal autorizat.",
    ],
    "custom": [
        "Verifică piesele după etichete și lista de debitare.",
        "Asamblează piesele în ordinea din planul de execuție; verifică unghiurile drepte.",
        "Fixează corpul de perete sau pardoseală dacă proiectul o cere.",
    ],
}
TOOLS = ("Mașină de înșurubat cu biți PZ2 și hexagonali, burghie pentru lemn și zidărie, nivelă, "
         "ruletă, echer, ciocan de cauciuc, dibluri potrivite peretelui (beton, BCA, gips-carton), "
         "silicon sanitar (la bucătării), aspirator, saci pentru ambalaje.")
CHECKS = [
    "Accesul la locuință (scară, lift, ușă) permite intrarea pieselor celor mai mari.",
    "Peretele de ancorare e verificat cu detectorul (cabluri, țevi) și i s-a stabilit tipul.",
    "Pardoseala e la nivel sau s-a stabilit cum se compensează diferența.",
    "Camera e eliberată în zona de montaj; clientul sau un împuternicit e prezent.",
]
CARE = [
    "Curățați suprafețele cu o lavetă umedă bine stoarsă și ștergeți imediat; nu folosiți "
    "solvenți, abrazive sau aburi.",
    "Feriți cantul și îmbinările de apă stătătoare: plăcile din PAL se umflă la umezeală.",
    "Păstrați în cameră o umiditate de 40–65% și feriți mobilierul de surse directe de căldură "
    "(calorifere, cuptoare) și de soarele puternic, care decolorează decorul.",
    "Încărcați polițele uniform; orientativ, nu mai mult de 20 kg pe o poliță de 80 cm.",
    "Corpurile înalte și comodele cu sertare rămân ancorate de perete; nu le mutați fără a "
    "desface ancorarea.",
    "Strângeți periodic (o dată pe an) balamalele și reglați ușile dacă se decalează.",
]


def _signatures(left: tuple[str, str], right: tuple[str, str]) -> Table:
    s = pdf.styles()
    cells = [[[p(left[0], s["label"]), Spacer(1, 2), p(left[1], s["small"]), Spacer(1, 26),
               p("Semnătura ......................................", s["small"])],
              [p(right[0], s["label"]), Spacer(1, 2), p(right[1], s["small"]), Spacer(1, 26),
               p("Semnătura ......................................", s["small"])]]]
    t = Table(cells, colWidths=[90 * mm, 90 * mm])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    return t


def _blank_lines(n: int) -> list:
    """Ruled lines across the page, to write on by hand."""
    t = Table([[""] for _ in range(n)], colWidths=[180 * mm], rowHeights=[8 * mm] * n)
    t.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.4, pdf.LINE)]))
    return [t]


def _ro_iso(value: str | None) -> str:
    """'2027-01-15' -> '15.01.2027'."""
    if not value:
        return "—"
    y, m, d = value[:10].split("-")
    return f"{d}.{m}.{y}"


def _spec(ctx: dict) -> dict:
    quote, version = ctx["quote"], ctx["version"]
    return (quote.specifications_snapshot if quote else None) or (version.snapshot if version else {}) or {}


def _parts(ctx: dict) -> list[dict]:
    return ((ctx["estimate"].rates_snapshot or {}).get("parts", []) if ctx["estimate"] else [])


def _order_nr(ctx: dict) -> str:
    o = ctx["order"]
    return number("CMD", o.id, o.accepted_at)


def _room(spec: dict) -> str | None:
    room = spec.get("room") or {}
    if not room.get("width_mm"):
        return None
    cm = lambda v: f"{float(v) / 10:g}".replace(".", ",")  # noqa: E731
    return (f"Cameră: {cm(room['width_mm'])} × {cm(room.get('depth_mm', 0))} cm, "
            f"înălțime {cm(room.get('height_mm', 0))} cm")


# ---------------------------------------------------------------------------- fișa de montaj

def installation_sheet_pdf(ctx: dict) -> bytes:
    s = pdf.styles()
    seller, spec, client = company(), _spec(ctx), ctx["client"]
    lines = furniture_lines(spec, ctx["materials"])
    review = ctx["order"].company_review or {}
    story = [
        pdf.parties("Client și adresa de montaj", client_lines(client),
                    "Echipa de montaj", ["Nume: ......................................",
                                         "Telefon: ...................................",
                                         "Data montajului: ......................",
                                         f"Termen promis: {_ro_iso(review.get('delivery_date'))}"]),
        Spacer(1, 10),
        p("Produse de montat", s["h2"]),
        pdf.table([["Nr.", "Produs", "Dimensiuni (L × Î × A)", "Configurație", "Material", "Panouri"]]
                  + [[str(i), x["name"], x["size"], x["config"], x["material"], str(x["panels"])]
                     for i, x in enumerate(lines, 1)],
                  [9 * mm, 30 * mm, 38 * mm, 50 * mm, 36 * mm, 17 * mm], numeric={5}),
    ]
    room = _room(spec)
    if room:
        story += [Spacer(1, 4), p(room + ". Pozițiile corpurilor sunt cele din proiectul 3D "
                                  "confirmat de client.", s["small"])]
    parts = _parts(ctx)
    if parts:
        story += [p("Accesorii și feronerie de luat la montaj", s["h2"]),
                  pdf.table([["Nr.", "Accesoriu", "UM", "Cantitate", "Luat"]] +
                            [[str(i), x["name"], UNIT_RO.get(x["unit"], x["unit"]),
                              f"{float(x['quantity']):g}", "[  ]"] for i, x in enumerate(parts, 1)],
                            [9 * mm, 105 * mm, 20 * mm, 25 * mm, 21 * mm], numeric={3})]
    story += [p("Înainte de montaj", s["h2"])] + [p(f"[  ]  {c}", s["body"]) for c in CHECKS]
    story += [p("Scule", s["h2"]), p(TOOLS, s["body"])]
    for f in spec.get("furniture", []):
        kind = f.get("type", "wardrobe")
        name = f.get("name") or TEMPLATES.get(kind, TEMPLATES["wardrobe"])["name"]
        steps = STEPS.get(kind, STEPS["custom"])
        story.append(KeepTogether([p(f"Pași de montaj — {name}", s["h2"])] +
                                  [p(f"{i}. {step}", s["body"]) for i, step in enumerate(steps, 1)]))
    story += [Spacer(1, 6), pdf.boxed([
        p("Siguranță", s["label"]), Spacer(1, 2),
        p("Corpurile înalte, bibliotecile și comodele cu sertare se ancorează de perete înainte "
          "de a fi încărcate. Nu lăsați corpuri nefixate peste noapte în casă cu copii.", s["body"]),
    ], background=pdf.WARN_SOFT), Spacer(1, 6),
        KeepTogether([
            p("Observații la montaj (piese lipsă, deteriorate, ajustări făcute pe loc)", s["h2"]),
            *_blank_lines(3), Spacer(1, 12),
            _signatures(("Montator", "Am montat produsele conform fișei."),
                        ("Client", "Am văzut produsele montate."))])]
    return pdf.render("Fișă de montaj", _order_nr(ctx),
                      [("Comanda", _order_nr(ctx)), ("Produse", str(len(lines))),
                       ("Localitate", client.get("city") or "—"),
                       ("Telefon client", client.get("phone") or "—")],
                      story, internal=True, seller=seller)


# ---------------------------------------------------------------------------- PV predare-primire

def handover_pdf(ctx: dict) -> bytes:
    s = pdf.styles()
    seller, spec, client, order = company(), _spec(ctx), ctx["client"], ctx["order"]
    lines = furniture_lines(spec, ctx["materials"])
    paid = sum(x.amount_minor for x in ctx["payments"] if x.status == "confirmed")
    nr = number("PV", order.id, order.accepted_at)
    story = [
        pdf.parties("Predător (furnizor)", seller.identity_lines()[:4],
                    "Primitor (beneficiar)", client_lines(client)),
        Spacer(1, 10),
        p(f"Încheiat azi, ........................., la adresa beneficiarului, pentru comanda "
          f"{_order_nr(ctx)} din {ro_date(order.accepted_at)}.", s["body"]),
        p("Produse predate", s["h2"]),
        pdf.table([["Nr.", "Produs", "Dimensiuni", "Material", "Buc.", "Conform", "Observații"]]
                  + [[str(i), x["name"], x["size"], x["material"], "1", "da / nu", ""]
                     for i, x in enumerate(lines, 1)],
                  [9 * mm, 30 * mm, 36 * mm, 34 * mm, 11 * mm, 18 * mm, 42 * mm], numeric={4}),
        Spacer(1, 8),
        p("Beneficiarul declară că a recepționat cantitativ și calitativ produsele de mai sus, "
          "montate (dacă montajul a fost inclus), și că acestea corespund proiectului acceptat, "
          "cu excepția observațiilor consemnate. Viciile ascunse pot fi semnalate ulterior, în "
          "termenul de garanție. Garanția legală de conformitate de 2 ani curge de la data "
          "acestui proces-verbal.", s["body"]),
        Spacer(1, 8),
        pdf.totals([("Valoare comandă", lei(order.total_minor)),
                    ("Încasat până azi", lei(paid))],
                   ("Rest de plată", lei(max(0, order.total_minor - paid)))),
        KeepTogether([
            p("Observații ale beneficiarului", s["h2"]), *_blank_lines(3), Spacer(1, 12),
            _signatures(("Am predat", f"Pentru {seller.display_name}: nume ......................"),
                        ("Am primit", "Beneficiar: nume ......................"))]),
    ]
    return pdf.render("Proces-verbal de predare-primire", nr,
                      [("Comanda", _order_nr(ctx)), ("Valoare", lei(order.total_minor)),
                       ("Produse", str(len(lines)))], story, seller=seller)


# ---------------------------------------------------------------------------- garanție

def warranty_pdf(ctx: dict) -> bytes:
    s = pdf.styles()
    seller, spec, client, order = company(), _spec(ctx), ctx["client"], ctx["order"]
    lines = furniture_lines(spec, ctx["materials"])
    months = 24 + (seller.commercial_warranty_months or 0)
    nr = number("GAR", order.id, order.accepted_at)
    warranty = ("Produsele beneficiază de garanția legală de conformitate de 2 ani de la data "
                "livrării (procesul-verbal de predare-primire), conform OUG nr. 140/2021. "
                "Neconformitățile apărute în primul an se prezumă că au existat la livrare. Aveți "
                "dreptul la aducerea produselor în conformitate (reparare sau înlocuire), fără "
                "costuri, în cel mult 15 zile calendaristice de la sesizare, ori, în condițiile "
                "legii, la reducerea prețului sau rezoluțiunea contractului.")
    if seller.commercial_warranty_months:
        warranty += (f" Suplimentar, {seller.display_name} oferă o garanție comercială de "
                     f"{seller.commercial_warranty_months} luni, fără a vă afecta drepturile legale.")
    story = [
        pdf.parties("Vânzător și producător", seller.identity_lines()[:4],
                    "Cumpărător", client_lines(client)),
        Spacer(1, 10),
        p("Produse acoperite", s["h2"]),
        pdf.table([["Nr.", "Produs", "Dimensiuni", "Material corp", "Garanție"]]
                  + [[str(i), x["name"], x["size"], x["material"], f"{months} luni"]
                     for i, x in enumerate(lines, 1)],
                  [9 * mm, 40 * mm, 45 * mm, 56 * mm, 30 * mm]),
        Spacer(1, 6),
        p("Data livrării: ...............................  (din procesul-verbal de predare-primire)",
          s["body"]),
        p("Garanția", s["h2"]), p(warranty, s["body"]),
        p("Ce nu acoperă garanția", s["h2"]),
        p("Deteriorările produse prin lovire, apă sau umezeală excesivă, căldură directă, "
          "supraîncărcare, folosire în alt scop decât cel casnic, modificări, demontări și remontări "
          "făcute de terți, precum și uzura normală a suprafețelor.", s["body"]),
        p("Cum sesizați o problemă", s["h2"]),
        p(f"Scrieți la {seller.email or 'adresa de e-mail a firmei'}"
          f"{' sau sunați la ' + seller.phone if seller.phone else ''}, cu numărul certificatului "
          f"({nr}) și o fotografie. Vă răspundem în cel mult 15 zile. Pentru litigii vă puteți "
          "adresa ANPC (anpc.ro) sau procedurii SAL (reclamatiisal.anpc.ro).", s["body"]),
        p("Instrucțiuni de utilizare și întreținere", s["h2"]),
    ] + [p(f"• {c}", s["body"]) for c in CARE] + [
        Spacer(1, 14),
        _signatures(("Vânzător", seller.display_name), ("Cumpărător", "Am primit certificatul.")),
    ]
    return pdf.render("Certificat de garanție", nr,
                      [("Comanda", _order_nr(ctx)), ("Durată", f"{months} luni"),
                       ("Produse", str(len(lines)))], story, seller=seller)


# ---------------------------------------------------------------------------- bon de consum

def consumption_pdf(ctx: dict) -> bytes:
    s = pdf.styles()
    order, materials, offers = ctx["order"], ctx["materials"], ctx["offers"]
    sheets = Counter(str(x.material_id) for x in ctx["sheets"])
    derived = hardware_lines(_spec(ctx), lambda mid: material_name(materials, mid))
    rows = [["Nr.", "Cod", "Denumire", "UM", "Cantitate", "Preț unitar", "Valoare"]]
    total = 0
    for material_id, count in sheets.items():
        offer = offers.get(material_id)
        unit = offer.price_minor if offer else None
        value = unit * count if unit is not None else None
        total += value or 0
        rows.append([str(len(rows)), offer.article_code if offer else "—",
                     f"Placă {material_name(materials, material_id)}", "placă", str(count),
                     lei(unit), lei(value)])
    for line in derived:
        rows.append([str(len(rows)), line["code"], line["name"],
                     UNIT_RO.get(line["unit"], line["unit"]),
                     f"{float(line['quantity']):g}".replace(".", ","), "—", "—"])
    for part in _parts(ctx):
        value = part.get("total_minor")
        total += value or 0
        rows.append([str(len(rows)), part.get("article_code") or part["catalog_ref"][:8],
                     part["name"], UNIT_RO.get(part["unit"], part["unit"]),
                     f"{float(part['quantity']):g}", lei(part.get("unit_price_minor")), lei(value)])
    story = [
        pdf.parties("Gestiunea care predă", ["Depozit materii prime", "Gestionar: ..........................."],
                    "Destinația", [f"Producție — comanda {_order_nr(ctx)}", ctx["project"].name]),
        Spacer(1, 10),
        pdf.table(rows, [9 * mm, 22 * mm, 66 * mm, 15 * mm, 20 * mm, 24 * mm, 24 * mm],
                  numeric={4, 5, 6}),
        Spacer(1, 8),
        pdf.totals([], ("Valoare totală", lei(total))),
        Spacer(1, 6),
        p("Plăcile sunt cele din planul de debitare (nesting) din care s-a calculat prețul. Cantul, "
          "feroneria și accesoriile de asamblare (fără valoare aici, acoperite de cotele pe piesă din "
          "ofertă) sunt calculate din piesele proiectului, cantul cu 10% adaos de prelucrare. Prețurile "
          "plăcilor sunt cele ale ofertei curente a furnizorului; ale accesoriilor, cele înghețate "
          "în ofertă.", s["small"]),
        Spacer(1, 16),
        _signatures(("Am predat", "Gestionar"), ("Am primit", "Șef de producție")),
    ]
    return pdf.render("Bon de consum", number("BC", order.id, order.accepted_at),
                      [("Comanda", _order_nr(ctx)), ("Data", ro_date(datetime.now())),
                       ("Plăci", str(sum(sheets.values())))], story, internal=True)


# ---------------------------------------------------------------------------- fișa proiectului

STAGE_RO = {"to_confirm": "de confirmat de firmă", "in_work": "confirmată, în lucru",
            "production": "în producție", "rejected": "refuzată de firmă"}
QUOTE_RO = {"sent": "trimisă", "accepted": "acceptată", "superseded": "neleasă",
            "stale": "expirată"}


def project_sheet_pdf(ctx: dict) -> bytes:
    s = pdf.styles()
    project, order, owner = ctx["project"], ctx["order"], ctx["owner"]
    spec = _spec(ctx)
    lines = furniture_lines(spec, ctx["materials"]) if spec else []
    heads = [q for q in ctx["quotes"] if (q.variant or {}).get("group_id") in (None, q.id)]
    story = [
        pdf.parties("Proiect", [project.name, f"Creat: {ro_date(project.created_at)}",
                                f"Ultima modificare: {ro_date(project.updated_at)}",
                                f"Versiuni de design: {ctx['versions']}"],
                    "Client", client_lines(ctx["client"]) if ctx["client"] else
                    [owner.name or "—", owner.email] if owner else ["—"]),
        Spacer(1, 10),
    ]
    if lines:
        story += [p("Mobilier" + (" comandat" if order else " (versiunea curentă)"), s["h2"]),
                  pdf.table([["Nr.", "Produs", "Dimensiuni", "Configurație", "Material"]]
                            + [[str(i), x["name"], x["size"], x["config"], x["material"]]
                               for i, x in enumerate(lines, 1)],
                            [9 * mm, 32 * mm, 40 * mm, 55 * mm, 44 * mm])]
        room = _room(spec)
        if room:
            story += [Spacer(1, 3), p(room, s["small"])]
    story.append(p(f"Oferte ({len(heads)})", s["h2"]))
    if heads:
        story.append(pdf.table(
            [["Număr", "Data", "Valabilă până", "Total", "Stare"]] +
            [[number("OF", q.id, q.created_at), ro_date(q.created_at), ro_date(q.valid_until),
              lei(q.total_minor), QUOTE_RO.get(q.status, q.status)] for q in heads],
            [42 * mm, 28 * mm, 30 * mm, 40 * mm, 40 * mm], numeric={3}))
    else:
        story.append(p("Nicio ofertă emisă.", s["muted"]))
    if order:
        review = order.company_review or {}
        paid = sum(x.amount_minor for x in ctx["payments"] if x.status == "confirmed")
        story += [p("Comanda", s["h2"]), pdf.table([
            ["Număr", "Acceptată de client", "Stare", "Total", "Încasat"],
            [_order_nr(ctx), ro_date(order.accepted_at),
             STAGE_RO.get(_stage(order), order.status), lei(order.total_minor), lei(paid)]],
            [42 * mm, 32 * mm, 46 * mm, 30 * mm, 30 * mm], numeric={3, 4})]
        if review:
            story.append(p(f"Decizia firmei: {'confirmată' if review.get('decision') == 'accepted' else 'refuzată'}"
                           f" de {review.get('by_email') or '—'} la {_ro_iso(review.get('at'))}"
                           + (f". Termen promis: {_ro_iso(review['delivery_date'])}" if review.get("delivery_date") else "")
                           + (f". Notă: {review['note']}" if review.get("note") else ""), s["small"]))
    return pdf.render("Fișa proiectului", project.id[:8].upper(),
                      [("Client", (ctx["client"] or {}).get("name") or (owner.name if owner else "") or "—"),
                       ("Oferte", str(len(heads))), ("Comandă", _order_nr(ctx) if order else "—")],
                      story, internal=True)


def _stage(order) -> str:
    from app.services.backoffice import order_stage
    return order_stage(order)


# ---------------------------------------------------------------------------- comandă la furnizor

def purchase_order_pdf(po: dict, supplier) -> bytes:
    s = pdf.styles()
    seller = company()
    contact = (supplier.contact if supplier else None) or {}
    rows = [["Nr.", "Cod articol", "Denumire", "Grosime", "Format (mm)", "Buc.", "Preț unitar", "Valoare"]]
    for i, line in enumerate(po["lines"], 1):
        rows.append([str(i), line.get("article_code") or "—", line["name"],
                     f"{line.get('thickness_mm', 0):g} mm",
                     " × ".join(f"{v:g}" for v in line.get("sheet_mm", [])) or "—",
                     str(line["sheets"]), lei(line["unit_price_minor"]), lei(line["total_minor"])])
    story = [
        pdf.parties("Cumpărător", seller.identity_lines(),
                    "Furnizor", [supplier.name if supplier else po["supplier"],
                                 *(f"{k}: {v}" for k, v in contact.items() if isinstance(v, str))]),
        Spacer(1, 10),
        p("Vă rugăm să ne livrați următoarele produse:", s["body"]), Spacer(1, 4),
        pdf.table(rows, [9 * mm, 24 * mm, 42 * mm, 16 * mm, 26 * mm, 12 * mm, 25 * mm, 26 * mm],
                  numeric={5, 6, 7}),
        Spacer(1, 8),
        pdf.totals([], ("Total fără TVA", lei(po["total_minor"]))),
        Spacer(1, 8),
        p(f"Livrare la: {seller.registered_office or 'sediul cumpărătorului'}. Vă rugăm să "
          "confirmați disponibilitatea, prețul și termenul de livrare prin răspuns la această "
          "comandă. Plata, conform condițiilor contractuale convenite.", s["body"]),
    ]
    if po.get("note"):
        story += [Spacer(1, 4), p(f"Observații: {po['note']}", s["body"])]
    story += [Spacer(1, 18), _signatures(("Emis de", seller.display_name),
                                         ("Confirmat de furnizor", "Nume, dată"))]
    return pdf.render("Comandă de aprovizionare", po["number"],
                      [("Data", ro_date(po["created_at"])), ("Furnizor", po["supplier"]),
                       ("Poziții", str(len(po["lines"]))), ("Total", lei(po["total_minor"]))], story)
