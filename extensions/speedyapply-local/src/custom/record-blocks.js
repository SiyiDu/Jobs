import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsOptionMatch } from "./option-match.js";
import { JobsProfileAnswers } from "./profile-answers.js";

// The direct answer path's two structure helpers, sized for the platform that
// uses them (Workday): how a declared field treats a value the page already
// holds, and how the rows of a repeated section are matched to the Profile's
// records before any of them is filled. The adapter declares where things
// are; nothing here knows a site.
const note = (type, node, detail) => JobsDiagnostics?.note(type, node, detail);
const plain = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
// What a binding would put into its field, as the person reads it.
const intended = (binding) =>
  binding.checked !== undefined
    ? binding.checked
      ? "勾选"
      : "不勾选"
    : typeof binding.answer === "string"
      ? binding.answer
      : (binding.answer?.answer ?? "");

// One declared field at a time:
//   empty                         -> written
//   taken by the page's operator  -> left to them
//   written by this run           -> left as written
//   a value of unknown origin     -> kept; when it states something else than
//                                    the Profile, the person confirms which
// `judged` carries the answer service's reading of an existing value
// (same / different / unsure) where a section's rows were compared.
/** @param {Array<any>} bindings @param {{canProceed?:() => boolean, judged?:Record<string,string>}} [options] */
export async function bindDirect(bindings, { canProceed, judged = {} } = {}) {
  const outcomes = {};
  for (const binding of bindings) {
    const key = binding.key || binding.name,
      node = JobsFormPipeline.find(binding);
    if (!node) {
      outcomes[key] = "absent";
      continue;
    }
    const supplied =
      binding.checked !== undefined ||
      !!binding.answers ||
      typeof binding.answer === "function" ||
      (binding.answer != null && binding.answer !== "");
    const write = async () =>
      (
        await JobsFormPipeline.bind([{ ...binding, replace: false }], {
          canProceed,
        })
      )[0]
        ? "written"
        : "left";
    // Structure only, or a fact the Profile does not hold: the field keeps
    // its place and whatever answers it later is told where it sits.
    if (binding.topic || !supplied) {
      await JobsFormPipeline.bind([binding], { canProceed });
      outcomes[key] = binding.topic ? "marked" : "unrecorded";
      continue;
    }
    const state = JobsFormPipeline.existing(node);
    if (state.taken) {
      outcomes[key] = "taken";
      continue;
    }
    if (binding.checked !== undefined) {
      const checked = state.row
        ? state.row.raw === true
        : node.checked === true;
      if (checked === binding.checked) outcomes[key] = "kept";
      else if (binding.checked) outcomes[key] = await write();
      else if (state.own) outcomes[key] = "kept";
      else {
        JobsFormPipeline.conflict(node, intended(binding));
        outcomes[key] = "conflict";
      }
      continue;
    }
    if (!state.filled || binding.answers) {
      outcomes[key] = await write();
      continue;
    }
    if (state.own) {
      outcomes[key] = "kept";
      continue;
    }
    const answer =
      typeof binding.answer === "function"
        ? await binding.answer(node)
        : binding.answer;
    // The Profile has nothing for this field after all: the value stays.
    if (answer == null || answer === "") {
      outcomes[key] = "kept";
      continue;
    }
    // Equal to what would be written, by the field's own comparison when it
    // has one; otherwise the answer service's reading of the row, if any.
    const equal = binding.same
      ? binding.same(state.value)
      : typeof answer === "string"
        ? plain(state.value) === plain(answer)
        : !!JobsOptionMatch.pick([state.value], answer);
    if (equal || judged[key] === "same") outcomes[key] = "kept";
    else {
      JobsFormPipeline.conflict(node, intended({ ...binding, answer }));
      outcomes[key] = "conflict";
    }
  }
  return outcomes;
}

