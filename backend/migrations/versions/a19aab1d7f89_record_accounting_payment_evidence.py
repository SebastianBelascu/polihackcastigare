"""Record accounting payment evidence.

Revision: a19aab1d7f89; parent: a1e12a5db73c.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = 'a19aab1d7f89'
down_revision = 'a1e12a5db73c'
branch_labels = None
depends_on = None


def upgrade():
    # Existing accounting rows receive empty provenance rather than fabricated evidence.
    op.add_column('payments', sa.Column('verification_evidence',
        sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'),
        nullable=False, server_default=sa.text("'{}'::jsonb")))
    op.alter_column('payments', 'verification_evidence', server_default=None)


def downgrade():
    op.drop_column('payments', 'verification_evidence')
