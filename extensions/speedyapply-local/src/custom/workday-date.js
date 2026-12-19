export function workdayDateParts(node) {
  if (!node?.matches?.('[data-automation-id="dateInputWrapper"]')) return null;
  const parts = ["Month", "Day", "Year"].map((part) => [
    ...node.querySelectorAll(
      `input[data-automation-id="dateSection${part}-input"]`,
    ),
  ]);
  return parts.every((part) => part.length === 1)
    ? parts.map((part) => part[0])
    : null;
}
