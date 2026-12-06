"""The workshop's legal identity, printed on every commercial document.

Legea 31/1990 art. 74 requires offers, orders and other trade documents to state the company name,
legal form, registered office, trade registry number and CUI (plus share capital for an SRL).
Set the COMPANY_* variables in .env; while COMPANY_CUI is empty the documents are visibly marked as
demonstrative so that placeholder data is never mistaken for a real identity.
"""

from functools import lru_cache

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Company(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="COMPANY_", extra="ignore")
    name: str = "Atelierul cotă"
    legal_form: str = "SRL"
    registered_office: str = ""
    reg_com: str = ""
    euid: str = ""
    cui: str = ""
    vat_payer: bool = False
    share_capital: str = ""
    iban: str = ""
    bank: str = ""
    email: str = ""
    phone: str = ""
    website: str = ""
    lead_time_days: int = 30
    commercial_warranty_months: int = 0

    @field_validator("vat_payer", mode="before")
    @classmethod
    def parse_vat_payer(cls, value):
        if isinstance(value, str):
            return value.lower() in {"1", "true", "yes", "da"}
        return value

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
    return Company()


def valid_cui(value: str) -> bool:
    """Romanian CUI/CIF check digit (key 753217532), with or without the RO prefix."""
    digits = value.upper().removeprefix("RO").strip()
    if not digits.isdigit() or not 2 <= len(digits) <= 10:
        return False
    body, check = digits[:-1].rjust(9, "0"), int(digits[-1])
    total = sum(int(d) * k for d, k in zip(body, (7, 5, 3, 2, 1, 7, 5, 3, 2)))
    return (total * 10 % 11) % 10 == check
