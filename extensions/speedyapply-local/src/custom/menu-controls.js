import { waitForPopupClose } from "./option-popup.js";
import { visibleInTree as visible } from "./control-visibility.js";
import { text, normalizedText as normalize } from "./field-context.js";
import {
  createOptionCache,
  optionLabels,
  linkedAutocomplete,
} from "./option-catalog.js";
import { controlNote } from "./control-observations.js";
import { JobsPageActions } from "./page-actions.js";
import { waitWhileCurrent } from "./dom-wait.js";
import { writeText } from "./control-writes.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { nativeValidationError } from "./completion-issues.js";

// Menu-backed controls (ADP, BambooHR, Dayforce, Select2). Every caller shares one
// operation: a unique exact candidate and an actual committed value, never
// editable search text.
const pending = new WeakMap();
const bambooSelector =
  '[data-menu-id]:is([aria-haspopup="true"],[aria-haspopup="listbox"])';
const fabricListbox = (node) =>
  node.matches('[data-menu-id][aria-haspopup="listbox"]');
const select2Selector = '.select2-selection--single[role="combobox"]';
function select2Backing(node) {
  if (!node?.matches?.(select2Selector)) return null;
  const select = node.closest(".select2-container")?.previousElementSibling;
  return select?.matches("select.select2-hidden-accessible") && !select.multiple
    ? select
    : null;
}
function kind(node) {
  if (!node?.matches) return null;
  if (select2Backing(node)) return "select2-menu";
  if (node.matches(bambooSelector) && node.matches('button,[role="button"]'))
    return "bamboo-menu";
  if (
    node.matches("div.input-container") &&
    !node.querySelector(linkedAutocomplete) &&
    // ADP also uses input-container for native text fields. Some older
    // menu triggers have no input at all until they are opened.
    (!node.querySelector('input:not([type="hidden"]),textarea,select') ||
      node.matches('[role="combobox"],[aria-haspopup]') ||
      node.querySelector(
        '[role="combobox"],[aria-haspopup],[aria-autocomplete],[role="listbox"]',
      )) &&
    (node.closest(".personal-step-container,.applicationvsid-main-container") ||
      /(^|\.)adp\.com$/.test(node.ownerDocument.location.hostname))
  )
    return "adp-menu";
  if (
    node.matches('input[role="combobox"]') &&
    (node.hasAttribute("aria-controls") || node.hasAttribute("aria-owns")) &&
    !node.closest("div.input-container") &&
    (node.closest(".ant-select") ||
      (node.id.startsWith("jobPostingApplication_") &&
        !node.matches(linkedAutocomplete)))
  )
    return "dayforce-menu";
  return null;
}
const isControl = (node) => !!kind(node);
function find(scope = document) {
  return [
    scope,
    ...scope.querySelectorAll(
      bambooSelector +
        ',div.input-container,input[role="combobox"],' +
        select2Selector,
    ),
  ].filter((node) => isControl(node) && visible(node));
}
function host(node, type = kind(node)) {
  if (type === "select2-menu") return node.closest(".select2-container");
  if (type === "dayforce-menu") return node.closest(".ant-select") || node;
  if (type === "adp-menu") return node;
  return node.closest('[class*="multiSelect"]') || node.parentElement;
}
function backing(node) {
  if (node.matches(select2Selector)) return select2Backing(node);
  let scope = host(node);
  for (
    let depth = 0;
    scope && depth < 3 && !scope.matches("form,body");
    depth++, scope = scope.parentElement
  ) {
    const selects = [...scope.querySelectorAll("select")];
    if (selects.some((select) => visible(select))) break;
    const triggers = find(scope);
    if (selects.length === 1 && triggers.length === 1 && triggers[0] === node)
      return selects[0];
    if (selects.length > 1 || triggers.length > 1) break;
  }
  return null;
}
function question(node) {
  const doc = node.ownerDocument;
  const native = backing(node);
  if (kind(node) === "bamboo-menu" && native?.labels?.length)
    return text([...native.labels].map((label) => label.textContent).join(" "));
  if (kind(node) === "select2-menu") {
    // Select2 labels its trigger with the current selection/placeholder.
    // The original select owns the question and native constraints.
    const textOnly = (element) => {
      const copy = element?.cloneNode(true);
      copy
        ?.querySelectorAll("input,select,textarea,.select2-container")
        .forEach((child) => child.remove());
      return text(copy?.textContent);
    };
    const labelled = (element) =>
      text(
        (element.getAttribute("aria-labelledby") || "")
          .split(/\s+/)
          .map((id) => textOnly(doc.getElementById(id)))
          .join(" ") ||
          element.getAttribute("aria-label") ||
          [...(element.labels || [])].map(textOnly).join(" "),
      );
    return text(
      JobsPlatformConfig.detect(doc).question?.(native, false, {
        doc,
        textOnly,
        labelled,
      }) || labelled(native),
    );
  }
  const linked = text(node.getAttribute("aria-labelledby"))
    .split(" ")
    .filter(Boolean)
    .map((id) => doc.getElementById(id)?.textContent || "")
    .join(" ");
  const input = node.matches("input")
    ? node
    : node.querySelector('input:not([type="hidden"])');
  const direct =
    linked ||
    node.getAttribute("aria-label") ||
    [...(native?.labels || []), ...(input?.labels || [])]
      .map((label) => label.textContent)
      .join(" ");
  if (direct) return text(direct);
  const field =
    node.closest(
      ".ant-form-item,.form-field,.field,[data-field],.form-group",
    ) || host(node)?.parentElement;
  return text(
    field?.querySelector('label,legend,[class*="label"]')?.textContent,
  );
}
function linkedMenu(node, type = kind(node)) {
  const owner =
    type === "adp-menu"
      ? node.querySelector("[aria-controls],[aria-owns]") || node
      : node;
  const ids = text(
    type === "bamboo-menu"
      ? owner.getAttribute("data-menu-id")
      : owner.getAttribute("aria-owns") || owner.getAttribute("aria-controls"),
  )
    .split(" ")
    .filter(Boolean);
  const menus = ids
    .map((id) => node.ownerDocument.getElementById(id))
    .filter(Boolean);
  return menus.length === 1 ? menus[0] : null;
}
const menuNodes = (doc) =>
  [...doc.querySelectorAll('[role="listbox"],[role="menu"]')].filter(visible);
