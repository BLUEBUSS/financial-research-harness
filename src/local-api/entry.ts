import { resolve } from "node:path";
import type { LocalResearchApiHandle, StartLocalResearchApiInput } from "./server.js";
import { startLocalResearchApi } from "./server.js";

export interface LocalApiLaunchIO {
  stdout?: (value: string) => void;
}

export async function launchLocalResearchApi(
  input: Pick<StartLocalResearchApiInput, "projectRoot" | "port">,
  io: LocalApiLaunchIO = {}
): Promise<LocalResearchApiHandle> {
  const handle = await startLocalResearchApi({ projectRoot: resolve(input.projectRoot), port: input.port });
  let closing: Promise<void> | undefined;
  const close = () => {
    if (closing) return closing;
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    closing = handle.close();
    return closing;
  };
  const shutdown = () => { void close(); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  io.stdout?.(`${JSON.stringify({ status: "listening", url: handle.url })}\n`);
  return { ...handle, close };
}
