import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";

// Reserve every identifiable existing row before allocating empty rows. A
// partial identity can match several entries (e.g. two jobs at one company).
export async function fillHistoryRows({
  entries,
  rows,
  identity,
  occupied,
  add,
  bindings,
  root,
  canProceed,
}) {
  if (!entries?.length) return;
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  const matches = (parts, entry) =>
    parts.every(([key, value]) => normalize(entry[key]) === normalize(value));
  const partsOf = (row) =>
    Object.entries(identity(row)).filter(([, value]) => normalize(value));
  const empty = [],
    claims = new Map(),
    ambiguous = new Set();
  const review = { hold: "Review existing history rows", manualReview: true };
  let unidentified = false;
  for (const row of rows()) {
    const parts = partsOf(row);
    if (!parts.length) {
      if (occupied(row)) unidentified = true;
      else empty.push(row);
      continue;
    }
    const possible = entries.filter((entry) => matches(parts, entry));
    if (possible.length === 1 && !claims.has(possible[0]))
      claims.set(possible[0], row);
    else for (const entry of possible) ambiguous.add(entry);
  }
  for (const entry of entries) {
    if (!JobsPageActions.live(canProceed)) return review;
    if (ambiguous.has(entry)) continue;
    const claimed = claims.get(entry);
    if (!claimed && unidentified) continue;
    let row = claimed || empty.shift();
    if (!row) {
      const before = new Set(rows());
      if (!add()) return review;
      row = await JobsDOMWait.until(
        () => {
          if (!JobsPageActions.live(canProceed)) return false;
          const current = rows(),
            added = current.filter((item) => !before.has(item));
          return (
            current.length === before.size + 1 && added.length === 1 && added[0]
          );
        },
        { root, timeout: 5000 },
      );
    }
    if (!row?.isConnected || !JobsPageActions.live(canProceed)) return review;
    const parts = partsOf(row);
    if (
      claimed
        ? !parts.length || !matches(parts, entry)
        : parts.length || occupied(row)
    )
      return review;
    const stillThisRow = () => canProceed() && row.isConnected;
    await JobsFormPipeline.bind(bindings(entry, row), {
      canProceed: stillThisRow,
    });
    if (!stillThisRow() || !matches(partsOf(row), entry)) return review;
  }
  return ambiguous.size || unidentified ? review : undefined;
}
