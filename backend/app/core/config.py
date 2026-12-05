"""Environment-based configuration; credentials never become public application state."""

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
    cors_origins: list[str] = ["http://localhost:3000"]
    default_quota_tokens: int = Field(default=100000, ge=0)
    max_output_tokens: int = Field(default=2000, ge=128, le=16000)
    max_agent_steps: int = Field(default=8, ge=1, le=20)


@lru_cache
def settings() -> Settings:
    return Settings()
