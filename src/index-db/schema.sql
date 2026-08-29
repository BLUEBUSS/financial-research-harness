CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source_class TEXT NOT NULL,
  publisher TEXT NOT NULL,
  source_url TEXT,
  published_at TEXT,
  observed_at TEXT NOT NULL,
  effective_period TEXT,
  original_path TEXT NOT NULL,
  extracted_path TEXT,
  content_hash TEXT NOT NULL,
  upstream_source_id TEXT,
  parse_status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL,
  identifiers_json TEXT NOT NULL,
  instrument_identity_json TEXT
);

CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  subject_entity_id TEXT NOT NULL,
  predicate TEXT NOT NULL,
  value_json TEXT NOT NULL,
  unit TEXT,
  period TEXT,
  as_of TEXT,
  source_document_id TEXT NOT NULL,
  source_locator TEXT NOT NULL,
  extraction_status TEXT NOT NULL,
  conflict_group_id TEXT
);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  statement TEXT NOT NULL,
  status TEXT NOT NULL,
  evidence_strength TEXT NOT NULL,
  user_conviction TEXT,
  conviction_reason TEXT,
  evidence_links_json TEXT NOT NULL,
  counter_evidence_json TEXT,
  risks_json TEXT NOT NULL,
  catalysts_json TEXT NOT NULL,
  invalidation_conditions_json TEXT NOT NULL,
  open_questions_json TEXT NOT NULL,
  challenge_status TEXT,
  user_confirmed_at TEXT,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence_links (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL,
  fact_id TEXT,
  source_document_id TEXT NOT NULL,
  stance TEXT NOT NULL,
  source_locator TEXT NOT NULL,
  relevance_reason TEXT NOT NULL,
  freshness TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS relationships (
  id TEXT PRIMARY KEY,
  from_entity_id TEXT NOT NULL,
  to_entity_id TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  valid_from TEXT,
  valid_to TEXT,
  evidence_links_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  occurred_at TEXT,
  observed_at TEXT NOT NULL,
  entity_ids_json TEXT NOT NULL,
  source_document_ids_json TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchpoints (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  related_claim_ids_json TEXT NOT NULL,
  trigger_rule TEXT,
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS baselines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  claim_versions_json TEXT NOT NULL,
  fact_ids_json TEXT NOT NULL,
  relationship_ids_json TEXT NOT NULL,
  watchpoint_ids_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS changes (
  id TEXT PRIMARY KEY,
  baseline_id TEXT NOT NULL,
  event_ids_json TEXT NOT NULL,
  affected_claim_ids_json TEXT NOT NULL,
  classification TEXT NOT NULL,
  materiality TEXT NOT NULL,
  materiality_reasons_json TEXT NOT NULL,
  evidence_links_json TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  change_id TEXT NOT NULL,
  target_object_type TEXT NOT NULL,
  target_object_id TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  rationale TEXT NOT NULL,
  evidence_links_json TEXT NOT NULL,
  status TEXT NOT NULL,
  reviewed_at TEXT
);
