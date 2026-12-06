"""Environment-based configuration; credentials never become public application state."""
from functools import lru_cache
import os
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from dotenv import load_dotenv

load_dotenv()

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    database_url: str = os.getenv("DATABASE_URL")
    checkpoint_database_url: str = os.getenv("CHECKPOINT_DATABASE_URL")
    supabase_url: str = os.getenv("SUPABASE_URL")
    supabase_service_role_key: str = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    supabase_storage_bucket: str = "furniture-private"
    openai_api_key: str = os.getenv("OPENAI_API_KEY")
    design_model: str = "gpt-4.1-mini"
    pricing_model: str = "gpt-4.1-mini"
    documentation_model: str = "gpt-4.1-mini"
    service_token: str = os.getenv("SERVICE_TOKEN")
    api_host: str = "127.0.0.1"
    api_port: int = Field(default=8000, ge=1, le=65535)
    agent_base_url: str = "http://127.0.0.1:8000"
    # Each agent is its own A2A server process; the API (LangGraph) is their A2A client.
    design_agent_url: str = "http://127.0.0.1:8101"
    pricing_agent_url: str = "http://127.0.0.1:8102"
    documentation_agent_url: str = "http://127.0.0.1:8103"
    # MCP tools stay in the API process; agents reach them over HTTP.
    mcp_url: str = ""
    cors_origins: list[str] = os.getenv("CORS_ORIGINS")
    default_quota_tokens: int = Field(default=100000, ge=0)
    max_output_tokens: int = Field(default=2000, ge=128, le=16000)
    max_agent_steps: int = Field(default=8, ge=1, le=20)


@lru_cache
def settings() -> Settings:
    return Settings()


AGENT_URL_FIELDS = {"design": "design_agent_url", "pricing": "pricing_agent_url",
                    "documentation_execution": "documentation_agent_url"}


def agent_url(agent: str) -> str:
    """Allowlisted A2A endpoint of one agent server (also the URL its Agent Card advertises)."""
    return getattr(settings(), AGENT_URL_FIELDS[agent]).rstrip("/")


def mcp_url() -> str:
    cfg = settings()
    return cfg.mcp_url or cfg.agent_base_url.rstrip("/") + "/mcp/"
