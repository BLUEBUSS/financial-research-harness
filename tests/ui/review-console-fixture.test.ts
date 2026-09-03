import { access, rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createReviewConsoleFixture } from "./review-console-fixture.js";

describe("Review Console browser fixture lifecycle", () => {
  it("removes its temporary project when injected server startup fails", async () => {
    let root = "";
    const result = await createReviewConsoleFixture({
      onRootCreated: (createdRoot) => { root = createdRoot; },
      startServer: async () => { throw new Error("injected server failure"); }
    }).then(
      (fixture) => ({ fixture }),
      (error: unknown) => ({ error })
    );
    if ("fixture" in result) await result.fixture.close();
    expect(result).toMatchObject({ error: new Error("injected server failure") });
    expect(root).not.toBe("");
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes its temporary project even when the acquired server fails to close", async () => {
    let root = "";
    try {
      const fixture = await createReviewConsoleFixture({
        onRootCreated: (createdRoot) => { root = createdRoot; },
        startServer: async () => ({
          url: "http://127.0.0.1:43123",
          address: { address: "127.0.0.1", family: "IPv4", port: 43123 },
          close: async () => { throw new Error("injected close failure"); }
        })
      });
      await expect(fixture.close()).rejects.toThrow("injected close failure");
      await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
  });
});
