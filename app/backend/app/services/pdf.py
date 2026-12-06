"""Styled PDF documents: customer offer, order confirmation and production report.

One visual system for all of them (Geist, the application's typeface, with full Romanian
diacritics; the app's ink, stone and deep-green palette), the seller identity required by
Legea 31/1990 art. 74 in every page footer, and the consumer information required for an online,
made-to-measure sale (OUG 34/2014, OUG 140/2021, HG 947/2000, GDPR art. 13, ANPC SAL).
"""

from datetime import datetime
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, Frame, KeepTogether, PageTemplate, Paragraph, Spacer, Table, TableStyle,
)

from app.core.company import Company, company

FONTS = Path(__file__).resolve().parent.parent / "assets" / "fonts"
INK = colors.HexColor("#1F1F1E")
INK_2 = colors.HexColor("#6B6A67")
INK_3 = colors.HexColor("#9A9995")
LINE = colors.HexColor("#E4E3DF")
STONE = colors.HexColor("#F6F6F4")
ACCENT = colors.HexColor("#23413A")
ACCENT_SOFT = colors.HexColor("#E3EBE8")
WARN = colors.HexColor("#9A5B12")
WARN_SOFT = colors.HexColor("#F7EEDF")

_registered = False


def _fonts():
    global _registered
    if _registered:
        return
    for name, file in (("Geist", "Geist-Regular.ttf"), ("Geist-Medium", "Geist-Medium.ttf"),
                       ("Geist-SemiBold", "Geist-SemiBold.ttf")):
        pdfmetrics.registerFont(TTFont(name, str(FONTS / file)))
    pdfmetrics.registerFontFamily("Geist", normal="Geist", bold="Geist-SemiBold",
                                  italic="Geist", boldItalic="Geist-SemiBold")
    _registered = True


def styles() -> dict[str, ParagraphStyle]:
    _fonts()
    base = ParagraphStyle("body", fontName="Geist", fontSize=9.2, leading=13.2, textColor=INK)
    return {
        "body": base,
        "small": ParagraphStyle("small", parent=base, fontSize=7.8, leading=11, textColor=INK_2),
        "muted": ParagraphStyle("muted", parent=base, textColor=INK_2),
        "title": ParagraphStyle("title", parent=base, fontName="Geist-SemiBold", fontSize=22,
                                leading=26, spaceAfter=2),
        "h2": ParagraphStyle("h2", parent=base, fontName="Geist-SemiBold", fontSize=11.5,
                             leading=15, spaceBefore=12, spaceAfter=6),
        "label": ParagraphStyle("label", parent=base, fontName="Geist-Medium", fontSize=7.8,
                                leading=10, textColor=INK_2),
        "cell": ParagraphStyle("cell", parent=base, fontSize=8.6, leading=11.6),
        "cell_head": ParagraphStyle("cell_head", parent=base, fontName="Geist-Medium",
                                    fontSize=7.8, leading=10, textColor=INK_2),
        "num": ParagraphStyle("num", parent=base, fontSize=8.6, leading=11.6, alignment=TA_RIGHT),
        "total": ParagraphStyle("total", parent=base, fontName="Geist-SemiBold", fontSize=13,
                                leading=17, alignment=TA_RIGHT),
        "brand": ParagraphStyle("brand", parent=base, fontName="Geist-SemiBold", fontSize=12,
                                leading=15, textColor=ACCENT),
    }


def lei(minor: int | None) -> str:
    """1234567 -> '12.345,67 lei' (Romanian grouping and decimal comma)."""
    if minor is None:
        return "—"
    value = Decimal(minor) / 100
    whole, frac = f"{value:,.2f}".split(".")
    return f"{whole.replace(',', '.')},{frac} lei"


def ro_date(value: datetime | None) -> str:
    return value.strftime("%d.%m.%Y") if value else "—"


def p(text, style) -> Paragraph:
    return Paragraph(escape(str(text)).replace("\n", "<br/>"), style)


def rich(markup: str, style) -> Paragraph:
    """Paragraph whose markup (<b>) is trusted: only for fixed template text."""
    return Paragraph(markup, style)


