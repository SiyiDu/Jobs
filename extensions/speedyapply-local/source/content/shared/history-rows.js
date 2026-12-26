import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { waitWhileCurrent } from "../../../src/custom/dom-wait.js";

// Inline editors disappear after Save. Match the summary within one card,
// never by position or by joining the title from one row to another company.
export function historySummaryState(section, entries, entry, cards) {
  const identity = (item) =>
    section === "experience"
      ? [item.company, [item.jobTitle]]
      : [item.school, [item.fieldOfStudy, item.degree]];
  const normalize = (value) =>
    String(value ?? "")
      .normalize("NFKC")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
  const [organization] = identity(entry);
  if (!organization) return "unkeyed";
  let saved = false;
  for (const card of cards) {
    if (card.closest("[hidden],[aria-hidden=true]")) continue;
    const labels = new Set();
    const months = [];
    for (const element of [card, ...card.querySelectorAll("*")]) {
      if (element.closest("button,[hidden],[aria-hidden=true]")) continue;
      for (const part of element.childNodes) {
        if (part.nodeType !== 3) continue;
        for (const match of part.textContent.matchAll(
          /\b(0?[1-9]|1[0-2])\/(\d{4})\b/g,
        ))
          months.push(match[2] + "-" + match[1].padStart(2, "0"));
        for (const text of part.textContent.split(/[·•|\n]/)) {
          const label = normalize(text).replace(/\s+\d{1,2}\/\d{4}.*$/, "");
          if (label) labels.add(label);
        }
      }
    }
    const hasOrganization = (value) =>
      !!value &&
      (labels.has(normalize(value)) ||
        (section === "education" &&
          [...labels].some((label) =>
            JobsProfileAnswers.schoolMatches(label, value),
          )));
    if (!hasOrganization(organization)) continue;
    const matches = entries.filter((candidate) => {
      const [company, titles] = identity(candidate);
      return (
        hasOrganization(company) &&
        (!titles.some(Boolean) ||
          titles.some((title) => title && labels.has(normalize(title))))
      );
    });
    if (matches.length !== 1) return "review";
    if (matches[0] !== entry) continue;
    if (
      section === "experience" &&
      months.length &&
      ((entry.startDate && months[0] !== entry.startDate.slice(0, 7)) ||
        (months[1] &&
          (entry.currentlyWorkHere ||
            (entry.endDate && months[1] !== entry.endDate.slice(0, 7)))))
    )
      return "review";
    if (saved) return "review";
    saved = true;
  }
  return saved ? "saved" : "missing";
}

