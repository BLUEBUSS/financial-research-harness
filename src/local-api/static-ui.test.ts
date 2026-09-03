import { mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initializeProject } from "../project/initialize.js";
import { startLocalResearchApi, type LocalResearchApiHandle } from "./server.js";

const TEST_TOKEN = "9".repeat(64);
const SAFE_DATA_FAVICON = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2032%2032%22%3E%3Crect%20width%3D%2232%22%20height%3D%2232%22%20rx%3D%224%22%20fill%3D%22%23111210%22%2F%3E%3Cpath%20d%3D%22M8%2024V8h8c5%200%208%203%208%208s-3%208-8%208H8zm5-5h3c2%200%203-1%203-3s-1-3-3-3h-3v6z%22%20fill%3D%22%23d5a84c%22%2F%3E%3C%2Fsvg%3E";
const roots: string[] = [];
const handles: LocalResearchApiHandle[] = [];

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close().catch(() => undefined)));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function projectFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "research-static-project-"));
  roots.push(root);
  await initializeProject({
    root,
    id: "project_static",
    name: "Static UI Project",
    primaryEntity: { id: "entity_static", type: "company", name: "Static", aliases: [], identifiers: { ticker: "STATIC" } },
    now: "2026-09-03T00:00:00Z"
  });
  return root;
}

async function uiFixture(index = '<!doctype html><html><head><meta name="research-session" content="" /><script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root"></div></body></html>\n'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "research-static-ui-"));
  roots.push(root);
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "index.html"), index, "utf8");
  await writeFile(join(root, "assets", "app.js"), 'document.querySelector("#root").textContent = "READY";\n', "utf8");
  await writeFile(join(root, "assets", "app.css"), "@font-face { src: url(./font.woff2); } body { color: #eee; }\n", "utf8");
  await writeFile(join(root, "assets", "font.woff2"), Buffer.from([0, 1, 2, 3]));
  return root;
}

async function start(projectRoot: string, uiDirectory: string): Promise<LocalResearchApiHandle> {
  const handle = await startLocalResearchApi({
    projectRoot,
    uiDirectory,
    port: 0,
    testOnlySessionToken: TEST_TOKEN
  });
  handles.push(handle);
  return handle;
}

