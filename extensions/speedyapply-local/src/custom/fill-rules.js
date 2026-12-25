import { isDraftField } from "./application-documents.js";
import { optionalBlank } from "./completion-issues.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsControlFields } from "./control-fields.js";
import { isChoiceType } from "./field-input-type.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { shape } from "./automatic-field-policy.js";
import { JobsQuestionTypeVocabulary } from "./question-type-vocabulary.js";
import { bindKnownAnswer } from "./prepare-answers.js";
import { sameValue } from "./stable-value.js";

const optionLabels = (options) =>
  (options || [])
    .filter((option) => option.value && option.label)
    .map((option) => option.label);

const themeOf = (result) =>
  result.profileAnswer?.theme ||
  JobsQuestionTypeVocabulary.types[result.questionType]?.rule?.theme ||
  null;
const hint = (result) => {
  const value = result.profileAnswer,
    optionSpec = result.optionSpec || value?.optionSpec,
    answer = result.answer ?? value?.answer,
    answers = value?.answers;
  return {
    // A search query (possibly empty) and the fact being matched differ.
    // Keep contact values, narrative answers and preference lists local.
    ...(value?.answer &&
    !value.personal &&
    !value.optionSpec?.preferenceOnly &&
    [
      "skills",
      "employment",
      "disclosures",
      "education",
      "work_preferences",
      "languages",
      "availability",
      "salary",
      "sponsorship",
      "work_authorization",
    ].includes(value.theme)
      ? {
          matchValue:
            optionSpec?.matchValue ||
            answers ||
            optionSpec?.selections ||
            value.isoDate ||
            value.answer,
        }
      : {}),
    ...(optionSpec ? { optionSpec } : {}),
    ...(typeof answer === "string" && answer
      ? { answer: optionSpec?.query ?? answer }
      : {}),
    ...(Array.isArray(answers) ? { answers } : {}),
  };
};
const literal = (answer) =>
  JobsProfileAnswers.literalSpec("known-answer", answer);
const isCheckbox = (row) =>
  ["checkbox", "custom-checkbox"].includes(row.public.type);
// A rule answer in the form its control is written with.
function ruleAnswer(row, result) {
  if (isChoiceType(row.public.type))
    return { specs: [result.optionSpec || literal(result.answer)] };
  if (isCheckbox(row))
    return /^(yes|no)$/i.test(result.answer)
      ? { value: /^yes$/i.test(result.answer) }
      : null;
  if (row.dateParts) {
    const date = JobsControlFields.calendarDate(result.answer);
    return date ? { value: date.iso } : null;
  }
  return { value: result.answer };
}

export function fillRules({
  pageOrder,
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
  note,
  leave,
  omit,
  operation,
  unchanged,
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
      (!record || (!record.card && !record.ruled && record.state === "open"))
    );
  };
  // Every visible empty field visits the resolver once, required or optional.
  // Choices carry their spec to one open/search-and-commit transaction.
  // Deferred decisions are collected once, including asynchronously
  // recognized questions. Each write re-reads the original field shape.
  async function planRules(include) {
    const actions = [];
    flow.move("scanning");
    await fillByRules(include, actions);
    return actions;
  }
  async function fillByRules(include = null, actions = null) {
    if (!resolveAnswers) return 0;
    const rows = reader
      .scan()
      .filter((row) => (!include || include(row)) && open(row) && unruled(row));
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
        options: optionLabels(row.public.options),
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
          if (reports.length && !pageOrder && !actions)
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
    const results = reports.length ? reports : known || [];
    if (actions) {
      for (const result of results) {
        const item = items[result.index];
        if (item)
          actions.push({
            node: item.row.node,
            run: () => writeRules(items, [result]),
          });
      }
      return 0;
    }
    if (pageOrder) results.sort((a, b) => a.index - b.index);
    written += await writeRules(items, results);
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
          hint: { ...hint(result), shape: item.shape },
          ruledLabels: optionLabels(item.field?.options ?? row.public.options),
          questionType: result.questionType || null,
          theme: themeOf(result),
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
      const localContact = [
        "contactData.phoneNumber",
        "contactData.phoneCountryCode",
        "contactData.email",
      ].includes(result.field);
      const reviewContact = () =>
        leave(row, "answer_unknown", {
          reason: "请检查联系方式和网页要求的格式，号码和邮箱仅在本地填写。",
        });
      if (
        localContact &&
        result.status === "unmatched" &&
        row.public.required
      ) {
        reviewContact();
        continue;
      }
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
      // Salary ranges need the actual list, including units printed only on
      // the options. Defer the first write to the menu's existing second pass.
      if (record.theme === "salary" && row.public.type === "combobox") {
        if (!item.field) {
          record.hint = { shape: item.shape };
          record.ruledLabels = [];
          continue;
        }
        record.salaryReview =
          result.status === "unmatched"
            ? {
                options: item.field.options,
                reason: result.profileAnswer?.reason,
              }
            : null;
      }
      if (
        record.theme === "salary" &&
        row.public.component === "workable-number"
      )
        record.salaryReview =
          result.status === "unmatched"
            ? { options: [], reason: result.profileAnswer?.reason }
            : null;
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
        if (
          localContact &&
          row.public.required &&
          (await unchanged(row, item.shape))
        )
          reviewContact();
      }
    }
    return written;
  }
  // Compare the labels actually seen by the resolver. Some widgets cache
  // the list during readOptions, others expose it only while open.
  async function resolveOpenedMenus(submitted) {
    if (!resolveAnswers) return false;
    const menus = submitted.filter(({ row, field, shape: expected }) => {
      const record = book.peek(row.node);
      return (
        (record?.state === "open" ||
          (record?.state === "abstained" && record.ruledLabels)) &&
        !record.taken &&
        !record.card &&
        isChoiceType(field.type) &&
        field.options.length &&
        (record.hint?.shape !== expected ||
          !sameValue(record.ruledLabels, optionLabels(field.options)))
      );
    });
    if (!menus.length) return false;
    flow.move("resolving");
    const unresolved = [];
    const answered = await resolveAnswers(
      menus.map(({ row, field }) => ({
        ...row.public,
        ...field,
        node: row.node,
        inputType: field.type,
        options: optionLabels(field.options),
      })),
      profile,
      {
        root,
        onDecision(result) {
          if (result.status !== "answered") unresolved.push(result);
        },
      },
    );
    assertCurrent();
    const results = [...(answered || []), ...unresolved];
    if (results.length) await writeRules(menus, results);
    let rescan = !!answered?.length;
    for (const { row, field } of menus) {
      const record = book.peek(row.node);
      if (!record.ruled || record.card || record.state === "omitted")
        rescan = true;
      else bindKnownAnswer(field, row, record.hint);
    }
    if (!rescan) return false;
    await JobsFormPipeline.settled(root, { canProceed: current });
    // A write may reveal new controls or replace the menu. Rescan before
    // sending anything. Failed writes still get their ordinary fallback.
    for (const item of submitted) book.entry(item.row).aiTried = false;
    return true;
  }
  return { fillByRules, planRules, unruled, resolveOpenedMenus };
}
