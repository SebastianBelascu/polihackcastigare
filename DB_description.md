AI FURNITURE MANUFACTURING PLATFORM — DATABASE SCHEMA
PostgreSQL + JSONB | SQLAlchemy + Alembic

Schema logica propusa pe baza documentului Backend & LangGraph.
PK = primary key; FK = foreign key; UQ = unique; ? = nullable.
Sume monetare: BIGINT in unitati minore (bani pentru RON).
Geometrie: mm, Y vertical, rotatii in radiani XYZ, transformari relative.
Timestamps: TIMESTAMPTZ. Campurile de mai jos sunt propuneri de implementare.

1. UTILIZATORI SI PERMISIUNI

users — Conturile utilizatorilor.
  id UUID PK
  name VARCHAR
  email VARCHAR UQ
  created_at TIMESTAMPTZ
  updated_at TIMESTAMPTZ

roles — Rolurile client, designer, commercial, technical, admin.
  id UUID PK
  name VARCHAR UQ
  permissions JSONB

user_roles — Asocierea utilizatorilor cu rolurile.
  user_id UUID FK -> users.id
  role_id UUID FK -> roles.id
  PK (user_id, role_id)

project_members — Accesul explicit al personalului la proiecte.
  project_id UUID FK -> projects.id
  user_id UUID FK -> users.id
  role_id UUID FK -> roles.id
  PK (project_id, user_id, role_id)

2. PROIECTE, GEOMETRIE SI VERSIONARE

projects — Proiectele clientului si ultima versiune salvata.
  id UUID PK
  user_id UUID FK -> users.id
  name VARCHAR
  status VARCHAR
  current_version_id UUID FK -> project_versions.id ?
  created_at TIMESTAMPTZ
  updated_at TIMESTAMPTZ

project_requirements — Cerintele curente, stilul, preferintele si bugetul.
  project_id UUID PK FK -> projects.id
  description TEXT
  mandatory_requirements JSONB
  flexible_preferences JSONB
  budget_amount_minor BIGINT ?
  currency CHAR(3)
  budget_strict BOOLEAN
  includes_tax BOOLEAN
  includes_shipping BOOLEAN
  includes_installation BOOLEAN
  updated_at TIMESTAMPTZ

project_versions — Snapshot imutabil al cerintelor, camerelor, mobilierului,
componentelor, materialelor si referintelor la assets; permite restore.
  id UUID PK
  project_id UUID FK -> projects.id
  parent_version_id UUID FK -> project_versions.id ?
  restored_from_version_id UUID FK -> project_versions.id ?
  version_number INTEGER
  schema_version INTEGER
  snapshot JSONB
  created_by UUID FK -> users.id ?
  source VARCHAR (user, agent, system)
  change_description TEXT
  created_at TIMESTAMPTZ
  UQ (project_id, version_number)

assets — Referinte permanente catre fotografii, GLB, point clouds, PDF, DXF etc.
  id UUID PK
  project_id UUID FK -> projects.id
  version_id UUID FK -> project_versions.id ?
  type VARCHAR
  storage_key TEXT UQ
  mime_type VARCHAR
  file_size BIGINT
  checksum VARCHAR ?
  metadata JSONB
  created_at TIMESTAMPTZ

rooms — Proiectie optionala a geometriei curente a camerelor.
  id UUID PK
  project_id UUID FK -> projects.id
  name VARCHAR
  geometry JSONB
  reconstruction_asset_id UUID FK -> assets.id ?
  measurements_status VARCHAR (unconfirmed, confirmed)
  reconstruction_metadata JSONB

furniture — Proiectie optionala a corpurilor parametrice curente.
  id UUID PK
  room_id UUID FK -> rooms.id
  type VARCHAR
  name VARCHAR
  parameters JSONB
  position_mm JSONB
  rotation_rad JSONB

