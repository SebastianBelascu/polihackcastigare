"""Offer variants (body-material tiers) and the e-mail log of each quote.

Revision: c3d8f1a27e64; parent: b7c4e2a91d05.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = 'c3d8f1a27e64'
down_revision = 'b7c4e2a91d05'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('price_estimates', sa.Column(
        'variant_of', sa.Uuid(as_uuid=False), sa.ForeignKey('price_estimates.id'), nullable=True))
    op.create_index('ix_price_estimates_variant_of', 'price_estimates', ['variant_of'])
    op.add_column('quotes', sa.Column('variant', postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column('quotes', sa.Column('email_log', postgresql.JSONB(astext_type=sa.Text()),
                                      nullable=False, server_default=sa.text("'[]'::jsonb")))


def downgrade():
    op.drop_column('quotes', 'email_log')
    op.drop_column('quotes', 'variant')
    op.drop_index('ix_price_estimates_variant_of', table_name='price_estimates')
    op.drop_column('price_estimates', 'variant_of')
