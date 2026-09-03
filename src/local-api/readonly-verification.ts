import { readBoundedProjectBuffer } from "../storage/bounded-file.js";
import { ensureProjectDirectory, projectAbsolutePath } from "../storage/project-path.js";

const SCREENSHOT_DIRECTORY_POINTER = "reports/ui-evals";
const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024;

interface ClosableResource {
  close: () => Promise<void>;
}

interface ServerResource extends ClosableResource {
  url: string;
}

interface ContextResource<PageResource extends ClosableResource> extends ClosableResource {
  newPage: () => Promise<PageResource>;
}

interface BrowserResource<PageResource extends ClosableResource> extends ClosableResource {
  newContext: () => Promise<ContextResource<PageResource>>;
}

export async function withReadonlyBrowserResources<PageResource extends ClosableResource, Result>(
  dependencies: {
    startServer: () => Promise<ServerResource>;
    launchBrowser: () => Promise<BrowserResource<PageResource>>;
  },
  operation: (resources: { server: ServerResource; page: PageResource }) => Promise<Result>
): Promise<Result> {
  let server: ServerResource | undefined;
  let browser: BrowserResource<PageResource> | undefined;
  let context: ContextResource<PageResource> | undefined;
  let page: PageResource | undefined;
  try {
    server = await dependencies.startServer();
    browser = await dependencies.launchBrowser();
    context = await browser.newContext();
    page = await context.newPage();
    return await operation({ server, page });
  } finally {
    await page?.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await server?.close().catch(() => undefined);
  }
}

export async function prepareReviewConsoleScreenshotDirectory(projectRoot: string): Promise<string> {
  await ensureProjectDirectory({ projectRoot, pointer: SCREENSHOT_DIRECTORY_POINTER });
  return projectAbsolutePath({ projectRoot, pointer: SCREENSHOT_DIRECTORY_POINTER });
}

export async function verifyReviewConsoleScreenshot(input: {
  projectRoot: string;
  pointer: string;
}): Promise<{ pointer: string; size: number }> {
  const content = await readBoundedProjectBuffer({
    projectRoot: input.projectRoot,
    pointer: input.pointer,
    maxBytes: MAX_SCREENSHOT_BYTES
  });
  return { pointer: input.pointer.replaceAll("\\", "/"), size: content.length };
}
