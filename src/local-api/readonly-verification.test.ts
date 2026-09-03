import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ProjectPathIntegrityError } from "../storage/project-path.js";
import {
  prepareReviewConsoleScreenshotDirectory,
  verifyReviewConsoleScreenshot,
  withReadonlyBrowserResources
} from "./readonly-verification.js";

function closer(name: string, order: string[]) {
  return { close: vi.fn(async () => { order.push(name); }) };
}

describe("read-only Review Console verification resources", () => {
  it("closes the server when browser launch fails", async () => {
    const order: string[] = [];
    const server = { url: "http://127.0.0.1:43123", ...closer("server", order) };
    await expect(withReadonlyBrowserResources({
      startServer: async () => server,
      launchBrowser: async () => { throw new Error("launch failed"); }
    }, async () => undefined)).rejects.toThrow("launch failed");
    expect(server.close).toHaveBeenCalledOnce();
    expect(order).toEqual(["server"]);
  });

  it("closes browser and server when context creation fails", async () => {
    const order: string[] = [];
    const server = { url: "http://127.0.0.1:43123", ...closer("server", order) };
    const browser = { ...closer("browser", order), newContext: async () => { throw new Error("context failed"); } };
    await expect(withReadonlyBrowserResources({ startServer: async () => server, launchBrowser: async () => browser }, async () => undefined))
      .rejects.toThrow("context failed");
    expect(order).toEqual(["browser", "server"]);
  });

  it("closes context, browser, and server when page creation fails", async () => {
    const order: string[] = [];
    const server = { url: "http://127.0.0.1:43123", ...closer("server", order) };
    const context = { ...closer("context", order), newPage: async () => { throw new Error("page failed"); } };
    const browser = { ...closer("browser", order), newContext: async () => context };
    await expect(withReadonlyBrowserResources({ startServer: async () => server, launchBrowser: async () => browser }, async () => undefined))
      .rejects.toThrow("page failed");
    expect(order).toEqual(["context", "browser", "server"]);
  });

  it("closes every acquired resource in reverse order after the operation", async () => {
    const order: string[] = [];
    const server = { url: "http://127.0.0.1:43123", ...closer("server", order) };
    const page = closer("page", order);
    const context = { ...closer("context", order), newPage: async () => page };
    const browser = { ...closer("browser", order), newContext: async () => context };
    await expect(withReadonlyBrowserResources({ startServer: async () => server, launchBrowser: async () => browser }, async ({ page: acquired }) => {
      expect(acquired).toBe(page);
      throw new Error("verification failed");
    })).rejects.toThrow("verification failed");
    expect(order).toEqual(["page", "context", "browser", "server"]);
  });

  it("rejects a screenshot directory junction before any external write", async () => {
    const root = await mkdtemp(join(tmpdir(), "readonly-ui-output-root-"));
    const outside = await mkdtemp(join(tmpdir(), "readonly-ui-output-outside-"));
    try {
      await mkdir(join(root, "reports"));
      await symlink(outside, join(root, "reports", "ui-evals"), process.platform === "win32" ? "junction" : "dir");
      await expect(prepareReviewConsoleScreenshotDirectory(root)).rejects.toBeInstanceOf(ProjectPathIntegrityError);
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("post-validates a regular bounded screenshot and rejects a linked output", async () => {
    const root = await mkdtemp(join(tmpdir(), "readonly-ui-output-file-"));
    const outside = await mkdtemp(join(tmpdir(), "readonly-ui-output-file-outside-"));
    try {
      const directory = await prepareReviewConsoleScreenshotDirectory(root);
      const pointer = "reports/ui-evals/verified.png";
      await writeFile(join(directory, "verified.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      await expect(verifyReviewConsoleScreenshot({ projectRoot: root, pointer })).resolves.toEqual({ pointer, size: 4 });

      const outsideFile = join(outside, "outside.png");
      await writeFile(outsideFile, "outside", "utf8");
      await symlink(outsideFile, join(directory, "linked.png"), "file");
      await expect(verifyReviewConsoleScreenshot({ projectRoot: root, pointer: "reports/ui-evals/linked.png" }))
        .rejects.toMatchObject({ code: "INTEGRITY_CHECK_FAILED" });
      expect(await readdir(outside)).toEqual(["outside.png"]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