// Reserve every identifiable existing row before allocating empty rows. A
// partial identity can match several entries (e.g. two jobs at one company).
export async function fillHistoryRows({
  entries,
  rows,
  identity,
  occupied,
  add = undefined,
  bindings,
  root,
  canProceed,
  prepare = undefined,
}) {
  if (!entries?.length) return;
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  const same = (key, value, entry) =>
    key === "url"
      ? entry[key]?.trim() === value.trim()
      : normalize(entry[key]) === normalize(value) ||
        (key === "school" &&
          !!entry.school &&
          JobsProfileAnswers.schoolMatches(value, entry.school));
  const matches = (parts, entry) =>
    parts.every(([key, value]) => same(key, value, entry));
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
    // A known organization with a conflicting title may be an edited
    // version of this entry. Do not add another copy automatically.
    if (!possible.length) {
      for (const entry of entries)
        if (
          parts.some(
            ([key, value]) =>
              (key === "company" || key === "school") &&
              same(key, value, entry),
          )
        )
          ambiguous.add(entry);
    }
    if (possible.length === 1 && !claims.has(possible[0]))
      claims.set(possible[0], row);
    else for (const entry of possible) ambiguous.add(entry);
  }
  let verified = 0;
  if (claims.size || ambiguous.size || unidentified)
    JobsFormPipeline.progress?.(verified, entries.length);
  for (const entry of entries) {
    if (!JobsPageActions.live(canProceed)) return review;
    if (ambiguous.has(entry)) continue;
    const claimed = claims.get(entry);
    if (!claimed && unidentified) continue;
    let row = claimed || empty.shift();
    const adding = !row;
    if (adding) {
      // A form with a fixed number of slots can still claim later entries.
      if (!add) continue;
      const before = new Set(rows());
      if (!(await add())) return review;
      row = await waitWhileCurrent(
        root,
        () => {
          const current = rows(),
            added = current.filter((item) => !before.has(item));
          return (
            current.length === before.size + 1 && added.length === 1 && added[0]
          );
        },
        () => JobsPageActions.live(canProceed),
        5000,
      );
    }
    if (!row?.isConnected || !JobsPageActions.live(canProceed)) return review;
    if (prepare) await prepare(row, adding);
    if (!row.isConnected || !JobsPageActions.live(canProceed)) return review;
    const parts = partsOf(row);
    if (
      claimed
        ? !parts.length || !matches(parts, entry)
        : parts.length || occupied(row)
    )
      return review;
    const stillThisRow = () =>
      canProceed() && row.isConnected && root.contains(row);
    // Recheck the chosen row before the next binding, never on keystrokes.
    let known = parts;
    const identityIntact = () => {
      const after = partsOf(row);
      if (
        !matches(after, entry) ||
        known.some(([key]) => !after.some(([k]) => k === key))
      )
        return false;
      // A newly committed identity is just as important as a parsed one.
      known = after;
      return true;
    };
    const attempted = new Set();
    await JobsFormPipeline.bind(bindings(entry, row), {
      canProceed: stillThisRow,
      preserve: !!claimed,
      beforeBinding: identityIntact,
      onWrite(field) {
        if (field.historyKey) attempted.add(field.historyKey);
      },
    });
    if (!stillThisRow() || !identityIntact()) return review;
    // A GPA-only slot has no identity to prove. A school or employer that
    // the site rejected, however, must not count as a reconciled entry.
    if ([...attempted].some((key) => !known.some(([k]) => k === key)))
      return review;
    if (known.length) JobsFormPipeline.progress?.(++verified, entries.length);
  }
  return ambiguous.size || unidentified ? review : undefined;
}

// Indexed sites encode the row number in names/IDs. Use that number only to
// locate controls inside the claimed row, never to select the Profile entry.
export function fillBoundHistoryRows({
  entries,
  rows,
  bindings,
  add,
  canProceed,
  prepare = undefined,
  root = /** @type {Node} */ (document),
}) {
  if (!entries?.length) return;
  const fields = (entry, row) => {
    const index = rows().indexOf(row);
    if (index < 0) throw Error("History row was replaced");
    return bindings(entry, index, row).map((field) => ({
      ...field,
      find: () => {
        const node = JobsFormPipeline.locate(field.find);
        if (node && !row.contains(node))
          throw Error("History control moved outside its row");
        return node;
      },
    }));
  };
  const locators = new WeakMap();
  const identity = (row) => {
    if (!locators.has(row))
      locators.set(
        row,
        fields(entries[0], row).filter((field) => field.historyKey),
      );
    const values = {};
    for (const field of locators.get(row)) {
      const node = field.find();
      if (!node) continue;
      const value = JobsControlFields.component(node)
        ? JobsControlFields.create(document, () => row).field(node)?.raw
        : node.value;
      const label =
        Array.isArray(value) && value.length === 1 ? value[0] : value;
      if (typeof label === "string" && label.trim())
        values[field.historyKey] = label;
    }
    return values;
  };
  return fillHistoryRows({
    entries,
    rows,
    identity,
    prepare,
    add,
    root,
    canProceed,
    bindings: fields,
    occupied: (row) =>
      JobsControlFields.create(document, () => row)
        .scan()
        .some(
          (field) =>
            field.public.filled || field.public.commitState === "unconfirmed",
        ),
  });
}
