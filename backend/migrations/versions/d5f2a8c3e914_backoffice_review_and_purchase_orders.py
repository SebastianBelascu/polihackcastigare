"""Back office: the firm's confirmation of client-accepted orders and supplier purchase orders.

Revision: d5f2a8c3e914; parent: c3d8f1a27e64.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = 'd5f2a8c3e914'
down_revision = 'c3d8f1a27e64'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('orders', sa.Column('company_review', postgresql.JSONB(astext_type=sa.Text()),
                                      nullable=True))
    op.create_table(
        'purchase_orders',
        sa.Column('id', sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column('supplier_id', sa.Uuid(as_uuid=False), sa.ForeignKey('suppliers.id'),
                  nullable=False),
        sa.Column('status', sa.String(), nullable=False, server_default='draft'),
        sa.Column('lines', postgresql.JSONB(astext_type=sa.Text()), nullable=False,
                  server_default=sa.text("'[]'::jsonb")),
        sa.Column('total_minor', sa.BigInteger(), nullable=False, server_default='0'),
        sa.Column('currency', sa.String(), nullable=False, server_default='RON'),
        sa.Column('note', sa.Text(), nullable=False, server_default=''),
        sa.Column('created_by', sa.Uuid(as_uuid=False), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('sent_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('received_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('ix_purchase_orders_supplier_id', 'purchase_orders', ['supplier_id'])
    op.create_index('ix_purchase_orders_created_by', 'purchase_orders', ['created_by'])
    # Same rule as every other table: no direct PostgREST access, only through the API.
    op.execute('ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY')


def downgrade():
    op.drop_index('ix_purchase_orders_created_by', table_name='purchase_orders')
    op.drop_index('ix_purchase_orders_supplier_id', table_name='purchase_orders')
    op.drop_table('purchase_orders')
    op.drop_column('orders', 'company_review')
