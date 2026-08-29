export interface ContextCandidate {
  pointer: string;
  text: string;
  reason: string;
}

export interface ContextExclusion {
  pointer: string;
  reason: string;
}

export function fitContextBudget(candidates: ContextCandidate[], maxCharacters: number): {
  selected: ContextCandidate[];
  excluded: ContextExclusion[];
  characters: number;
} {
  const selected: ContextCandidate[] = [];
  const excluded: ContextExclusion[] = [];
  let characters = 0;

  for (const candidate of candidates) {
    const separatorLength = selected.length === 0 ? 0 : 2;
    if (characters + separatorLength + candidate.text.length <= maxCharacters) {
      selected.push(candidate);
      characters += separatorLength + candidate.text.length;
    } else {
      excluded.push({ pointer: candidate.pointer, reason: "excluded because the context budget is exhausted" });
    }
  }

  return { selected, excluded, characters };
}
