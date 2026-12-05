"""Bearer authentication for private HTTP transports."""

import hmac

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.core.config import settings


def protect_internal_routes(app: FastAPI, prefix: str) -> None:
    @app.middleware("http")
    async def internal_auth(request: Request, call_next):
        path = request.url.path
        if path == prefix or path.startswith(prefix + "/"):
            expected = settings().service_token
            supplied = request.headers.get("authorization", "")
            if not expected or not hmac.compare_digest(supplied, f"Bearer {expected}"):
                return JSONResponse({"detail": "Invalid service credentials"}, status_code=401)
        return await call_next(request)
