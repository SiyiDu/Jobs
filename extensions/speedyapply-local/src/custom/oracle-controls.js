import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";
import { JobsControlFields } from "./control-fields.js";
import { oracleHost } from "./oracle-site.js";

export var JobsOracleControls;
export var JobsOraclePhoneControls;
let initialized = false;
export function initializeOracleControls() {
  if (initialized) return;
  initialized = true;
  // Oracle Recruiting Candidate Experience cx-select grids. One writer is used
  // by the adapter, saved answers, AI supplementation and remote gap repairs.
  (() => {
    const text = (value) =>
      String(value ?? "")
        .replace(/\s+/g, " ")
        .trim();
    const normal = (value) => text(value).normalize("NFKC").toLowerCase();
    const records = new WeakMap();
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
      if (!popup?.isConnected || popup.closest('[hidden],[aria-hidden="true"]'))
        return true;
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
      const current = () =>
        JobsPageActions.live(canProceed) && node.isConnected;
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
      return closed();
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
    // Remote searches: their list is filled by typing a term.
    const remote = (node) =>
      /\bgetOptions\s*:/.test(
        node
          .closest(".cx-select-container")
          ?.parentElement?.getAttribute("data-bind") || "",
      ) ||
      ["educationalEstablishment", "city", "postalCode", "skills"].includes(
        node.name,
      );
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
          entry.dirty = true;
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
        .filter((e) => e.label);
    }
    function value(node) {
      if (multiple(node)) return selections(node);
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
      let question = text(
        label?.textContent || node.getAttribute("aria-label"),
      );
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
          !node.disabled &&
          !node.readOnly &&
          (!multiple(node) || !!pillList(node)),
        readable: true,
        options: record(node).options,
        component: multiple(node) ? "oracle-multi-select" : "oracle-grid",
        ...(record(node).dirty && text(node.value) && !value(node)
          ? { commitState: "unconfirmed" }
          : {}),
      };
    }
    async function open(node, canProceed, allowEmpty = false) {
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
          node.focus();
          if (node.getAttribute("aria-expanded") !== "true")
            JobsPageActions.click(node);
        }
      }
      const ready = await JobsDOMWait.until(
        () =>
          !current() ||
          (node.getAttribute("aria-expanded") === "true" &&
            list(node) &&
            list(node).getAttribute("aria-busy") !== "true" &&
            // Fixed catalogs mount their empty grid before rendering its cells.
            // Remote catalogs may stay empty until a search term is entered.
            (allowEmpty || options(node).length > 0)),
        // Oracle may schedule list rendering behind a throttled background
        // timer. A DOM mutation still resolves this wait immediately.
        {
          root: node.ownerDocument,
          timeout: node.ownerDocument.hidden && toggle(node) ? 65000 : 5000,
        },
      );
      return !!ready && current();
    }
    // Observe the response to this query, not a guessed debounce duration.
    async function search(node, term, canProceed, found) {
      const before = options(node),
        previousList = list(node);
      let busy = previousList?.getAttribute("aria-busy") === "true";
      const observe = () => {
        busy ||= list(node)?.getAttribute("aria-busy") === "true";
      };
      const observer = new node.ownerDocument.defaultView.MutationObserver(
        observe,
      );
      observer.observe(node.ownerDocument, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["aria-busy"],
      });
      try {
        if (
          !(await JobsControlFields.writeText(node, text(term), {
            canProceed,
            blur: false,
          }))
        )
          return false;
        return !!(await JobsDOMWait.until(
          () => {
            observe();
            const current = options(node);
            const changed =
              list(node) !== previousList ||
              current.length !== before.length ||
              current.some(
                (option, index) =>
                  option.node !== before[index]?.node ||
                  option.label !== before[index]?.label,
              );
            return (
              JobsPageActions.live(canProceed) &&
              node.value === text(term) &&
              list(node)?.getAttribute("aria-busy") !== "true" &&
              (changed || busy) &&
              found()
            );
          },
          { root: node.ownerDocument, timeout: 5000 },
        ));
      } finally {
        observer.disconnect();
      }
    }
    // A remote search reads the results of its term; the search text is cleared afterwards.
    async function readOptions(
      node,
      canProceed = /** @type {() => boolean} */ (() => true),
      { answer } = /** @type {{answer?: string}} */ ({}),
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      const searchable =
        remote(node) &&
        !node.matches(".cx-select-input--auto-suggest") &&
        !!text(answer);
      const wasOpen = node.getAttribute("aria-expanded") === "true";
      let found = [],
        dismissed = wasOpen;
      try {
        if (!(await open(node, canProceed, searchable))) return [];
        const labels = () =>
          options(node).map(({ value, label }) => ({ value, label }));
        if (searchable) {
          try {
            const ready = await search(
              node,
              answer,
              canProceed,
              () => options(node).length > 0,
            );
            if (ready) found = labels();
          } finally {
            if (
              JobsPageActions.live(canProceed) &&
              node.value &&
              !record(node).committedValue
            )
              await JobsControlFields.writeText(node, "", {
                canProceed,
                blur: false,
              });
          }
        } else found = labels();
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
      node.blur();
      const committed = await JobsDOMWait.until(
        () =>
          JobsPageActions.live(canProceed) &&
          node.isConnected &&
          node.getAttribute("aria-expanded") !== "true" &&
          normal(node.value) === normal(committedText(node, chosen.label)) &&
          !invalid(node) &&
          (datePart(node) ||
            owner(node)?.classList.contains("input-row--filled")),
        { root: node.ownerDocument, timeout: 3000 },
      );
      if (committed) {
        record(node).dirty = false;
        record(node).committedValue = committedText(node, chosen.label);
        record(node).options = [{ value: chosen.value, label: chosen.label }];
      }
      return !!committed;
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
      } = /** @type {{canProceed?: () => boolean, query?: string}} */ ({}),
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      if (typeof pickLabel !== "function") return null;
      if (node.matches(".cx-select-input--auto-suggest")) {
        const label = pickLabel([text(query)]);
        if (!label) return null;
        const result = await JobsControlFields.writeText(node, label, {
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
      const searchable = remote(node) && !!text(query);
      const wasOpen = node.getAttribute("aria-expanded") === "true";
      try {
        if (!(await open(node, canProceed, searchable))) return null;
        const pickFrom = () => {
          const found = options(node),
            label = found.length
              ? pickLabel(found.map((option) => option.label))
              : null,
            same = label
              ? found.filter((option) => option.label === label)
              : [];
          return same.length === 1 ? same[0] : null;
        };
        let chosen = pickFrom();
        if (!chosen && searchable) {
          const ready = await search(
            node,
            query,
            canProceed,
            // The opening request can return its default catalog after typing.
            // Keep waiting for a selectable answer instead of ending the search
            // at the first nonempty (but unrelated) response.
            () => !!pickFrom(),
          );
          chosen = ready ? pickFrom() : null;
          if (!chosen) {
            if (
              JobsPageActions.live(canProceed) &&
              node.value &&
              !record(node).committedValue
            )
              await JobsControlFields.writeText(node, "", {
                canProceed,
                blur: false,
              });
            return null;
          }
        }
        if (!chosen) return null;
        return (await commit(node, chosen, canProceed)) ? node : null;
      } finally {
        if (!wasOpen) await close(node, canProceed);
      }
    }
    function metadata(node) {
      if (!oracleHost(node.ownerDocument.location.hostname)) return null;
      const box = owner(node),
        label = box?.querySelector(".input-row__label");
      if (!box) return null;
      return {
        question: text(label?.textContent),
        required: !!label?.classList.contains("input-row__label--required"),
        invalid: box.classList.contains("input-row--invalid"),
        signature:
          node.getAttribute("name") === "fullName" &&
          !!node.closest('[role="region"][aria-label*="Signature"]'),
      };
    }
    function phonePrefix(row) {
      const prefix = row.querySelector(
        '.phone-row__prefix input.cx-select-input[role="combobox"][id^="country-codes-"]',
      );
      if (!prefix || prefix.getAttribute("aria-expanded") !== "false")
        return null;
      const reset = prefix.ownerDocument.getElementById(
        prefix.id + "-reset-button",
      );
      return row.contains(reset) &&
        /^\+\d{1,3}(?: \(.+\))?$/.test(text(prefix.value))
        ? text(prefix.value)
        : null;
    }
    async function choosePhone(node, pick, { canProceed = () => true } = {}) {
      canProceed = JobsPageActions.guard(canProceed);
      const answer = pick(),
        row = node.closest(".phone-row"),
        previous = node.value;
      if (typeof answer !== "string" || !answer.trim()) return null;
      const current = () =>
        JobsPageActions.live(canProceed) &&
        node.isConnected &&
        row.contains(node);
      const ready = () => current() && node.value === previous;
      // Oracle renders a default prefix asynchronously. Selecting it this way
      // does not revalidate a number that was written while the prefix was empty.
      await JobsDOMWait.until(() => !ready() || phonePrefix(row), {
        root: row,
        timeout: 5000,
        interval: 100,
      });
      const prefix = phonePrefix(row);
      if (!prefix || !ready()) return null;
      const comparable = (value) => value.replace(/[\s()-]/g, "");
      return JobsControlFields.writeText(node, answer, {
        canProceed: () => current() && phonePrefix(row) === prefix,
        // Oracle can add parentheses, spaces and a hyphen as it commits a number.
        matchesValue: (actual, expected) =>
          comparable(actual) === comparable(expected),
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
      if (
        !current() ||
        (expected.length && !settings.replace && !settings.append)
      )
        return null;
      const wasOpen = node.getAttribute("aria-expanded") === "true";
      try {
        if (!(await open(node, current))) return null;
        const catalog = options(node).map((item) => item.label);
        const picked = pick([...new Set([...expected, ...catalog])]);
        if (picked == null) return null;
        const desired = [
          ...new Set([
            ...(settings.append ? expected : []),
            ...[picked].flat(),
          ]),
        ];
        if (
          !desired.length ||
          expected.some((label) => !desired.includes(label))
        )
          return null;
        const additions = desired.filter((label) => !expected.includes(label));
        if (
          additions.some(
            (label) => catalog.filter((item) => item === label).length !== 1,
          )
        )
          return null;
        for (const label of additions) {
          if (
            !(await open(node, current)) ||
            !current() ||
            !same(selections(node), expected)
          )
            return null;
          const matches = options(node).filter(
            (option) => option.label === label,
          );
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
    JobsOracleControls = {
      isControl,
      find,
      describe,
      value,
      multiple,
      readOptions,
      cachedOptions: (node) => record(node).options,
      chooseFrom,
      metadata,
    };
    JobsOraclePhoneControls = {
      isControl: isPhone,
      facts: (node) => ({
        value: node.value,
        supported: !node.disabled && !node.readOnly,
        readable: true,
      }),
      chooseFrom: choosePhone,
    };
  })();
}
