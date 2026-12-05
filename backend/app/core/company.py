"""The workshop's legal identity, printed on every commercial document.

Legea 31/1990 art. 74 requires offers, orders and other trade documents to state the company name,
legal form, registered office, trade registry number and CUI (plus share capital for an SRL).
Set the COMPANY_* variables in .env; while COMPANY_CUI is empty the documents are visibly marked as
demonstrative so that placeholder data is never mistaken for a real identity.
"""

import os
from functools import lru_cache

from pydantic import BaseModel


class Company(BaseModel):
    name: str
    legal_form: str
    registered_office: str
    reg_com: str
    euid: str
    cui: str
    vat_payer: bool
    share_capital: str
    iban: str
    bank: str
    email: str
    phone: str
    website: str
    lead_time_days: int
    commercial_warranty_months: int

    @property
    def demo(self) -> bool:
        return not self.cui

    @property
    def display_name(self) -> str:
        return f"{self.name} {self.legal_form}".strip()

    @property
    def fiscal_code(self) -> str:
        """CUI with the RO prefix only for VAT-registered companies (Codul fiscal art. 316)."""
        if not self.cui:
            return "—"
        bare = self.cui.upper().removeprefix("RO").strip()
        return f"RO{bare}" if self.vat_payer else bare

    def identity_lines(self) -> list[str]:
        return [
            self.display_name,
            f"Sediu social: {self.registered_office or '—'}",
            f"Nr. Reg. Com.: {self.reg_com or '—'}" + (f" · EUID: {self.euid}" if self.euid else ""),
            f"CUI: {self.fiscal_code}" + (f" · Capital social: {self.share_capital}"
                                         if self.share_capital else ""),
            f"IBAN: {self.iban or '—'}" + (f" · {self.bank}" if self.bank else ""),
            " · ".join(x for x in (self.phone, self.email, self.website) if x),
        ]


@lru_cache
def company() -> Company:
    env = os.getenv
    return Company(
        name=env("COMPANY_NAME", "Atelierul cotă"),
        legal_form=env("COMPANY_LEGAL_FORM", "SRL"),
        registered_office=env("COMPANY_REGISTERED_OFFICE", ""),
        reg_com=env("COMPANY_REG_COM", ""),
        euid=env("COMPANY_EUID", ""),
        cui=env("COMPANY_CUI", ""),
        vat_payer=env("COMPANY_VAT_PAYER", "false").lower() in ("1", "true", "yes", "da"),
        share_capital=env("COMPANY_SHARE_CAPITAL", ""),
        iban=env("COMPANY_IBAN", ""),
        bank=env("COMPANY_BANK", ""),
        email=env("COMPANY_EMAIL", ""),
        phone=env("COMPANY_PHONE", ""),
        website=env("COMPANY_WEBSITE", ""),
        lead_time_days=int(env("COMPANY_LEAD_TIME_DAYS", "30")),
        commercial_warranty_months=int(env("COMPANY_COMMERCIAL_WARRANTY_MONTHS", "0")),
    )


def valid_cui(value: str) -> bool:
    """Romanian CUI/CIF check digit (key 753217532), with or without the RO prefix."""
    digits = value.upper().removeprefix("RO").strip()
    if not digits.isdigit() or not 2 <= len(digits) <= 10:
        return False
    body, check = digits[:-1].rjust(9, "0"), int(digits[-1])
    total = sum(int(d) * k for d, k in zip(body, (7, 5, 3, 2, 1, 7, 5, 3, 2)))
    return (total * 10 % 11) % 10 == check
