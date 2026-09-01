import { resolve } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { importSourceDocument } from "./source/import-source.js";
import { initializeProject } from "./project/initialize.js";
import { parseManifest } from "./project/manifest.js";
import { rebuildIndex } from "./index-db/rebuild.js";
import { scanChanges } from "./change/scanner.js";
import { ProposalStore } from "./proposal/proposal-store.js";
import { downloadSource } from "./ingestion/download-source.js";
import { readSourcePack } from "./ingestion/source-pack.js";
import { CandidateStore } from "./candidates/candidate-store.js";
import {
  CandidateReviewActionSchema,
  CandidateStatusSchema,
  InitialBaselineApprovalFieldsSchema,
  InitialBaselineApprovalRequestSchema,
  InitialBaselineClaimApprovalSchema,
  PortableFileIdentifierSchema,
  SourceDocumentSchema
} from "./domain/schemas.js";
import { bootstrapProject } from "./dogfood/bootstrap.js";
import { dogfoodStatus, runDogfood } from "./dogfood/run.js";
import { resetDogfood } from "./dogfood/reset.js";
import { approveInitialBaseline } from "./project/initial-baseline-approval.js";
import {
  assembleInitialBaselineApprovalSummary,
  initialBaselineApprovalFailureCode,
  readInitialBaselineApprovalProjectId
} from "./project/initial-baseline-approval-adapter.js";
import { z } from "zod";
import { launchLocalResearchApi } from "./local-api/entry.js";
import type { LocalResearchApiHandle } from "./local-api/server.js";

export interface CliIO {
  stdout: (value: string) => void;
  stderr?: (value: string) => void;
  fetcher?: typeof fetch;
  launchLocalApi?: (input: { projectRoot: string; port: number }) => Promise<LocalResearchApiHandle>;
}

export function isCliEntry(argvPath: string, moduleUrl: string): boolean {
  return resolve(argvPath) === resolve(fileURLToPath(moduleUrl));
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function requiredOption(args: string[], name: string): string {
  const value = option(args, name);
  if (!value) throw new Error(`missing required option ${name}`);
  return value;
}

function write(io: CliIO, value: unknown): void {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

async function projectIdFor(projectRoot: string): Promise<string> {
  return parseManifest(await readFile(resolve(projectRoot, "research-project.yaml"), "utf8")).id;
}

const InitialBaselineClaimsFileSchema = z.object({
  claimApprovals: z.array(InitialBaselineClaimApprovalSchema).min(1)
}).strict();

function strictOptions(args: string[], allowed: readonly string[]): Record<string, string> {
  const allowedSet = new Set(allowed);
  const parsed: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!name || !allowedSet.has(name) || !value || value.startsWith("--") || Object.prototype.hasOwnProperty.call(parsed, name)) {
      throw new Error("invalid command options");
    }
    parsed[name] = value;
  }
  if (Object.keys(parsed).length !== allowed.length || allowed.some((name) => !parsed[name])) {
    throw new Error("missing command options");
  }
  return parsed;
}