components — Proiectie optionala a panourilor, usilor, politelor, sertarelor etc.
  id UUID PK
  furniture_id UUID FK -> furniture.id
  parent_component_id UUID FK -> components.id ?
  type VARCHAR
  outline_mm JSONB ?
  thickness_mm NUMERIC(10,3) ?
  position_mm JSONB
  rotation_rad JSONB
  material_id UUID FK -> materials.id ?
  accessory_id UUID FK -> accessories.id ?
  grain_direction JSONB
  edge_banding JSONB
  drillings JSONB
  machining JSONB
  parameters JSONB

design_candidates — Propunerile AI sau manuale, inainte de commit.
  id UUID PK
  project_id UUID FK -> projects.id
  base_version_id UUID FK -> project_versions.id ?
  proposed_snapshot JSONB
  status VARCHAR (pending, valid, invalid, committed, rejected)
  committed_version_id UUID FK -> project_versions.id ?
  created_at TIMESTAMPTZ

validation_results — Rezultatele verificarii spatiale, constructive si tehnologice.
  id UUID PK
  version_id UUID FK -> project_versions.id ?
  candidate_id UUID FK -> design_candidates.id ?
  scope VARCHAR (preview, quote, production)
  status VARCHAR (valid, invalid, incomplete, pending)
  rules_snapshot JSONB
  issues JSONB
  created_at TIMESTAMPTZ

3. CATALOG, FURNIZORI SI STOCURI

materials — Materialele si formatele de placi disponibile.
  id UUID PK
  name VARCHAR
  type VARCHAR
  decor VARCHAR
  thickness_mm NUMERIC(10,3)
  sheet_width_mm NUMERIC(10,3)
  sheet_length_mm NUMERIC(10,3)
  grain_required BOOLEAN
  properties JSONB

suppliers — Furnizorii de materiale si feronerie.
  id UUID PK
  name VARCHAR
  website TEXT
  contact JSONB

supplier_offers — Preturi, disponibilitate si unitati de vanzare pentru materiale.
  id UUID PK
  supplier_id UUID FK -> suppliers.id
  material_id UUID FK -> materials.id
  article_code VARCHAR
  unit VARCHAR (sheet, m2, piece)
  price_minor BIGINT
  currency CHAR(3)
  stock_quantity NUMERIC ?
  checked_at TIMESTAMPTZ
  valid_until TIMESTAMPTZ ?

accessories — Feronerie, specificatii, compatibilitati si sabloane de gaurire.
  id UUID PK
  supplier_id UUID FK -> suppliers.id
  manufacturer VARCHAR
  article_code VARCHAR
  name VARCHAR
  price_minor BIGINT
  currency CHAR(3)
  specifications JSONB
  compatibility_rules JSONB
  drilling_template JSONB
  checked_at TIMESTAMPTZ

inventory — Stocuri interne de materiale.
  id UUID PK
  material_id UUID FK -> materials.id
  quantity NUMERIC
  unit VARCHAR
  location VARCHAR
  updated_at TIMESTAMPTZ

material_remnants — Resturi de material reutilizabile la nesting.
  id UUID PK
  material_id UUID FK -> materials.id
  geometry JSONB
  grain_direction JSONB
  status VARCHAR
  location VARCHAR

4. REGULI SI TARIFE

construction_rules — Reguli constructive versionate pentru familiile de mobilier.
  id UUID PK
  furniture_type VARCHAR
  version INTEGER
  rules JSONB
  approved_by UUID FK -> users.id ?
  active BOOLEAN
  created_at TIMESTAMPTZ

machine_capabilities — Profile de utilaje, restrictii si formate CAD/CAM.
  id UUID PK
  name VARCHAR
  profile_version INTEGER
  capabilities JSONB
  postprocessor_config JSONB
  active BOOLEAN

labor_rates — Tarife pentru manopera si tipuri de operatiuni.
  id UUID PK
  operation_type VARCHAR
  rate_minor BIGINT
  currency CHAR(3)
  unit VARCHAR
  valid_from TIMESTAMPTZ
  valid_until TIMESTAMPTZ ?

