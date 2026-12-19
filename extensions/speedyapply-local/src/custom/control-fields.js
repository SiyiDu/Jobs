import { pageFacts } from "./page-state.js";
import {
  createFieldContext,
  controlSelector,
  caption,
  text,
} from "./field-context.js";
import { readControl, fieldResponse, nativeChoices } from "./field-values.js";
import {
  fieldRow,
  annotateCompletion,
  completion,
  complete,
  blocksCompletion,
  needsAnswer,
} from "./field-row.js";
import { fieldCommit } from "./field-commit.js";
import { unrecognizedFields } from "./unrecognized-fields.js";
import { formReadiness } from "./form-readiness.js";
import {
  writeValue,
  writeSelect,
  writeChecked,
  writeChoice,
  writeText,
} from "./control-writes.js";
import { answerDescription } from "./field-description.js";
import { continuation } from "./continuation.js";
import { optionalBlank } from "./completion-issues.js";
import { calendarDate } from "./calendar-date.js";
import { JobsSelectState } from "./select-state.js";
import { JobsWorkdayControls } from "./workday-controls.js";
import {
  JobsOracleControls,
  JobsOraclePhoneControls,
} from "./oracle-controls.js";
import { JobsTagControls } from "./tag-controls.js";
import { JobsLegacySelectControls } from "./legacy-select-controls.js";
import { JobsRichTextControls } from "./rich-text-controls.js";
import { JobsSelect2MultipleControls } from "./select2-multiple-controls.js";
import { JobsMenuControls } from "./menu-controls.js";
import { JobsATSChoiceControls } from "./ats-choice-controls.js";
import { JobsShadowControls } from "./shadow-controls.js";
import { JobsDisclosureControls } from "./disclosure-controls.js";
import { JobsIcimsControls } from "./icims-controls.js";
import { JobsSuccessFactorsControls } from "./successfactors-controls.js";
import { JobsGreenhouseControls } from "./greenhouse-controls.js";
import { JobsAshbyControls } from "./ashby-controls.js";
import { JobsAshbySavedControls } from "./ashby-saved-controls.js";
import { JobsTeslaControls } from "./tesla-controls.js";
import { JobsTextDateControls } from "./text-date-controls.js";
import { JobsAriaControls } from "./aria-controls.js";
import { controlNote, controlTrace } from "./control-observations.js";
import { recordCorpusOptions } from "./corpus-observations.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsOptionMatch } from "./option-match.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsControlConfig } from "./control-config.js";
export var JobsControlFields;
let initialized = false;
export function initializeControlFields({ recordedChoices = undefined } = {}) {
  if (initialized) return;
  initialized = true;
  if (typeof document !== "undefined") JobsSelectState.observe(document);
  (() => {
    // An adapter may confirm a new entry in a reused section. Its identity
    // survives control replacement until the adapter confirms the next entry.
    const entryScopes = new WeakMap();
    function entryScope(node) {
      for (let current = node; current; current = current.parentElement)
        if (entryScopes.has(current)) return entryScopes.get(current);
      return null;
    }
    // How many field scans this page has run (timing diagnostics).
    let scanned = 0,
      structuralScans = 0;
    const structureCaches = new Map();
    function dispose(scope) {
      for (const [root, entry] of structureCaches)
        if (!scope || root === scope) {
          entry.observer.disconnect();
          structureCaches.delete(root);
        }
    }
    const nativeTextSelector =
      'textarea,input:not([type]),input[type="text"],input[type="email"],input[type="tel"],input[type="url"],input[type="number"]';
    const plainText = (node) =>
      node.matches(nativeTextSelector) &&
      !node.matches('[role="combobox"],[aria-haspopup],[aria-autocomplete]') &&
      !component(node);
    function structure(scope, platform, ctx, enabled) {
      if (!scope) return { nodes: [], discovered: [], textNodes: null };
      const scopes = [scope, ...(platform.fieldRoots?.(scope) || [])];
      for (const root of structureCaches.keys())
        if (root.nodeType !== 9 && !root.isConnected) dispose(root);
      const previous = structureCaches.get(scope);
      if (
        enabled &&
        previous &&
        previous.scopes.length === scopes.length &&
        previous.scopes.every((node, index) => node === scopes[index]) &&
        !previous.observer.takeRecords().length &&
        !previous.dirty &&
        previous.nodes.every((node) => node.isConnected)
      )
        return previous;
      previous?.observer.disconnect();
      structuralScans++;
      const discovered = [
        ...scopes.flatMap((part) =>
          discoverable().flatMap(([, api]) => api.find(part)),
        ),
        ...scopes.flatMap((part) => platform.discover?.(part, ctx) || []),
      ];
      const selectors = [controlSelector, platform.selectors]
        .filter(Boolean)
        .join(",");
      const nodes = [
        ...new Set([
          ...discovered,
          ...scopes.flatMap((part) => [...part.querySelectorAll(selectors)]),
        ]),
      ];
      // Ordinary native radios and selects cannot own a neighbouring text
      // input. Declared widgets and platform groups may own other inputs.
      const nativeOnly =
        !discovered.length &&
        nodes.every(
          (node) =>
            node.matches("input,textarea,select") &&
            !node.hasAttribute("role") &&
            !node.matches("[aria-haspopup],[aria-autocomplete]") &&
            !component(node) &&
            !platform.dateParts?.(node, ctx) &&
            !platform.choiceGroup?.(node, ctx),
        );
      const textNodes = nativeOnly
        ? new Set(nodes.filter((node) => node.matches(nativeTextSelector)))
        : null;
      const result = { nodes, discovered, textNodes };
      if (enabled) {
        const view = (scope.ownerDocument || scope).defaultView;
        const entry = {
          ...result,
          scopes,
          dirty: false,
          observer: null,
        };
        entry.observer = new view.MutationObserver(() => {
          entry.dirty = true;
        });
        const roots = new Set([
          ...scopes,
          ...nodes
            .map((node) => node.getRootNode())
            .filter((root) => root.host),
        ]);
        for (const root of roots)
          entry.observer.observe(root, {
            subtree: true,
            childList: true,
            attributes: true,
            characterData: true,
          });
        structureCaches.set(scope, entry);
      }
      return result;
    }
    // A field outlives its element: a page may replace a control when it
    // commits (Workday). The field is the row that holds the node (or whose group
    // does); a node the page replaced is followed to the one row that asks the
    // same question with the same type. Ambiguity follows nothing.
    const fieldKey = (row) =>
      row.public.question +
      "\u0000" +
      row.public.type +
      "\u0000" +
      (row.identityScope || "");
    function follow(rows, node, key) {
      const own = rows.find(
        (row) => row.node === node || !!row.group?.includes(node),
      );
      if (own || node.isConnected || !key) return own || null;
      const same = rows.filter((row) => fieldKey(row) === key);
      return same.length === 1 ? same[0] : null;
    }
    // One component registry for the scanner and every writing entrance, in
    // priority order. Every entry has the same contract: isControl, and either a
    // full describe (the component owns the field description) or partial facts
    // read by the common scanner; readOptions/choose write. The ARIA fallback
    // serves standard comboboxes that no site component claims.
    const registry = () =>
      [
        [
          "workday",
          JobsWorkdayControls,
          (node) =>
            "workday-" +
            (JobsWorkdayControls.isPrompt(node) ? "prompt" : "listbox"),
        ],
        ["oracle-grid", JobsOracleControls],
        ["oracle-phone", JobsOraclePhoneControls],
        ["tags", JobsTagControls],
        ["legacy-select", JobsLegacySelectControls],
        ["rich-text-controls", JobsRichTextControls],
        ["select2-multiple-controls", JobsSelect2MultipleControls],
        ["menu", JobsMenuControls],
        ["ats-choice", JobsATSChoiceControls],
        ["shadow", JobsShadowControls],
        ["disclosure-list", JobsDisclosureControls],
        ["icims-search", JobsIcimsControls],
        ["successfactors-paged", JobsSuccessFactorsControls],
        ["react-select", JobsGreenhouseControls],
        ["ashby-listbox", JobsAshbyControls],
        ["ashby-saved", JobsAshbySavedControls],
        ["tesla-calendar", JobsTeslaControls],
        ["text-date", JobsTextDateControls],
        ["aria-combobox", JobsAriaControls, null, true],
      ].filter(([, api]) => api?.isControl);
    const discoverable = () => registry().filter(([, api]) => api.find);
    // A control claimed by two site components keeps the first owner and leaves
    // one diagnostic record, so an overlap is visible rather than silent.
    const conflicts = new WeakMap();
    function component(node) {
      let owner = null,
        fallback = null;
      const others = [];
      for (const [name, api, naming, isFallback] of registry()) {
        if (!api.isControl(node)) continue;
        const entry = { name: naming ? naming(node) : name, api };
        if (isFallback) fallback ||= entry;
        else if (owner) others.push(entry.name);
        else owner = entry;
      }
      if (others.length && conflicts.get(node) !== others.join()) {
        conflicts.set(node, others.join());
        controlNote(
          "component_conflict",
          node,
          JSON.stringify({ owner: owner.name, also: others }),
        );
      }
      // Replay may supply recorded options for a node only after the normal
      // registry has identified its owner. It cannot add or claim controls.
      const control = owner || fallback;
      if (control && recordedChoices?.has(node))
        control.api = recordedChoices.get(node);
      return control;
    }
    function create(doc, root = () => doc, options = {}) {
      return createScope(doc, root, options).reader;
    }
    // The public reader never exposes the raw setter. A write keeps its
    // originating form scope through matching, validation and readback.
    function createScope(
      doc,
      root = () => doc,
      { write = false, cache = true } = {},
    ) {
      // Site structure comes from the platform declaration; the scanner itself
      // never branches on a platform id.
      const platform = JobsPlatformConfig.detect(doc);
      JobsSelectState.observe(doc);
      const ctx = createFieldContext(doc, root, platform, fieldResponse);
      const { id, visible } = ctx;
      const pageFailure = () => platform.failure?.(ctx) || null;
      const errorSummary = () =>
        platform.errorSummary?.(root(), ctx) || { nodes: [], titles: [] };
      async function readOptions(
        row,
        canProceed = /** @type {() => boolean} */ (() => true),
        context = {},
      ) {
        canProceed = JobsPageActions.guard(canProceed);
        const url = doc.location.href,
          scope = root(),
          owner = component(row.node)?.api;
        const active = () =>
          JobsPageActions.live(canProceed) &&
          row.node.isConnected &&
          doc.location.href === url &&
          root() === scope;
        const current = () =>
          active() &&
          scan().some(
            (fresh) =>
              fresh.node === row.node &&
              component(row.node)?.api === owner &&
              fresh.widget === row.widget &&
              fresh.identityScope === row.identityScope &&
              fresh.public.type === row.public.type &&
              fresh.public.question === row.public.question,
          );
        if (!current()) return [];
        controlNote("auto_options_wait", row.node, row.public.question);
        // The caller passes the field's one decision (its spec, answer and
        // several answers); reading options never decides an answer. Each search
        // term in turn: use results the rule can pick from, otherwise restore
        // the unfiltered list for the model (a city may be offered as a region).
        let options = [];
        if (owner?.readOptions)
          for (const term of new Set([
            ...searchTerms(context.optionSpec, context.answer ?? ""),
            "",
          ])) {
            const found =
              (await owner.readOptions(row.node, active, {
                ...context,
                answer: term,
              })) || [];
            recordCorpusOptions(
              row.node,
              found.map((option) => option.label),
              term,
            );
            if (!current()) return [];
            if (found.length && (!options.length || term === ""))
              options = found;
            if (
              found.length &&
              (!context.optionSpec ||
                JobsOptionMatch.pick(
                  found.map((option) => option.label),
                  context.optionSpec,
                ))
            ) {
              options = found;
              break;
            }
          }
        if (!options.length) options = row.public.options || [];
        if (!current()) return [];
        controlNote(
          options.length ? "auto_options_ready" : "auto_options_unavailable",
          row.node,
          options.length ? String(options.length) : row.public.question,
        );
        return options;
      }
      function scan(
        only = null,
        layout = structure(root(), platform, ctx, cache),
      ) {
        if (!only) scanned++;
        return describe(
          only ? layout.nodes.filter((node) => only.has(node)) : layout.nodes,
          layout.discovered,
        );
      }
      function describe(nodes, discovered) {
        const rows = [],
          seen = new Set();
        const scope = root();
        // Component and platform discovery is read-only. Canonical fields come
        // before their search inputs/backing selects so one question is scanned
        // exactly once.
        const canonical = new Set(discovered);
        for (const node of nodes) {
          const field = readControl(
            node,
            component(node),
            ctx,
            canonical,
            seen,
          );
          if (!field) continue;
          // The platform locates a section. Only the scanner knows which
          // registered control owns the section's displayed value.
          const section = platform.section?.(node);
          const sectionLabel = section?.control
            ? [
                section.label,
                component(section.control)?.api.value?.(section.control),
              ]
                .filter(Boolean)
                .join(" — ")
                .slice(0, 300)
            : section;
          const row = fieldRow(
            node,
            field,
            ctx,
            scope,
            sectionLabel,
            entryScope(node) || platform.fieldScope?.(node),
          );
          if (row) rows.push(row);
        }
        return annotateCompletion(rows, ctx, errorSummary().titles);
      }
      // Reuse discovery, never a field's old value/validity. Structural changes
      // and cross-field conditions require the complete canonical scan again.
      // Error-summary titles also need every row to detect ambiguous matches.
      function field(node) {
        const layout = structure(root(), platform, ctx, cache);
        if (
          layout.textNodes?.has(node) &&
          !platform.conditions &&
          !errorSummary().titles.length
        )
          return describe([node], layout.discovered)[0];
        return scan(null, layout).find(
          (row) => row.node === node || row.group?.includes(node),
        );
      }
      function read(row) {
        const live = field(row.node);
        return live?.node === row.node ? live : undefined;
      }
      // Every value written by the supplement, known answers, AI, remote review and
      // shared adapter entrances leaves one decision record: what was asked,
      // what the control holds afterwards, or why the write stopped.
      async function apply(
        row,
        value,
        canProceed = /** @type {() => boolean} */ (() => true),
        options = {},
      ) {
        const fresh = validateRow(row, options.replace);
        if (
          value === "" &&
          options.replace &&
          optionalBlank({ ...fresh.public, filled: false }) &&
          plainText(fresh.node)
        ) {
          const result = await writeText(fresh.node, value, { canProceed });
          const after = read(fresh) || replacement(fresh);
          if (!result || !after || !optionalBlank(after.public))
            throw Error("Input was not cleared");
          return result;
        }
        let failure;
        const result = await chooseSpec(
          row.node,
          literalSpec(row.node, value, row),
          {
            ...options,
            canProceed,
            onFailure: (error) => {
              failure = error;
            },
          },
          { reader, applyValue, root, row: fresh },
        );
        if (!result && failure) throw failure;
        const after = read(row) || replacement(row);
        if (after?.public.invalid) throw Error("Field still fails validation");
        if (!result) throw Error("Control change was not committed");
        return result;
      }
      const { applyValue, validateRow } = fieldCommit({
        ctx,
        component,
        read,
        replacement,
        plainText,
      });
      // A row whose element the page replaced: the unique row with its question and type.
      function replacement(row) {
        return row.node.isConnected
          ? null
          : follow(scan(), row.node, fieldKey(row));
      }
      // The reverse check: questions on the page that the scanner did not turn
      // into a field. A required-marked title with no field around it, or an
      // interactive element no reader or component took, is reported with its
      // structure (tags, roles, classes; never text values), so a missed control
      // is visible in the record instead of silently skipped.
      const { unrecognized } = unrecognizedFields({ ctx, scan });
      const { state, waitForLoad, settle } = formReadiness({
        visible,
        platform,
        root,
        pageFailure,
        scan,
        errorSummary,
        completion,
        blocksCompletion,
        verify,
        doc,
      });
      const reader = {
        scan,
        field,
        read,
        unrecognized,
        response: fieldResponse,
        visible,
        state,
        waitForLoad,
        settle,
        verify,
        pageFailure,
        identify: id,
        ...(write || JobsControlConfig?.enabled === true
          ? { apply, readOptions }
          : {}),
      };
      return { reader, applyValue, root };
      async function verify(canProceed = () => true) {
        for (const row of scan()) {
          if (!JobsPageActions.live(canProceed)) return false;
          const api = component(row.node)?.api;
          // Recover the current widget value even when a previous observation
          // called it empty/unconfirmed. Local write history is not page state.
          await api?.refresh?.(row.node, { canProceed });
          if (!JobsPageActions.live(canProceed)) return false;
          if (
            row.public.filled &&
            api?.verify &&
            !(await api.verify(row.node, { canProceed }))
          )
            return false;
        }
        return true;
      }
    }
    // Adapters' semantic writes (degree, and any other JobsProfileAnswers spec)
    // share one entrance with the supplement: this control's own options, the
    // shared rule in JobsOptionMatch, an exact write and a verified commit. The
    // decision (options seen, choice, how it matched) goes to the fill trace.
    // Controls whose answer is the text (or date) itself, with no options.
    const textTypes = new Set([
      "text",
      "textarea",
      "email",
      "tel",
      "url",
      "number",
      "date",
      "month",
      "search",
    ]);
    // Literal answers (AI, review, saved exact answers) enter the same matching
    // transaction as Profile specs. Native option IDs are mapped to their labels.
    function literalSpec(node, value, row) {
      row ||= create(
        node.ownerDocument,
        () => node.closest("form,main") || node.ownerDocument,
      )
        .scan()
        .find((item) => item.node === node || item.group?.includes(node));
      const one = (item) => {
        const label =
          typeof item === "boolean"
            ? item
              ? "Yes"
              : "No"
            : (row?.public.options?.find((option) => option.value === item)
                ?.label ?? item);
        const spec =
          JobsProfileAnswers?.knownSpec?.(
            row?.public.question || "",
            label,
            row?.answerContext || {},
          ) || JobsOptionMatch.spec(label);
        return { ...spec, answer: label, literal: true };
      };
      if (Array.isArray(value))
        return {
          ...one(value[0] || ""),
          append: false,
          selections: value.map(one),
        };
      return one(value);
    }
    async function chooseDynamic(
      node,
      api,
      {
        reader,
        wanted,
        match,
        canProceed,
        replace,
        kept,
        trace,
        pickLabels,
        timeout,
      },
    ) {
      if (!api.chooseFrom) {
        trace("unsupported-control");
        return null;
      }
      if (!replace && api.describe?.(node)?.commitState === "unconfirmed") {
        trace("unconfirmed");
        return null;
      }
      const append =
        wanted.append === true &&
        (api.isPrompt?.(node) || api.multiple?.(node));
      api.expect?.(node, wanted);
      const retained = kept(
        [api.value?.(node)].flat().filter((value) => text(value)),
        append,
      );
      if (retained !== null) return retained ? node : null;
      let labels = [],
        picked = null,
        committed = null;
      // A spec may name several search terms (a school tries its full name,
      // campus, then a distinctive word; a source prompt its categories'
      // leaves). Each is searched once; the first the rule picks from is committed.
      for (const term of searchTerms(
        wanted,
        wanted.query ?? wanted.tiers[0]?.[0] ?? "",
      )) {
        committed = await chooseComponent(
          node,
          api,
          (found, observation) => {
            recordCorpusOptions(node, found, observation?.query ?? term);
            labels = found;
            const selected = pickLabels(found);
            picked =
              selected == null
                ? null
                : wanted.selections
                  ? { label: selected.join("; "), method: "exact-options" }
                  : match.last;
            return selected;
          },
          {
            canProceed,
            replace: replace || append,
            append,
            query: term,
            optionSpec: wanted,
            acceptCustomValue: (value) => {
              const selector = JobsPlatformConfig.detect(
                node.ownerDocument,
              ).editableSuggestion;
              if (
                !selector ||
                !node.matches(selector) ||
                value !== wanted.answer
              )
                return false;
              picked = { label: value, method: "literal" };
              return true;
            },
            timeout,
          },
        );
        if (committed || picked || !JobsPageActions.live(canProceed)) break;
      }
      const seen = {
        options: labels.slice(0, 60),
        optionCount: labels.length,
      };
      if (!picked) {
        trace(labels.length ? "no-matching-option" : "no-options", {
          ...seen,
          reason: match.last?.reason,
          ambiguous: match.last?.ambiguous,
        });
        return null;
      }
      if (committed && reader.field(node)?.public.invalid) committed = null;
      trace(committed ? "committed" : "not-committed", {
        ...seen,
        chosen: picked.label,
        method: picked.method,
        alias: picked.alias,
        tier: picked.tier,
      });
      return committed ? node : null;
    }
    async function chooseSpec(
      node,
      answer,
      {
        canProceed = /** @type {() => boolean} */ (() => true),
        replace = false,
        root,
        source = "adapter",
        decider,
        reason,
        timeout,
        onFailure,
      } = /** @type {{canProceed?: () => boolean, replace?: boolean, root?: Document|Element, source?: string, decider?: string, reason?: string, timeout?: number, onFailure?: (error: Error) => void}} */ ({}),
      sourceField = undefined,
    ) {
      canProceed = JobsPageActions.guard(canProceed);
      // A control missing on this page, or a fact the Profile does not hold, is
      // simply not written.
      if (!node?.isConnected || !answer || !JobsPageActions.live(canProceed))
        return null;
      const plain = plainText(node);
      // Adapters may name a field container. Resolve only a single registered
      // component inside that container; never fall through to another field.
      const local =
        sourceField ||
        createScope(
          node.ownerDocument,
          () => root || node.closest("form,main") || node.ownerDocument,
        );
      let described = sourceField?.row || local.reader.field(node);
      const grouped = described?.group?.length,
        segmented = !!described?.dateParts;
      if (
        !plain &&
        !grouped &&
        !segmented &&
        !node.matches(
          'select,input[type="radio"],input[type="checkbox"],input[type="date"],input[type="month"]',
        ) &&
        !component(node)
      ) {
        const found = [
          ...new Set(discoverable().flatMap(([, api]) => api.find(node))),
        ].filter((candidate) => node.contains(candidate));
        if (found.length !== 1) return null;
        node = found[0];
        described = local.reader.field(node);
      }
      const match = JobsOptionMatch,
        wanted = match.spec(
          typeof answer === "string"
            ? literalSpec(node, answer, described)
            : answer,
        );
      if (!wanted.tiers.length && !Array.isArray(wanted.selections))
        return null;
      if (
        !replace &&
        wanted.replaceDefault &&
        JobsPlatformConfig.detect(node.ownerDocument).defaultChoice?.(node) &&
        JobsSelectState.initial(node) &&
        wanted.replaceDefault(
          [...node.selectedOptions].map((option) => option.label),
        )
      )
        replace = true;
      const trace = (result, detail = {}) => {
        const current = local.reader.field(node);
        const readback = current
          ? local.reader.response(current)?.response
          : undefined;
        controlTrace(node, {
          ...(readback !== undefined ? { readback } : {}),
          source,
          decider,
          reason,
          question: described?.public.question,
          component: described?.public.component,
          topic: wanted.topic || null,
          answer: wanted.selections
            ? wanted.selections.map((item) => match.describe(item)).join("; ")
            : match.describe(wanted),
          result,
          ...detail,
        });
      };
      const pickLabels = (labels) => {
        const choices = (wanted.selections || [wanted]).map((item) =>
          match.pick(labels, item),
        );
        if (
          choices.some((item) => !item) ||
          new Set(choices.map((item) => item.index)).size !== choices.length
        )
          return null;
        return wanted.selections
          ? choices.map((item) => item.label)
          : (choices[0]?.label ?? null);
      };
      // Kept: any existing value unless replaced; with replace, a single committed
      // choice the rule already accepts (a choice shows its committed value).
      const kept = (existing, append) => {
        const satisfied =
          existing.length &&
          (wanted.selections
            ? existing.length === wanted.selections.length &&
              !!pickLabels(existing)
            : match.pick(existing, wanted));
        if (!(
          (existing.length && !replace && (!append || satisfied)) ||
          (replace &&
            !append &&
            satisfied &&
            (wanted.selections || existing.length === 1))
        ))
          return null;
        trace(satisfied ? "kept-existing" : "preserved-existing", {
          chosen: existing.join("; "),
        });
        if (satisfied) JobsSelectState.protect(node);
        return !!satisfied;
      };
      const api = component(node)?.api,
        componentType = described?.public.type || api?.describe?.(node)?.type;
      if (
        described?.writable === false ||
        node.matches(":disabled") ||
        api?.describe?.(node)?.disabled
      ) {
        trace("unsupported-control");
        return null;
      }
      if (
        wanted.literal &&
        componentType === "select-multiple" &&
        !Array.isArray(wanted.selections)
      ) {
        trace("unsupported-control");
        return null;
      }
      // A search or other dynamic list matches inside its own transaction: its
      // options exist only once it is opened or searched. A component that takes
      // text, a date or a check has no options and uses the row path below.
      if (
        api &&
        !textTypes.has(componentType) &&
        !["checkbox", "custom-checkbox"].includes(componentType)
      ) {
        return chooseDynamic(node, api, {
          reader: local.reader,
          wanted,
          match,
          canProceed,
          replace,
          kept,
          trace,
          pickLabels,
          timeout,
        });
      }
      return chooseDeclared(node, {
        row: described,
        applyValue: local.applyValue,
        scope: local.root(),
        match,
        wanted,
        canProceed,
        replace,
        kept,
        trace,
        pickLabels,
        onFailure,
      });
    }
    async function chooseDeclared(
      node,
      {
        row,
        applyValue,
        scope,
        match,
        wanted,
        canProceed,
        replace,
        kept,
        trace,
        pickLabels,
        onFailure,
      },
    ) {
      // A literal boolean belongs to its own checkbox even if a site
      // reuses the name. Legacy bindings may address a choice by caption.
      const ownCheck =
        row?.public.type === "checkbox" &&
        (wanted.literal || !node.name) &&
        /^(yes|no|true|false)$/i.test(
          String(wanted.answer ?? wanted.tiers[0]?.[0]),
        );
      const inputs =
        ownCheck || row?.group?.length > 1
          ? []
          : nativeChoices(node, scope).filter(
              (other) =>
                !other.matches(":disabled") &&
                other.getAttribute("aria-disabled") !== "true",
            );
      if (inputs.length > 1) {
        const labels = inputs.map((input) => caption(input) || input.value),
          append = wanted.append === true && node.type === "checkbox";
        const retained = kept(
          inputs
            .filter((input) => input.checked)
            .map((input) => caption(input) || input.value),
          append,
        );
        if (retained !== null) return retained ? node : null;
        const picked = match.pick(labels, wanted),
          seen = { options: labels.slice(0, 60), optionCount: labels.length };
        if (!picked) {
          trace("no-matching-option", {
            ...seen,
            reason: match.last?.reason,
            ambiguous: match.last?.ambiguous,
          });
          return null;
        }
        const target = inputs[picked.index];
        if (replace && !append && target.type === "checkbox")
          for (const other of inputs.filter(
            (input) => input !== target && input.checked,
          ))
            if (!(await writeChecked(other, false, { canProceed }))) {
              trace("not-committed", seen);
              return null;
            }
        const committed =
          target.type === "radio"
            ? await writeChoice(target, { canProceed, scope })
            : await writeChecked(target, true, { canProceed });
        trace(committed ? "committed" : "not-committed", {
          ...seen,
          chosen: picked.label,
          method: picked.method,
          alias: picked.alias,
          tier: picked.tier,
        });
        return committed ? node : null;
      }
      if (!row) {
        trace("unsupported-control");
        return null;
      }
      const kind = row.public.type,
        textual = textTypes.has(kind) || !!row.dateParts;
      const options = (row.public.options || []).filter(
        (option) =>
          option.label &&
          !["", "-1", "-999", "resumator_no_selection"].includes(option.value),
      );
      let value, detail;
      if (textual) {
        if (row.public.filled && !replace) {
          const existing =
            fieldResponse(row)?.response || String(row.raw ?? "");
          const same = !!match.pick([existing], wanted);
          trace(same ? "kept-existing" : "preserved-existing", {
            chosen: existing,
          });
          return same ? node : null;
        }
        value = wanted.answer ?? wanted.tiers[0][0];
        detail = { options: [], method: "literal" };
      } else if (["checkbox", "custom-checkbox"].includes(kind)) {
        const answer = String(wanted.answer ?? wanted.tiers[0][0]);
        if (!/^(yes|no|true|false)$/i.test(answer)) {
          trace("unsupported-control");
          return null;
        }
        if (row.public.filled && !replace) {
          const same = row.raw === /^(yes|true)$/i.test(answer);
          trace(same ? "kept-existing" : "preserved-existing");
          return same ? node : null;
        }
        value = /^(yes|true)$/i.test(answer);
        detail = { method: "literal" };
      } else {
        if (!options.length) {
          trace("no-options");
          return null;
        }
        const multi = kind === "select-multiple",
          append = wanted.append === true && multi,
          selected = multi ? [row.raw || []].flat() : [row.raw];
        const retained = kept(
          options
            .filter((option) => selected.includes(option.value))
            .map((option) => option.label),
          append,
        );
        if (retained !== null) return retained ? node : null;
        const labels = options.map((option) => option.label),
          chosenLabels = pickLabels(labels),
          seen = { options: labels.slice(0, 60), optionCount: labels.length };
        if (chosenLabels == null) {
          trace("no-matching-option", {
            ...seen,
            reason: match.last?.reason,
            ambiguous: match.last?.ambiguous,
          });
          return null;
        }
        const picked = [chosenLabels]
          .flat()
          .map((label) => options.find((option) => option.label === label));
        if (!multi && picked.length !== 1) {
          trace("unsupported-control");
          return null;
        }
        value = multi
          ? append
            ? [
                ...new Set([
                  ...selected,
                  ...picked.map((option) => option.value),
                ]),
              ]
            : picked.map((option) => option.value)
          : picked[0].value;
        detail = {
          ...seen,
          chosen: [chosenLabels].flat().join("; "),
          method: match.last?.method || "exact-options",
          alias: match.last?.alias,
          tier: match.last?.tier,
        };
        if (append) replace = true;
      }
      // The setter records the write, with this match's details.
      try {
        await applyValue(row, value, canProceed, { replace });
        trace("committed", detail);
        return node;
      } catch (error) {
        trace("not-committed", {
          ...detail,
          reason: String(error?.message || error).slice(0, 120),
        });
        onFailure?.(error instanceof Error ? error : new Error(String(error)));
        return null;
      }
    }
    // The terms a component types, one per attempt: the rule's search terms,
    // else its single query.
    const searchTerms = (spec, query) =>
      spec?.queries?.length ? spec.queries : [query];
    // A component's own option transaction for one search term (chooseFrom:
    // open or search once, the rule picks, commit that option). Replacing a
    // multi-select's whole selection reads its finite list once and writes the
    // picked set.
    async function chooseComponent(
      node,
      api,
      pick,
      {
        canProceed = /** @type {() => boolean} */ (() => true),
        replace = false,
        append = false,
        query = "",
        optionSpec,
        acceptCustomValue,
        timeout,
      } = /** @type {{canProceed?: () => boolean, replace?: boolean, append?: boolean, query?: string, optionSpec?: import('./control-types.js').ControlAnswerSpec, acceptCustomValue?: (value:string) => boolean, timeout?: number}} */ ({}),
    ) {
      return api.chooseFrom(node, pick, {
        canProceed: JobsPageActions.guard(canProceed),
        replace,
        append,
        query,
        optionSpec,
        acceptCustomValue,
        ...(timeout == null ? {} : { timeout }),
      });
    }
    // One read-only question description for first-pass, gap-fill and diagnostics.
    // Site collectors retain their fast locators and option-opening procedures.
    function describeQuestions(
      questions,
      { root } = /** @type {{root?:Document|Element}} */ ({}),
    ) {
      const doc =
        root?.ownerDocument ||
        (root?.nodeType === 9 ? /** @type {Document} */ (root) : null) ||
        (typeof document === "object" ? document : null);
      const anchor = questions.find((item) => item.node)?.node;
      const scope =
        root || anchor?.closest?.("form") || pageFacts.root() || doc;
      const rows = doc && scope ? create(doc, () => scope).scan() : [];
      const platform = doc ? JobsPlatformConfig.detect(doc) : {};
      const normalize = (value) =>
        String(value || "")
          .normalize("NFKC")
          .trim()
          .replace(/[\s*✱]+$/g, "")
          .replace(/\s+/g, " ")
          .toLowerCase();
      const country =
        JobsProfileAnswers?.scope(rows.map((row) => row.public)) ||
        JobsProfileAnswers?.scope(questions);
      return questions.map((item) => {
        const anchor = item.node?.control || item.node;
        let matches = anchor
          ? rows.filter(
              (row) =>
                row.node === anchor ||
                anchor.contains?.(row.node) ||
                row.group?.includes(anchor),
            )
          : [];
        if (!matches.length && !anchor)
          matches = rows.filter(
            (row) =>
              normalize(row.public.question) === normalize(item.question),
          );
        const row = matches.length === 1 ? matches[0] : null;
        const label = row?.public.question;
        // A scanner fallback is not stronger evidence than the collector's
        // actual heading. Never replace it with an option or a placeholder.
        const fallbackLabel =
          row &&
          (normalize(label) ===
            normalize(row.node.getAttribute("placeholder")) ||
            (["radio", "custom-radio", "select-multiple"].includes(
              row.public.type,
            ) &&
              row.public.options?.some(
                (option) => normalize(option.label) === normalize(label),
              )));
        const description = row ? answerDescription(row) : item.description;
        const { node, ...plain } = item;
        // Site facts about this question (signature forms, unresolved follow-up
        // chains, option-matching policy) come from the platform declaration.
        const { optionMatch, ...site } =
          platform.questionContext?.(row, item) || {};
        return {
          ...plain,
          fieldId: item.fieldId || row?.public.id,
          question:
            label &&
            label !== "Unlabelled control" &&
            !(fallbackLabel && item.question)
              ? label
              : item.question,
          type: row?.public.type || item.type,
          inputType: row?.public.type || item.inputType || item.type,
          required: row?.public.required ?? item.required,
          description,
          ...(row?.public.section ? { section: row.public.section } : {}),
          ...(row?.descriptionIncomplete
            ? { descriptionIncomplete: true }
            : {}),
          ...(row?.public.conditional
            ? { conditional: row.public.conditional }
            : {}),
          ...site,
          country: item.country || country || null,
          optionMatch: item.optionMatch || optionMatch,
          options: (item.options ?? row?.public.options)?.map((option) =>
            typeof option === "string" ? option : option.label,
          ),
          ...(matches.length > 1 ? { inputIssue: "ambiguous_control" } : {}),
        };
      });
    }
    // Primitive component operations do not emit answer traces. The shared
    // chooseSpec transaction records the complete answer and final page result.
    JobsControlFields = {
      eventRoots: (scope) =>
        registry().flatMap(([, api]) => api.eventRoots?.(scope) || []),
      create,
      beginEntry: (scope) => entryScopes.set(scope, {}),
      entryScope,
      dispose,
      describeQuestions,
      continuation,
      complete,
      completion,
      blocksCompletion,
      needsAnswer,
      component,
      chooseSpec: (node, answer, options) => chooseSpec(node, answer, options),
      literalSpec,
      scans: () => scanned,
      structuralScans: () => structuralScans,
      fieldKey,
      follow,
      writeValue,
      writeText,
      writeChecked,
      writeChoice,
      writeSelect,
      calendarDate: calendarDate,
    };
  })();
}
