"""Idempotent quote generation.

Revision: 2dfdfa0878a8; parent: a19aab1d7f89.
"""

from alembic import op
import sqlalchemy as sa


revision = '2dfdfa0878a8'
down_revision = 'a19aab1d7f89'
branch_labels = None
depends_on = None


def upgrade():
    # Nullable keys preserve pre-existing quotes; new HTTP requests supply explicit keys.
    op.add_column('quotes', sa.Column('idempotency_key', sa.String(), nullable=True))
    op.create_unique_constraint('quotes_idempotency_key_key', 'quotes', ['idempotency_key'])


def downgrade():
    op.drop_constraint('quotes_idempotency_key_key', 'quotes', type_='unique')
    op.drop_column('quotes', 'idempotency_key')