def table(rows: list[list], widths: list[float], numeric: set[int] = frozenset(),
          zebra: bool = True) -> Table:
    s = styles()
    data = [[p(c, s["cell_head"]) for c in rows[0]]]
    for row in rows[1:]:
        data.append([c if isinstance(c, Paragraph) else p(c, s["num"] if i in numeric else s["cell"])
                     for i, c in enumerate(row)])
    t = Table(data, colWidths=widths, repeatRows=1)
    commands = [
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, INK),
        ("LINEBELOW", (0, 1), (-1, -1), 0.3, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
    ]
    if zebra:
        commands += [("BACKGROUND", (0, i), (-1, i), STONE) for i in range(2, len(data), 2)]
    t.setStyle(TableStyle(commands))
    return t


def boxed(flowables: list, background=ACCENT_SOFT, width=None) -> Table:
    t = Table([[flowables]], colWidths=[width or 180 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), background),
        ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("ROUNDEDCORNERS", [6, 6, 6, 6]),
    ]))
    return t


def parties(seller_title: str, seller: list[str], buyer_title: str, buyer: list[str]) -> Table:
    s = styles()
    left = [p(seller_title, s["label"]), Spacer(1, 3)] + [p(x, s["body"]) for x in seller if x]
    right = [p(buyer_title, s["label"]), Spacer(1, 3)] + [p(x, s["body"]) for x in buyer if x]
    t = Table([[left, right]], colWidths=[90 * mm, 90 * mm])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 0),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 8)]))
    return t


def totals(rows: list[tuple[str, str]], grand: tuple[str, str]) -> Table:
    s = styles()
    data = [[p(k, s["muted"]), p(v, s["num"])] for k, v in rows]
    data.append([p(grand[0], s["h2"]), p(grand[1], s["total"])])
    t = Table(data, colWidths=[50 * mm, 45 * mm], hAlign="RIGHT")
    t.setStyle(TableStyle([("LINEABOVE", (0, len(data) - 1), (-1, len(data) - 1), 0.8, INK),
                           ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                           ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]))
    return t


def render(title: str, number: str, meta: list[tuple[str, str]], story: list,
           internal: bool = False, seller: Company | None = None) -> bytes:
    """Lay out one document: header band, title block, story, identity footer on every page."""
    s = styles()
    seller = seller or company()
    output = BytesIO()

    def frame(canvas, doc):
        canvas.saveState()
        width, height = A4
        canvas.setFillColor(ACCENT)
        canvas.rect(0, height - 6 * mm, width, 6 * mm, stroke=0, fill=1)
        canvas.setFont("Geist-SemiBold", 10)
        canvas.setFillColor(INK)
        canvas.drawString(15 * mm, height - 16 * mm, seller.display_name)
        canvas.setFont("Geist", 8)
        canvas.setFillColor(INK_2)
        canvas.drawRightString(width - 15 * mm, height - 16 * mm, f"{title} · {number}")
        if seller.demo:
            canvas.setFillColor(WARN)
            canvas.drawString(15 * mm, height - 20.5 * mm,
                              "DATE DE IDENTIFICARE DEMONSTRATIVE — completați COMPANY_* înainte de uz comercial")
        canvas.setStrokeColor(LINE)
        canvas.setLineWidth(0.5)
        canvas.line(15 * mm, 18 * mm, width - 15 * mm, 18 * mm)
        canvas.setFont("Geist", 6.8)
        canvas.setFillColor(INK_3)
        ident = " · ".join(x for x in (
            seller.display_name, seller.registered_office and f"Sediu: {seller.registered_office}",
            seller.reg_com and f"Reg. Com. {seller.reg_com}", f"CUI {seller.fiscal_code}",
            seller.share_capital and f"Capital social {seller.share_capital}") if x)
        canvas.drawString(15 * mm, 13.5 * mm, ident[:150])
        note = "Document intern de producție" if internal else "Acest document nu este factură fiscală."
        canvas.drawString(15 * mm, 9.5 * mm, note)
        canvas.drawRightString(width - 15 * mm, 9.5 * mm, f"Pagina {doc.page}")
        canvas.restoreState()

    head = [p(title, s["title"])]
    meta_row = Table([[[p(k, s["label"]), p(v, s["body"])] for k, v in meta]],
                     colWidths=[180 * mm / max(1, len(meta))] * max(1, len(meta)))
    meta_row.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0),
                                  ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    doc = BaseDocTemplate(output, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm,
                          topMargin=28 * mm, bottomMargin=24 * mm, title=f"{title} {number}",
                          author=seller.display_name, subject=title)
    # Zero frame padding: paragraphs and full-width tables share the same left edge.
    body = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="body",
                 leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([PageTemplate(id="page", frames=[body], onPage=frame)])
    doc.build([*head, Spacer(1, 4), meta_row, Spacer(1, 10), *story])
    return output.getvalue()


