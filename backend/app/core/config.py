"""Environment-based configuration; credentials never become public application state."""
import os
import json
from functools import lru_cache

from dotenv import load_dotenv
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
    agent_role: str = ""
    mcp_base_url: str = "http://127.0.0.1:8000"
    design_agent_base_url: str = "http://127.0.0.1:8001"
    pricing_agent_base_url: str = "http://127.0.0.1:8002"
    documentation_agent_base_url: str = "http://127.0.0.1:8003"
    cors_origins: list[str] = ["http://localhost:3000"]
    default_quota_tokens: int = Field(default=100000, ge=0)
    max_output_tokens: int = Field(default=2000, ge=128, le=16000)
    max_agent_steps: int = Field(default=8, ge=1, le=20)

    def agent_rpc_url(self, agent: str) -> str:
        base_url = {
            "design": self.design_agent_base_url,
            "pricing": self.pricing_agent_base_url,
            "documentation_execution": self.documentation_agent_base_url,
        }[agent]
        return base_url.rstrip("/") + f"/internal/agents/{agent}"


@lru_cache
def settings() -> Settings:
    load_dotenv(".env")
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
        agent_role=os.getenv("AGENT_ROLE", ""),
        mcp_base_url=os.getenv("MCP_BASE_URL", os.getenv("AGENT_BASE_URL", "http://127.0.0.1:8000")),
        design_agent_base_url=os.getenv("DESIGN_AGENT_BASE_URL", "http://127.0.0.1:8001"),
        pricing_agent_base_url=os.getenv("PRICING_AGENT_BASE_URL", "http://127.0.0.1:8002"),
        documentation_agent_base_url=os.getenv("DOCUMENTATION_AGENT_BASE_URL", "http://127.0.0.1:8003"),
        cors_origins=json.loads(os.getenv("CORS_ORIGINS", '["http://localhost:3000"]')),
        default_quota_tokens=int(os.getenv("DEFAULT_QUOTA_TOKENS", "100000")),
        max_output_tokens=int(os.getenv("MAX_OUTPUT_TOKENS", "2000")),
        max_agent_steps=int(os.getenv("MAX_AGENT_STEPS", "8")),
    )
