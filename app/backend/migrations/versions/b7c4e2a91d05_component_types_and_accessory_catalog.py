"""Component types and a usable accessory catalog.

Revision: b7c4e2a91d05; parent: 2dfdfa0878a8.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = 'b7c4e2a91d05'
down_revision = '2dfdfa0878a8'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'component_types',
        sa.Column('id', sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column('key', sa.String(), nullable=False, unique=True),
        sa.Column('name', sa.String(), nullable=False),
        sa.Column('role', sa.String(), nullable=False),
        sa.Column('width_mm', sa.Numeric(), nullable=False),
        sa.Column('height_mm', sa.Numeric(), nullable=False),
        sa.Column('depth_mm', sa.Numeric(), nullable=False),
        sa.Column('material_id', sa.Uuid(as_uuid=False), sa.ForeignKey('materials.id'), nullable=True),
        sa.Column('color_hex', sa.String(), nullable=True),
        sa.Column('price_minor', sa.BigInteger(), nullable=True),
        sa.Column('currency', sa.String(), nullable=False),
        sa.Column('properties', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('active', sa.Boolean(), nullable=False),
        sa.CheckConstraint('price_minor IS NULL OR price_minor >= 0',
                           name='component_types_price_minor_check'),
    )
    op.create_index('ix_component_types_material_id', 'component_types', ['material_id'])
    # Same policy as every other table: the API connects as owner, PostgREST gets nothing.
    op.execute('ALTER TABLE public.component_types ENABLE ROW LEVEL SECURITY')

    op.add_column('accessories', sa.Column('category', sa.String(), nullable=False, server_default='other'))
    op.add_column('accessories', sa.Column('visual', postgresql.JSONB(astext_type=sa.Text()),
                                           nullable=False, server_default='{}'))
    op.add_column('accessories', sa.Column('active', sa.Boolean(), nullable=False, server_default='true'))
    op.alter_column('accessories', 'supplier_id', existing_type=sa.Uuid(as_uuid=False), nullable=True)


def downgrade():
    op.alter_column('accessories', 'supplier_id', existing_type=sa.Uuid(as_uuid=False), nullable=False)
    op.drop_column('accessories', 'active')
    op.drop_column('accessories', 'visual')
    op.drop_column('accessories', 'category')
    op.drop_index('ix_component_types_material_id', table_name='component_types')
    op.drop_table('component_types')
