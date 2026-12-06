"""Complete cyclic integrity and isolate domain tables from direct browser writes.

Supabase Auth FK is installed only where auth.users exists. Local PostgreSQL remains supported.
All domain mutations go through the authorized backend, not through the public PostgREST API.
"""

from alembic import op

revision = "2d9a019bf002"
down_revision = "098fb4af017a"
branch_labels = None
depends_on = None


def upgrade():
    op.create_foreign_key("fk_current_version", "projects", "project_versions",
                          ["current_version_id"], ["id"])
    # Revisions are immutable at the database boundary, including ad-hoc SQL clients.
    op.execute("""
        CREATE FUNCTION protect_design_version() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'Design versions are immutable; create a revision';
        END; $$;
        CREATE TRIGGER immutable_design_version BEFORE UPDATE OR DELETE ON project_versions
        FOR EACH ROW EXECUTE FUNCTION protect_design_version();
    """)
    for table in ("materials",):
        op.create_check_constraint("positive_material_dimensions", table,
            "thickness_mm > 0 AND sheet_width_mm > 0 AND sheet_length_mm > 0")
    op.create_check_constraint("quota_within_limit", "ai_quotas",
                              "used_tokens + reserved_tokens <= limit_tokens")
    op.execute("""
        DO $$
        DECLARE item record;
        BEGIN
          FOR item IN SELECT tablename FROM pg_tables
            WHERE schemaname = 'public' AND tablename IN (
              'users', 'roles', 'user_roles', 'project_members', 'projects',
              'project_versions', 'design_candidates', 'validation_results', 'assets',
              'materials', 'suppliers', 'supplier_offers', 'construction_rules',
              'pricing_rules', 'material_options', 'boms', 'bom_items', 'nesting_jobs',
              'nesting_sheets', 'nesting_placements', 'pricing_assessments', 'price_estimates',
              'quotes', 'orders', 'execution_assessments', 'documentation_packages',
              'technical_reviews', 'production_files', 'chat_threads', 'messages',
              'workflow_runs', 'agent_sessions', 'agent_runs', 'agent_events', 'ai_quotas',
              'ai_usage_logs', 'ai_access_requests', 'ai_quota_adjustments', 'a2a_tasks',
              'accessories', 'inventory', 'material_remnants', 'machine_capabilities',
              'labor_rates', 'machine_rates', 'labor_estimates', 'quote_items', 'payments',
              'invoices', 'production_jobs', 'production_operations', 'actual_production_costs',
              'shipping_providers', 'shipping_quotes', 'shipments',
              'checkpoints', 'checkpoint_blobs', 'checkpoint_writes', 'checkpoint_migrations'
            )
          LOOP
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', item.tablename);
          END LOOP;
          IF to_regclass('auth.users') IS NOT NULL THEN
            ALTER TABLE public.users ADD CONSTRAINT fk_supabase_auth_identity
              FOREIGN KEY (id) REFERENCES auth.users(id);
          END IF;
        END; $$;
    """)


def downgrade():
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS fk_supabase_auth_identity")
    op.execute("DROP TRIGGER immutable_design_version ON project_versions")
    op.execute("DROP FUNCTION protect_design_version()")
    op.drop_constraint("quota_within_limit", "ai_quotas")
    op.drop_constraint("positive_material_dimensions", "materials")
    op.drop_constraint("fk_current_version", "projects")
    # Keep RLS enabled on tables until the schema itself is removed.
