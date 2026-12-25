import {
  writeSelect,
  writeChecked,
  writeChoice,
  writeText,
  checkboxChecked,
} from "./control-writes.js";
import { controlNote } from "./control-observations.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";

import { stableStringify } from "./stable-value.js";

export function fieldCommit({ ctx, component, read, replacement, plainText }) {
  const { doc, root, id, visible, platform } = ctx;
  function validateRow(row, replace) {
    const fresh = read(row);
    if (
      !fresh ||
      fresh.widget !== row.widget ||
      fresh.identityScope !== row.identityScope ||
      fresh.public.type !== row.public.type ||
      fresh.public.question !== row.public.question ||
      (row.group &&
        (row.dateParts || !component(row.node)) &&
        (row.group.length !== fresh.group?.length ||
          row.group.some((node, index) => node !== fresh.group[index]))) ||
      stableStringify(fresh.public.conditional) !==
        stableStringify(row.public.conditional)
    )
      throw Error("Field changed before writing");
    if (
      !fresh.writable ||
      ((fresh.public.filled || fresh.public.commitState === "unconfirmed") &&
        !replace)
    )
      throw Error("Field is no longer an editable empty control");
    if (fresh.public.conditional && fresh.public.conditional.active !== true)
      throw Error("Field condition is not active");
    return fresh;
  }
  async function applyValue(
    row,
    value,
    canProceed = /** @type {() => boolean} */ (() => true),
    { replace = false } = /** @type {{replace?: boolean}} */ ({}),
  ) {
    canProceed = JobsPageActions.guard(canProceed);
    row = validateRow(row, replace);
    const { node, group } = row,
      kind = row.public.type;
    if (
      !JobsPageActions.live(canProceed) ||
      !visible(node) ||
      node.disabled ||
      (node.readOnly &&
        !component(node)?.api.describe &&
        !component(node)?.api.facts?.(node, ctx)?.readonly)
    )
      throw Error("Field is no longer an editable empty control");
    if (
      kind === "url" &&
      (typeof value !== "string" || /[\s|]/.test(value) || !URL.canParse(value))
    )
      throw Error("网址栏只接受一个完整 URL。");
    if (kind === "number" && /^(?:yes|no|true|false)$/i.test(String(value).trim()))
      throw Error("This field requires a number");
    if (row.integer && !/^-?\d+$/.test(value))
      throw Error("This field accepts a whole number only");
    controlNote(
      "auto_control_write",
      node,
      JSON.stringify({
        component: row.public.component,
        required: row.public.required,
        replace,
      }),
    );
    if (component(node)) {
      const api = component(node).api;
      // Only text, calendar and boolean rows reach this private primitive.
      // Option rows always transact through chooseSpec's matching callback.
      const accepted = await api.chooseFrom(node, () => value, {
        canProceed,
        replace,
      });
      if (!accepted) throw Error("Control change was not committed");
    } else if (row.dateParts) {
      throw Error("The segmented date control is no longer available");
    } else if (
      kind === "radio" ||
      kind === "yesno" ||
      kind === "custom-radio"
    ) {
      const options = row.public.options.filter(
        (option) => option.value === value || option.label === value,
      );
      if (options.length !== 1)
        throw Error("Answer must match exactly one option");
      const target = group.find(
        (element) =>
          (kind === "yesno" ? element.dataset.option : id(element)) ===
          options[0].value,
      );
      if (
        !target ||
        target.disabled ||
        target.getAttribute("aria-disabled") === "true"
      )
        throw Error("Option is disabled");
      if (
        !(await writeChoice(target, {
          canProceed,
          scope: root(),
          attribute:
            kind === "radio"
              ? null
              : kind === "yesno"
                ? "aria-pressed"
                : "aria-checked",
        }))
      )
        throw Error("Selection was not committed");
    } else if (kind === "checkbox" || kind === "custom-checkbox") {
      if (typeof value !== "boolean")
        throw Error("Checkbox answer must be boolean");
      if (!(await writeChecked(node, value, { canProceed })))
        throw Error("Checkbox change was not committed");
    } else if (kind === "select-multiple" && !node.matches("select")) {
      if (
        !Array.isArray(value) ||
        new Set(value).size !== value.length ||
        value.some(
          (item) => !row.public.options.some((option) => option.value === item),
        )
      )
        throw Error("Answer must match existing option values");
      const desired = new Set(value);
      const valid = () =>
        JobsPageActions.live(canProceed) &&
        visible(node) &&
        !node.disabled &&
        group.every(
          (other) =>
            other.isConnected && node.contains(other) && visible(other),
        );
      if (
        !valid() ||
        group.some(
          (other) =>
            checkboxChecked(other) !== desired.has(id(other)) &&
            (other.disabled || other.getAttribute("aria-disabled") === "true"),
        )
      )
        throw Error("Option is disabled or changed");
      for (const other of group) {
        if (!valid()) throw Error("Checkbox group changed while answering");
        if (checkboxChecked(other) !== desired.has(id(other))) {
          if (other.disabled || other.getAttribute("aria-disabled") === "true")
            throw Error("Option is disabled");
          if (
            !(await writeChecked(other, desired.has(id(other)), {
              canProceed: valid,
            }))
          )
            throw Error("Checkbox change was not committed");
        }
      }
      const committed = () =>
        valid() &&
        group.every(
          (other) => checkboxChecked(other) === desired.has(id(other)),
        );
      if (
        !committed() &&
        !(await JobsDOMWait?.until(committed, {
          root: node,
          timeout: 1200,
        }))
      )
        throw Error("Selection was not committed");
    } else if (kind.startsWith("select-")) {
      const values = node.multiple ? value : [value];
      if (
        !Array.isArray(values) ||
        values.some(
          (item) => !row.public.options.some((option) => option.value === item),
        )
      )
        throw Error("Answer must match existing option values");
      if (!writeSelect(node, values, { input: false }))
        throw Error("Selection was not committed");
      const actual = Array.from(node.selectedOptions).map(
        (option) => option.value,
      );
      if (
        actual.length !== values.length ||
        values.some((item) => !actual.includes(item))
      )
        throw Error("Selection was not committed");
    } else {
      if (typeof value !== "string" || !value.trim())
        throw Error("Text answer is empty");
      await writeTextAnswer(row, value, canProceed);
    }
    const after = read(row) || replacement(row);
    if (after?.public.invalid) throw Error("Field still fails validation");
    controlNote(
      "auto_control_result",
      node,
      JSON.stringify({
        component: row.public.component,
        completion: after?.public.completion || "detached",
      }),
    );
  }
  async function writeTextAnswer(row, value, canProceed) {
    const { node } = row;
    const previous = node.value,
      scope = root(),
      url = doc.location.href;
    const phone = platform.phoneInput && node.matches(platform.phoneInput);
    let wrote = false,
      edited = false;
    const onEdit = (event) => {
      if (event.isTrusted) edited = true;
    };
    const current = () =>
      !edited && doc.location.href === url && root() === scope && canProceed();
    node.addEventListener("input", onEdit, true);
    node.addEventListener("change", onEdit, true);
    try {
      const written = await writeText(node, value, {
        canProceed: current,
        onWritten: () => {
          wrote = true;
        },
        // A phone mask can add punctuation, never change the dialled number.
        matchesValue: phone
          ? (actual, expected) =>
              actual === expected ||
              (/\d/.test(expected) &&
                actual.replace(/[\s().-]/g, "") ===
                  expected.replace(/[\s().-]/g, ""))
          : undefined,
      });
      const after = read(row) || replacement(row);
      if (after?.public.invalid) {
        // Restore only an unchanged value written by this attempt. A new
        // element, a site-normalized value or an operator edit is not ours.
        if (
          wrote &&
          // A server error can persist after correcting a malformed URL
          // default. Keep reporting it, but don't put the prose back.
          !(
            row.public.invalid &&
            node.autocomplete === "url" &&
            previous === node.defaultValue &&
            /\s/.test(previous.trim()) &&
            previous.includes("@") &&
            /linkedin\.com\/in\//i.test(previous) &&
            /^https?:\/\//i.test(value) &&
            URL.canParse(value)
          ) &&
          previous !== value &&
          node.value === value &&
          after.node === node &&
          after.public.question === row.public.question &&
          plainText(node) &&
          JobsPageActions.live(current)
        ) {
          const restored = await writeText(node, previous, {
            canProceed: current,
          });
          if (!restored)
            throw Error(
              "Field still fails validation; previous value could not be restored",
            );
        }
        throw Error("Field still fails validation");
      }
      // Some frameworks replace the input after writing. Read the unique
      // replacement for commit, but never restore into it.
      if (!written && (after?.node === node || after?.node.value !== value))
        throw Error("Input value was not committed");
    } finally {
      node.removeEventListener("input", onEdit, true);
      node.removeEventListener("change", onEdit, true);
    }
  }

  return { applyValue, validateRow };
}
