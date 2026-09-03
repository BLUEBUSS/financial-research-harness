import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { atomicWriteProjectBuffer } from "../storage/project-path.js";
import {
  ProjectTreeChangedError,
  snapshotProjectTree,
  verifyProjectTreeUnchanged
} from "./project-tree-snapshot.js";
import { withReadonlyBrowserResources } from "./readonly-verification.js";

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "readonly-tree-"));
  await mkdir(join(root, "research"));
  await mkdir(join(root, "reports"));
  await writeFile(join(root, "research", "seed.txt"), "seed", "utf8");
  return root;
}

describe("read-only project tree snapshot", () => {
  it.each([
    ["modifies", async (root: string) => writeFile(join(root, "research", "seed.txt"), "changed", "utf8"), ["research/seed.txt"]],
    ["adds", async (root: string) => writeFile(join(root, "research", "added.txt"), "added", "utf8"), ["research/added.txt"]],
    ["deletes", async (root: string) => unlink(join(root, "research", "seed.txt")), ["research/seed.txt"]]
  ])("fails when a simulated GET %s project state", async (_name, mutation, expectedPaths) => {
    const root = await fixture();
    try {
      const error = await verifyProjectTreeUnchanged(root, async () => {
        await mutation(root);
        return "response";
      }).catch((failure) => failure);
      expect(error).toBeInstanceOf(ProjectTreeChangedError);
      expect(error).toMatchObject({ code: "READONLY_PROJECT_CHANGED", changedCount: 1, changedPaths: expectedPaths });
      expect(error.message).not.toContain(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("detects a mutation performed while acquired resources are closing", async () => {
    const root = await fixture();
    try {
      const page = { close: async () => undefined };
      const context = { close: async () => undefined, newPage: async () => page };
      const browser = { close: async () => undefined, newContext: async () => context };
      const server = {
        url: "http://127.0.0.1:43123",
        close: async () => { await writeFile(join(root, "research", "close-write.txt"), "changed", "utf8"); }
      };
      await expect(verifyProjectTreeUnchanged(root, () => withReadonlyBrowserResources({
        startServer: async () => server,
        launchBrowser: async () => browser
      }, async () => "GET complete"))).rejects.toMatchObject({
        code: "READONLY_PROJECT_CHANGED",
        changedPaths: ["research/close-write.txt"]
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("allows only root-bound screenshots inside the excluded output subtree", async () => {
    const root = await fixture();
    try {
      const result = await verifyProjectTreeUnchanged(root, async () => {
        return atomicWriteProjectBuffer({
          projectRoot: root,
          pointer: "reports/ui-evals/screenshot.png",
          content: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
          maxBytes: 1024
        });
      });
      expect(result.pointer).toBe("reports/ui-evals/screenshot.png");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects links, unknown redirects, and bounded snapshot overflows", async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "readonly-tree-outside-"));
    try {
      await symlink(outside, join(root, "research", "linked"), process.platform === "win32" ? "junction" : "dir");
      await expect(snapshotProjectTree(root)).rejects.toMatchObject({ code: "PROJECT_TREE_SNAPSHOT_INVALID" });
      await rm(join(root, "research", "linked"), { force: true });
      await writeFile(join(root, "research", "second.txt"), "second", "utf8");
      await expect(snapshotProjectTree(root, { maxEntries: 1 })).rejects.toMatchObject({ code: "PROJECT_TREE_SNAPSHOT_INVALID" });
      await expect(snapshotProjectTree(root, { maxTotalBytes: 3 })).rejects.toMatchObject({ code: "PROJECT_TREE_SNAPSHOT_INVALID" });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
