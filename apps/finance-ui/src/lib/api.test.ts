import { describe, expect, it, vi } from "vitest";
import {
  approveInitialBaseline,
  getBaselineCandidate,
  getCandidate,
  getCandidates,
  getProject,
  promoteCandidate,
  readResearchSession,
  ResearchApiError,
  reviewCandidate
} from "./api";
import { candidateDetailFixture, candidateFixture, HASH_A, HASH_B } from "../test/fixtures";

function projectPayload() {
  return {
    project: {
      id: "project_acme",
      name: "Acme Semiconductor Research",
      status: "active",
      acceptedBaselineId: "baseline_acme_2026q2",
      primaryEntity: {
        id: "entity_acme",
        name: "Acme Semiconductor",
        type: "company",
        pointer: "research/entities/entity_acme.md"
      }
    },
    acceptedBaseline: {
      id: "baseline_acme_2026q2",
      acceptedAt: "2026-08-30T09:00:00Z",
      counts: { claims: 2, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: "research/baselines/baseline_acme_2026q2.json"
    },
    claims: [
      {
        id: "claim_demand",
        title: "Demand remains durable",
        statement: "Infrastructure investment supports demand.",
        status: "active",
        evidenceStrength: "insufficient",
        version: 2,
        currentHash: "a".repeat(64),
        userConfirmedAt: "2026-08-30T09:00:00Z",
        openQuestions: ["How durable is customer concentration?"],
        invalidationConditions: ["Material demand contraction"],
        pointer: "research/claims/claim_demand.md"
      },
      {
        id: "claim_supply",
        title: "Supply remains constrained",
        statement: "Packaging capacity controls conversion.",
        status: "active",
        evidenceStrength: "insufficient",
        version: 2,
        currentHash: "b".repeat(64),
        openQuestions: [],
        invalidationConditions: [],
        pointer: "research/claims/claim_supply.md"
      }
    ],
    candidateLifecycle: {
      total: 10,
      pending: 0,
      accepted: 10,
      modified: 0,
      rejected: 0,
      deferred: 0,
      promoted: 10
    },
    dogfood: {
      baseline: {
        stage: "baseline_complete",
        sourceCoverage: { selected: 2 },
        parserCoverage: { html: 2, xbrl: 2, pdf: 0, artifacts: 4 },
        parserVersions: { html: "html-v1", xbrl: "xbrl-v2", pdf: "pdf-v1" },
        warningCount: 0,
        diagnosticCount: 0,
        diagnosticCounts: {},
        nextRequiredAction: "Run the update window.",
        diagnosticsPointer: ".research/dogfood/diagnostics/baseline.json"
      }
    },
    recentAudit: {
      kind: "initial_baseline_approval",
      id: "approval_acme_001",
      reviewer: "research_owner",
      reason: "Primary filings and locators verified.",
      at: "2026-08-30T09:00:00Z",
      candidateId: "baseline_acme_2026q2",
      candidateHash: "a".repeat(64),
      transitions: {
        count: 2,
        items: [
          { objectId: "claim_demand", beforeStatus: "draft", afterStatus: "active", beforeVersion: 1, afterVersion: 2 },
          { objectId: "claim_supply", beforeStatus: "draft", afterStatus: "active", beforeVersion: 1, afterVersion: 2 }
        ]
      },
      pointer: ".research/audits/approval_acme_001.json"
    }
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("review console API client", () => {
  it("fetches the bounded project model from same-origin without sending the mutation token", async () => {
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = "b".repeat(64);
    document.head.append(meta);
    const fetcher = vi.fn<typeof fetch>(async (_input, _init) => jsonResponse(projectPayload()));
    vi.stubGlobal("fetch", fetcher);

    const result = await getProject();

    expect(result.project).toMatchObject({ id: "project_acme", name: "Acme Semiconductor Research" });
    expect(result.claims[0]).toMatchObject({ id: "claim_demand", currentHash: "a".repeat(64) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/project");
    expect(init).toMatchObject({ method: "GET", credentials: "same-origin" });
    const headers = new Headers(init?.headers);
    expect(headers.get("Accept")).toBe("application/json");
    expect(headers.get("X-Research-Session")).toBeNull();
    expect(readResearchSession()).toBe("b".repeat(64));
  });

  it("fails closed when a successful response contains an unexpected field", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ...projectPayload(), sourceBody: "must-not-cross-boundary" })));

    await expect(getProject()).rejects.toMatchObject({
      name: "ResearchApiError",
      kind: "invalid-response",
      code: "INVALID_RESPONSE"
    });
  });

  it("accepts every Claim status and evidence-strength value exposed by the local API", async () => {
    const payload = projectPayload();
    payload.claims[0]!.status = "challenged";
    payload.claims[0]!.evidenceStrength = "conflicted";
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(payload)));

    const result = await getProject();
    expect(result.claims[0]).toMatchObject({ status: "challenged", evidenceStrength: "conflicted" });
  });

  it("maps a bounded recovery envelope without exposing response contents", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      error: {
        code: "RECOVERY_REQUIRED",
        message: "Stored research state requires recovery.",
        action: "recover",
        pointer: ".research/transactions/pending.json"
      }
    }, 503)));

    const failure = await getProject().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ResearchApiError);
    expect(failure).toMatchObject({
      kind: "recovery",
      code: "RECOVERY_REQUIRED",
      pointer: ".research/transactions/pending.json"
    });
    expect(String(failure)).not.toContain("must-not-cross-boundary");
  });

  it("rejects unbounded diagnostic code maps", async () => {
    const payload = projectPayload();
    payload.dogfood.baseline.diagnosticCounts = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => [`diagnostic_${index}`, 1])
    );
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(payload)));

    await expect(getProject()).rejects.toMatchObject({ kind: "invalid-response", code: "INVALID_RESPONSE" });
  });

  it("rejects error envelopes with codes outside the local API contract", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      error: { code: "MADE_UP_FAILURE", message: "Unknown failure." }
    }, 500)));

    await expect(getProject()).rejects.toMatchObject({ kind: "invalid-response", code: "INVALID_RESPONSE" });
  });

  it("classifies an unavailable loopback API without logging the token or response", async () => {
    const token = "c".repeat(64);
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = token;
    document.head.append(meta);
    const consoleSpies = [
      vi.spyOn(console, "log").mockImplementation(() => undefined),
      vi.spyOn(console, "warn").mockImplementation(() => undefined),
      vi.spyOn(console, "error").mockImplementation(() => undefined)
    ];
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));

    await expect(getProject()).rejects.toMatchObject({ kind: "disconnected", code: "API_UNAVAILABLE" });
    expect(consoleSpies.every((spy) => spy.mock.calls.flat().every((entry) => !String(entry).includes(token)))).toBe(true);
  });

  it("encodes the exact server-side candidate filter and cursor without client sorting", async () => {
    const page = { items: [candidateFixture()], nextCursor: "cursor_1" };
    const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(page));
    vi.stubGlobal("fetch", fetcher);

    await expect(getCandidates({ status: "accepted", promoted: false, limit: 50, cursor: "cursor_0" })).resolves.toEqual(page);

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/candidates?status=accepted&promoted=false&limit=50&cursor=cursor_0");
    expect(init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store" });
    expect(new Headers(init?.headers).get("X-Research-Session")).toBeNull();
  });

  it("strictly parses candidate pages and all four locator variants", async () => {
    const variants = [
      candidateDetailFixture(),
      candidateDetailFixture({
        artifactKind: "table_cell",
        provenance: { ...candidateDetailFixture().provenance, locator: { sourceHash: "b".repeat(64), table: "Income statement", row: "Revenue", column: "2025" } }
      }),
      candidateDetailFixture({
        artifactKind: "pdf_page_text",
        provenance: { ...candidateDetailFixture().provenance, locator: { sourceHash: "b".repeat(64), pageNumber: 7 } }
      }),
      candidateDetailFixture({
        artifactKind: "text_block",
        provenance: { ...candidateDetailFixture().provenance, locator: { sourceHash: "b".repeat(64), section: "Risk factors", charStart: 12, charEnd: 48 } }
      })
    ];
    const fetcher = vi.fn<typeof fetch>();
    for (const variant of variants) fetcher.mockResolvedValueOnce(jsonResponse(variant));
    vi.stubGlobal("fetch", fetcher);

    for (const variant of variants) {
      await expect(getCandidate(variant.id)).resolves.toMatchObject({ artifactKind: variant.artifactKind });
    }
  });

  it("rejects unknown candidate response fields and unbounded excerpts", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ items: [{ ...candidateFixture(), sourceBody: "forbidden" }] })));
    await expect(getCandidates({ limit: 50 })).rejects.toMatchObject({ kind: "invalid-response", code: "INVALID_RESPONSE" });

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(candidateDetailFixture({ excerpt: "x".repeat(601) }))));
    await expect(getCandidate("candidate_revenue")).rejects.toMatchObject({ kind: "invalid-response", code: "INVALID_RESPONSE" });
  });

  it("rejects duplicate page IDs and a non-advancing opaque cursor", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ items: [candidateFixture(), candidateFixture()] })));
    await expect(getCandidates({ limit: 50 })).rejects.toMatchObject({ kind: "invalid-response", code: "INVALID_RESPONSE" });

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ items: [candidateFixture()], nextCursor: "cursor_1" })));
    await expect(getCandidates({ limit: 50, cursor: "cursor_1" })).rejects.toMatchObject({ kind: "invalid-response", code: "INVALID_RESPONSE" });
  });

  it.each([
    ["accept", undefined],
    ["reject", undefined],
    ["defer", undefined],
    ["modify", { predicate: "Adjusted revenue", value: "26044000001" }]
  ] as const)("posts %s review with the session header and exact bounded payload", async (action, replacement) => {
    const token = "c".repeat(64);
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = token;
    document.head.append(meta);
    const fetcher = vi.fn<typeof fetch>(async () => jsonResponse({
      id: "candidate_revenue",
      status: action === "accept" ? "accepted" : action === "modify" ? "modified" : action === "reject" ? "rejected" : "deferred",
      version: 1,
      currentHash: HASH_A,
      auditId: "review_candidate_revenue_1"
    }));
    vi.stubGlobal("fetch", fetcher);

    await reviewCandidate("candidate_revenue", {
      action,
      reviewer: "research_owner",
      reason: "Official source and locator verified.",
      expectedVersion: 1,
      expectedHash: HASH_A,
      ...(replacement ? { replacement } : {})
    });

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/candidates/candidate_revenue/review");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", body: JSON.stringify({
      action,
      reviewer: "research_owner",
      reason: "Official source and locator verified.",
      expectedVersion: 1,
      expectedHash: HASH_A,
      ...(replacement ? { replacement } : {})
    }) });
    const headers = new Headers(init?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("X-Research-Session")).toBe(token);
  });

  it("posts promotion only after a valid session and strictly parses the Fact summary", async () => {
    const token = "d".repeat(64);
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = token;
    document.head.append(meta);
    const response = {
      id: "fact_revenue",
      subjectEntityId: "entity_atlas",
      predicate: "Revenue",
      value: "26044000000",
      unit: "iso4217:USD",
      period: "2025-Q1",
      sourceDocumentId: "source_atlas_q1",
      pointer: "extracted/documents/source_atlas_q1/facts.jsonl"
    };
    const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(response));
    vi.stubGlobal("fetch", fetcher);

    await expect(promoteCandidate("candidate_revenue", { expectedVersion: 1, expectedHash: HASH_A })).resolves.toEqual(response);
    const [, init] = fetcher.mock.calls[0]!;
    expect(new Headers(init?.headers).get("X-Research-Session")).toBe(token);
  });

  it("rejects non-string or unbounded promoted Fact values", async () => {
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = "d".repeat(64);
    document.head.append(meta);
    const base = {
      id: "fact_revenue",
      subjectEntityId: "entity_atlas",
      predicate: "Revenue",
      sourceDocumentId: "source_atlas_q1",
      pointer: "extracted/documents/source_atlas_q1/facts.jsonl"
    };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ...base, value: { raw: "26044000000" } }))
      .mockResolvedValueOnce(jsonResponse({ ...base, value: "x".repeat(2_001) }));
    vi.stubGlobal("fetch", fetcher);
    await expect(promoteCandidate("candidate_revenue", { expectedVersion: 1, expectedHash: HASH_A })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    await expect(promoteCandidate("candidate_revenue", { expectedVersion: 1, expectedHash: HASH_A })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("fails before mutation when the session is absent and rejects unsafe replacement keys", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);

    await expect(reviewCandidate("candidate_revenue", {
      action: "accept", reviewer: "owner", reason: "Reviewed.", expectedVersion: 1, expectedHash: HASH_A
    })).rejects.toMatchObject({ code: "SESSION_REQUIRED" });
    await expect(reviewCandidate("candidate_revenue", {
      action: "modify", reviewer: "owner", reason: "Reviewed.", expectedVersion: 1, expectedHash: HASH_A,
      replacement: { predicate: "Revenue", provenance: "forbidden" } as never
    })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [409, "STALE_STATE", "server"],
    [422, "DOMAIN_REJECTED", "server"],
    [503, "RECOVERY_REQUIRED", "recovery"],
    [401, "SESSION_REQUIRED", "server"],
    [403, "SESSION_INVALID", "server"]
  ] as const)("maps %s %s without exposing the raw response", async (status, code, kind) => {
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = "e".repeat(64);
    document.head.append(meta);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: { code, message: "safe", ...(status === 409 ? { action: "refresh" } : status === 503 ? { action: "recover" } : {}) } }, status)));

    await expect(reviewCandidate("candidate_revenue", {
      action: "accept", reviewer: "owner", reason: "Reviewed.", expectedVersion: 1, expectedHash: HASH_A
    })).rejects.toMatchObject({ kind, code });
  });

  it("strictly parses all Baseline states and requires a current Claim hash", async () => {
    const binding = {
      claimId: "claim_demand",
      candidateVersion: 1,
      candidateHash: HASH_A,
      candidateCurrent: true,
      currentVersion: 1,
      currentHash: HASH_A,
      currentStatus: "draft",
      evidenceStrength: "insufficient",
      pointer: "research/claims/claim_demand.md"
    };
    const candidate = {
      id: "candidate_project_acme",
      candidateHash: HASH_B,
      builtAt: "2026-09-01T02:00:00Z",
      counts: { claims: 1, facts: 10, relationships: 3, watchpoints: 4 },
      pointer: ".research/baseline-candidates/candidate_project_acme.json"
    };
    const accepted = {
      id: "candidate_project_acme",
      acceptedAt: "2026-09-01T03:00:00Z",
      claimVersions: { claim_demand: 2 },
      counts: candidate.counts,
      pointer: ".research/baselines/candidate_project_acme.json"
    };
    const approval = {
      id: "initial_baseline_approval_1",
      reviewer: "project_owner",
      reason: "Activate reviewed hypothesis without upgrading evidence strength.",
      approvedAt: "2026-09-01T03:00:00Z",
      auditPointer: ".research/initial-baseline-approvals/audits/initial_baseline_approval_1.json",
      journalPointer: ".research/initial-baseline-approvals/journals/initial_baseline_approval_1.json"
    };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ state: "none", claimBindings: [] }))
      .mockResolvedValueOnce(jsonResponse({ state: "candidate", candidate, approvable: true, claimBindings: [binding] }))
      .mockResolvedValueOnce(jsonResponse({
        state: "accepted",
        candidate,
        accepted,
        approval,
        claimBindings: [{
          ...binding,
          candidateCurrent: undefined,
          acceptedVersion: 2,
          acceptedSnapshot: {
            title: "Demand remains durable", statement: "Infrastructure investment supports demand.",
            status: "active", evidenceStrength: "insufficient", version: 2,
            openQuestions: [], invalidationConditions: [], hash: "c".repeat(64)
          },
          currentVersion: 2,
          currentHash: "c".repeat(64),
          currentStatus: "active"
        }]
      }))
      .mockResolvedValueOnce(jsonResponse({ state: "candidate", candidate, approvable: false, claimBindings: [{ ...binding, currentHash: undefined }] }));
    vi.stubGlobal("fetch", fetcher);

    await expect(getBaselineCandidate()).resolves.toEqual({ state: "none", claimBindings: [] });
    await expect(getBaselineCandidate()).resolves.toMatchObject({ state: "candidate", claimBindings: [{ currentHash: HASH_A }] });
    await expect(getBaselineCandidate()).resolves.toMatchObject({ state: "accepted", accepted: { id: candidate.id }, approval: { reviewer: "project_owner" } });
    await expect(getBaselineCandidate()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(fetcher.mock.calls.every(([, init]) => new Headers(init?.headers).get("X-Research-Session") === null)).toBe(true);
  });

  it("rejects semantically inconsistent Baseline view responses", async () => {
    const binding = {
      claimId: "claim_demand", candidateVersion: 1, candidateHash: HASH_A, candidateCurrent: true, currentVersion: 1, currentHash: HASH_A,
      currentStatus: "draft", evidenceStrength: "insufficient", pointer: "research/claims/claim_demand.md"
    };
    const candidate = {
      id: "candidate_project_acme", candidateHash: HASH_B, builtAt: "2026-09-01T02:00:00Z",
      counts: { claims: 1, facts: 10, relationships: 3, watchpoints: 4 }, pointer: ".research/baseline-candidates/candidate_project_acme.json"
    };
    const accepted = {
      id: candidate.id, acceptedAt: "2026-09-01T03:00:00Z", claimVersions: { claim_demand: 2 },
      counts: candidate.counts, pointer: ".research/baselines/candidate_project_acme.json"
    };
    const approval = {
      id: "initial_baseline_approval_1", reviewer: "owner", reason: "Reviewed.", approvedAt: "2026-09-01T03:00:00Z",
      auditPointer: ".research/initial-baseline-approvals/audits/initial_baseline_approval_1.json",
      journalPointer: ".research/initial-baseline-approvals/journals/initial_baseline_approval_1.json"
    };
    const acceptedBinding = {
      ...binding,
      candidateCurrent: undefined,
      acceptedVersion: 2,
      acceptedSnapshot: {
        title: "Demand remains durable", statement: "Infrastructure investment supports demand.", status: "active",
        evidenceStrength: "insufficient", version: 2, openQuestions: [], invalidationConditions: [], hash: "c".repeat(64)
      },
      currentVersion: 2,
      currentHash: "c".repeat(64),
      currentStatus: "active"
    };
    const invalid = [
      { state: "none", claimBindings: [binding] },
      { state: "candidate", candidate: { ...candidate, counts: { ...candidate.counts, claims: 2 } }, approvable: true, claimBindings: [binding] },
      { state: "candidate", candidate, approvable: true, claimBindings: [binding, binding] },
      { state: "candidate", candidate, approvable: true, claimBindings: [{ ...binding, candidateCurrent: false }] },
      { state: "accepted", candidate, accepted: { ...accepted, id: "candidate_other" }, approval, claimBindings: [acceptedBinding] },
      { state: "accepted", candidate, accepted: { ...accepted, counts: { ...accepted.counts, facts: 9 } }, approval, claimBindings: [acceptedBinding] },
      { state: "accepted", candidate, accepted: { ...accepted, claimVersions: { claim_demand: 2, claim_extra: 2 } }, approval, claimBindings: [acceptedBinding] },
      { state: "accepted", candidate, accepted, approval, claimBindings: [{ ...acceptedBinding, acceptedVersion: 3 }] }
    ];
    for (const payload of invalid) {
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(payload)));
      await expect(getBaselineCandidate()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    }
  });

  it("posts the exact complete initial Baseline approval with the in-memory session", async () => {
    const token = "e".repeat(64);
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = token;
    document.head.append(meta);
    const body = {
      expectedCandidateHash: HASH_B,
      claimApprovals: [{
        claimId: "claim_demand",
        expectedVersion: 1,
        expectedClaimHash: HASH_A,
        expectedEvidenceStrength: "insufficient"
      }],
      reviewer: "project_owner",
      reason: "Activate reviewed hypothesis without upgrading evidence strength."
    } as const;
    const response = {
      candidateId: "candidate_project_acme",
      acceptedBaselineId: "candidate_project_acme",
      candidateHash: HASH_B,
      claimVersions: { claim_demand: 2 },
      counts: { claims: 1, facts: 10, relationships: 3, watchpoints: 4 },
      auditId: "initial_baseline_approval_1",
      auditPointer: ".research/initial-baseline-approvals/audits/initial_baseline_approval_1.json",
      journalPointer: ".research/initial-baseline-approvals/journals/initial_baseline_approval_1.json"
    };
    const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(response));
    vi.stubGlobal("fetch", fetcher);

    await expect(approveInitialBaseline("candidate_project_acme", body)).resolves.toEqual(response);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/baseline-candidate/candidate_project_acme/approve-initial");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", body: JSON.stringify(body) });
    expect(new Headers(init?.headers).get("X-Research-Session")).toBe(token);
  });

  it("fails before Baseline approval when the session, Claim hash, or bounded reason is invalid", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const valid = {
      expectedCandidateHash: HASH_B,
      claimApprovals: [{ claimId: "claim_demand", expectedVersion: 1, expectedClaimHash: HASH_A, expectedEvidenceStrength: "insufficient" }],
      reviewer: "project_owner",
      reason: "Reviewed."
    };

    await expect(approveInitialBaseline("candidate_project_acme", valid)).rejects.toMatchObject({ code: "SESSION_REQUIRED" });
    const meta = document.createElement("meta");
    meta.name = "research-session";
    meta.content = "e".repeat(64);
    document.head.append(meta);
    await expect(approveInitialBaseline("candidate_project_acme", {
      ...valid,
      claimApprovals: [{ ...valid.claimApprovals[0]!, expectedClaimHash: "missing" }]
    })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(approveInitialBaseline("candidate_project_acme", { ...valid, reason: "x".repeat(2_001) })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