machine_rates — Tarife si timpi standard pentru operatiuni cuantificabile.
  id UUID PK
  machine_id UUID FK -> machine_capabilities.id ?
  operation_type VARCHAR
  rate_minor BIGINT
  currency CHAR(3)
  unit VARCHAR
  standard_time_seconds NUMERIC ?
  valid_from TIMESTAMPTZ
  valid_until TIMESTAMPTZ ?

pricing_rules — Politici comerciale versionate: adaos, marja, discount, taxe.
  id UUID PK
  version INTEGER UQ
  rules JSONB
  active BOOLEAN
  created_at TIMESTAMPTZ

5. BOM, MATERIALE CANDIDATE SI NESTING

material_options — Combinatii compatibile de materiale pentru o versiune.
  id UUID PK
  version_id UUID FK -> project_versions.id
  candidate_id UUID FK -> design_candidates.id ?
  material_assignments JSONB
  supplier_price_snapshot JSONB
  status VARCHAR
  created_at TIMESTAMPTZ

boms — Lista de materiale si piese calculata pentru o versiune/optiune.
  id UUID PK
  version_id UUID FK -> project_versions.id
  material_option_id UUID FK -> material_options.id ?
  rules_snapshot JSONB
  status VARCHAR
  created_at TIMESTAMPTZ

bom_items — Piese, accesorii, cantitati si date tehnologice.
  id UUID PK
  bom_id UUID FK -> boms.id
  component_ref UUID ?
  material_id UUID FK -> materials.id ?
  accessory_id UUID FK -> accessories.id ?
  quantity INTEGER
  geometry JSONB
  specifications JSONB

nesting_jobs — Simulari de debitare inainte de ofertare sau pentru productie.
  id UUID PK
  bom_id UUID FK -> boms.id
  algorithm VARCHAR
  parameters JSONB
  status VARCHAR
  utilization NUMERIC ?
  waste_metrics JSONB
  created_at TIMESTAMPTZ

nesting_sheets — Placile utilizate in fiecare simulare.
  id UUID PK
  nesting_job_id UUID FK -> nesting_jobs.id
  material_id UUID FK -> materials.id
  remnant_id UUID FK -> material_remnants.id ?
  width_mm NUMERIC(10,3)
  length_mm NUMERIC(10,3)
  geometry JSONB
  grain_direction JSONB

nesting_placements — Pozitia si rotatia fiecarei instante fizice de piesa.
  id UUID PK
  sheet_id UUID FK -> nesting_sheets.id
  bom_item_id UUID FK -> bom_items.id
  instance_number INTEGER
  position_mm JSONB
  rotation_rad NUMERIC

6. EVALUARE COMERCIALA SI OFERTARE

pricing_assessments — Evaluarile Pricing Agent: complexitate, riscuri si ipoteze.
  id UUID PK
  version_id UUID FK -> project_versions.id
  material_option_id UUID FK -> material_options.id
  nesting_job_id UUID FK -> nesting_jobs.id
  agent_run_id UUID FK -> agent_runs.id ?
  complexity VARCHAR
  risk_level VARCHAR
  confidence VARCHAR
  assumptions JSONB
  missing_data JSONB
  recommendations JSONB
  requires_review BOOLEAN
  review_status VARCHAR
  created_at TIMESTAMPTZ

labor_estimates — Estimarile structurate de manopera exceptionala.
  id UUID PK
  assessment_id UUID FK -> pricing_assessments.id
  operation VARCHAR
  person_hours NUMERIC
  basis TEXT
  evidence JSONB

price_estimates — Rezultatele motorului determinist de calcul al pretului.
  id UUID PK
  version_id UUID FK -> project_versions.id
  material_option_id UUID FK -> material_options.id
  assessment_id UUID FK -> pricing_assessments.id ?
  bom_id UUID FK -> boms.id
  nesting_job_id UUID FK -> nesting_jobs.id
  currency CHAR(3)
  subtotal_minor BIGINT ?
  tax_minor BIGINT ?
  total_minor BIGINT ?
  cost_breakdown JSONB
  rates_snapshot JSONB
  pricing_rules_snapshot JSONB
  missing_costs JSONB
  status VARCHAR (complete, incomplete, stale)
  created_at TIMESTAMPTZ

