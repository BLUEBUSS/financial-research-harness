export function measureInboxFalsePositiveRate(items: Array<{
  enteredInbox: boolean;
  materiallyRelated: boolean;
}>): { falsePositives: number; inboxItems: number; rate: number } {
  const inboxItems = items.filter((item) => item.enteredInbox);
  const falsePositives = inboxItems.filter((item) => !item.materiallyRelated).length;
  return { falsePositives, inboxItems: inboxItems.length, rate: inboxItems.length === 0 ? 0 : falsePositives / inboxItems.length };
}