# ---------- legal text blocks (Romanian), shared by offer and order confirmation ----------

def consumer_terms(seller: Company, deposit_minor: int, deposit_pct: int | None,
                   vat_rate: Decimal, lead_time_days: int) -> list:
    s = styles()
    vat = (f"Toate prețurile sunt exprimate în lei și includ TVA {int(vat_rate * 100)}%."
           if seller.vat_payer else
           "Toate prețurile sunt exprimate în lei. Furnizorul nu este înregistrat în scopuri de TVA "
           "(regim special de scutire, art. 310 Cod fiscal), deci prețul final nu conține TVA.")
    pay = (f"Avans: {lei(deposit_minor)}" + (f" ({deposit_pct}%)" if deposit_pct else "") +
           f", prin transfer bancar în contul {seller.iban or 'indicat în confirmarea comenzii'}"
           f"{' deschis la ' + seller.bank if seller.bank else ''}, cu numărul comenzii la detalii. "
           "Pentru suma încasată se emite factură de avans; producția începe după încasarea avansului. "
           "Restul de plată se achită la livrare sau montaj."
           if deposit_minor else
           "Plata se face prin transfer bancar, pe baza facturii emise la livrare.")
    warranty = ("Produsele beneficiază de garanția legală de conformitate de 2 ani de la livrare, "
                "conform OUG nr. 140/2021. Neconformitățile apărute în termen de un an de la livrare "
                "se prezumă că au existat la data livrării. În caz de neconformitate aveți dreptul la "
                "aducerea produselor în conformitate (reparare sau înlocuire, în cel mult 15 zile "
                "calendaristice), fără costuri, ori, în condițiile legii, la reducerea prețului sau "
                "rezoluțiunea contractului.")
    if seller.commercial_warranty_months:
        warranty += (f" Suplimentar, {seller.display_name} oferă o garanție comercială de "
                     f"{seller.commercial_warranty_months} luni, care nu afectează drepturile "
                     "dumneavoastră legale.")
    items = [
        ("Prețuri", vat),
        ("Plată", pay),
        ("Termen de execuție", f"Aproximativ {lead_time_days} zile lucrătoare de la încasarea "
                               "avansului; data exactă de livrare și montaj se stabilește telefonic."),
        ("Produse la comandă — fără drept de retragere",
         "Produsele sunt realizate după dimensiunile și specificațiile alese de dumneavoastră. "
         "Conform art. 16 lit. c) din OUG nr. 34/2014, pentru produsele confecționate după "
         "specificațiile consumatorului sau personalizate în mod clar nu beneficiați de dreptul de "
         "retragere de 14 zile. Prin acceptarea ofertei confirmați că ați luat la cunoștință această "
         "informare."),
        ("Garanție", warranty),
        ("Reclamații și litigii",
         f"Reclamațiile se transmit la {seller.email or 'adresa de e-mail a furnizorului'}"
         f"{' sau ' + seller.phone if seller.phone else ''}; răspundem în cel mult 15 zile. "
         "Pentru soluționarea alternativă a litigiilor vă puteți adresa ANPC — SAL "
         "(reclamatiisal.anpc.ro). Autoritatea Națională pentru Protecția Consumatorilor: anpc.ro."),
        ("Date personale",
         f"{seller.display_name}, în calitate de operator, prelucrează datele dumneavoastră (nume, "
         "contact, adresă de livrare și montaj, date de facturare) pentru încheierea și executarea "
         "contractului (art. 6 alin. (1) lit. b) GDPR) și pentru obligațiile fiscal-contabile "
         "(art. 6 alin. (1) lit. c)). Datele pot fi transmise firmelor de transport și montaj, "
         "contabilului și ANAF (RO e-Factura) și se păstrează pe durata contractului și apoi "
         "conform termenelor legale de arhivare. Aveți dreptul de acces, rectificare, ștergere, "
         "restricționare, portabilitate și opoziție, precum și dreptul de a depune plângere la "
         "ANSPDCP (dataprotection.ro)."),
    ]
    out = [p("Condiții și informații pentru consumatori", s["h2"])]
    for head, text in items:
        out.append(KeepTogether([p(head, s["label"]), Spacer(1, 1.5), p(text, s["small"]),
                                 Spacer(1, 5)]))
    return out
