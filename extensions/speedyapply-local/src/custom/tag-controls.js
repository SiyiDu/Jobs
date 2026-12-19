import { JobsPageActions } from "./page-actions.js";
import { controlNote, performControlAction } from "./control-observations.js";
import { writeText } from "./control-writes.js";
import { JobsDOMWait } from "./dom-wait.js";

export var JobsTagControls;
let initialized = false;
export function initializeTagControls() {
  if (initialized) return;
  initialized = true;
  // Seek and UltiPro skill lists, and react-tagsinput boxes (Paylocity) where
  // Enter turns the typed text into a tag. Page adapters own opening/saving;
  // adding a tag and reading its actual entry are shared with AI and remote operations.
  (() => {
    const states = new WeakMap();
    const text = (value) =>
      String(value ?? "")
        .replace(/\s+/g, " ")
        .trim();
    const lower = (value) => text(value).toLowerCase();
    const single = (node, selector) => {
      const matches = node.querySelectorAll(selector);
      return matches.length === 1 ? matches[0] : null;
    };
    const seekDrawer = '[data-automation$="-form-drawer"]';
    const ultiPanel = "div[aria-expanded]";
    function info(node) {
      if (!node?.matches) return null;
      const doc = node.ownerDocument,
        host = doc.location.hostname;
      if (
        node.matches(".react-tagsinput") &&
        node.querySelector("input.react-tagsinput-input")
      )
        return {
          kind: "react-tagsinput",
          input: node.querySelector("input.react-tagsinput-input"),
          list: node,
          tags: ".react-tagsinput-tag",
          enter: true,
          editing: true,
        };
      if (/(^|\.)seek\.com\.au$/.test(host)) {
        if (node.matches(seekDrawer)) {
          const input = single(node, 'input[data-automation$="-tags-input"]');
          const add = single(
            node,
            '[data-automation^="add-"][data-automation$="-button"]',
          );
          const list = single(node, '[data-testid^="added-"] ul');
          if (input && add && list)
            return { kind: "seek", input, add, list, editing: true };
        }
        // The read-only summary has no editor; the adapter owns opening it.
        if (
          node.matches('[data-automation="skill-section"]') &&
          !doc.querySelector('[data-automation="skills-form-drawer"]')
        )
          return {
            kind: "seek",
            list: node.querySelector("ul"),
            editing: false,
          };
      }
      if (/(^|\.)ultipro\.(com|ca)$/.test(host) && node.matches(ultiPanel)) {
        const list = single(node, "ul.listtype");
        const input = single(
          node,
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
        );
        const add = single(node, '[data-automation="item-add-button"]');
        const heading = text(
          node.previousElementSibling?.querySelector("h2")?.textContent,
        );
        const editing = node.getAttribute("aria-expanded") === "true";
        // Other panels (e.g. employment history) have the same summary list.
        // Only adopt an editor with a single tag input and its own Add button.
        if (
          list &&
          ((editing && input && add) ||
            (!editing && /^skills\b/i.test(heading)))
        )
          return { kind: "ultipro", input, add, list, editing, heading };
      }
      return null;
    }
    const isControl = (node) => !!info(node);
    function find(scope) {
      if (!scope) return [];
      const host = (scope.ownerDocument || scope).location.hostname;
      const selectors = [".react-tagsinput"];
      if (/(^|\.)seek\.com\.au$/.test(host))
        selectors.push(seekDrawer, '[data-automation="skill-section"]');
      if (/(^|\.)ultipro\.(com|ca)$/.test(host)) selectors.push(ultiPanel);
      const nodes = [...scope.querySelectorAll(selectors.join(","))];
      if (isControl(scope)) nodes.unshift(scope);
      return [...new Set(nodes.filter(isControl))];
    }
    function label(item) {
      const copy = item.cloneNode(true);
      copy
        .querySelectorAll('button,svg,input,[aria-hidden="true"]')
        .forEach((node) => node.remove());
      return text(copy.textContent);
    }
    function value(node) {
      const details = info(node);
      return [
        ...(details?.list?.querySelectorAll(details.tags || ":scope > li") ||
          []),
      ]
        .map(label)
        .filter(Boolean);
    }
    function record(node) {
      if (!states.has(node)) {
        const entry = { revision: 0, writing: 0 };
        node.addEventListener("input", () => {
          if (!entry.writing) {
            entry.revision++;
            entry.query = undefined;
            entry.pending = [];
          }
        });
        states.set(node, entry);
      }
      return states.get(node);
    }
    function describe(node) {
      const details = info(node);
      if (!details) return null;
      const entry = record(node),
        controls = [node, details.input].filter(Boolean);
      const selected = value(node);
      entry.pending = (entry.pending || []).filter(
        (attempt) =>
          attempt.input === details.input &&
          attempt.url === node.ownerDocument.location.href &&
          !selected.some((label) => lower(label) === lower(attempt.answer)),
      );
      const required = controls.some(
        (item) =>
          item.hasAttribute("required") ||
          item.getAttribute("aria-required") === "true",
      );
      const requiredKnown =
        required ||
        controls.some((item) => item.getAttribute("aria-required") === "false");
      const disabled = controls.some(
        (item) =>
          item.disabled || item.getAttribute("aria-disabled") === "true",
      );
      return {
        type: "select-multiple",
        component: details.kind + "-tags",
        question:
          text(node.getAttribute("aria-label")) ||
          (details.kind === "react-tagsinput" &&
            text(
              node.parentElement?.querySelector(":scope > label")?.textContent,
            )) ||
          details.heading ||
          text(node.querySelector("h2")?.textContent) ||
          text(details.input?.getAttribute("aria-label")) ||
          (details.kind === "seek" &&
            text(
              node.ownerDocument.querySelector(
                '[data-automation="skill-section"] h2',
              )?.textContent,
            )) ||
          "",
        value: selected,
        required,
        requiredKnown,
        readable: !!details.list,
        supported: !!(
          details.editing &&
          details.input &&
          (details.add || details.enter)
        ),
        disabled,
        invalid: controls.some(
          (item) => item.getAttribute("aria-invalid") === "true",
        ),
        commitState:
          entry.pending.length ||
          (details.input?.value && details.input.value !== entry.query)
            ? "unconfirmed"
            : undefined,
        group: [node, details.input, details.add].filter(Boolean),
        options: cachedOptions(node),
      };
    }
    function cachedOptions(node) {
      return states.get(node)?.options;
    }
    async function readOptions(
      node,
      canProceed = /** @type {() => boolean} */ (() => true),
      context = {},
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      if (!JobsPageActions.live(canProceed) || !info(node)) return [];
      const existing = value(node),
        supplied = Array.isArray(context.answers) ? context.answers : [];
      // These are free-text tags. Only actual tags and the rule's answers (the
      // Profile skills) are offered as candidates; there is no invented dropdown menu.
      const labels = [
        ...new Set(
          [...existing, ...supplied]
            .filter((item) => typeof item === "string" && text(item))
            .map(text),
        ),
      ];
      const options = labels.map((label) => ({ value: label, label }));
      record(node).options = options;
      return options;
    }
    function click(node) {
      if (!node) return null;
      const run = () => {
        JobsPageActions.click(node);
        return node;
      };
      return performControlAction("click", () => node, run);
    }
    function press(input, key) {
      const run = () => {
        for (const type of ["keydown", "keypress", "keyup"])
          input.dispatchEvent(
            new input.ownerDocument.defaultView.KeyboardEvent(type, {
              key,
              code: key,
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            }),
          );
        return input;
      };
      return performControlAction("key", () => input, run);
    }
    function write(input, answer, entry, current, blur = true) {
      entry.writing++;
      const run = () =>
        writeText(input, answer, {
          keyboard: true,
          click: true,
          // A box that turns text into a tag on blur clears it there; Enter commits instead.
          blur,
          canProceed: current,
        });
      const result = performControlAction("text", () => input, run);
      entry.query = input?.value;
      return Promise.resolve(result).finally(() => {
        entry.writing--;
      });
    }
    async function add(
      node,
      answer,
      {
        canProceed = /** @type {() => boolean} */ (() => true),
        timeout = 3000,
      } = {},
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      const details = info(node);
      if (
        !details?.editing ||
        !details.input ||
        !(details.add || details.enter)
      )
        return null;
      const entry = record(node),
        doc = node.ownerDocument,
        url = doc.location.href,
        revision = ++entry.revision;
      const current = () =>
        JobsPageActions.live(canProceed) &&
        node.isConnected &&
        info(node)?.input === details.input &&
        entry.revision === revision &&
        doc.location.href === url &&
        !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
        !details.input.disabled &&
        details.input.getAttribute("aria-disabled") !== "true" &&
        (!details.add ||
          (!details.add.disabled &&
            details.add.getAttribute("aria-disabled") !== "true"));
      if (!current()) return null;
      const matches = () =>
        value(node).some((label) => lower(label) === lower(answer));
      if (
        !(await write(details.input, answer, entry, current, !details.enter)) ||
        !current()
      )
        return null;
      entry.writing++;
      try {
        if (details.add) click(details.add);
        else press(details.input, "Enter");
      } finally {
        entry.writing--;
      }
      if (!matches())
        (entry.pending ||= []).push({ input: details.input, url, answer });
      const accepted = await JobsDOMWait.until(
        () => (current() ? matches() : { cancelled: true }),
        { root: doc, timeout },
      );
      if (!accepted || accepted.cancelled || !current()) return null;
      controlNote("auto_tag_committed", node, details.kind);
      return { added: true, node };
    }
    async function chooseUntraced(
      node,
      answers,
      {
        canProceed = /** @type {() => boolean} */ (() => true),
        replace = false,
        timeout = 3000,
      } = /** @type {{canProceed?: () => boolean, replace?: boolean, timeout?: number}} */ ({}),
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      if (
        !Array.isArray(answers) ||
        answers.some((answer) => typeof answer !== "string" || !text(answer)) ||
        new Set(answers.map(lower)).size !== answers.length ||
        !JobsPageActions.live(canProceed)
      )
        return null;
      const details = info(node);
      if (
        !details?.editing ||
        !details.list ||
        !details.input ||
        !(details.add || details.enter)
      )
        return null;
      const existing = value(node),
        desired = answers.map(text);
      if (describe(node).commitState === "unconfirmed" && !replace) return null;
      // Removal controls have not been observed; refuse requests requiring any
      // deletion instead of silently retaining extra tags or guessing remove UI.
      if (
        existing.some(
          (item) => !desired.some((answer) => lower(answer) === lower(item)),
        )
      )
        return null;
      for (const answer of desired)
        if (!value(node).some((item) => lower(item) === lower(answer))) {
          if (!(await add(node, answer, { canProceed, timeout }))) return null;
        }
      const actual = value(node);
      return JobsPageActions.live(canProceed) &&
        actual.length === desired.length &&
        actual.every((item) =>
          desired.some((answer) => lower(item) === lower(answer)),
        ) &&
        !describe(node).invalid
        ? node
        : null;
    }
    // Free-text tags: the rule's answer is its own option. It is offered as the
    // only candidate and added when the rule accepts it.

    // Every entrance (a binding, a known answer, AI, remote review)
    // ends here: record what was asked and what the control holds afterwards.

    // The only public component transaction. Selection belongs to the caller;
    // this component exposes page facts, commits the selection and reads it back.
    async function chooseFrom(node, pick, options = {}) {
      const answers = options.optionSpec?.selections?.map(
        (item) => item.answer ?? item.tiers[0]?.[0],
      ) || [options.query];
      const available = await readOptions(node, options.canProceed, {
        answers,
      });
      const selected = pick(available.map((item) => item.label));
      if (selected == null) return null;
      const desired = options.append
        ? [...new Set([...value(node), ...[selected].flat()])]
        : [selected].flat();
      return chooseUntraced(node, desired, options);
    }
    JobsTagControls = Object.freeze({
      find,
      isControl,
      describe,
      value,
      cachedOptions,
      readOptions,
      chooseFrom,
      multiple: isControl,
    });
  })();
}
