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
  const parent = documents.map((_, index) => index);
  const keyOwners = new Map<string, number>();

  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    while (parent[index] !== index) {
      const next = parent[index] as number;
      parent[index] = root;
      index = next;
    }
    return root;
  };

  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  };

  documents.forEach((document, index) => {
    const keys = document.upstreamSourceId
      ? [`upstream:${document.upstreamSourceId}`]
      : [
          ...(document.sourceUrl ? [`url:${normalizeSourceUrl(document.sourceUrl)}`] : []),
          ...(document.sourceUrl
            ? [`publisher:${publisherIdentity(document.publisher)}`]
            : [`unresolved:${document.id}`])
        ];
    for (const key of keys) {
      const owner = keyOwners.get(key);
      if (owner === undefined) keyOwners.set(key, index);
      else union(owner, index);
    }
  });

  const groups = new Map<number, IndependentSourceGroup>();
  documents.forEach((document, index) => {
    const root = find(index);
    const existing = groups.get(root);
    if (existing) {
      existing.sourceIds.push(document.id);
    } else {
      const lineageResolved = Boolean(document.upstreamSourceId);
      groups.set(root, {
        key: lineageResolved
          ? `upstream:${document.upstreamSourceId}`
          : document.sourceUrl
            ? `publisher:${publisherIdentity(document.publisher)}`
            : `unresolved:${document.id}`,
        sourceIds: [document.id],
        lineageResolved
      });
    }
  });

  for (const [root, group] of groups) {
    group.lineageResolved = documents.some((document, index) => find(index) === root && Boolean(document.upstreamSourceId));
  }

  return [...groups.values()];
}
