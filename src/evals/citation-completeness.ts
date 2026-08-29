export function measureCitationCompleteness(items: Array<{
  id: string;
  requiresCitation: boolean;
  citationsValid: boolean;
}>): { complete: number; required: number; rate: number } {
  const requiredItems = items.filter((item) => item.requiresCitation);
  const complete = requiredItems.filter((item) => item.citationsValid).length;
  return { complete, required: requiredItems.length, rate: requiredItems.length === 0 ? 1 : complete / requiredItems.length };
}
