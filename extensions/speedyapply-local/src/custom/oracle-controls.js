import { text, normalizedText as normal } from "./field-context.js";
import { controlNote } from "./control-observations.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";
import { writeText } from "./control-writes.js";
import { oracleHost } from "./oracle-site.js";

// Oracle Recruiting Candidate Experience cx-select grids. One writer is used
// by the adapter, saved answers, AI supplementation and remote gap repairs.
const records = new WeakMap();
// Only a finite menu can describe more than the current search.
const unmatched = new WeakMap();
const dismissedSearch = (node) =>
  !node.value && node.getAttribute("aria-expanded") !== "true"
    ? unmatched.get(node)
    : undefined;
const optionSelector = '[role="gridcell"],[role="option"]';
const selector =
  'input:is(.cx-select-input,.cx-multi-select-input)[role="combobox"]';
const isControl = (node) =>
  !!node?.matches?.(selector) &&
  oracleHost(node.ownerDocument.location.hostname);
const owner = (node) => node.closest(".input-row");
const multiple = (node) => node.matches(".cx-multi-select-input");
const pillList = (node) =>
  owner(node)?.querySelector(".cx-multi-select-pill__values");
function selections(node) {
  return [...(pillList(node)?.children || [])]
    .map((item) => {
      const copy = item.cloneNode(true);
      copy
        .querySelectorAll('button,svg,[aria-hidden="true"]')
        .forEach((child) => child.remove());
      return text(copy.textContent);
    })
    .filter(Boolean);
}
const isPhone = (node) =>
  !!node?.matches?.('.phone-row input.phone-row__input[type="tel"]') &&
  oracleHost(node.ownerDocument.location.hostname) &&
  !!node.closest(".phone-row").querySelector(".phone-row__prefix");
const list = (node) =>
  node.ownerDocument.getElementById(node.getAttribute("aria-controls"));
