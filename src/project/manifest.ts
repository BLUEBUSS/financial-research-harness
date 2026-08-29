import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SafeRelativePathSchema } from "../domain/schemas.js";

const nonEmptyString = z.string().min(1);

export const ProjectManifestSchema = z.object({
  kind: z.literal("financial-research-project"),
  version: z.literal(1),
  id: nonEmptyString,
  name: nonEmptyString,
  profile: z.literal("company"),
  language: nonEmptyString,
  createdAt: nonEmptyString,
  updatedAt: nonEmptyString,
  status: z.enum(["active", "paused", "archived"]),
  acceptedBaselineId: nonEmptyString.optional(),
  primaryEntityId: nonEmptyString,
  entities: z.array(nonEmptyString).min(1),
  sourcePolicy: z.object({
    primaryPreferred: z.boolean(),
    externalIndependentSourcesRequired: z.number().int().positive(),
    preserveExternalVerificationLabel: z.boolean()
  }),
  automation: z.object({
    scanMode: z.enum(["manual", "scheduled", "event_driven"]),
    factWrites: z.literal("automatic"),
    thesisWrites: z.literal("requireConfirmation")
  }),
  context: z.object({
    maxDocuments: z.number().int().positive(),
    maxCharacters: z.number().int().positive(),
    defaultStatePaths: z.array(SafeRelativePathSchema)
  })
});

export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;

export function parseManifest(input: string | unknown): ProjectManifest {
  const value = typeof input === "string" ? parseYaml(input) : input;
  return ProjectManifestSchema.parse(value);
}
