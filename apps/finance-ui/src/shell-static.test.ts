/// <reference types="node" />

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";

const appCss = readFileSync(resolve(process.cwd(), "src", "styles", "app.css"), "utf8");
const tokensCss = readFileSync(resolve(process.cwd(), "src", "styles", "tokens.css"), "utf8");
const mainSource = readFileSync(resolve(process.cwd(), "src", "main.tsx"), "utf8");

function tokenHex(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokensCss);
  if (!match?.[1]) throw new Error(`missing color token: ${name}`);
  return match[1];
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [red, green, blue] = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function contrastRatio(left: string, right: string): number {
  const [lighter, darker] = [relativeLuminance(left), relativeLuminance(right)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

function cssBlockAfter(selector: string): string {
  const start = appCss.indexOf(selector);
  if (start < 0) throw new Error(`missing CSS block: ${selector}`);
  const open = appCss.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < appCss.length; index += 1) {
    if (appCss[index] === "{") depth += 1;
    if (appCss[index] === "}") depth -= 1;
    if (depth === 0) return appCss.slice(open + 1, index);
  }
  throw new Error(`unterminated CSS block: ${selector}`);
}

describe("review console static shell contract", () => {
  it("declares one script-free local data-SVG favicon so browsers never probe /favicon.ico", () => {
    const matches = [...indexHtml.matchAll(/<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="([^"]+)"\s*\/>/g)];
    expect(matches).toHaveLength(1);
    expect(matches[0]?.[1]).toMatch(/^data:image\/svg\+xml,%3Csvg/);
    const decoded = decodeURIComponent(matches[0]![1]!.slice("data:image/svg+xml,".length));
    expect(decoded).toMatch(/^<svg\b[^>]*>[\s\S]*<\/svg>$/);
    expect(decoded).not.toMatch(/<script|<foreignObject|src=|href=/i);
  });

  it("publishes the charcoal browser theme color", () => {
    expect(indexHtml).toContain('<meta name="theme-color" content="#111210" />');
  });

  it("keeps retry hover, active and keyboard-focus states explicit", () => {
    expect(appCss).toContain(".failure-panel button:hover");
    expect(appCss).toContain(".failure-panel button:active");
    expect(appCss).toContain(".failure-panel button:focus-visible");
  });

  it("keeps muted text readable across every charcoal surface", () => {
    const muted = tokenHex("ivory-600");
    for (const background of ["ink-950", "ink-900", "ink-850", "ink-800"]) {
      expect(contrastRatio(muted, tokenHex(background)), background).toBeGreaterThanOrEqual(4.5);
    }
    expect(appCss).not.toMatch(/font-size:\s*0\.(?:58|61|62|64|65|66|68)rem/);
  });

  it("restores mobile navigation labels without shrinking the touch target", () => {
    const mobile = cssBlockAfter("@media (max-width: 720px)");
    expect(mobile).toMatch(/\.nav-copy\s*\{[^}]*position:\s*static/);
    const target = /\.navigation-rail nav a\s*\{[^}]*min-height:\s*([0-9.]+)rem/.exec(mobile);
    expect(Number(target?.[1])).toBeGreaterThanOrEqual(2.75);
    const actionTarget = /\.review-actions button\s*\{[^}]*min-height:\s*([0-9.]+)rem/.exec(mobile);
    expect(Number(actionTarget?.[1])).toBeGreaterThanOrEqual(2.75);
  });

  it("folds the outer Evidence Rail below the workbench before 1366px while preserving 1440px", () => {
    const compactDesktop = cssBlockAfter("@media (max-width: 1366px)");
    expect(compactDesktop).toMatch(/\.workspace-grid\s*\{[^}]*grid-template-columns:\s*var\(--nav-width\) minmax\(0, 1fr\)/);
    expect(compactDesktop).toMatch(/\.evidence-rail\s*\{[^}]*grid-column:\s*2/);
    expect(appCss.indexOf("@media (max-width: 1366px)")).toBeGreaterThan(appCss.indexOf(".workspace-grid"));
  });

  it("protects bounded dynamic copy from continuous-string overflow", () => {
    expect(appCss).toMatch(/\.bounded-copy\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere[^}]*word-break:\s*break-word/);
  });

  it("keeps accepted and current Claim traces bounded on mobile", () => {
    expect(appCss).toMatch(/\.claim-record-heading > div,[^{]*\.current-divergence-card[^}]*min-width:\s*0/);
    const mobile = cssBlockAfter("@media (max-width: 720px)");
    expect(mobile).toMatch(/\.current-divergence-card \.claim-binding-ledger\s*\{[^}]*grid-template-columns:\s*1fr/);
  });

  it("lets the browser skip off-screen candidate row paint without virtualizing semantics", () => {
    const row = cssBlockAfter(".candidate-row");
    expect(row).toContain("content-visibility: auto");
    expect(row).toMatch(/contain-intrinsic-size:\s*auto\s+[0-9.]+rem/);
  });

  it("bundles a real italic Newsreader face and disables synthetic styles", () => {
    expect(mainSource).toContain('@fontsource/newsreader/latin-400-italic.css');
    expect(appCss).toContain("font-synthesis: none");
  });
});
