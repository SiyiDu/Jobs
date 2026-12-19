import {
  greenhouseEpicForm,
  greenhouseEpicPosting,
} from "./greenhouse-hosted-form.js";
import { catalogOptions } from "./option-catalog.js";
import { JobsPageActions } from "./page-actions.js";
import { writeText } from "./control-writes.js";
import { controlVisibility } from "./control-visibility.js";
import { JobsDOMWait } from "./dom-wait.js";
import { controlNote } from "./control-observations.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsOptionMatch } from "./option-match.js";
export var JobsGreenhouseControls;
let initialized = false;
export function initializeGreenhouseControls() {
  if (initialized) return;
  initialized = true;
  // Greenhouse's React Select search controls, including embedded job forms.
  // Reuse the common native input writer and bounded DOM wait used by Workday.
  (() => {
    const normalize = (value) =>
      String(value ?? "")
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[,\s\-–—]+/g, " ")
        .trim();
    // Older React Select renders its menu inside the control, without
    // aria-controls, listbox roles or a classNamePrefix.
    const inline = (node) => node?.closest(".dropdown-autocomplete");
    const container = (node) => node.closest(".select") || inline(node);
    const popupFor = (input) => {
      const box = inline(input);
      if (box) return box.querySelector('[class$="-menu"]');
      const popup = input.ownerDocument.getElementById(
        input.getAttribute("aria-controls"),
      );
      return popup?.getAttribute("role") === "listbox" ? popup : null;
    };
    const expanded = (input) =>
      input.getAttribute("aria-expanded") === "true" ||
      (!!inline(input) && !!popupFor(input));
    function optionsIn(input, popup, reader) {
      const selector = inline(input)
        ? '[id^="react-select-"][id*="-option-"][class$="-option"]'
        : '[role="option"]';
      return [...popup.querySelectorAll(selector)].filter(
        (node) =>
          reader.visible(node) && node.getAttribute("aria-disabled") !== "true",
      );
    }
    function optionLabel(node) {
      if (!node) return "";
      const text = node.textContent.trim();
      // A flag's SVG title repeats the country. Keep one name and present
      // the calling code in the shared phone picker's format.
      const flag = node
        .querySelector(".phone-country-flag title")
        ?.textContent?.trim();
      const code = text.match(/\+(\d{1,4})$/)?.[1];
      return flag && code ? `(+${code}) ${flag}` : text;
    }
    function isControl(node) {
      return (
        (!!node?.matches('input.select__input[role="combobox"]') &&
          !!node.closest(".select")) ||
        (!!node?.matches('input[aria-autocomplete="list"]') &&
          !!inline(node) &&
          greenhouseEpicPosting(node.ownerDocument.URL) &&
          !!node.closest(greenhouseEpicForm))
      );
    }
    // The education entry a school--N field belongs to (page structure).
    const educationIndex = (node) => {
      const index = node.id.match(/^school--(\d+)$/)?.[1];
      return index === undefined ? undefined : Number(index);
    };
    // Ask the actual control first. The same React Select can have a full
    // list, suggestions or no choices until the user types.
    const plan = (input, term) =>
      term && input.getAttribute("aria-autocomplete") !== "none"
        ? ["", term]
        : [""];
    const cache = new WeakMap();
    const committedLabels = new WeakMap();
    const watched = new WeakSet();
    const flagCode = (container) =>
      [...(container?.querySelector(".iti__flag")?.classList || [])].find(
        (name) => /^iti__[a-z]{2}$/.test(name),
      );
    const selection = (node) =>
      container(node)?.querySelector(
        '.select__single-value,[class$="-singleValue"]',
      );
    function rememberSelection(node, label) {
      committedLabels.set(node, {
        label,
        shown: selected(node),
        flag: flagCode(selection(node)),
        title: title(node),
        url: node.ownerDocument.location.href,
      });
      if (watched.has(node)) return;
      watched.add(node);
      // Compact displays may show only a dialing code. Keep the actual clicked
      // label only until a person edits or reopens this same control.
      for (const event of ["pointerdown", "keydown", "input", "change"])
        node.addEventListener(event, (entry) => {
          if (entry.isTrusted) committedLabels.delete(node);
        });
    }
    const supported = isControl;
    const multiple = (node) =>
      isControl(node) &&
      !!container(node).querySelector(".select__value-container--is-multi");
    const selected = (node) => optionLabel(selection(node));
    const value = (node) => {
      const pills = [
        ...container(node).querySelectorAll(".select__multi-value__label"),
      ]
        .map((item) => item.textContent.trim())
        .filter(Boolean);
      if (multiple(node) || pills.length) return pills;
      const remembered = committedLabels.get(node),
        shown = selected(node);
      return remembered &&
        remembered.shown === shown &&
        remembered.flag === flagCode(selection(node)) &&
        remembered.title === title(node) &&
        remembered.url === node.ownerDocument.location.href
        ? remembered.label
        : shown;
    };
    const title = (node) =>
      node
        .closest(".select,.field-group,.phone-country")
        ?.querySelector("label")?.textContent || "";
    const cachedOptions = (node) =>
      cache.get(node)?.title === title(node)
        ? cache.get(node).options
        : undefined;
    const press = (input, key) => {
      const view = input.ownerDocument.defaultView;
      // Greenhouse's controlled wrapper listens to keyup.code, while the inner
      // React Select listens to keydown.key. Both halves are required.
      for (const type of ["keydown", "keyup"])
        JobsPageActions.dispatch(
          input,
          new view.KeyboardEvent(type, {
            key,
            code: key,
            bubbles: true,
            cancelable: true,
          }),
        );
    };
    const open = (input) => {
      input.focus();
      // Preserve the original adapter's complete mouse sequence. The controlled
      // Greenhouse wrapper additionally requires keyup.code (below).
      if (!expanded(input))
        for (const type of ["mouseover", "mousedown", "mouseup", "click"])
          JobsPageActions.dispatch(
            input,
            new input.ownerDocument.defaultView.MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              view: input.ownerDocument.defaultView,
            }),
          );
      if (!expanded(input)) press(input, "ArrowDown");
    };
    const close = (input) => {
      if (expanded(input)) press(input, "Escape");
    };
    async function candidates(input, query, current, previous = "") {
      const doc = input.ownerDocument,
        reader = controlVisibility(doc);
      if (!current()) return [];
      const initial = query && popupFor(input);
      const before = initial
        ? optionsIn(input, initial, reader).map((node) => ({
            node,
            label: optionLabel(node),
          }))
        : [];
      if (
        query &&
        !(await writeText(input, query, {
          blur: false,
          canProceed: current,
        }))
      )
        return [];
      open(input);
      let empty = 0;
      const result = await JobsDOMWait.until(
        () => {
          if (
            !current() ||
            input.value !== query ||
            selected(input) !== previous
          )
            return [];
          const box = container(input);
          // A "No options" notice that stays (not the instant a menu opens before
          // its search starts) is a final empty result for this query, not a
          // reason to wait out the timeout.
          if (
            !box.querySelector(".select__menu-notice--loading") &&
            box.querySelector(".select__menu-notice--no-options")
          ) {
            empty ||= Date.now();
            return Date.now() - empty >= 150 ? [] : null;
          }
          empty = 0;
          const popup = popupFor(input);
          if (!popup || !reader.visible(popup)) return null;
          if (
            (popup.getAttribute("aria-multiselectable") === "true") !==
            multiple(input)
          )
            return [];
          if (
            box.querySelector(".select__menu-notice--loading") ||
            popup.getAttribute("aria-busy") === "true"
          )
            return null;
          const options = optionsIn(input, popup, reader);
          if (!query) return options;
          // Some async selects retain the previous menu while debouncing.
          if (
            options.length === before.length &&
            options.every(
              (node, i) =>
                node === before[i].node &&
                optionLabel(node) === before[i].label,
            )
          )
            return null;
          return options.length ? options : null;
        },
        { root: doc, timeout: 2500, interval: 100 },
      );
      controlNote(
        "auto_dropdown_observed",
        input,
        JSON.stringify({
          expanded: expanded(input),
          linkedPopup: !!popupFor(input),
          options: result?.length || 0,
          cancelled: !current(),
        }),
      );
      return current() ? result || [] : [];
    }
    async function readOptions(
      input,
      canProceed = /** @type {() => boolean} */ (() => true),
      {
        answer,
        optionSpec,
        browse = false,
      } = /** @type {{answer?: string, optionSpec?: import('./control-types.js').ControlAnswerSpec, browse?: boolean}} */ ({}),
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      if (
        !supported(input) ||
        selected(input) ||
        input.disabled ||
        input.readOnly
      )
        return [];
      const reader = controlVisibility(input.ownerDocument),
        url = input.ownerDocument.location.href;
      const current = () =>
        JobsPageActions.live(canProceed) &&
        reader.visible(input) &&
        input.ownerDocument.location.href === url &&
        !input.disabled &&
        !input.readOnly;
      const requested = typeof answer === "string" ? answer.trim() : "",
        spec =
          optionSpec ||
          JobsProfileAnswers.literalSpec("known-answer", requested);
      let query = "",
        initial = [];
      controlNote("auto_options_wait", input, "Greenhouse");
      try {
        for (query of plan(input, requested)) {
          const nodes = await candidates(input, query, current);
          const labels = nodes.map(optionLabel).filter(Boolean);
          if (multiple(input))
            for (const label of value(input))
              if (!labels.includes(label)) labels.push(label);
          if (
            !query &&
            labels.length &&
            requested &&
            spec &&
            !JobsOptionMatch.pick(labels, spec)
          ) {
            initial = labels;
            continue;
          }
          // A search that lists nothing until typed exposes only the candidate
          // its rule verifies, not unrelated schools/places for a model to guess from.
          const search = !!query && !initial.length;
          const relevant =
            search && !browse && !multiple(input)
              ? labels.filter(
                  (label) => spec && JobsOptionMatch.pick([label], spec),
                )
              : labels;
          const options = catalogOptions(relevant);
          if (options.length && (browse || !search || options.length === 1)) {
            cache.set(input, { title: title(input), options });
            controlNote("auto_options_ready", input, String(options.length));
            return options;
          }
          if (!current()) return [];
        }
        if (initial.length && current()) {
          const options = catalogOptions(initial);
          cache.set(input, { title: title(input), options });
          return options;
        }
        cache.delete(input);
        controlNote(
          "auto_options_unavailable",
          input,
          "No unambiguous matching candidates",
        );
        return [];
      } finally {
        if (current()) {
          close(input);
          if (query && input.value === query && !selected(input))
            await writeText(input, "", {
              blur: false,
              canProceed: current,
            });
        }
      }
    }
    async function chooseUntraced(
      input,
      {
        canProceed = /** @type {() => boolean} */ (() => true),
        replace = false,
        pickFrom,
        term = "",
      } = /** @type {{canProceed?: () => boolean, replace?: boolean, append?: boolean, pickFrom?: (labels: string[]) => string | null, term?: string}} */ ({}),
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      if (
        !supported(input) ||
        input.disabled ||
        input.readOnly ||
        typeof pickFrom !== "function" ||
        !JobsPageActions.live(canProceed)
      )
        return null;
      const pick = (options) => {
        const labels = options.map(optionLabel),
          label = labels.length ? pickFrom(labels) : null;
        const matches = label
          ? options.filter((option) => optionLabel(option) === label)
          : [];
        return matches.length === 1 ? matches[0] : null;
      };
      if (multiple(input)) return null;
      // Search text is not a selection. Preserve every existing committed value.
      const previous = selected(input);
      if (previous && !replace) return input;
      const doc = input.ownerDocument,
        url = doc.location.href;
      const scope = container(input);
      const reader = controlVisibility(doc);
      let edited = false;
      const userEdit = (event) => {
        if (event.isTrusted) edited = true;
      };
      const current = () =>
        JobsPageActions.live(canProceed) &&
        !edited &&
        doc.location.href === url &&
        reader.visible(input) &&
        !input.disabled &&
        !input.readOnly;
      let query = "";
      const list = () => {
        const popup = popupFor(input);
        return popup && reader.visible(popup) ? popup : null;
      };
      const find = () => {
        const popup = list();
        if (
          !popup ||
          popup.getAttribute("aria-multiselectable") === "true" ||
          scope.querySelector(".select__menu-notice--loading") ||
          popup.getAttribute("aria-busy") === "true"
        )
          return null;
        const options = optionsIn(input, popup, reader);
        return pick(options);
      };
      const note = (detail) => controlNote("auto_search_select", input, detail);
      input.addEventListener("input", userEdit);
      try {
        let option;
        for (query of plan(input, term)) {
          const available = await candidates(input, query, current, previous);
          if (
            !current() ||
            input.value !== query ||
            selected(input) !== previous
          )
            return null;
          option = available.length ? find() : null;
          if (option) break;
        }
        if (!current() || !option || option.cancelled || option !== find()) {
          note("Matching result unavailable");
          return null;
        }
        const label = optionLabel(option),
          flag = flagCode(option);
        JobsPageActions.click(option);
        const committed = await JobsDOMWait.until(
          () => {
            if (!current()) return { cancelled: true };
            const error = doc.getElementById(
              input.getAttribute("aria-errormessage"),
            );
            // A compact display shows only the option's trailing part (a phone
            // country picker shows "+1" for "United States +1").
            const display = selection(input);
            const shown = normalize(optionLabel(display));
            const shownFlag = flagCode(display);
            return (
              (shown === normalize(label) ||
                (!!shown &&
                  // Several countries share one code. The selected flag can
                  // identify the clicked country even when the digits stay put.
                  (flag && shownFlag
                    ? shownFlag === flag
                    : shown !== normalize(previous)) &&
                  normalize(label).endsWith(" " + shown))) &&
              !expanded(input) &&
              input.getAttribute("aria-invalid") !== "true" &&
              !(error && reader.visible(error) && error.textContent.trim())
            );
          },
          { root: doc, timeout: 1500 },
        );
        if (!committed || committed.cancelled || !current()) {
          note("Selection was not committed");
          return null;
        }
        rememberSelection(input, label);
        note("Selection committed");
        return input;
      } finally {
        input.removeEventListener("input", userEdit);
        // Escape closes without accepting a highlighted default (unlike Tab/Enter).
        if (current()) {
          close(input);
          if (query && !selected(input) && input.value === query)
            await writeText(input, "", {
              blur: false,
              canProceed: current,
            });
        }
      }
    }
    // One operation for the shared semantic entrance: this search term, the
    // caller's rule picking from its current results, and that option committed
    // from the open list. A value is never searched twice.
    async function chooseOptions(
      input,
      pickLabel,
      {
        canProceed,
        replace = false,
        append = false,
        query = "",
      } = /** @type {{canProceed?: () => boolean, replace?: boolean, append?: boolean, query?: string}} */ ({}),
    ) {
      return chooseUntraced(input, {
        canProceed,
        replace,
        append,
        pickFrom: pickLabel,
        term: String(query ?? "").trim(),
      });
    }
    async function chooseMultiple(
      input,
      pick,
      {
        canProceed = () => true,
        replace = false,
        append = false,
        query = "",
      } = {},
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      const doc = input.ownerDocument,
        url = doc.location.href,
        reader = controlVisibility(doc);
      let edited = false;
      const touched = (event) => {
        if (event.isTrusted) edited = true;
      };
      const current = () =>
        JobsPageActions.live(canProceed) &&
        !edited &&
        reader.visible(input) &&
        doc.location.href === url &&
        !input.disabled &&
        !input.readOnly;
      const same = (a, b) =>
        a.length === b.length && a.every((label) => b.includes(label));
      let expected = value(input);
      if (!current() || (expected.length && !replace && !append)) return null;
      for (const event of ["input", "keydown", "pointerdown"])
        input.addEventListener(event, touched);
      let term = "";
      try {
        let answers, nodes;
        // Preflight all additions in one catalog before touching any pill.
        // Keep that menu open so a remote result is clicked in the list
        // which supplied it, without requesting the same search twice.
        for (term of plan(input, query)) {
          nodes = await candidates(input, term, current);
          if (
            !current() ||
            input.value !== term ||
            !same(value(input), expected)
          )
            return null;
          const labels = nodes.map(optionLabel);
          const selected = pick([...new Set([...expected, ...labels])]);
          if (selected == null) continue;
          const chosen = [selected].flat();
          answers = append ? [...new Set([...expected, ...chosen])] : chosen;
          if (
            answers.length > 150 ||
            new Set(answers).size !== answers.length ||
            answers.some(
              (label) =>
                typeof label !== "string" ||
                !label.trim() ||
                (!expected.includes(label) &&
                  labels.filter((other) => other === label).length !== 1),
            )
          )
            return null;
          break;
        }
        if (!answers) return null;
        if (same(expected, answers)) return input;
        const accepted = async () =>
          !!(await JobsDOMWait.until(
            () => current() && same(value(input), expected) && !expanded(input),
            { root: doc, timeout: 1500 },
          ));
        for (const label of expected.filter(
          (label) => !answers.includes(label),
        )) {
          if (!current() || !same(value(input), expected)) return null;
          const pills = [
            ...input
              .closest(".select")
              .querySelectorAll(".select__multi-value"),
          ].filter(
            (pill) =>
              pill
                .querySelector(".select__multi-value__label")
                ?.textContent.trim() === label,
          );
          const remove =
            pills.length === 1 &&
            pills[0].querySelector(".select__multi-value__remove");
          if (!remove || remove.getAttribute("aria-disabled") === "true")
            return null;
          close(input);
          nodes = null;
          expected = expected.filter((item) => item !== label);
          JobsPageActions.click(remove);
          if (!(await accepted())) return null;
        }
        for (const label of answers.filter(
          (label) => !expected.includes(label),
        )) {
          if (!current() || !same(value(input), expected)) return null;
          nodes ||= await candidates(input, term, current);
          const matches = nodes.filter(
            (node) =>
              optionLabel(node) === label && popupFor(input)?.contains(node),
          );
          if (
            !current() ||
            !same(value(input), expected) ||
            input.value !== term ||
            matches.length !== 1
          )
            return null;
          nodes = null;
          expected = [...expected, label];
          JobsPageActions.click(matches[0]);
          if (!(await accepted())) return null;
        }
        return current() &&
          same(value(input), answers) &&
          input.getAttribute("aria-invalid") !== "true"
          ? input
          : null;
      } finally {
        for (const event of ["input", "keydown", "pointerdown"])
          input.removeEventListener(event, touched);
        if (current()) {
          close(input);
          if (term && input.value === term)
            await writeText(input, "", { blur: false, canProceed: current });
        }
      }
    }
    // Every entrance (a binding, a known answer, AI, remote review)
    // ends here: record what was asked and what the control holds afterwards.

    // Partial facts for the common scanner: the committed value lives in the
    // wrapper, not the search input. The wrapper exposes requiredness and the
    // committed single/multi value even when its writer is unsupported; optional
    // selects are not supplemented. Labels and required markers stay common.
    const facts = (node) =>
      isControl(node)
        ? {
            type: "combobox",
            value: value(node),
            supported: supported(node),
            options: cachedOptions(node),
            educationIndex: educationIndex(node),
            multiple: multiple(node),
            readable: ["true", "false"].includes(
              node.getAttribute("aria-required"),
            ),
            optionalSupplement: false,
          }
        : null;
    // The only public component transaction. Selection belongs to the caller;
    // this component exposes page facts, commits the selection and reads it back.
    async function chooseFrom(node, pick, options = {}) {
      if (multiple(node)) return chooseMultiple(node, pick, options);
      return chooseOptions(node, pick, options);
    }
    JobsGreenhouseControls = Object.freeze({
      facts,
      isControl,
      multiple,
      value,
      chooseFrom,
      readOptions,
      cachedOptions,
    });
  })();
}