const datePart = (node) => /^(month|year)-/.test(node.id);
function pickerButton(node, suffix) {
  const button = node.ownerDocument.getElementById(node.id + suffix);
  return button?.matches("button") &&
    node.closest(".cx-select-container")?.contains(button)
    ? button
    : null;
}
function toggle(node) {
  const target = node.getAttribute("aria-controls");
  if (!target) return null;
  const buttons = [
    ...(owner(node)?.querySelectorAll("button[aria-controls]") || []),
  ].filter((button) => button.getAttribute("aria-controls") === target);
  return buttons.length === 1 ? buttons[0] : null;
}
function popupHidden(popup) {
  // aria-hidden can precede the end of the visible closing transition.
  if (!popup?.isConnected || popup.closest("[hidden]")) return true;
  if (popup.checkVisibility)
    return !popup.checkVisibility({ visibilityProperty: true });
  const style = popup.ownerDocument.defaultView.getComputedStyle(popup);
  return style.display === "none" || style.visibility === "hidden";
}
async function close(node, canProceed) {
  const openedList = list(node);
  const closed = () =>
    node.getAttribute("aria-expanded") !== "true" &&
    popupHidden(openedList) &&
    popupHidden(list(node));
  const current = () => JobsPageActions.live(canProceed) && node.isConnected;
  const wait = () =>
    JobsDOMWait.until(() => !current() || closed(), {
      root: node.ownerDocument,
      timeout: 750,
    });
  if (!current() || closed()) return closed();
  const button = toggle(node);
  if (
    button &&
    node.getAttribute("aria-expanded") === "true" &&
    JobsPageActions.click(button)
  )
    await wait();
  if (current() && !closed()) {
    const view = node.ownerDocument.defaultView;
    JobsPageActions.dispatch(
      node,
      new view.KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    if (current() && !closed()) node.blur();
    await wait();
  }
  const done = closed();
  if (!done && current())
    controlNote("auto_popup_still_open", node, "oracle-grid");
  return done;
}
function invalid(node) {
  const box = owner(node);
  if (box?.classList.contains("input-row--invalid")) return true;
  if (node.getAttribute("aria-invalid") !== "true") return false;
  // The inner React picker can retain its old invalid flag after the
  // form model accepts the selection and removes its validation message.
  return !(
    box?.classList.contains("input-row--filled") &&
    text(node.value) &&
    node.getAttribute("aria-expanded") === "false" &&
    pickerButton(node, "-reset-button") &&
    !box.querySelector(".input-row__validation") &&
    node.validity?.valid &&
    !node.hasAttribute("aria-errormessage") &&
    node
      .getAttribute("aria-describedby")
      ?.split(/\s+/)
      .includes(node.id + "-error") &&
    !node.ownerDocument.getElementById(node.id + "-error")
  );
}
// Use the picker declaration first. Older CX grids expose only their
// popup: a suggestion, an empty search or a truncated page of results.
function canSearch(node, popup, count) {
  if (datePart(node) || node.matches(".cx-select-input--auto-suggest"))
    return false;
  const mode = node.getAttribute("aria-autocomplete");
  if (mode === "none") return false;
  if (mode === "list" || mode === "both") return true;
  const container = node.closest(".cx-select-container");
  for (const element of [node, container, container?.parentElement]) {
    const binding = element?.getAttribute("data-bind") || "";
    if (/\bgetOptions\s*:/.test(binding)) return true;
    if (/\boptions\s*:/.test(binding)) return false;
  }
  // Unmarked CX listboxes support filtering. A populated legacy grid
  // normally holds a finite menu. Oracle caps the initial page at 500.
  return (
    popup.getAttribute("role") === "listbox" ||
    count <= 1 ||
    count >= 500 ||
    Number(popup.getAttribute("aria-rowcount")) > count ||
    Number(
      popup.querySelector("[aria-setsize]")?.getAttribute("aria-setsize"),
    ) > count
  );
}
function committedText(node, label) {
  // Geography options include their ancestors; the model retains only
  // this level's value, including administrative levels such as county.
  return node.closest(".geo-hierarchy-form-element")
    ? text(label).split(",")[0].trim()
    : text(label);
}
function record(node) {
  if (!records.has(node)) {
    const entry = { dirty: false, options: undefined };
    records.set(node, entry);
    node.addEventListener("input", () => {
      unmatched.delete(node);
      entry.dirty = true;
      entry.customSkill = undefined;
      entry.options = undefined;
    });
    node.addEventListener("change", () => {
      if (!node.value) entry.dirty = false;
    });
    // User selection and adapter selection must commit the same state.
    if (!multiple(node))
      node.ownerDocument.addEventListener(
        "click",
        (event) => {
          const cell = event.target.closest?.(optionSelector);
          if (!cell || !list(node)?.contains(cell)) return;
          const selected = committedText(node, cell.textContent);
          setTimeout(() => {
            if (
              node.isConnected &&
              normal(node.value) === normal(selected) &&
              node.getAttribute("aria-expanded") !== "true"
            ) {
              entry.dirty = false;
              entry.committedValue = selected;
              entry.options = [{ value: selected, label: selected }];
            }
          }, 100);
        },
        true,
      );
  }
  return records.get(node);
}
function find(root) {
  return [...root.querySelectorAll(selector)].filter(isControl);
}
// CX can preselect an instruction as a real option (filled row + Reset).
// Match complete picker instructions, never standalone answers like
// "Other", "Not listed", "None" or an employer/school containing "Select".
function instruction(label) {
  const line = text(label)
    .replace(/\s+/g, " ")
    .replace(/[.…:]+$/, "")
    .trim();
  return (
    /^(?:please )?(?:enter|type|add|specify) (?:your |the |a |an )?[\p{L}][\p{L} /&'-]{0,58} if (?:it is |it's )?not (?:listed|found|available|in the list)$/iu.test(
      line,
    ) ||
    /^(?:please )?(?:(?:select|choose)(?: (?:one|an option|a value|from the list))?|start typing to (?:search|see suggestions)|type to search)$/i.test(
      line,
    )
  );
}
const isDefault = (node) =>
  isControl(node) && !multiple(node) && instruction(node.value);
function options(node) {
  return [...(list(node)?.querySelectorAll(optionSelector) || [])]
    .filter(
      (e) =>
        !e.closest(
          '[hidden],[aria-hidden="true"],[aria-disabled="true"],[disabled]',
        ),
    )
    .map((e) => ({
      node: e,
      value: text(e.textContent),
      label: text(e.textContent),
    }))
    .filter((e) => e.label && e.label !== "null" && !instruction(e.label));
}
// Some Skills editors offer free text as a single literal "null" row.
// It is never clickable. A status, stale menu or unrelated result is not
// permission to turn an ordinary lookup into a free-text answer.
function customSkillRow(node) {
  if (node.name !== "skills") return null;
  const popup = list(node);
  if (!popup?.matches("[role=listbox][aria-busy=false]") || popupHidden(popup))
    return null;
  const rows = popup.querySelectorAll(optionSelector);
  return rows.length === 1 &&
    rows[0].matches("[role=option].cx-select__list-item") &&
    !rows[0].closest(
      "[hidden],[aria-hidden=true],[aria-disabled=true],[disabled]",
    ) &&
    text(rows[0].textContent) === "null"
    ? rows[0]
    : null;
}
function retainedSkill(node, label) {
  return (
    label &&
    node.value === label &&
    !invalid(node) &&
    node.getAttribute("aria-expanded") === "false" &&
    popupHidden(list(node)) &&
    pickerButton(node, "-reset-button")
  );
}
function value(node) {
  if (multiple(node)) return selections(node);
  if (isDefault(node)) return "";
  const state = record(node);
  if (
    node.matches(".cx-select-input--auto-suggest") &&
    node.getAttribute("aria-invalid") !== "true" &&
    owner(node)?.classList.contains("input-row--filled")
  )
    return text(node.value);
  const selected = options(node).find(
    (option) =>
      option.node.getAttribute("aria-selected") === "true" &&
      normal(committedText(node, option.label)) === normal(node.value),
  );
  if (selected) {
    state.dirty = false;
    state.committedValue = committedText(node, selected.label);
  }
  if (state.dirty) return "";
  if (retainedSkill(node, state.customSkill)) return state.customSkill;
  // Oracle's filled class belongs to the model, unlike temporary search text.
  return owner(node)?.classList.contains("input-row--filled") ||
    (datePart(node) &&
      ((normal(state.committedValue) &&
        normal(state.committedValue) === normal(node.value)) ||
        (node.getAttribute("aria-expanded") === "false" &&
          pickerButton(node, "-reset-button"))))
    ? text(node.value)
    : "";
}
function describe(node) {
  const box = owner(node),
    label = box?.querySelector(".input-row__label");
  let question = text(label?.textContent || node.getAttribute("aria-label"));
  const part = node.id.match(/^(month|year)-/i)?.[1];
  if (part) question += " " + part;
  if (node.id.startsWith("country-codes-")) question = "Phone country code";
  const region = node.closest('[role="region"]');
  const answerContext =
    node.closest(".geo-hierarchy-form-element") &&
    ["city", "postalCode"].includes(node.name)
      ? {
          geography: {
            kind: node.name,
            state: region?.querySelector('[name="region2"]')?.value || "",
            city: region?.querySelector('[name="city"]')?.value || "",
          },
        }
      : undefined;
  return {
    answerContext,
    type: multiple(node) ? "select-multiple" : "combobox",
    question,
    value: value(node),
    group: [node],
    required:
      node.getAttribute("aria-required") === "true" ||
      !!label?.classList.contains("input-row__label--required"),
    requiredKnown: !!box || node.hasAttribute("aria-required"),
    invalid: invalid(node),
    supported:
      !node.disabled && !node.readOnly && (!multiple(node) || !!pillList(node)),
    readable: true,
    options: record(node).options,
    component: multiple(node) ? "oracle-multi-select" : "oracle-grid",
    ...(record(node).dirty && text(node.value) && !value(node)
      ? { commitState: "unconfirmed" }
      : {}),
  };
}
async function open(node, canProceed, term = "") {
  canProceed = JobsPageActions.guard(canProceed);
  const current = () =>
    JobsPageActions.live(canProceed) &&
    node.isConnected &&
    !node.disabled &&
    !node.readOnly;
  if (!current()) return false;
  record(node);
  if (node.getAttribute("aria-expanded") !== "true") {
    const button = toggle(node);
    if (button) JobsPageActions.click(button);
    else {
      node.focus({ preventScroll: true });
      if (node.getAttribute("aria-expanded") !== "true")
        JobsPageActions.click(node);
    }
  }
  // A search-only CX picker can create its listbox on the first input.
  // A toggle or an existing catalog must still be inspected before typing.
  if (
    current() &&
    text(term) &&
    !list(node) &&
    !toggle(node) &&
    node.ownerDocument.activeElement === node &&
    (!node.value || isDefault(node)) &&
    node.matches(
      'input.cx-select-input:is([name=skills],[name=educationalEstablishment])[aria-controls$="-listbox"]:not([aria-autocomplete=none])',
    )
  )
    return { searchable: true };
  const ready = await JobsDOMWait.until(
    () => {
      if (!current()) return true;
      const popup = list(node);
      if (
        node.getAttribute("aria-expanded") !== "true" ||
        !popup ||
        popup.getAttribute("aria-busy") === "true"
      )
        return false;
      const count = options(node).length;
      const searchable = !!text(term) && canSearch(node, popup, count);
      return (count || searchable) && { searchable };
    },
    // Oracle may schedule list rendering behind a throttled background
    // timer. A DOM mutation still resolves this wait immediately.
    {
      root: node.ownerDocument,
      timeout: node.ownerDocument.hidden && toggle(node) ? 65000 : 5000,
    },
  );
  return current() && ready && ready !== true ? ready : null;
}
// Observe the response to this query, not a guessed debounce duration.
async function search(node, term, canProceed, found) {
  const before = options(node),
    previousList = list(node),
    previousCustom = customSkillRow(node),
    previousRole = previousList?.getAttribute("role"),
    skill = node.name === "skills";
  let busy = previousList?.getAttribute("aria-busy") === "true";
  const observe = () => {
    busy ||= list(node)?.getAttribute("aria-busy") === "true";
  };
  const observer = new node.ownerDocument.defaultView.MutationObserver(observe);
  observer.observe(node.ownerDocument, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["aria-busy"],
  });
  try {
    if (
      !(await writeText(node, text(term), {
        canProceed,
        blur: false,
        change: !skill,
        waitForRender: !skill,
      }))
    )
      return false;
    // A CX remote catalog can detach the initial grid while replacing
    // its 500-row page. Stop on a changed query, blur or takeover.
    const active = () =>
      JobsPageActions.live(canProceed) &&
      node.isConnected &&
      node.value === text(term) &&
      (node.getAttribute("aria-expanded") === "true" ||
        node.ownerDocument.activeElement === node);
    const ready = await JobsDOMWait.until(
      () => {
        if (!active()) return true;
        observe();
        const popup = list(node);
        if (
          node.getAttribute("aria-expanded") !== "true" ||
          !popup ||
          popup.getAttribute("aria-busy") === "true"
        )
          return false;
        const current = options(node);
        if (skill && !current.length) {
          const custom = customSkillRow(node);
          if (custom && (busy || custom !== previousCustom)) return true;
        }
        // A completed CX Skills query may replace the listbox with a
        // status message or return unrelated substring matches. Neither
        // needs to wait for a timeout. A default page alone proves nothing.
        if (skill && popup.getAttribute("role") === "status")
          return (
            /\b(?:no (?:results|matches)|0 matches)\b/i.test(
              text(popup.textContent),
            ) &&
            (busy || popup !== previousList || previousRole !== "status")
          );
        const labelsChanged =
          current.length !== before.length ||
          current.some(
            (option, index) => option.label !== before[index]?.label,
          );
        const changed =
          popup !== previousList ||
          labelsChanged ||
          current.some((option, index) => option.node !== before[index]?.node);
        return (
          ((changed || busy) && found()) ||
          (skill && busy && labelsChanged && current.length > 0)
        );
      },
      {
        root: node.ownerDocument,
        timeout:
          node.ownerDocument.hidden && (skill || before.length >= 500)
            ? 65000
            : 5000,
      },
    );
    return !!ready && active();
  } finally {
    observer.disconnect();
  }
}
async function clearQuery(node, term, canProceed) {
  if (
    JobsPageActions.live(canProceed) &&
    node.isConnected &&
    node.value === text(term) &&
    !record(node).committedValue
  )
    await writeText(node, "", {
      canProceed,
      blur: false,
      change: node.name !== "skills",
    });
}
function matchingLabels(items, term) {
  const target = normal(term);
  return items.filter((item) => normal(item.label) === target).length;
}
// Reuse an exact label from the open list. Only a missing label needs
// a fresh search, which must not return the unchanged default page.
async function readOptions(
  node,
  canProceed = /** @type {() => boolean} */ (() => true),
  { answer } = /** @type {{answer?: string}} */ ({}),
) {
  canProceed = JobsPageActions.guard(canProceed);
  const wasOpen = node.getAttribute("aria-expanded") === "true";
  let found = [],
    dismissed = wasOpen;
  try {
    const catalog = await open(node, canProceed, answer);
    if (!catalog) return [];
    const labels = () =>
      options(node).map(({ value, label }) => ({ value, label }));
    const visible = labels();
    if (catalog.searchable && !matchingLabels(visible, answer)) {
      try {
        const ready = await search(
          node,
          answer,
          canProceed,
          () => options(node).length > 0,
        );
        if (ready) found = labels();
      } finally {
        await clearQuery(node, answer, canProceed);
      }
    } else found = visible;
  } finally {
    if (!wasOpen) dismissed = await close(node, canProceed);
  }
  if (!JobsPageActions.live(canProceed) || !node.isConnected) return [];
  return (record(node).options = dismissed ? found : []);
}
// Click the chosen option and verify the field committed it. Oracle marks
// a date row filled only after BOTH parts are selected, so each part's click
// is verified on its own.
async function commit(node, chosen, canProceed) {
  if (
    !JobsPageActions.live(canProceed) ||
    !node.isConnected ||
    !list(node)?.contains(chosen.node) ||
    text(chosen.node.textContent) !== chosen.label ||
    !JobsPageActions.click(chosen.node)
  )
    return false;
  // The click is processed (the list closes or the value changes) before the field loses focus.
  await JobsDOMWait.until(
    () =>
      !JobsPageActions.live(canProceed) ||
      node.getAttribute("aria-expanded") !== "true" ||
      normal(node.value) === normal(committedText(node, chosen.label)),
    { root: node.ownerDocument, timeout: 1000 },
  );
  if (!JobsPageActions.live(canProceed) || !node.isConnected) return false;
  node.blur();
  const committed = await JobsDOMWait.until(
    () =>
      JobsPageActions.live(canProceed) &&
      node.isConnected &&
      node.getAttribute("aria-expanded") !== "true" &&
      normal(node.value) === normal(committedText(node, chosen.label)) &&
      !invalid(node) &&
      (datePart(node) || owner(node)?.classList.contains("input-row--filled")),
    { root: node.ownerDocument, timeout: 3000 },
  );
  if (committed) {
    record(node).dirty = false;
    record(node).committedValue = committedText(node, chosen.label);
    record(node).options = [{ value: chosen.value, label: chosen.label }];
  }
  return !!committed;
}
// Inspect a single live popup. A delayed default page after typing is
// not the search result until the caller can resolve the requested set.
async function findChoice(
  node,
  term,
  current,
  resolve,
  acceptCustom = undefined,
) {
  unmatched.delete(node);
  const catalog = await open(node, current, term);
  if (!catalog) return null;
  const visible = options(node);
  const initial = resolve(visible);
  if (initial || !catalog.searchable) {
    if (!initial && visible.length)
      unmatched.set(node, {
        kind: "finite",
        menu: visible.map((item) => item.label),
      });
    return initial;
  }
  // Retyping an ambiguous label cannot identify the intended record.
  if (matchingLabels(visible, term) > 1) return null;
  const pick = () => resolve(options(node));
  const ready = await search(node, term, current, () => !!pick());
  const found = ready ? pick() : null;
  if (!found) {
    const response = options(node);
    const popup = list(node);
    const ours =
      current() &&
      node.value === text(term) &&
      !record(node).committedValue &&
      node.getAttribute("aria-expanded") === "true" &&
      popup?.isConnected &&
      popup.getAttribute("aria-busy") !== "true";
    const changed =
      response.length !== visible.length ||
      response.some((item, i) => item.label !== visible[i]?.label);
    if (ready && ours && customSkillRow(node) && acceptCustom?.(term))
      return { customSkill: term };
    // Do not leave the initial page's option count on a failed query.
    if (ours && !ready && node.name === "skills") resolve([]);
    await clearQuery(node, term, current);
    if (ours && current() && !node.value) {
      if (node.name === "skills")
        unmatched.set(node, { kind: ready ? "filtered" : "unchanged" });
      else if (changed) unmatched.set(node, { kind: "filtered" });
    }
  }
  return found;
}
// One transaction: open once; a remote search with nothing the rule accepts
// types its term once. The rule picks among the listed options and that
// option is clicked in the same open list.
async function chooseOptions(
  node,
  pickLabel,
  {
    canProceed = /** @type {() => boolean} */ (() => true),
    query,
    optionSpec,
    acceptCustomValue,
  } = /** @type {{canProceed?: () => boolean, query?: string, optionSpec?: import('./control-types.js').ControlAnswerSpec, acceptCustomValue?: (value:string) => boolean}} */ ({}),
) {
  canProceed = JobsPageActions.guard(canProceed);
  if (typeof pickLabel !== "function") return null;
  if (node.matches(".cx-select-input--auto-suggest")) {
    const label = pickLabel([text(query)]);
    if (!label) return null;
    const result = await writeText(node, label, {
      canProceed,
    });
    // Some tenants apply the row's filled state after the focusout task.
    if (
      result &&
      (await JobsDOMWait.until(
        () =>
          JobsPageActions.live(canProceed) &&
          node.isConnected &&
          normal(value(node)) === normal(label),
        { root: owner(node), timeout: 2500 },
      ))
    ) {
      record(node).dirty = false;
      return node;
    }
    return null;
  }
  const wasOpen = node.getAttribute("aria-expanded") === "true";
  try {
    const chosen = await findChoice(
      node,
      query,
      canProceed,
      (found) => {
        const label =
          found.length || node.name === "skills"
            ? pickLabel(found.map((option) => option.label))
            : null;
        const same = label
          ? found.filter((option) => option.label === label)
          : [];
        return same.length === 1 ? same[0] : null;
      },
      optionSpec?.topic === "skill" ? acceptCustomValue : undefined,
    );
    if (!chosen) return null;
    if (chosen.customSkill) {
      // Blur commits the text to the editor only. The history writer still
      // has to click the local Save button and verify a new matching card.
      const label = chosen.customSkill;
      const live = () =>
        JobsPageActions.live(canProceed) &&
        node.isConnected &&
        !node.disabled &&
        !node.readOnly &&
        node.value === label;
      if (!live() || node.ownerDocument.activeElement !== node) return null;
      node.blur();
      await JobsDOMWait.until(() => !live() || retainedSkill(node, label), {
        root: node.ownerDocument,
        timeout: 2500,
      });
      if (!live() || !retainedSkill(node, label)) return null;
      record(node).dirty = false;
      record(node).customSkill = label;
      return node;
    }
    return (await commit(node, chosen, canProceed)) ? node : null;
  } finally {
    if (!wasOpen && !(await close(node, canProceed))) unmatched.delete(node);
  }
}
const prefixInput = (row) =>
  row.querySelector(
    '.phone-row__prefix input.cx-select-input[role="combobox"][id^="country-codes-"]',
  );
