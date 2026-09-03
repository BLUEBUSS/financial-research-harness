import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
  window.location.hash = "";
  document.head.querySelectorAll('meta[name="research-session"]').forEach((meta) => meta.remove());
  vi.unstubAllGlobals();
});