// A repeated section, declared by its adapter:
//   name, list            the section and the Profile list it holds
//   present()             the section is on this page
//   row(number)           the scope element of row 1, 2, ... or null
//   add(number)           adds that row: {scope} or {reason}
//   fields(number, entry, index)   the row's declared bindings; each names
//                         the record fact it holds as `key`
//   label(entry)          how a record is named to the person
// The whole section is planned first: the existing rows are read and one
// request asks which record each of them states. Then every record is placed
// mechanically, and what happened to each is recorded.
// A row that ends without a record is the person's: it is marked, so nothing
// answers its blanks from another record. A record that ends without a row is
// missing from the page: the summary's `hold` says the step is not complete.
/** @param {any} block @param {Array<any>} records @param {{profile?:any, canProceed?:() => boolean}} [options] */
export async function fillRecordBlock(
  block,
  records,
  { profile, canProceed = () => true } = {},
) {
  const summary = { block: block.name, entries: [], rows: [] };
  if (!block.present()) return summary;
  if (!Array.isArray(records)) records = [];
  const live = () => JobsFormPipeline.live() && canProceed() !== false;
  const rows = [];
  for (let number = 1; block.row(number); number++) {
    const values = {};
    let first = null;
    for (const field of block.fields(number, {}, null)) {
      if (!field.key || field.checked !== undefined) continue;
      const node = JobsFormPipeline.find(field);
      if (!node) continue;
      const state = JobsFormPipeline.existing(node),
        value = String(state.value ?? "").trim();
      if (!state.filled || !value) continue;
      values[field.key] = value.slice(0, 4000);
      first ||= node;
    }
    rows.push({
      number,
      values,
      first,
      state: Object.keys(values).length ? "unread" : "empty",
    });
  }
  const filled = rows.filter((row) => row.state === "unread"),
    planned = new Map();
  if (filled.length && records.length) {
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:block-plan",
        profileStamp: JobsProfileAnswers.signature(profile),
        recordList: block.list,
        rows: filled.map((row) => ({
          rowId: "row-" + row.number,
          values: row.values,
        })),
      });
      if (reply?.error) throw Error(reply.error);
      for (const item of reply?.data?.rows || []) planned.set(item.rowId, item);
    } catch (error) {
      note(
        "auto_block_plan_failed",
        null,
        block.name + ": " + String(error?.message || error).slice(0, 120),
      );
    }
    if (!live()) return summary;
  }
  const holders = new Map();
  for (const row of filled) {
    const plan = planned.get("row-" + row.number);
    if (!records.length || plan?.state === "none") row.state = "other";
    else if (!plan || plan.state !== "match") row.state = "unmatched";
    else if (holders.has(plan.record)) {
      row.state = "duplicate";
      row.record = plan.record;
    } else {
      row.state = "match";
      row.record = plan.record;
      row.judged = plan.fields || {};
      holders.set(plan.record, row);
    }
  }
  const free = rows.filter((row) => row.state === "empty"),
    // A row nobody could place may be one of the records still unplaced:
    // adding those records could state the same thing twice.
    uncertain = rows.some((row) => row.state === "unmatched");
  let next = rows.length + 1,
    unavailable = null;
  for (const [index, entry] of records.entries()) {
    let row = holders.get(index),
      added = false;
    if (!row && uncertain) {
      summary.entries.push({ record: index, row: null, outcome: "held" });
      continue;
    }
    if (!row && free.length) {
      row = free.shift();
      row.record = index;
    }
    if (!row) {
      const result = unavailable
        ? { reason: unavailable }
        : await block.add(next);
      if (!live()) return summary;
      if (!result?.scope) {
        unavailable = result?.reason || "control_failure";
        summary.entries.push({
          record: index,
          row: null,
          outcome: unavailable,
        });
        note(
          "auto_block_entry",
          null,
          JSON.stringify({
            block: block.name,
            record: index,
            row: null,
            outcome: unavailable,
          }),
        );
        continue;
      }
      row = { number: next++, values: {}, judged: {} };
      added = true;
    }
    const scope = block.row(row.number),
      place = { list: block.list, index };
    JobsFormPipeline.place(scope, place);
    const fields = await bindDirect(
      block
        .fields(row.number, entry, index)
        .map((field) => ({ ...field, record: place })),
      { canProceed, judged: row.judged || {} },
    );
    summary.entries.push({ record: index, row: row.number, added, fields });
    note(
      "auto_block_entry",
      scope,
      JSON.stringify({
        block: block.name,
        record: index,
        row: row.number,
        added,
        fields,
      }),
    );
    if (!live()) return summary;
  }
  const names = records.map((entry) => block.label(entry)).filter(Boolean);
  for (const row of rows) {
    summary.rows.push({
      row: row.number,
      state: row.state,
      ...(row.record === undefined ? {} : { record: row.record }),
    });
    // Only a matched row and an empty row a record was put into hold a
    // record. Every other row is marked as holding none.
    if (
      row.state !== "match" &&
      !(row.state === "empty" && row.record !== undefined)
    )
      JobsFormPipeline.place(block.row(row.number), {
        list: block.list,
        index: null,
      });
    // A row beside the Profile's records is left as it is. Two rows for one
    // record, or a row nobody could place, are the person's to settle.
    if (row.state === "duplicate" && row.first)
      JobsFormPipeline.conflict(
        row.first,
        block.label(records[row.record]),
        "duplicate",
      );
    if (row.state === "unmatched" && row.first)
      JobsFormPipeline.conflict(row.first, names.join("；"), "unmatched");
  }
  if (summary.entries.some((entry) => entry.row === null))
    summary.hold = block.name + "_records_unplaced";
  note("auto_block_plan", null, JSON.stringify(summary).slice(0, 2000));
  return summary;
}
