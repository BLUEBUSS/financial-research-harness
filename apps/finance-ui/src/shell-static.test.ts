/// <reference types="node" />

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";

const appCss = readFileSync(resolve(process.cwd(), "src", "styles", "app.css"), "utf8");

describe("review console static shell contract", () => {
  it("publishes the charcoal browser theme color", () => {
    expect(indexHtml).toContain('<meta name="theme-color" content="#111210" />');
  });

  it("keeps retry hover, active and keyboard-focus states explicit", () => {
    expect(appCss).toContain(".failure-panel button:hover");
    expect(appCss).toContain(".failure-panel button:active");
    expect(appCss).toContain(".failure-panel button:focus-visible");
  });
});