quotes — Ofertele comerciale finale pentru specificatii confirmate.
  id UUID PK
  version_id UUID FK -> project_versions.id
  estimate_id UUID FK -> price_estimates.id
  status VARCHAR (draft, sent, accepted, expired, superseded)
  currency CHAR(3)
  subtotal_minor BIGINT
  tax_minor BIGINT
  total_minor BIGINT
  specifications_snapshot JSONB
  valid_until TIMESTAMPTZ
  pdf_asset_id UUID FK -> assets.id ?
  created_at TIMESTAMPTZ

quote_items — Corpurile si serviciile incluse in oferta.
  id UUID PK
  quote_id UUID FK -> quotes.id
  furniture_ref UUID ?
  description TEXT
  quantity NUMERIC
  unit_price_minor BIGINT
  total_minor BIGINT
  cost_breakdown JSONB

7. COMENZI SI PLATI

orders — Comenzile acceptate explicit, legate de oferta si versiunea imuabila.
  id UUID PK
  quote_id UUID FK -> quotes.id UQ
  accepted_by UUID FK -> users.id
  status VARCHAR
  total_minor BIGINT
  currency CHAR(3)
  deposit_required_minor BIGINT
  delivery_address JSONB
  idempotency_key TEXT UQ
  accepted_at TIMESTAMPTZ

payments — Platile verificate prin serviciul de plata/banca.
  id UUID PK
  order_id UUID FK -> orders.id
  provider_reference TEXT UQ
  amount_minor BIGINT
  currency CHAR(3)
  status VARCHAR
  confirmed_at TIMESTAMPTZ ?

invoices — Facturile de avans si finale.
  id UUID PK
  order_id UUID FK -> orders.id
  external_invoice_id TEXT UQ
  type VARCHAR
  amount_minor BIGINT
  currency CHAR(3)
  pdf_asset_id UUID FK -> assets.id ?
  created_at TIMESTAMPTZ

8. DOCUMENTATIE SI PRODUCTIE

execution_assessments — Analizele Documentation & Execution Agent.
  id UUID PK
  order_id UUID FK -> orders.id
  agent_run_id UUID FK -> agent_runs.id ?
  status VARCHAR
  findings JSONB
  blockers JSONB
  assumptions JSONB
  operation_plan JSONB
  created_at TIMESTAMPTZ

documentation_packages — Pachetele de documentatie pentru review tehnic.
  id UUID PK
  order_id UUID FK -> orders.id
  execution_assessment_id UUID FK -> execution_assessments.id ?
  bom_id UUID FK -> boms.id
  nesting_job_id UUID FK -> nesting_jobs.id ?
  status VARCHAR (preliminary, approved, rejected, superseded)
  manifest JSONB
  created_at TIMESTAMPTZ

technical_reviews — Aprobarile sau respingerile umane ale unui pachet exact.
  id UUID PK
  package_id UUID FK -> documentation_packages.id
  reviewer_id UUID FK -> users.id
  decision VARCHAR (approved, rejected)
  comments TEXT
  created_at TIMESTAMPTZ

production_jobs — Sarcini de productie cu input tehnic fixat.
  id UUID PK
  order_id UUID FK -> orders.id
  package_id UUID FK -> documentation_packages.id
  status VARCHAR
  input_snapshot JSONB
  authorized_by UUID FK -> users.id ?
  authorized_at TIMESTAMPTZ ?
  created_at TIMESTAMPTZ

production_operations — Operatiuni planificate si executate, cu timpi reali.
  id UUID PK
  job_id UUID FK -> production_jobs.id
  machine_id UUID FK -> machine_capabilities.id ?
  type VARCHAR
  status VARCHAR
  quantity NUMERIC
  unit VARCHAR
  estimated_person_hours NUMERIC ?
  actual_person_hours NUMERIC ?
  planned_start TIMESTAMPTZ ?
  planned_end TIMESTAMPTZ ?
  actual_start TIMESTAMPTZ ?
  actual_end TIMESTAMPTZ ?
  findings JSONB

