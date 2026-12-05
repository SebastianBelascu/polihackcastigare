"""Verify signed identities, expiration and rejection of user-controlled role escalation."""

from datetime import timedelta
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from app.core.config import settings
from app.database.session import now, uid
from app.core.security import current_actor


def test_supabase_signature_and_metadata_does_not_grant_roles(db, monkeypatch):
    from app.core import security
    key = ec.generate_private_key(ec.SECP256R1())
    other_key = ec.generate_private_key(ec.SECP256R1())
    user_id = uid()
    monkeypatch.setattr(settings(), "supabase_url", "https://identity.example")
    monkeypatch.setattr(security, "jwks_client", lambda: SimpleNamespace(
        get_signing_key_from_jwt=lambda token: SimpleNamespace(key=key.public_key())))
    claims = {"sub": user_id, "email": "signed@example.com", "exp": now()+timedelta(minutes=5),
              "iss": "https://identity.example/auth/v1", "aud": "authenticated",
              "user_metadata": {"roles": ["admin"], "name": "Client"}}

    def credentials(signing_key, overrides=None):
        return HTTPAuthorizationCredentials(scheme="Bearer", credentials=jwt.encode(
            {**claims, **(overrides or {})}, signing_key, algorithm="ES256"))

    actor = current_actor(credentials(key), db)
    assert actor.id == user_id and "admin" not in actor.roles
    for token in (credentials(other_key), credentials(key, {"exp": now()-timedelta(seconds=30)}),
                  credentials(key, {"aud": "wrong-audience"}), credentials(key, {"iss": "wrong-issuer"})):
        with pytest.raises(HTTPException) as exc:
            current_actor(token, db)
        assert exc.value.status_code == 401
