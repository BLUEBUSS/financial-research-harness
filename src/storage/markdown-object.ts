import { parse, stringify } from "yaml";
import type { ZodType } from "zod";

export interface MarkdownObject<T> {
  object: T;
  body: string;
}

export function serializeMarkdownObject<T>(object: T, body: string): string {
  return `---\n${stringify(object)}---\n${body}`;
}

export function parseMarkdownObject<T>(content: string, schema: ZodType<T>): MarkdownObject<T> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(content);
  if (!match) throw new Error("markdown object is missing YAML frontmatter");

  return {
    object: schema.parse(parse(match[1])),
    body: match[2]
  };
}
