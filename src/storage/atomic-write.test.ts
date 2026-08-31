import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { atomicWriteText } from "./atomic-write.js";

describe("Windows atomic text replacement", () => {
  it("retries transient EPERM replacements and leaves complete target content", async () => {
    const root = await mkdtemp(join(tmpdir(), "atomic-write-retry-"));
    const target = join(root, "manifest.json");
    let attempts = 0;
    try {
      await atomicWriteText(target, "complete content", {
        platform: "win32",
        rename: async (source, destination) => {
          attempts += 1;
          if (attempts < 3) throw Object.assign(new Error("sharing violation"), { code: "EPERM" });
          await import("node:fs/promises").then(({ rename }) => rename(source, destination));
        },
        sleep: async () => undefined
      });
      expect(attempts).toBe(3);
      expect(await readFile(target, "utf8")).toBe("complete content");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("stops after the bounded retry budget for permanent EPERM", async () => {
    const root = await mkdtemp(join(tmpdir(), "atomic-write-permanent-"));
    try {
      await expect(atomicWriteText(join(root, "manifest.json"), "content", { platform: "win32", rename: async () => { throw Object.assign(new Error("locked"), { code: "EPERM" }); }, sleep: async () => undefined, maxRetryMs: 20 })).rejects.toThrow("locked");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not retry non-transient ENOENT", async () => {
    const root = await mkdtemp(join(tmpdir(), "atomic-write-enoent-"));
    let attempts = 0;
    try {
      await expect(atomicWriteText(join(root, "target"), "content", { platform: "win32", rename: async () => { attempts += 1; throw Object.assign(new Error("missing"), { code: "ENOENT" }); }, sleep: async () => undefined })).rejects.toThrow("missing");
      expect(attempts).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("cleans only its temporary file after a failed replacement", async () => {
    const root = await mkdtemp(join(tmpdir(), "atomic-write-cleanup-"));
    const target = join(root, "manifest.json");
    try {
      await expect(atomicWriteText(target, "content", { platform: "win32", rename: async () => { throw Object.assign(new Error("locked"), { code: "EBUSY" }); }, sleep: async () => undefined, maxRetryMs: 1 })).rejects.toThrow();
      await expect(access(target)).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
