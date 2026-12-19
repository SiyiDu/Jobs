import { isDraftField } from "./application-documents.js";
import { optionalBlank } from "./completion-issues.js";
import { prepareAnswerBatch } from "./prepare-answers.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { shape } from "./automatic-field-policy.js";
export function fillRules({
  canFill,
  book,
  resolveAnswers,
  reader,
  flow,
  profile,
  root,
  onRecognized,
  setMessage,
  assertCurrent,
  current,
  binding,
  hint,
  note,
  leave,
  omit,
  ruleAnswer,
  operation,
  unchanged,
  isChoice,
}) {
  const open = (row) =>
    canFill(row.node, row.public) &&
    !row.public.filled &&
    row.public.supported &&
    !isDraftField(row) &&
    !row.public.dependencyBlocked &&
    row.public.commitState !== "unconfirmed" &&
    (!row.public.conditional || row.public.conditional.active === true) &&
    !["file", "contenteditable"].includes(row.public.type);
  // Not yet seen by any layer: the rules come first.
  const unruled = (row) => {
    const record = book.peek(row.node);
    return (
      !isDraftField(row) &&
      (!record || (!record.ruled && record.state === "open"))
    );
  };
  // Every visible empty field visits the resolver once, required or optional.
  // Choices carry their spec to one open/search-and-commit transaction.
  async function fillByRules() {
    if (!resolveAnswers) return 0;
    const rows = reader.scan().filter((row) => open(row) && unruled(row));
    if (!rows.length) return 0;
    const items = rows.map((row) => {
      book.entry(row).ruled = true;
      return { row, shape: shape(row) };
    });
    const reports = [];
    let written = 0;
    flow.move("resolving");
    const known = await resolveAnswers(
      rows.map((row) => ({
        ...row.public,
        node: row.node,
        inputType: row.public.type,
        options: (row.public.options || [])
          .filter((option) => option.value && option.label)
          .map((option) => option.label),
      })),
      profile,
      {
        root,
        onDecision: (decision) => reports.push(decision),
        async onPending(request) {
          const since = Date.now();
          let waiting = true;
          request.then(() => {
            onRecognized(Date.now() - since);
            waiting = false;
          });
          if (reports.length)
            written = await writeRules(items, reports.splice(0));
          if (waiting) {
            flow.move("resolving");
            setMessage("recognizing");
            await request;
            assertCurrent();
            setMessage("in-progress");
          }
        },
      },
    );
    written += await writeRules(items, reports.length ? reports : known || []);
    if (written) await JobsFormPipeline.settled(root, { canProceed: current });
    return written;
  }
  async function writeRules(items, results) {
    await binding();
    let written = 0;
    for (const result of results) {
      const item = items[result.index];
      if (!item) continue;
      const row = reader.read(item.row);
      const record = book.entry(item.row);
      // A local write may have repurposed the control. Resolve the
      // new question next scan instead of carrying across its old hint.
      const same = row && shape(row) === item.shape;
      if (same)
        Object.assign(record, {
          hint: hint(result),
          questionType: result.questionType || null,
          theme: result.profileAnswer?.theme || null,
          profileField: result.field || result.profileAnswer?.field || null,
        });
      else record.ruled = false;
      if (!same || !open(row)) {
        note("auto_answer_obsolete", item.row.node, "control_changed");
        continue;
      }
      const employment =
        result.reason === "no_current_employment" ||
        result.reason === "current_employment_unknown";
      const reviewEmployment = () =>
        leave(row, "answer_unknown", {
          source: "employment_review",
          reason:
            result.reason === "current_employment_unknown"
              ? "根据档案无法确定当前任职，请补充。"
              : "档案显示目前没有在职岗位，这个字段无法自动填写。",
        });
      if (employment && result.status === "unmatched") {
        reviewEmployment();
        continue;
      }
      if (result.status === "omit") {
        if (result.reason === "optional_skipped" && !optionalBlank(row.public))
          continue;
        if (row.public.required)
          omit(row, { ...result, needsConfirmation: false });
        else if (result.reason === "optional_skipped")
          book.omit(row, result.reason, result.reason);
        else record.state = "omitted";
        continue;
      }
      if (
        (result.status && result.status !== "answered") ||
        typeof result.answer !== "string"
      )
        continue;
      if (
        !row.public.required &&
        !(
          result.source === "profile" ||
          (result.source === "saved" &&
            result.reason === "saved_exact_question")
        )
      )
        continue;
      const answer = ruleAnswer(row, result);
      if (!answer) {
        if (employment) reviewEmployment();
        continue;
      }
      flow.move("writing");
      await binding();
      assertCurrent();
      const outcome = await operation.write(() =>
        JobsFormPipeline.write(row.node, answer, {
          ledger: book,
          root,
          decider: result.source === "saved" ? "saved" : "rule",
          source: "rule:" + result.source,
          reason: result.reason,
          canProceed: current,
        }),
      );
      assertCurrent();
      if (outcome.ok) {
        written++;
        note("auto_known_answer_applied", row.node, result.reason);
      } else {
        note(
          row.public.required ? "auto_rule_abstained" : "auto_optional_skipped",
          row.node,
          outcome.reason.slice(0, 120),
        );
        if (employment && (await unchanged(row, item.shape)))
          reviewEmployment();
      }
    }
    return written;
  }
  async function prepareSupplement(candidates) {
    return prepareAnswerBatch(candidates, {
      book,
      reader,
      binding,
      operation,
      current,
      assertCurrent,
      isChoice,
      leave,
      note,
    });
  }

  return { fillByRules, unruled, prepareSupplement };
}
