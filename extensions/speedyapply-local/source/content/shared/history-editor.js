import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { stableStringify } from "../../../src/custom/stable-value.js";
import { historySummaryState } from "./history-rows.js";

// A later write (often a date or "current" switch) can clear an earlier one.
// Re-read the committed value from this editor, including shadow controls, just
// before Save. Optional controls absent from this form have no write to verify.
async function bindEditor(scope, fields, current, validate) {
  const checks = new Map();
  const present = new Set(fields.filter((field) => field.find()));
  await JobsFormPipeline.bind(fields, {
    canProceed: current,
    onWrite(field, result) {
      const snapshot = () => {
        const node = field.find();
        if (!node || node.getAttribute("aria-invalid") === "true") return;
        const row = result.readback?.();
        if (row === null || row?.public.invalid) return;
        if (row) return stableStringify(row.raw);
        if (node !== result.node) return;
        return stableStringify(
          node.matches('input[type="checkbox"]') ? node.checked : node.value,
        );
      };
      const value = result.ok ? snapshot() : undefined;
      checks.set(field, () => value !== undefined && snapshot() === value);
    },
  });
  if (!JobsPageActions.live(current) || !checks.size) return false;
  for (const field of fields) {
    const node = field.find();
    if (!node && !present.has(field) && !checks.has(field)) continue;
    const valid = validate?.(field, node, scope) ?? checks.get(field)?.();
    if (
      valid === false ||
      (field.historyKey && field.answer && valid === undefined)
    )
      return false;
  }
  return true;
}

// Inline forms, drawers and dialogs share one add -> edit -> save transaction.
// The adapter supplies the current editor, its controls and individual summaries.
export async function fillHistoryEditors({
  name,
  entries,
  canProceed,
  root,
  cards,
  add,
  editor,
  save,
  bindings,
  scope = (open) => open,
  validate = undefined,
  afterSave = undefined,
}) {
  const pending = {
    hold: name + " entry was not saved",
    historySection: name,
    manualReview: true,
  };
  const live = () => root.isConnected && JobsPageActions.live(canProceed);
  const wait = (read) =>
    JobsDOMWait.until(() => !live() || read(), { root, timeout: 5000 });
  const state = (entry) => historySummaryState(name, entries, entry, cards());
  let verified = 0;
  for (const entry of entries || []) {
    if (!live()) return pending;
    JobsFormPipeline.progress?.(verified, entries.length);
    if (editor())
      return { ...pending, hold: name + " entry is still being edited" };
    const before = state(entry);
    if (before === "saved") {
      verified++;
      continue;
    }
    if (before === "review" || (before === "unkeyed" && cards().length))
      return { ...pending, hold: "Review existing history rows" };
    const button = add();
    if (!button && !cards().length) return verified ? pending : false;
    if (!JobsPageActions.click(button)) return pending;
    const open = await wait(editor);
    if (!open || !live() || editor() !== open) return pending;
    const area = scope(open);
    const editing = () => live() && area.isConnected && editor() === open;
    if (!JobsFormPipeline.beginEntry(area)) return pending;
    const fields = bindings(entry, area).map((field) => ({
      ...field,
      find: () => {
        const node = JobsFormPipeline.locate(field.find, area);
        return node && area.contains(node) ? node : null;
      },
    }));
    if (!(await bindEditor(area, fields, editing, validate)) || !editing())
      return pending;
    const target = save(open);
    if (!target || !area.contains(target) || !JobsPageActions.click(target))
      return pending;
    const saved = () =>
      !editor() && (before === "unkeyed" || state(entry) === "saved");
    if (!(await wait(saved)) || !live()) return pending;
    if (afterSave) await afterSave();
    if (!live() || !saved()) return pending;
    verified++;
  }
  if (verified) JobsFormPipeline.progress?.(verified, entries.length);
}
