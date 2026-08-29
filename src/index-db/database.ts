import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const schemaPath = new URL("./schema.sql", import.meta.url);
const schemaSql = readFileSync(schemaPath, "utf8");

export interface IndexedDocument {
  id: string;
  title: string;
  source_class: string;
  original_path: string;
  content_hash: string;
}

export interface IndexedClaim {
  id: string;
  title: string;
  statement: string;
  status: string;
  evidence_strength: string;
  version: number;
}

export class ResearchIndexDatabase {
  private readonly db: Database.Database;

  constructor(readonly path: string) {
    mkdirSync(join(path, ".."), { recursive: true });
    this.db = new Database(path);
    this.db.exec(schemaSql);
  }

  reset(): void {
    this.db.transaction(() => {
      for (const table of [
        "documents",
        "entities",
        "facts",
        "claims",
        "evidence_links",
        "relationships",
        "events",
        "watchpoints",
        "baselines",
        "changes",
        "proposals"
      ]) {
        this.db.prepare(`DELETE FROM ${table}`).run();
      }
    })();
  }

  insertDocument(document: {
    id: string;
    title: string;
    sourceClass: string;
    publisher: string;
    sourceUrl?: string;
    publishedAt?: string;
    observedAt: string;
    effectivePeriod?: string;
    originalPath: string;
    extractedPath?: string;
    contentHash: string;
    upstreamSourceId?: string;
    parseStatus: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO documents
          (id, title, source_class, publisher, source_url, published_at, observed_at,
           effective_period, original_path, extracted_path, content_hash, upstream_source_id, parse_status)
         VALUES (@id, @title, @sourceClass, @publisher, @sourceUrl, @publishedAt, @observedAt,
           @effectivePeriod, @originalPath, @extractedPath, @contentHash, @upstreamSourceId, @parseStatus)`
      )
      .run({
        id: document.id,
        title: document.title,
        sourceClass: document.sourceClass,
        publisher: document.publisher,
        sourceUrl: document.sourceUrl ?? null,
        publishedAt: document.publishedAt ?? null,
        observedAt: document.observedAt,
        effectivePeriod: document.effectivePeriod ?? null,
        originalPath: document.originalPath,
        extractedPath: document.extractedPath ?? null,
        contentHash: document.contentHash,
        upstreamSourceId: document.upstreamSourceId ?? null,
        parseStatus: document.parseStatus
      });
  }

  insertClaim(claim: {
    id: string;
    title: string;
    statement: string;
    status: string;
    evidenceStrength: string;
    userConviction?: string;
    convictionReason?: string;
    evidenceLinks: string[];
    counterEvidence?: string[];
    risks: string[];
    catalysts: string[];
    invalidationConditions: string[];
    openQuestions: string[];
    challengeStatus?: string;
    userConfirmedAt?: string;
    version: number;
    updatedAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO claims
          (id, title, statement, status, evidence_strength, user_conviction, conviction_reason,
           evidence_links_json, counter_evidence_json, risks_json, catalysts_json,
           invalidation_conditions_json, open_questions_json, challenge_status, user_confirmed_at,
           version, updated_at)
         VALUES (@id, @title, @statement, @status, @evidenceStrength, @userConviction, @convictionReason,
           @evidenceLinksJson, @counterEvidenceJson, @risksJson, @catalystsJson,
           @invalidationConditionsJson, @openQuestionsJson, @challengeStatus, @userConfirmedAt,
           @version, @updatedAt)`
      )
      .run({
        id: claim.id,
        title: claim.title,
        statement: claim.statement,
        status: claim.status,
        evidenceStrength: claim.evidenceStrength,
        userConviction: claim.userConviction ?? null,
        convictionReason: claim.convictionReason ?? null,
        evidenceLinksJson: JSON.stringify(claim.evidenceLinks),
        counterEvidenceJson: claim.counterEvidence ? JSON.stringify(claim.counterEvidence) : null,
        risksJson: JSON.stringify(claim.risks),
        catalystsJson: JSON.stringify(claim.catalysts),
        invalidationConditionsJson: JSON.stringify(claim.invalidationConditions),
        openQuestionsJson: JSON.stringify(claim.openQuestions),
        challengeStatus: claim.challengeStatus ?? null,
        userConfirmedAt: claim.userConfirmedAt ?? null,
        version: claim.version,
        updatedAt: claim.updatedAt
      });
  }

  documents(): IndexedDocument[] {
    return this.db.prepare("SELECT id, title, source_class, original_path, content_hash FROM documents ORDER BY id").all() as IndexedDocument[];
  }

  claims(): IndexedClaim[] {
    return this.db
      .prepare("SELECT id, title, statement, status, evidence_strength, version FROM claims ORDER BY id")
      .all() as IndexedClaim[];
  }

  counts(): { documents: number; claims: number } {
    const documents = this.db.prepare("SELECT COUNT(*) AS count FROM documents").get() as { count: number };
    const claims = this.db.prepare("SELECT COUNT(*) AS count FROM claims").get() as { count: number };
    return { documents: documents.count, claims: claims.count };
  }

  close(): void {
    this.db.close();
  }
}

export function openIndexDatabase(projectRoot: string): ResearchIndexDatabase {
  return new ResearchIndexDatabase(join(projectRoot, ".research", "index.sqlite"));
}