production_files — Fisiere generate determinist, inclusiv inainte de lansare.
  id UUID PK
  package_id UUID FK -> documentation_packages.id
  asset_id UUID FK -> assets.id
  machine_id UUID FK -> machine_capabilities.id ?
  type VARCHAR (bom, cut_list, dxf, nesting, machining, assembly, report, cnc, label)
  validation_status VARCHAR
  created_at TIMESTAMPTZ

actual_production_costs — Costuri si consumuri reale pentru invatarea din istoric.
  id UUID PK
  job_id UUID FK -> production_jobs.id
  operation_id UUID FK -> production_operations.id ?
  category VARCHAR
  quantity NUMERIC ?
  unit VARCHAR ?
  amount_minor BIGINT
  currency CHAR(3)
  details JSONB
  recorded_at TIMESTAMPTZ

9. LOGISTICA DETERMINISTA

shipping_providers — Transportatori si reguli de servicii.
  id UUID PK
  name VARCHAR
  service_config JSONB

shipping_quotes — Estimari de transport, inclusiv inainte de comanda.
  id UUID PK
  version_id UUID FK -> project_versions.id
  material_option_id UUID FK -> material_options.id ?
  order_id UUID FK -> orders.id ?
  provider_id UUID FK -> shipping_providers.id
  package_specifications JSONB
  service_type VARCHAR
  price_minor BIGINT
  currency CHAR(3)
  estimated_delivery TIMESTAMPTZ ?
  valid_until TIMESTAMPTZ ?

shipments — Expeditiile confirmate si urmarirea livrarii.
  id UUID PK
  order_id UUID FK -> orders.id
  shipping_quote_id UUID FK -> shipping_quotes.id
  status VARCHAR
  tracking_number TEXT ?
  delivered_at TIMESTAMPTZ ?

10. CONVERSATII, A2A SI LANGGRAPH

chat_threads — Conversatiile autorizate, asociate unui thread LangGraph.
  id UUID PK
  project_id UUID FK -> projects.id
  user_id UUID FK -> users.id
  langgraph_thread_id TEXT UQ
  created_at TIMESTAMPTZ

messages — Istoricul mesajelor si al interactiunilor clientului.
  id UUID PK
  thread_id UUID FK -> chat_threads.id
  role VARCHAR (user, assistant, tool)
  content JSONB
  created_at TIMESTAMPTZ

workflow_runs — Executiile orchestratorului determinist LangGraph.
  id UUID PK
  thread_id UUID FK -> chat_threads.id
  version_id UUID FK -> project_versions.id ?
  status VARCHAR
  stage VARCHAR
  started_at TIMESTAMPTZ
  ended_at TIMESTAMPTZ ?

agent_sessions — Contextul separat al fiecarui agent A2A per thread.
  id UUID PK
  thread_id UUID FK -> chat_threads.id
  agent_name VARCHAR (design, pricing, documentation_execution)
  a2a_context_id TEXT ?
  created_at TIMESTAMPTZ
  updated_at TIMESTAMPTZ
  UQ (thread_id, agent_name)

agent_runs — Apelurile A2A catre cei trei agenti.
  id UUID PK
  workflow_run_id UUID FK -> workflow_runs.id
  session_id UUID FK -> agent_sessions.id
  version_id UUID FK -> project_versions.id ?
  material_option_id UUID FK -> material_options.id ?
  a2a_task_id TEXT ?
  a2a_message_id TEXT ?
  status VARCHAR
  idempotency_key TEXT UQ
  result JSONB
  started_at TIMESTAMPTZ
  ended_at TIMESTAMPTZ ?

agent_events — Auditul evenimentelor AG-UI, A2UI, A2A, MCP si interne.
  id UUID PK
  workflow_run_id UUID FK -> workflow_runs.id
  agent_run_id UUID FK -> agent_runs.id ?
  protocol VARCHAR
  event_type VARCHAR
  payload JSONB
  created_at TIMESTAMPTZ

