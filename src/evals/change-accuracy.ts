export function measureChangeAccuracy(items: Array<{
  expected: { classification: string; affectedClaimIds: string[] };
  actual: { classification: string; affectedClaimIds: string[] };
}>): { correct: number; total: number; rate: number } {
  const correct = items.filter((item) => {
    const expectedClaims = [...item.expected.affectedClaimIds].sort();
    const actualClaims = [...item.actual.affectedClaimIds].sort();
    return item.expected.classification === item.actual.classification &&
      JSON.stringify(expectedClaims) === JSON.stringify(actualClaims);
  }).length;
  return { correct, total: items.length, rate: items.length === 0 ? 1 : correct / items.length };
}

export function summarizeFactExtractionErrors(errors: Array<{ severity: "critical" | "major" | "minor"; message: string }>): {
  critical: number;
  total: number;
} {
  return { critical: errors.filter((error) => error.severity === "critical").length, total: errors.length };
}