function selectedPrefix(prefix) {
  if (!prefix) return null;
  const reset = prefix.ownerDocument.getElementById(
    prefix.id + "-reset-button",
  );
  return prefix.closest(".phone-row").contains(reset) &&
    /^\+\d{1,3}(?: \(.+\))?$/.test(text(prefix.value))
    ? text(prefix.value)
    : null;
}
function phonePrefix(row) {
  const prefix = prefixInput(row);
  return prefix?.getAttribute("aria-expanded") === "false"
    ? selectedPrefix(prefix)
    : null;
}
// Use the same comparison for a restored CX number and post-write readback.
// A country prefix or a changed digit is never a display-only difference.
export function sameOraclePhone(actual, expected) {
  const comparable = (value) => String(value ?? "").replace(/[\s().-]/g, "");
  return /\d/.test(expected) && comparable(actual) === comparable(expected);
}
async function choosePhone(node, pick, { canProceed = () => true } = {}) {
  canProceed = JobsPageActions.guard(canProceed);
  const answer = pick(),
    row = node.closest(".phone-row"),
    previous = node.value;
  if (typeof answer !== "string" || !answer.trim()) return null;
  const current = () =>
    JobsPageActions.live(canProceed) && node.isConnected && row.contains(node);
  const ready = () => current() && node.value === previous;
  // A committed prefix can still have its grid open after a lookup.
  // Dismiss only an unattended grid. Never click a country or use the
  // search text as a selected prefix.
  const picker = prefixInput(row);
  const selected = selectedPrefix(picker);
  if (
    selected &&
    picker.getAttribute("aria-expanded") === "true" &&
    !picker
      .closest(".phone-row__prefix")
      .contains(node.ownerDocument.activeElement) &&
    !list(picker)?.contains(node.ownerDocument.activeElement)
  ) {
    if (
      !(await close(picker, () => ready() && prefixInput(row) === picker)) ||
      phonePrefix(row) !== selected
    )
      return null;
  }
  // Oracle renders a default prefix asynchronously. Selecting it this way
  // does not revalidate a number that was written while the prefix was empty.
  await JobsDOMWait.until(() => !ready() || phonePrefix(row), {
    root: row,
    timeout: 5000,
    interval: 100,
  });
  const prefix = phonePrefix(row);
  if (!prefix || !ready()) return null;
  return writeText(node, answer, {
    canProceed: () => current() && phonePrefix(row) === prefix,
    matchesValue: sameOraclePhone,
  });
}
// The only public component transaction. Selection belongs to the caller;
// this component exposes page facts, commits the selection and reads it back.
async function chooseFrom(node, pick, settings = {}) {
  if (!multiple(node)) return chooseOptions(node, pick, settings);
  const canProceed = JobsPageActions.guard(settings.canProceed),
    current = () =>
      JobsPageActions.live(canProceed) &&
      node.isConnected &&
      !!pillList(node) &&
      !node.disabled &&
      !node.readOnly;
  const same = (a, b) =>
    a.length === b.length && a.every((label) => b.includes(label));
  let expected = selections(node);
  if (!current() || (expected.length && !settings.replace && !settings.append))
    return null;
  const wasOpen = node.getAttribute("aria-expanded") === "true";
  try {
    const desired = await findChoice(node, settings.query, current, (found) => {
      const catalog = found.map((item) => item.label);
      const picked = pick([...new Set([...expected, ...catalog])]);
      if (picked == null) return null;
      const labels = [
        ...new Set([...(settings.append ? expected : []), ...[picked].flat()]),
      ];
      // Never add the first pill until the entire requested set can
      // be resolved, without removing any existing choice.
      if (
        !labels.length ||
        expected.some((label) => !labels.includes(label)) ||
        labels.some(
          (label) =>
            !expected.includes(label) &&
            catalog.filter((item) => item === label).length !== 1,
        )
      )
        return null;
      return labels;
    });
    if (!desired) return null;
    const additions = desired.filter((label) => !expected.includes(label));
    for (const label of additions) {
      if (
        (node.getAttribute("aria-expanded") !== "true" &&
          !(await open(node, current))) ||
        !current() ||
        !same(selections(node), expected)
      )
        return null;
      const matches = options(node).filter((option) => option.label === label);
      if (matches.length !== 1 || !JobsPageActions.click(matches[0].node))
        return null;
      expected = [...expected, label];
      await JobsDOMWait.until(
        () => !current() || same(selections(node), expected),
        { root: owner(node), timeout: 2500 },
      );
      if (!current() || !same(selections(node), expected)) return null;
    }
    return current() && same(selections(node), desired) ? node : null;
  } finally {
    if (!wasOpen) await close(node, current);
    if (current()) node.blur();
  }
}
export const JobsOracleControls = {
  isControl,
  isDefault,
  find,
  describe,
  value,
  multiple,
  readOptions,
  catalogMiss: (node) =>
    ["filtered", "finite"].includes(dismissedSearch(node)?.kind),
  dismissedSearch,
  cachedOptions: (node) => record(node).options,
  chooseFrom,
};
export const JobsOraclePhoneControls = {
  isControl: isPhone,
  facts: (node) => ({
    value: node.value,
    supported: !node.disabled && !node.readOnly,
    readable: true,
  }),
  chooseFrom: choosePhone,
};
