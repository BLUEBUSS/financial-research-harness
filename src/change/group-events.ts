export interface EventLikeRecord {
  eventId?: string;
  sourceDocumentId: string;
}

export function groupByEvent<T extends EventLikeRecord>(
  records: T[],
  sourceEventKey: (sourceDocumentId: string) => string | undefined
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const key = record.eventId ?? sourceEventKey(record.sourceDocumentId) ?? record.sourceDocumentId;
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  return groups;
}
