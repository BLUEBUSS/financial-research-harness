import type { SourceDocument } from "../domain/types.js";

export interface IndependentSourceGroup {
  key: string;
  sourceIds: string[];
  lineageResolved: boolean;
}

export function normalizeSourceUrl(sourceUrl: string): string {
  try {
    const url = new URL(sourceUrl);
    url.protocol = url.protocol.toLowerCase();
    url.hostname = url.hostname.toLowerCase();
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/$/, "");
    return url.toString();
  } catch {
    return sourceUrl.trim().toLowerCase();
  }
}

export function publisherIdentity(publisher: string): string {
  return publisher.trim().toLowerCase().replace(/\s+/g, " ");
}

export function groupIndependentSources(documents: SourceDocument[]): IndependentSourceGroup[] {
  const groups = new Map<string, IndependentSourceGroup>();

  for (const document of documents) {
    const key = document.upstreamSourceId
      ? `upstream:${document.upstreamSourceId}`
      : document.sourceUrl
        ? `url:${normalizeSourceUrl(document.sourceUrl)}`
        : `unresolved:${document.id}`;
    const existing = groups.get(key);
    if (existing) {
      existing.sourceIds.push(document.id);
    } else {
      groups.set(key, {
        key,
        sourceIds: [document.id],
        lineageResolved: !key.startsWith("unresolved:")
      });
    }
  }

  return [...groups.values()];
}