11. AI USAGE & QUOTA

ai_quotas — Limite si rezervari atomice pentru consumul AI pe utilizator/proiect.
  id UUID PK
  user_id UUID FK -> users.id
  project_id UUID FK -> projects.id ?
  period_start TIMESTAMPTZ
  period_end TIMESTAMPTZ
  limit_tokens BIGINT
  used_tokens BIGINT
  reserved_tokens BIGINT
  status VARCHAR

ai_usage_logs — Consumul fiecarui apel LLM, inclusiv retry-uri si rezervari.
  id UUID PK
  quota_id UUID FK -> ai_quotas.id
  agent_run_id UUID FK -> agent_runs.id
  request_id TEXT UQ
  model VARCHAR
  reserved_tokens BIGINT
  input_tokens BIGINT ?
  output_tokens BIGINT ?
  cost_minor BIGINT ?
  currency CHAR(3) ?
  metering_status VARCHAR
  status VARCHAR
  created_at TIMESTAMPTZ
  reconciled_at TIMESTAMPTZ ?

ai_access_requests — Cereri ale clientilor pentru suplimentarea cotei AI.
  id UUID PK
  quota_id UUID FK -> ai_quotas.id
  requested_by UUID FK -> users.id
  requested_tokens BIGINT
  reason TEXT
  status VARCHAR (pending, approved, rejected)
  reviewed_by UUID FK -> users.id ?
  reviewed_at TIMESTAMPTZ ?
  created_at TIMESTAMPTZ

ai_quota_adjustments — Auditul modificarilor autorizate ale limitelor AI.
  id UUID PK
  quota_id UUID FK -> ai_quotas.id
  access_request_id UUID FK -> ai_access_requests.id ?
  actor_id UUID FK -> users.id
  delta_tokens BIGINT
  reason TEXT
  created_at TIMESTAMPTZ

12. PERSISTENTA LANGGRAPH

checkpoints — Starea persistenta a executiei grafului.
checkpoint_blobs — Valorile canalelor persistente.
checkpoint_writes — Scrieri intermediare necesare reluarii.
Aceste tabele si eventualele tabele de migrari ale checkpointerului sunt
create de SDK, nu manual prin schema de domeniu.

NOTE DE SCHEMA
- Snapshot-ul project_versions este sursa autoritativa pentru design;
  rooms/furniture/components si project_requirements sunt proiectii curente,
  actualizate atomic cu pointerul projects.current_version_id. In MVP,
  proiectiile geometrice pot fi omise. Restore creeaza o versiune noua.
- Toate rezultatele derivate refera versiunea exacta si candidatul aplicabil.
  Verifica apartenenta FK-urilor la acelasi proiect prin constrangeri compuse
  sau validare tranzactionala. Un rezultat vechi nu suprascrie versiunea noua.
- validation_results necesita exact una dintre version_id si candidate_id.
  Ofertele finale necesita estimari complete; selectarea unor corpuri cere
  recalcularea globala BOM/nesting si emiterea unei oferte actualizate.
- Documentatia preliminara nu autorizeaza productia. Lansarea verifica
  aprobarea pachetului exact, plata necesara si autorizarea explicita.
- Timpii istorici se citesc din production_operations; costurile reale din
  actual_production_costs. Nu este necesara o tabela duplicata de istoric.
- Agent Cards si URL-urile A2A pot fi in configuratia allowlisted; nu este
  necesar un registry dinamic. Nici Materials Agent, nici Shipping Agent.
- Rezervarile quota si reconcilierea usage se fac tranzactional; pentru MVP
  fiecare apel se asociaza unei cote efective. Daca se aplica simultan mai
  multe cote, se adauga o asociere usage-quota pentru rezervari multiple.
- Indexuri pe FK-uri si cheile de cautare, CHECK pentru dimensiuni/cantitati
  pozitive, statusuri, limite monetare si quota; unicitate pentru idempotency.
- Schema este logica, nu o migrare Alembic executabila sau testata in P
