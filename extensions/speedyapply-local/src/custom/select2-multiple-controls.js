import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsPlatformConfig } from "./platform-config.js";
export var JobsSelect2MultipleControls;
let initialized = false;
export function initializeSelect2MultipleControls() {
  if (initialized) return;
  initialized = true;
  const selector = '.select2-selection--multiple[role="combobox"]';
  const text = (value) =>
    String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  const cache = new WeakMap();
  function backing(node) {
    const native =
      node?.matches?.(selector) &&
      node.closest(".select2-container")?.previousElementSibling;
    return native?.matches?.("select.select2-hidden-accessible[multiple]")
      ? native
      : null;
  }
  function menu(node) {
    const ids = [
      ...new Set(
        [node, ...node.querySelectorAll("[aria-controls],[aria-owns]")]
          .flatMap((owner) =>
            (
              owner.getAttribute("aria-controls") ||
              owner.getAttribute("aria-owns") ||
              ""
            ).split(/\s+/),
          )
          .filter(Boolean),
      ),
    ];
    const menus = ids
      .map((id) => node.ownerDocument.getElementById(id))
      .filter((found) => found?.matches(".select2-results__options"));
    return menus.length === 1 ? menus[0] : null;
  }
  const value = (node) =>
    [...(backing(node)?.selectedOptions || [])]
      .map((option) => text(option.label))
      .filter(Boolean);
  function describe(node) {
    const native = backing(node);
    if (!native) return null;
    const labelled = (element) =>
      [...(element.labels || [])]
        .map((label) => text(label.textContent))
        .join(" ");
    const question =
      JobsPlatformConfig.detect(node.ownerDocument).question?.(native, false, {
        textOnly: (element) => text(element?.textContent),
        labelled,
        doc: node.ownerDocument,
      }) || labelled(native);
    return {
      type: "select-multiple",
      component: "select2-multiple",
      question,
      value: value(node),
      group: [
        node,
        native,
        ...node.querySelectorAll("input"),
        menu(node),
      ].filter(Boolean),
      required:
        native.required || node.getAttribute("aria-required") === "true",
      requiredKnown: true,
      readable: true,
      supported: !!question,
      disabled:
        native.disabled || node.getAttribute("aria-disabled") === "true",
      invalid:
        native.getAttribute("aria-invalid") === "true" ||
        node.getAttribute("aria-invalid") === "true",
      options: cache.get(node),
    };
  }
  function key(node, key) {
    const view = node.ownerDocument.defaultView;
    JobsPageActions.dispatch(
      node,
      new view.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
        code: key,
        keyCode: key === "Enter" ? 13 : 27,
        which: key === "Enter" ? 13 : 27,
      }),
    );
  }
  function context(node, canProceed) {
    canProceed = JobsPageActions.guard(canProceed);
    const native = backing(node),
      url = node.ownerDocument.location.href,
      question = describe(node)?.question;
    let edited = false;
    const edit = (event) => {
      if (event.isTrusted) edited = true;
    };
    node.addEventListener("keydown", edit);
    node.addEventListener("input", edit);
    return {
      current: () =>
        JobsPageActions.live(canProceed) &&
        !edited &&
        node.isConnected &&
        backing(node) === native &&
        node.ownerDocument.location.href === url &&
        describe(node)?.question === question &&
        !describe(node).disabled &&
        !node.closest('[hidden],[inert],[aria-hidden="true"]'),
      close: () => {
        node.removeEventListener("keydown", edit);
        node.removeEventListener("input", edit);
      },
    };
  }
  async function candidates(node, query, current) {
    if (!current()) return [];
    if (node.getAttribute("aria-expanded") !== "true") key(node, "Enter");
    const input = node.querySelector("input.select2-search__field");
    if (input && query != null && input.value !== String(query))
      await JobsControlFields.writeText(input, String(query), {
        blur: false,
        canProceed: current,
      });
    const found = await JobsDOMWait.until(
      () => {
        if (!current()) return [];
        const popup = menu(node);
        if (!popup || popup.querySelector(".loading-results")) return null;
        const rows = [
          ...popup.querySelectorAll(".select2-results__option[aria-selected]"),
        ].filter(
          (option) =>
            option.getAttribute("aria-disabled") !== "true" &&
            !option.closest('[hidden],[aria-hidden="true"]') &&
            text(option.textContent),
        );
        return rows.length || popup.querySelector(".select2-results__message")
          ? rows
          : null;
      },
      { root: node.ownerDocument, timeout: 5000 },
    );
    return current() ? found || [] : [];
  }
  async function readOptions(
    node,
    canProceed = () => true,
    { query = undefined } = {},
  ) {
    const life = context(node, canProceed);
    try {
      const found = await candidates(node, query, life.current);
      const labels = found.map((option) => text(option.textContent));
      if (new Set(labels).size !== labels.length) return [];
      const options = labels.map((label) => ({ value: label, label }));
      if (life.current()) cache.set(node, options);
      return options;
    } finally {
      if (life.current()) key(node, "Escape");
      life.close();
    }
  }
  async function chooseFrom(
    node,
    pick,
    {
      canProceed = () => true,
      replace = false,
      append = false,
      query = undefined,
      optionSpec = undefined,
    } = {},
  ) {
    const life = context(node, canProceed),
      initial = value(node);
    const same = (a, b) =>
      a.length === b.length && a.every((item) => b.includes(item));
    let expected = initial;
    const current = () => life.current() && same(value(node), expected);
    try {
      if (!current() || (initial.length && !replace && !append)) return null;
      const queries = optionSpec?.selections?.map(
        (item) => item.query ?? item.answer ?? item.tiers?.[0]?.[0],
      ) || [query];
      const labels = new Set(initial);
      for (const term of queries)
        for (const option of await candidates(node, term, current))
          labels.add(text(option.textContent));
      if (!current()) return null;
      const selected = pick([...labels]);
      if (selected == null) return null;
      const desired = [
        ...new Set([...(append ? initial : []), ...[selected].flat()]),
      ];
      // No observed removal affordance: never claim success with unwanted tags.
      if (initial.some((label) => !desired.includes(label))) return null;
      for (const label of desired) {
        if (expected.includes(label)) continue;
        const options = await candidates(node, label, current);
        const matches = options.filter(
          (option) => text(option.textContent) === label,
        );
        if (matches.length !== 1 || !current()) return null;
        const previous = expected;
        expected = [...expected, label];
        const option = matches[0],
          view = node.ownerDocument.defaultView;
        JobsPageActions.dispatch(
          option,
          new view.MouseEvent("mouseup", {
            bubbles: true,
            cancelable: true,
            view,
          }),
        );
        await JobsDOMWait.until(
          () => !life.current() || !same(value(node), previous),
          { root: node.ownerDocument, timeout: 1500 },
        );
        if (!current()) return null;
      }
      return current() && same(value(node), desired) ? node : null;
    } finally {
      if (life.current()) key(node, "Escape");
      life.close();
    }
  }
  JobsSelect2MultipleControls = Object.freeze({
    find: (scope) =>
      [...scope.querySelectorAll(selector)].filter((node) => backing(node)),
    isControl: (node) => !!backing(node),
    multiple: (node) => !!backing(node),
    describe,
    value,
    readOptions,
    chooseFrom,
  });
}
