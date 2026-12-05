"""Privileged local CLI for role bootstrap; never exposes a public self-promotion route."""

import argparse
from uuid import UUID

from app.cli.dev import load_env

# The database engine is created on import, so .env must be loaded first (like app.cli.dev).
load_env()

from sqlalchemy import select  # noqa: E402

from app.database.session import SessionLocal  # noqa: E402
from app.database.models import Role, User, UserRole  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["grant-role"])
    parser.add_argument("user_id", type=UUID)
    parser.add_argument("role", choices=["client", "designer", "commercial", "technical", "admin"])
    args = parser.parse_args()
    with SessionLocal() as db:
        if not db.get(User, str(args.user_id)):
            parser.error("The Supabase user must first authenticate against GET /me")
        role = db.scalar(select(Role).where(Role.name == args.role))
        if not role:
            parser.error("Initialize roles with python -m app.cli.seed first")
        if not db.get(UserRole, (str(args.user_id), role.id)):
            db.add(UserRole(user_id=str(args.user_id), role_id=role.id))
            db.commit()
    print(f"Granted {args.role} to {args.user_id}")


if __name__ == "__main__":
    main()