export async function runCli(args: string[], io: CliIO = {
  stdout: (value) => process.stdout.write(value),
  stderr: (value) => process.stderr.write(value)
}): Promise<number> {
  try {
    const [command, first, second] = args;
    if (command === "ui") {
      if (!first) throw new Error("usage: ui <project> [--port <n>]");
      const extras = args.slice(2);
      let port = 43123;
      if (extras.length > 0) {
        if (extras.length !== 2 || extras[0] !== "--port" || !/^\d+$/.test(extras[1] ?? "")) throw new Error("usage: ui <project> [--port <n>]");
        port = Number(extras[1]);
      }
      if (!Number.isInteger(port) || port < 0 || port > 65_535 || (port !== 0 && port < 1024)) throw new Error("port must be 0 for tests or between 1024 and 65535");
      const launch = io.launchLocalApi ?? ((value: { projectRoot: string; port: number }) => launchLocalResearchApi(value));
      const handle = await launch({ projectRoot: resolve(first), port });
      write(io, { status: "listening", url: handle.url });
      return 0;
    }
    if (command === "init") {
      if (!first) throw new Error("missing project path");
      const symbol = requiredOption(args, "--symbol");
      if (!/^[A-Za-z0-9._-]+$/.test(symbol)) throw new Error("symbol must be a safe identifier");
      const root = resolve(first);
      const result = await initializeProject({
        root,
        id: `project_${symbol.toLowerCase()}`,
        name: `${symbol} Research`,
        primaryEntity: {
          id: `entity_${symbol.toLowerCase()}`,
          type: "company",
          name: symbol,
          aliases: [],
          identifiers: { symbol }
        }
      });
      const manifest = parseManifest(await readFile(result.manifestPath, "utf8"));
      write(io, { id: manifest.id, name: manifest.name, profile: manifest.profile, status: manifest.status, symbol, manifestPath: result.manifestPath });
      return 0;
    }

    if (command === "status") {
      if (!first) throw new Error("missing project path");
      const manifest = parseManifest(await readFile(resolve(first, "research-project.yaml"), "utf8"));
      write(io, { id: manifest.id, name: manifest.name, profile: manifest.profile, status: manifest.status, primaryEntityId: manifest.primaryEntityId });
      return 0;
    }

    if (command === "baseline" && first === "approve-initial") {
      const projectRoot = second;
      const candidateId = args[3];
      let approvalFields;
      let resolvedProjectRoot: string;
      try {
        if (!projectRoot || !candidateId) throw new Error("missing required positional arguments");
        resolvedProjectRoot = resolve(projectRoot);
        const values = strictOptions(args.slice(4), ["--reviewer", "--reason", "--expected-candidate-hash", "--claims-file"]);
        const claimsFile = values["--claims-file"]!;
        if (claimsFile.trim().startsWith("{") || claimsFile.trim().startsWith("[")) throw new Error("claims file must be a file path");
        const resolvedClaimsFile = resolve(claimsFile);
        const claimsFileStat = await stat(resolvedClaimsFile);
        if (!claimsFileStat.isFile() || claimsFileStat.size > 256 * 1024) throw new Error("claims file is too large");
        const claims = InitialBaselineClaimsFileSchema.parse(JSON.parse(await readFile(resolvedClaimsFile, "utf8")));
        approvalFields = InitialBaselineApprovalFieldsSchema.parse({
          candidateId: PortableFileIdentifierSchema.parse(candidateId),
          expectedCandidateHash: values["--expected-candidate-hash"],
          claimApprovals: claims.claimApprovals,
          reviewer: values["--reviewer"],
          reason: values["--reason"]
        });
      } catch {
        io.stderr?.("INITIAL_BASELINE_APPROVAL_INPUT_INVALID\n");
        return 1;
      }
      try {
        const request = InitialBaselineApprovalRequestSchema.parse({
          kind: "initial_baseline_approval_request",
          projectId: await readInitialBaselineApprovalProjectId(resolvedProjectRoot),
          ...approvalFields
        });
        const result = await approveInitialBaseline({ projectRoot: resolvedProjectRoot, candidateId, request });
        write(io, assembleInitialBaselineApprovalSummary(resolvedProjectRoot, result));
        return 0;
      } catch (error) {
        io.stderr?.(`${initialBaselineApprovalFailureCode(error)}\n`);
        return 1;
      }
    }

    if (command === "dogfood" && first === "init") {
      const projectRoot = args[2];
      const caseName = requiredOption(args, "--case");
      if (!projectRoot) throw new Error("usage: dogfood init <project-root> --case <template-case>");
      const result = await bootstrapProject({ projectRoot: resolve(projectRoot), templateRoot: resolve("fixtures", caseName, "real") });
      write(io, { projectRoot: result.projectRoot, projectId: result.projectId, createdPaths: result.createdPaths });
      return 0;
    }

    if (command === "dogfood" && first === "status") {
      if (!second) throw new Error("missing project path");
      write(io, await dogfoodStatus(resolve(second)));
      return 0;
    }

    if (command === "dogfood" && first === "reset") {
      const projectRoot = args[2];
      const window = option(args, "--window");
      if (!projectRoot || (window !== "baseline" && window !== "update")) throw new Error("usage: dogfood reset <project> --window baseline|update --reason <reason>");
      write(io, await resetDogfood({ projectRoot: resolve(projectRoot), window, reason: requiredOption(args, "--reason"), archivePendingCandidates: args.includes("--archive-pending-candidates") }));
      return 0;
    }

    if (command === "dogfood" && first === "run") {
      if (!second) throw new Error("missing project path");
      const window = option(args, "--window");
      if (window !== "baseline" && window !== "update") throw new Error("--window must be baseline or update");
      const result = await runDogfood({ projectRoot: resolve(second), window });
      write(io, JSON.parse(result.summaryText));
      return 0;
    }

    if (command === "source-pack" && first === "download") {
      const projectRoot = second;
      const packPath = args[3];
      if (!projectRoot || !packPath) throw new Error("usage: source-pack download <project> <source-pack.yaml> [--window baseline|update]");
      const pack = await readSourcePack(resolve(packPath));
      const selectedWindow = option(args, "--window");
      if (selectedWindow && selectedWindow !== "baseline" && selectedWindow !== "update") {
        throw new Error("--window must be baseline or update");
      }
      const sources = selectedWindow ? pack.sources.filter((source) => source.window === selectedWindow) : pack.sources;
      const results = [];
      for (const source of sources) {
        results.push(await downloadSource({
          projectRoot: resolve(projectRoot),
          source,
          fetcher: io.fetcher
        }));
      }
      write(io, results);
      return 0;
    }

    if (command === "candidate" && first === "list") {
      if (!second) throw new Error("missing project path");
      const statusText = option(args, "--status");
      const status = statusText ? CandidateStatusSchema.parse(statusText) : undefined;
      const projectRoot = resolve(second);
      const candidates = await new CandidateStore({ root: projectRoot, projectId: await projectIdFor(projectRoot) }).list(status);
      write(io, candidates.map((candidate) => ({
        id: candidate.id,
        version: candidate.version,
        status: candidate.status,
        candidateType: candidate.candidateType,
        riskTier: candidate.riskTier,
        predicate: candidate.predicate,
        value: candidate.value,
        unit: candidate.unit,
        period: candidate.period,
        excerpt: candidate.excerpt,
        sourceClass: candidate.sourceClass,
        sourceArtifactIds: candidate.sourceArtifactIds,
        provenance: candidate.provenance,
        ruleId: candidate.ruleId
      })));
      return 0;
    }

    if (command === "candidate" && first === "review") {
      const projectRoot = second;
      const candidateId = args[3];
      if (!projectRoot || !candidateId) throw new Error("usage: candidate review <project> <candidate-id> --action <action> --reviewer <id> --reason <reason> --expected-version <n> --expected-hash <hash> [--replacement-file <path>]");
      const expectedVersion = Number(requiredOption(args, "--expected-version"));
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new Error("expected version must be a positive integer");
      const replacementPath = option(args, "--replacement-file");
      let replacement: Record<string, unknown> | undefined;
      if (replacementPath) {
        const parsed = JSON.parse(await readFile(resolve(replacementPath), "utf8")) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("replacement file must contain a JSON object");
        replacement = parsed as Record<string, unknown>;
      }
      const resolvedProjectRoot = resolve(projectRoot);
      const action = CandidateReviewActionSchema.parse(requiredOption(args, "--action"));
      const reviewed = await new CandidateStore({ root: resolvedProjectRoot, projectId: await projectIdFor(resolvedProjectRoot) }).review(candidateId, {
        action,
        reviewer: requiredOption(args, "--reviewer"),
        reason: requiredOption(args, "--reason"),
        expectedVersion,
        expectedHash: requiredOption(args, "--expected-hash"),
        ...(replacement ? { replacement } : {})
      });
      write(io, { candidateId: reviewed.object.id, status: reviewed.object.status, version: reviewed.object.version, reviewEventId: reviewed.event.id });
      return 0;
    }

    if (command === "candidate" && first === "promote") {
      const projectRoot = second;
      const candidateId = args[3];
      if (!projectRoot || !candidateId) throw new Error("usage: candidate promote <project> <candidate-id>");
      const resolvedProjectRoot = resolve(projectRoot);
      const store = new CandidateStore({ root: resolvedProjectRoot, projectId: await projectIdFor(resolvedProjectRoot) });
      const candidate = await store.read(candidateId);
      const sourceDocumentId = candidate.provenance[0]?.sourceDocumentId;
      if (!sourceDocumentId) throw new Error("candidate has no source document provenance");
      const sourceDocument = SourceDocumentSchema.parse(JSON.parse(await readFile(resolve(resolvedProjectRoot, "extracted", "documents", sourceDocumentId, "metadata.json"), "utf8")));
      const fact = await store.promote(candidateId, { sourceDocument, expectedSubjectEntityId: candidate.subjectEntityId ?? "" });
      write(io, { id: fact.id, subjectEntityId: fact.subjectEntityId, predicate: fact.predicate, value: fact.value, unit: fact.unit, period: fact.period, sourceDocumentId: fact.sourceDocumentId, sourceLocator: fact.sourceLocator, extractionStatus: fact.extractionStatus });
      return 0;
    }

    if (command === "import") {
      if (!first || !second) throw new Error("usage: import <project> <file> --class <source-class>");
      const document = await importSourceDocument({
        projectRoot: resolve(first),
        inputPath: resolve(second),
        sourceClass: requiredOption(args, "--class") as "primary" | "verified_external" | "external_signal" | "user_material",
        publisher: option(args, "--publisher") ?? "User-provided source",
        sourceUrl: option(args, "--url")
      });
      write(io, { documentId: document.id, sourceClass: document.sourceClass, originalPath: document.originalPath, metadataPath: document.extractedPath, contentHash: document.contentHash });
      return 0;
    }

    if (command === "scan") {
      if (!first) throw new Error("missing project path");
      const result = await scanChanges({
        projectRoot: resolve(first),
        baselineId: option(args, "--baseline-id"),
        runId: option(args, "--run-id") ?? `run_${Date.now()}`
      });
      write(io, result);
      return 0;
    }

    if (command === "proposal" && first === "review") {
      const root = second;
      const proposalId = args[3];
      if (!root || !proposalId) throw new Error("usage: proposal review <project> <id> --decision <decision>");
      const projectRoot = resolve(root);
      const manifest = parseManifest(await readFile(resolve(projectRoot, "research-project.yaml"), "utf8"));
      const reviewed = await new ProposalStore({ root: projectRoot, projectId: manifest.id }).review(
        proposalId,
        requiredOption(args, "--decision") as "accept" | "modify" | "reject" | "defer"
      );
      write(io, { proposalId: reviewed.object.id, status: reviewed.object.status, reviewedAt: reviewed.object.reviewedAt });
      return 0;
    }

    if (command === "index" && first === "rebuild") {
      if (!second) throw new Error("missing project path");
      write(io, await rebuildIndex(resolve(second)));
      return 0;
    }

    throw new Error("unknown command");
  } catch (error) {
    io.stderr?.(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && isCliEntry(process.argv[1], import.meta.url)) {
  process.exitCode = await runCli(process.argv.slice(2));
}