function request(handle: LocalResearchApiHandle, path: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: handle.address.port,
      path,
      headers: { Host: `127.0.0.1:${handle.address.port}` }
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("Review Console same-origin static build", () => {
  it("injects exactly one in-memory session token into the root response without changing the build", async () => {
    const projectRoot = await projectFixture();
    const uiDirectory = await uiFixture();
    const before = await readFile(join(uiDirectory, "index.html"), "utf8");
    const handle = await start(projectRoot, uiDirectory);

    const response = await request(handle, "/");
    const body = response.body.toString("utf8");
    expect(response.status).toBe(200);
    expect(body.match(/name="research-session"/g)).toHaveLength(1);
    expect(body.match(new RegExp(TEST_TOKEN, "g"))).toHaveLength(1);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(response.headers["content-security-policy"]).toContain("style-src 'self'");
    expect(response.headers["content-security-policy"]).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(handle.url).not.toContain(TEST_TOKEN);
    expect(await readFile(join(uiDirectory, "index.html"), "utf8")).toBe(before);
    expect(before).not.toContain(TEST_TOKEN);
    expect(await readFile(join(uiDirectory, "assets", "app.js"), "utf8")).not.toContain(TEST_TOKEN);
  });

  it("serves only flat prevalidated assets with immutable cache and exact MIME types", async () => {
    const handle = await start(await projectFixture(), await uiFixture());
    const javascript = await request(handle, "/assets/app.js");
    const stylesheet = await request(handle, "/assets/app.css");
    const font = await request(handle, "/assets/font.woff2");

    expect(javascript.status).toBe(200);
    expect(javascript.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(stylesheet.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(font.headers["content-type"]).toBe("font/woff2");
    for (const response of [javascript, stylesheet, font]) {
      expect(response.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
      expect(response.headers["content-security-policy"]).not.toMatch(/unsafe-inline|unsafe-eval/);
    }
  });

  it("accepts root-absolute flat asset references emitted by an equivalent production build", async () => {
    const projectRoot = await projectFixture();
    const index = '<!doctype html><html><head><meta name="research-session" content="" /><script type="module" src="/assets/app.js"></script><link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div></body></html>';
    const handle = await start(projectRoot, await uiFixture(index));
    expect((await request(handle, "/")).status).toBe(200);
    expect((await request(handle, "/assets/app.js")).status).toBe(200);
  });

  it("allows only the explicit script-free data-SVG favicon without weakening asset references", async () => {
    const projectRoot = await projectFixture();
    const index = `<!doctype html><html><head><meta name="research-session" content="" /><link rel="icon" type="image/svg+xml" href="${SAFE_DATA_FAVICON}" /><script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root"></div></body></html>`;
    const handle = await start(projectRoot, await uiFixture(index));
    expect((await request(handle, "/")).status).toBe(200);

    const unsafe = index.replace(SAFE_DATA_FAVICON, "data:image/svg+xml,%3Csvg%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E%3C%2Fsvg%3E");
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: await uiFixture(unsafe), port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it.each([
    "/assets/missing.js",
    "/assets/app.js?cache=1",
    "/assets/nested/app.js",
    "/assets/%2e%2e/index.html",
    "/assets/%252e%252e%252findex.html"
  ])("rejects unknown, queried, nested, or encoded traversal asset target %s", async (path) => {
    const handle = await start(await projectFixture(), await uiFixture());
    const response = await request(handle, path);
    expect([400, 404]).toContain(response.status);
    expect(response.body.toString("utf8")).not.toContain(TEST_TOKEN);
  });

  it.each([
    ["missing", '<html><head></head><body></body></html>'],
    ["duplicate", '<html><head><meta name="research-session" content="" /><meta name="research-session" content="" /></head></html>'],
    ["nonempty", '<html><head><meta name="research-session" content="already-set" /></head></html>'],
    ["whitespace-filled", '<html><head><meta name="research-session" content=" " /></head></html>'],
    ["reversed-attribute", '<html><head><meta content="" name="research-session" /></head></html>'],
    ["duplicate-content-attribute", '<html><head><meta name="research-session" content="" content="" /></head></html>']
  ])("rejects an index with a %s session placeholder", async (_name, index) => {
    const projectRoot = await projectFixture();
    const uiDirectory = await uiFixture(index);
    await expect(startLocalResearchApi({ projectRoot, uiDirectory, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it("fails safely when the UI build is missing", async () => {
    const projectRoot = await projectFixture();
    const missing = join(await mkdtemp(join(tmpdir(), "research-static-missing-")), "not-built");
    roots.push(join(missing, ".."));
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: missing, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it("rejects symbolic links and junctions in the build boundary", async () => {
    const projectRoot = await projectFixture();
    const outside = await uiFixture();
    const root = await mkdtemp(join(tmpdir(), "research-static-link-"));
    roots.push(root);
    await symlink(outside, join(root, "linked-ui"), "junction");
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: join(root, "linked-ui"), port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it("rejects linked index, assets directory, and asset files before listening", async () => {
    const projectRoot = await projectFixture();
    const outside = await uiFixture();

    const linkedIndex = await mkdtemp(join(tmpdir(), "research-static-index-link-"));
    roots.push(linkedIndex);
    await mkdir(join(linkedIndex, "assets"));
    await writeFile(join(linkedIndex, "assets", "app.js"), "export {};\n", "utf8");
    await symlink(join(outside, "index.html"), join(linkedIndex, "index.html"), "file");
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: linkedIndex, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");

    const linkedAssets = await mkdtemp(join(tmpdir(), "research-static-assets-link-"));
    roots.push(linkedAssets);
    await writeFile(join(linkedAssets, "index.html"), '<meta name="research-session" content="" /><script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css">', "utf8");
    await symlink(join(outside, "assets"), join(linkedAssets, "assets"), "junction");
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: linkedAssets, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");

    const linkedAsset = await uiFixture();
    await rm(join(linkedAsset, "assets", "app.js"));
    await symlink(join(outside, "assets", "app.js"), join(linkedAsset, "assets", "app.js"), "file");
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: linkedAsset, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it("rejects unknown and oversized build assets before listening", async () => {
    const projectRoot = await projectFixture();
    const unknownDirectory = await uiFixture();
    await writeFile(join(unknownDirectory, "assets", "secret.txt"), "no", "utf8");
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: unknownDirectory, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");

    const largeDirectory = await uiFixture();
    await writeFile(join(largeDirectory, "assets", "large.js"), Buffer.alloc(8 * 1024 * 1024 + 1));
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: largeDirectory, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it("rejects a sparse build whose aggregate assets exceed 64 MiB before loading them", async () => {
    const projectRoot = await projectFixture();
    const uiDirectory = await uiFixture();
    for (let index = 0; index < 8; index += 1) {
      const path = join(uiDirectory, "assets", `padding-${index}.woff2`);
      await writeFile(path, Buffer.alloc(0));
      await truncate(path, 8 * 1024 * 1024);
    }
    await expect(startLocalResearchApi({ projectRoot, uiDirectory, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it("rejects a build when an HTML entry chunk or referenced font is missing", async () => {
    const projectRoot = await projectFixture();
    const missingEntry = await uiFixture();
    await rm(join(missingEntry, "assets", "app.js"));
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: missingEntry, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");

    const missingFont = await uiFixture();
    await rm(join(missingFont, "assets", "font.woff2"));
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: missingFont, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it.each([
    ["remote script", '<script type="module" src="https://evil.invalid/app.js"></script><link rel="stylesheet" href="./assets/app.css">'],
    ["data script", '<script type="module" src="data:text/javascript,alert(1)"></script><link rel="stylesheet" href="./assets/app.css">'],
    ["non-assets absolute script", '<script type="module" src="/app.js"></script><link rel="stylesheet" href="./assets/app.css">'],
    ["nested script", '<script type="module" src="./assets/nested/app.js"></script><link rel="stylesheet" href="./assets/app.css">'],
    ["queried script", '<script type="module" src="./assets/app.js?v=1"></script><link rel="stylesheet" href="./assets/app.css">'],
    ["wrong script MIME", '<script type="module" src="./assets/app.css"></script><link rel="stylesheet" href="./assets/app.css">'],
    ["remote stylesheet", '<script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="https://evil.invalid/app.css">'],
    ["queried stylesheet", '<script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css?v=1">'],
    ["wrong stylesheet MIME", '<script type="module" src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.js">'],
    ["missing stylesheet", '<script type="module" src="./assets/app.js"></script>'],
    ["non-module script", '<script src="./assets/app.js"></script><link rel="stylesheet" href="./assets/app.css">'],
    ["data-only entry attributes", '<script data-type="module" data-src="./assets/app.js"></script><link data-rel="stylesheet" data-href="./assets/app.css">'],
    ["comment-only entries", '<!-- <script type="module" src="./assets/app.js"></script> --><!-- <link rel="stylesheet" href="./assets/app.css"> -->']
  ])("rejects an index containing %s", async (_name, body) => {
    const projectRoot = await projectFixture();
    const index = `<!doctype html><html><head><meta name="research-session" content="" />${body}</head></html>`;
    await expect(startLocalResearchApi({ projectRoot, uiDirectory: await uiFixture(index), port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });

  it.each([
    ["remote", "https://evil.invalid/font.woff2"],
    ["data", "data:font/woff2;base64,AAAA"],
    ["absolute", "/assets/font.woff2"],
    ["nested", "./fonts/font.woff2"],
    ["queried", "./font.woff2?v=1"],
    ["missing", "./missing.woff2"]
  ])("rejects a referenced stylesheet with a %s url", async (_name, cssReference) => {
    const projectRoot = await projectFixture();
    const uiDirectory = await uiFixture();
    await writeFile(join(uiDirectory, "assets", "app.css"), `@font-face { src: url(${cssReference}); }`, "utf8");
    await expect(startLocalResearchApi({ projectRoot, uiDirectory, port: 0 })).rejects.toThrow("LOCAL_API_UI_BUILD_INVALID");
  });
});
