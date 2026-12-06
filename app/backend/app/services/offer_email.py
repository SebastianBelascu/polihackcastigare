"""The offer by e-mail: every variant of the quotation with its price, the offer PDFs attached.
Each attempt is logged on the quote that heads the offer, whatever its outcome.

Not wired in yet: no route or workflow calls email_offer. To enable it, call it after the offer
PDFs are stored in POST /projects/{id}/quotes and configure SMTP_* in .env."""

import logging
from html import escape

from app.core.company import company
from app.core.config import settings
from app.database.models import PriceEstimate, ProjectVersion, Quote
from app.database.session import now
from app.services import mailer
from app.services.commercial import quote_group
from app.services.commercial_docs import material_name, number, offer_pdf
from app.services.pdf import lei, ro_date
from app.services.projects import materials_map

log = logging.getLogger(__name__)


def head_of(db, quote: Quote) -> Quote:
    group_id = (quote.variant or {}).get("group_id")
    return db.get(Quote, group_id) if group_id and group_id != quote.id else quote


def variant_line(quote: Quote, materials: dict) -> dict:
    v = quote.variant or {}
    names = [material_name(materials, m) for m in v.get("body_material_ids", [])]
    return {"label": v.get("label") or "Oferta", "materials": ", ".join(names),
            "design": bool(v.get("design", True)), "total": lei(quote.total_minor)}


def compose(db, quote: Quote, to: str, customer: dict, pdfs: dict[str, bytes] | None = None):
    head = head_of(db, quote)
    group = quote_group(db, head)
    materials = materials_map(db)
    version = db.get(ProjectVersion, head.version_id)
    seller = company()
    ref = number("OF", head.id, head.created_at)
    lines = [variant_line(q, materials) for q in group]
    attachments = []
    for q in group:
        content = (pdfs or {}).get(q.id) or offer_pdf(
            q, version, db.get(PriceEstimate, q.estimate_id), materials, customer)
        label = (q.variant or {}).get("label", "")
        suffix = f"-{label.lower()}" if len(group) > 1 and label else ""
        attachments.append(mailer.Attachment(f"oferta-{ref}{suffix}.pdf", "application/pdf", content))
    link = settings().app_url.rstrip("/")
    name = customer.get("name") or ""
    greeting = f"Bună ziua{', ' + name if name else ''},"
    choose = ("Ți-am pregătit mobilierul în trei variante de material; alegi una dintre ele "
              "când accepți oferta, iar prețul final este cel al variantei alese."
              if len(group) > 1 else "Găsești oferta atașată în PDF.")
    text = "\n".join([
        greeting, "",
        f"îți trimitem oferta {ref} pentru proiectul tău (versiunea {version.version_number}). {choose}",
        "",
        *[f"- {v['label']}: {v['materials']} — {v['total']}"
          f"{' (materialele alese de tine)' if v['design'] and len(group) > 1 else ''}"
          for v in lines],
        "",
        f"Oferta este valabilă până pe {ro_date(head.valid_until)}.",
        *([f"O accepți din aplicație: {link}"] if link else
          ["O accepți din aplicație, din pasul „Oferta”."]),
        "", "Cu drag,", seller.display_name,
    ])
    rows = "".join(
        f"<tr><td style='padding:8px 12px;border-bottom:1px solid #e6e3dc'><b>{escape(v['label'])}</b>"
        f"{'<br><small style=color:#6b6b66>materialele alese de tine</small>' if v['design'] and len(group) > 1 else ''}</td>"
        f"<td style='padding:8px 12px;border-bottom:1px solid #e6e3dc'>{escape(v['materials'])}</td>"
        f"<td style='padding:8px 12px;border-bottom:1px solid #e6e3dc;text-align:right;"
        f"white-space:nowrap'><b>{escape(v['total'])}</b></td></tr>" for v in lines)
    button = (f"<p><a href='{escape(link)}' style='display:inline-block;background:#23413A;color:#fff;"
              f"padding:10px 18px;border-radius:8px;text-decoration:none'>Deschide oferta</a></p>"
              if link else "")
    html = (f"<div style='font-family:Segoe UI,Arial,sans-serif;color:#23231f;max-width:560px'>"
            f"<p>{escape(greeting)}</p><p>Îți trimitem oferta <b>{escape(ref)}</b> pentru proiectul tău "
            f"(versiunea {version.version_number}). {escape(choose)}</p>"
            f"<table style='border-collapse:collapse;width:100%;margin:12px 0'>{rows}</table>"
            f"<p style='color:#6b6b66'>Valabilă până pe {escape(ro_date(head.valid_until))}. "
            f"PDF-urile ofertei sunt atașate.</p>{button}"
            f"<p>Cu drag,<br>{escape(seller.display_name)}</p></div>")
    message = mailer.build(to, f"Oferta {ref} — {seller.display_name}", text, html, attachments,
                           reply_to=seller.email or None)
    return head, message


async def email_offer(db, quote: Quote, to: str, customer: dict,
                      pdfs: dict[str, bytes] | None = None) -> dict:
    """Send the offer (all its variants) to ``to``; returns and records the log entry."""
    head, message = compose(db, quote, to, customer, pdfs)
    entry = {"to": to, "at": now().isoformat(), "status": "sent"}
    try:
        await mailer.send_async(message)
    except mailer.MailNotConfigured:
        entry["status"] = "not_configured"
    except Exception as exc:  # The offer itself is unaffected; the client can retry.
        log.exception("Offer e-mail for quote %s failed", head.id)
        entry.update(status="failed", error=type(exc).__name__)
    head.email_log = [*(head.email_log or []), entry]
    db.commit()
    return entry
