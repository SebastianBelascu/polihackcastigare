"""Verify that CLI, API and commercial document settings use the same source precedence."""

from app.core.company import Company, company
from app.core.config import Settings, settings


def test_dotenv_is_loaded_and_environment_takes_priority(tmp_path, monkeypatch):
    dotenv = tmp_path / ".env"
    dotenv.write_text("SERVICE_TOKEN=file-token\nCOMPANY_CUI=12345674\nCOMPANY_VAT_PAYER=da\n", encoding="utf-8")
    monkeypatch.setitem(Settings.model_config, "env_file", dotenv)
    monkeypatch.setitem(Company.model_config, "env_file", dotenv)
    for key in ("SERVICE_TOKEN", "COMPANY_CUI", "COMPANY_VAT_PAYER"):
        monkeypatch.delenv(key, raising=False)
    settings.cache_clear()
    company.cache_clear()
    try:
        assert settings().service_token == "file-token"
        assert company().fiscal_code == "RO12345674"
        monkeypatch.setenv("SERVICE_TOKEN", "process-token")
        settings.cache_clear()
        assert settings().service_token == "process-token"
    finally:
        settings.cache_clear()
        company.cache_clear()