function menuFor(node, type, before) {
  const linked = linkedMenu(node, type);
  if (linked) return linked;
  if (type !== "adp-menu") return null;
  const contained = [...node.querySelectorAll('[role="listbox"]')].filter(
    visible,
  );
  if (contained.length === 1) return contained[0];
  const opened = menuNodes(node.ownerDocument).filter(
    (menu) => !before?.has(menu),
  );
  return opened.length === 1 ? opened[0] : null;
}
function committed(node) {
  const native = backing(node);
  if (native && !native.multiple) {
    const selected = native.selectedOptions[0];
    return {
      value:
        native.value && !["-1", "-999"].includes(native.value)
          ? text(selected?.label) ||
            text(node.querySelector(".fab-SelectToggle__content")?.textContent)
          : "",
      readable: true,
    };
  }
  const box = host(node),
    marker = box?.querySelector(
      '.select__single-value,[class*="singleValue"],.single-value,.ant-select-selection-item,[data-selected-label]',
    );
  if (marker) {
    // Ant Select may render a short selected label while its linked menu
    // retains the full option identity. Read the explicit selection, never
    // the active (keyboard-highlighted) option or a shared label prefix.
    const selected = box.matches(".ant-select")
      ? [
          ...(linkedMenu(node)?.querySelectorAll(
            '[role="option"][aria-selected="true"]',
          ) || []),
        ]
      : [];
    return {
      value: text(
        selected.length === 1 && text(marker.textContent)
          ? selected[0].textContent
          : marker.getAttribute("data-selected-label") || marker.textContent,
      ),
      readable: true,
    };
  }
  const display = node.matches("input[readonly]")
    ? node
    : box?.querySelector('input[readonly]:not([type="hidden"])');
  if (display) return { value: text(display.value), readable: true };
  // Ant Select leaves its editable input empty after selection; its separate
  // selection-item is the committed label. The absence of that item is empty.
  if (box?.matches(".ant-select")) return { value: "", readable: true };
  return { value: "", readable: false };
}
const value = (node) => committed(node).value;
const { cachedOptions, rememberOptions } = createOptionCache(question, host);
function antFormLabel(node, box) {
  if (!box?.matches(".ant-select")) return null;
  const field = node.closest(".ant-form-item");
  if (!field) return null;
  const compact = box.closest(".ant-space-compact");
  const labels = [...field.querySelectorAll(".ant-form-item-label label")];
  return (
    labels.find(
      (label) =>
        label.closest(".ant-form-item") === field &&
        (label.control === node ||
          (label.control &&
            compact?.contains(label.control) &&
            compact.querySelectorAll(".ant-select").length === 1)),
    ) || null
  );
}
function describe(node) {
  const type = kind(node);
  if (!type) return null;
  const native = backing(node),
    box = host(node),
    menu = linkedMenu(node),
    label = question(node),
    formLabel = antFormLabel(node, box),
    status = committed(node);
  const attempted = pending.get(node);
  if (
    attempted?.question === label &&
    status.readable &&
    status.value &&
    (normalize(status.value) === normalize(attempted.answer) ||
      status.value !== attempted.previous)
  )
    pending.delete(node);
  const group = [
    ...new Set(
      [
        node,
        native,
        ...(box?.querySelectorAll('input,select,[role="combobox"]') || []),
        menu,
        ...(menu?.querySelectorAll('[role="option"],[role="menuitem"]') || []),
      ].filter(Boolean),
    ),
  ];
  const required =
    group.some(
      (item) => item.required || item.getAttribute("aria-required") === "true",
    ) ||
    formLabel?.classList.contains("ant-form-item-required") === true ||
    /\*\s*$/.test(label);
  const requiredKnown =
    required ||
    !!native ||
    !!formLabel ||
    group.some((item) => item.hasAttribute("aria-required")) ||
    /\boptional\b/i.test(label);
  const disabled =
    !!node.disabled ||
    !!native?.disabled ||
    node.getAttribute("aria-disabled") === "true" ||
    !!node.closest(".ant-select-disabled");
  return {
    type: "combobox",
    component: type,
    question: label,
    value: status.value,
    readable: status.readable,
    group,
    required,
    requiredKnown,
    disabled,
    invalid: group.some(
      (item) =>
        item.getAttribute("aria-invalid") === "true" ||
        nativeValidationError(
          item,
          !status.value || (item !== native && item.matches("input")),
        ),
    ),
    supported: !!label && !disabled,
    options: cachedOptions(node),
    commitState:
      pending.get(node)?.question === label
        ? "unconfirmed"
        : status.value
          ? "confirmed"
          : status.readable
            ? "empty"
            : "unknown",
  };
}
function mouse(node) {
  const view = node.ownerDocument.defaultView;
  for (const type of ["mouseover", "mousedown", "mouseup", "click"])
    JobsPageActions.dispatch(
      node,
      new view.MouseEvent(type, { bubbles: true, cancelable: true, view }),
    );
}
function press(node, key) {
  const view = node.ownerDocument.defaultView;
  for (const type of ["keydown", "keypress", "keyup"])
    JobsPageActions.dispatch(
      node,
      new view.KeyboardEvent(type, {
        key,
        code: key,
        keyCode: key === "Enter" ? 13 : 27,
        which: key === "Enter" ? 13 : 27,
        bubbles: true,
        cancelable: true,
      }),
    );
}
function menuOperation(node, type, canProceed) {
  canProceed = JobsPageActions.guard(canProceed);
  const url = node.ownerDocument.location.href,
    label = question(node),
    box = host(node),
    native = backing(node),
    previous = value(node),
    before = new Set(menuNodes(node.ownerDocument));
  const owner = node.querySelector?.("[aria-controls],[aria-owns]") || node;
  const link =
    owner.getAttribute("data-menu-id") ||
    owner.getAttribute("aria-owns") ||
    owner.getAttribute("aria-controls");
  let edited = false,
    sending = false;
  const edit = (event) => {
    if (event.isTrusted && !sending) edited = true;
  };
  node.addEventListener("input", edit);
  native?.addEventListener("change", edit);
  const active = () =>
    JobsPageActions.live(canProceed) &&
    !edited &&
    node.isConnected &&
    node.ownerDocument.location.href === url &&
    question(node) === label &&
    host(node) === box &&
    backing(node) === native &&
    visible(node) &&
    !node.disabled &&
    !native?.disabled &&
    node.getAttribute("aria-disabled") !== "true" &&
    (!link ||
      (owner.getAttribute("data-menu-id") ||
        owner.getAttribute("aria-owns") ||
        owner.getAttribute("aria-controls")) === link);
  // Option discovery must not overwrite intervening edits. After a click
  // we expect the value to change, but still check the same field and page.
  const unchanged = () => active() && value(node) === previous;
  function perform(action) {
    sending = true;
    try {
      return action();
    } finally {
      sending = false;
    }
  }
  return {
    previous,
    active,
    unchanged,
    perform,
    async options(query) {
      if (!(await open(node, type, query, unchanged, before, perform)))
        return [];
      return candidates(node, type, before, unchanged);
    },
    async close() {
      try {
        await closeOpenedMenu(node, type, before, unchanged);
      } finally {
        node.removeEventListener("input", edit);
        native?.removeEventListener("change", edit);
      }
    },
  };
}
// Fabric distinguishes pointer clicks (detail 1) from keyboard clicks
// (detail 0). The latter depend on which trigger currently owns focus.
function toggleFabricListbox(node) {
  const view = node.ownerDocument.defaultView;
  JobsPageActions.dispatch(
    node,
    new view.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      detail: 1,
      view,
    }),
  );
}
// Each menu kind's opener: Bamboo opens on Enter once focused (its handler
// attaches after focus, so an Enter that opens nothing is pressed once more),
// Dayforce types the search term, others are clicked.
async function open(node, type, query, current, before, perform) {
  if (!current()) return false;
  if (type === "select2-menu") {
    if (node.getAttribute("aria-expanded") !== "true")
      perform(() => press(node, "Enter"));
  } else if (fabricListbox(node)) {
    if (node.getAttribute("aria-expanded") !== "true")
      perform(() => toggleFabricListbox(node));
  } else if (type === "bamboo-menu") {
    perform(() => node.focus());
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      perform(() => press(node, "Enter"));
      if (
        await waitWhileCurrent(
          node.ownerDocument,
          () => visible(menuFor(node, type, before)) || null,
          current,
          400,
        )
      )
        break;
    }
  } else if (
    type === "dayforce-menu" &&
    !node.hasAttribute("readonly") &&
    query != null
  )
    await perform(() =>
      writeText(node, String(query), {
        blur: false,
        keyboard: true,
        click: true,
        canProceed: current,
      }),
    );
  else perform(() => mouse(node));
  return current();
}
// In a background tab Fabric can leave the open portal in its initial
// visibility:hidden layout state. Only accept that inherited visibility
// for the expanded trigger's own listbox, never a collapsed or stale menu.
function menuVisible(node, item) {
  if (!item) return false;
  if (visible(item)) return true;
  if (
    !node.ownerDocument.hidden ||
    !fabricListbox(node) ||
    node.getAttribute("aria-expanded") !== "true" ||
    item.closest('[hidden],[inert],[aria-hidden="true"]')
  )
    return false;
  const menu = linkedMenu(node);
  const vessel = menu?.closest(".fab-MenuVessel");
  const portal = vessel?.parentElement;
  if (
    !menu?.matches('[role="listbox"]') ||
    node.getAttribute("aria-controls") !== menu.id ||
    vessel?.getAttribute("data-menu-id") !== menu.id ||
    !menu.contains(item) ||
    portal?.style.visibility !== "hidden" ||
    !visible(portal.parentElement)
  )
    return false;
  for (let el = item; el !== portal; el = el.parentElement)
    if (el.style.visibility === "hidden") return false;
  return item.checkVisibility?.({ visibilityProperty: false }) === true;
}
function candidateNodes(menu, type, node) {
  if (!menu) return [];
  const selector =
    type === "select2-menu"
      ? ".select2-results__option[aria-selected]"
      : type === "bamboo-menu"
        ? '[role="menuitem"],[role="option"]'
        : type === "dayforce-menu"
          ? '[role="option"]'
          : menu.querySelector('[role="option"],li')
            ? '[role="option"],li'
            : "div";
  return [...menu.querySelectorAll(selector)].filter(
    (option) =>
      menuVisible(node, option) &&
      option.getAttribute("aria-disabled") !== "true" &&
      !option.disabled &&
      text(option.textContent),
  );
}
async function candidates(node, type, before, current) {
  return (
    (await waitWhileCurrent(
      node.ownerDocument,
      () => {
        const popup = menuFor(node, type, before);
        if (!menuVisible(node, popup)) return null;
        const found = candidateNodes(popup, type, node);
        return found.length ? found : null;
      },
      current,
      5000,
    )) || []
  );
}
async function closeOpenedMenu(node, type, before, current) {
  if (!current()) return;
  const popup = menuFor(node, type, before);
  if (before.has(popup)) return;
  if (fabricListbox(node)) {
    if (node.getAttribute("aria-expanded") === "true") {
      toggleFabricListbox(node);
      await waitWhileCurrent(
        node.ownerDocument,
        () => node.getAttribute("aria-expanded") !== "true",
        current,
        5000,
      );
    }
  } else press(node, "Escape");
  // A trigger can collapse before its menu finishes animating out.
  await waitForPopupClose(node, current, () => visible(popup));
}
// One transaction: open the menu (a search types its term), read its
// options, let the caller's rule pick one label, click that option in the
// same open menu and verify the commit. Options are listed and searched once.
async function chooseFrom(
  node,
  pickLabel,
  {
    canProceed = /** @type {() => boolean} */ (() => true),
    replace = false,
    query,
  } = /** @type {{canProceed?: () => boolean, replace?: boolean, query?: string}} */ ({}),
) {
  const type = kind(node);
  if (!node || !type || typeof pickLabel !== "function") return null;
  const op = menuOperation(node, type, canProceed);
  try {
    if (!op.unchanged() || (op.previous && !replace)) return null;
    const found = await op.options(query);
    if (!op.unchanged()) return null;
    const labels = optionLabels(found);
    rememberOptions(node, labels);
    const label = labels.length ? pickLabel(labels) : null;
    const matches = label
      ? found.filter((option) => text(option.textContent) === label)
      : [];
    if (
      matches.length !== 1 ||
      !op.unchanged() ||
      !menuVisible(node, matches[0])
    )
      return null;
    const option = matches[0],
      expected = text(option.textContent);
    controlNote("option_clicked", node, expected);
    await op.perform(async () => {
      if (type === "adp-menu" || type === "select2-menu") mouse(option);
      else JobsPageActions.click(option);
    });
    const accepted = await waitWhileCurrent(
      node.ownerDocument,
      () =>
        committed(node).readable &&
        normalize(value(node)) === normalize(expected),
      op.active,
      1500,
    );
    if (accepted) {
      pending.delete(node);
      controlNote("option_verified", node, expected);
      return node;
    }
    pending.set(node, {
      question: question(node),
      answer: expected,
      previous: op.previous,
    });
    controlNote("option_unconfirmed", node, expected);
    return null;
  } finally {
    await op.close();
  }
}
async function readOptions(
  node,
  canProceed = /** @type {() => boolean} */ (() => true),
  { answer } = /** @type {{answer?: string}} */ ({}),
) {
  const type = kind(node);
  if (!type) return [];
  const op = menuOperation(node, type, canProceed);
  try {
    const found = await op.options(answer);
    return op.unchanged() ? rememberOptions(node, optionLabels(found)) : [];
  } finally {
    await op.close();
  }
}
export const JobsMenuControls = {
  find,
  isControl,
  describe,
  value,
  cachedOptions,
  readOptions,
  chooseFrom,
};
