"""Environment-based configuration; credentials never become public application state."""
import os
import json
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/postgres"
    checkpoint_database_url: str = "postgresql://postgres:postgres@localhost:5432/postgres"
    supabase_url: str = ""
    supabase_service_role_key: str = ""
    supabase_storage_bucket: str = "furniture-private"
    openai_api_key: str = ""
    design_model: str = "gpt-4.1-mini"
    pricing_model: str = "gpt-4.1-mini"
    documentation_model: str = "gpt-4.1-mini"
    service_token: str = ""
    agent_base_url: str = "http://127.0.0.1:8000"
    # Each agent is its own A2A server process; the API (LangGraph) is their A2A client.
    design_agent_url: str = "http://127.0.0.1:8101"
    pricing_agent_url: str = "http://127.0.0.1:8102"
    documentation_agent_url: str = "http://127.0.0.1:8103"
    # MCP tools stay in the API process; agents reach them over HTTP.
    mcp_url: str = ""
    cors_origins: list[str] = ["http://localhost:3000"]
    default_quota_tokens: int = Field(default=100000, ge=0)
    max_output_tokens: int = Field(default=16000, ge=128, le=16000)
    max_agent_steps: int = Field(default=12, ge=1, le=20)
    # Outgoing e-mail (offers). Any SMTP relay: Gmail app password, Resend, Brevo, Mailgun...
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""
    smtp_security: str = "starttls"  # starttls | ssl | none
    # Public address of the client app, linked from e-mails ("open the offer").
    app_url: str = ""


@lru_cache
def settings() -> Settings:
    return Settings(
        database_url=os.getenv(
            "DATABASE_URL", "postgresql+psycopg://postgres:postgres@localhost:5432/postgres"
        ),
        checkpoint_database_url=os.getenv(
            "CHECKPOINT_DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/postgres"
        ),
        supabase_url=os.getenv("SUPABASE_URL", ""),
        supabase_service_role_key=os.getenv("SUPABASE_SERVICE_ROLE_KEY", ""),
        supabase_storage_bucket=os.getenv("SUPABASE_STORAGE_BUCKET", "furniture-private"),
        openai_api_key=os.getenv("OPENAI_API_KEY", ""),
        design_model=os.getenv("DESIGN_MODEL", "gpt-4.1-mini"),
        pricing_model=os.getenv("PRICING_MODEL", "gpt-4.1-mini"),
        documentation_model=os.getenv("DOCUMENTATION_MODEL", "gpt-4.1-mini"),
        service_token=os.getenv("SERVICE_TOKEN", ""),
        agent_base_url=os.getenv("AGENT_BASE_URL", "http://127.0.0.1:8000"),
        design_agent_url=os.getenv("DESIGN_AGENT_URL", "http://127.0.0.1:8101"),
        pricing_agent_url=os.getenv("PRICING_AGENT_URL", "http://127.0.0.1:8102"),
        documentation_agent_url=os.getenv("DOCUMENTATION_AGENT_URL", "http://127.0.0.1:8103"),
        mcp_url=os.getenv("MCP_URL", ""),
        cors_origins=json.loads(os.getenv("CORS_ORIGINS", '["http://localhost:3000"]')),
        default_quota_tokens=int(os.getenv("DEFAULT_QUOTA_TOKENS", "100000")),
        max_output_tokens=int(os.getenv("MAX_OUTPUT_TOKENS", "16000")),
        max_agent_steps=int(os.getenv("MAX_AGENT_STEPS", "12")),
        smtp_host=os.getenv("SMTP_HOST", ""),
        smtp_port=int(os.getenv("SMTP_PORT", "587")),
        smtp_user=os.getenv("SMTP_USER", ""),
        smtp_password=os.getenv("SMTP_PASSWORD", ""),
        smtp_from=os.getenv("SMTP_FROM", ""),
        smtp_security=os.getenv("SMTP_SECURITY", "starttls").lower(),
        app_url=os.getenv("APP_URL", ""),
    )


AGENT_URL_FIELDS = {"design": "design_agent_url", "pricing": "pricing_agent_url",
                    "documentation_execution": "documentation_agent_url"}


def agent_url(agent: str) -> str:
    """Allowlisted A2A endpoint of one agent server (also the URL its Agent Card advertises)."""
    return getattr(settings(), AGENT_URL_FIELDS[agent]).rstrip("/")


def mcp_url() -> str:
    cfg = settings()
    return cfg.mcp_url or cfg.agent_base_url.rstrip("/") + "/mcp/"


def pooled_url(url: str) -> str:
    """Supabase's pooler in session mode (port 5432) allows 15 clients in all, fewer than the API,
    its checkpointer and the three agent processes need together. The same pooler in transaction
    mode (port 6543) has no such limit; connections must then not use prepared statements.
    Set DB_SESSION_POOLER=1 to keep the URL as written."""
    if os.getenv("DB_SESSION_POOLER") == "1":
        return url
    return url.replace(".pooler.supabase.com:5432", ".pooler.supabase.com:6543")


def transaction_pooled(url: str) -> bool:
    return ".pooler.supabase.com:6543" in url
