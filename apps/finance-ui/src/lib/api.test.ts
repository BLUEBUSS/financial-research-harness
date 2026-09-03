import { describe, expect, it, vi } from "vitest";
import { getProject, readResearchSession, ResearchApiError } from "./api";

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
});
