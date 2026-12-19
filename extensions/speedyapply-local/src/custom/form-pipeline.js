import { stableStringify } from "./stable-value.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsDOMWait } from "./dom-wait.js";
import { JobsPageCommit } from "./page-commit.js";
import { createFieldLedgers } from "./field-ledger.js";
export var JobsFormPipeline;
let initialized = false;
// About one timer period of a hidden tab under intensive throttling, plus margin.
const HIDDEN_COMMIT_MS = 65000;
export function initializeFormPipeline() {
  if (initialized) return;
  initialized = true;
  (() => {
    const note = (type, node, detail) =>
      JobsDiagnostics?.note(type, node, detail);
    const act = () => JobsPageActions;
    let diagnosticOperation = 0;
    let active = null,
      fillTail = Promise.resolve(undefined);
    const {
      ledger,
      ledgerFor,
      outcome,
      answered,
      inScope,
      fieldKey,
      holds,
      release,
    } = createFieldLedgers(note, (node, detail) =>
      JobsDiagnostics?.trace?.(node, detail),
    );
    const follow = (rows, node, key) =>
      JobsControlFields.follow(rows, node, key);
    JobsDiagnostics?.observeOutcomes?.(outcome);
    // Inside a fill every page action belongs to its run: a cancelled or
    // superseded run takes no further action (JobsPageActions asks here).
    // Outside a fill there is no run to ask.
    let asking = false;
    function live() {
      if (!active || asking) return true;
      asking = true;
      try {
        return active.canProceed?.() !== false;
      } finally {
        asking = false;
      }
    }
    // One fill at a time owns the binding context, so a binding always reaches
    // the run whose fill declared it.
    async function within(context, fill) {
      const before = fillTail;
      let release;
      fillTail = new Promise((resolve) => {
        release = resolve;
      });
      await before;
      active = context;
      try {
        return await fill();
      } finally {
        active = null;
        release();
      }
    }
    // The one way an answer reaches a field: claim, write, confirm the page kept
    // it, then decide or abstain. A failure changes only this field's record.
    //   {specs}   semantic answers chosen from the control's own options
    //   {value}   an exact value (an AI or review-card answer, a rule's text)
    //   {checked} a checkbox state
    // A second automatic decider is a declaration error and is thrown.
    async function write(
      node,
      answer,
      {
        ledger: book = active?.ledger,
        root = book?.root || active?.root,
        decider = undefined,
        source = decider,
        reason = undefined,
        replace = false,
        canProceed = active?.canProceed || (() => true),
      } = {},
    ) {
      canProceed = act().guard(canProceed);
      if (!inScope(root, node))
        return { ok: false, reason: "Field is outside the active form" };
      const operation = ++diagnosticOperation;
      const evidence = (value) =>
        JobsDiagnostics?.evidence?.(node, { operation, ...value });
      evidence({
        stage: "write",
        result: "started",
        total: answer.specs?.length || 1,
      });
      let claim;
      try {
        claim = book?.claim(node, decider, { replace });
      } catch (error) {
        if (!act().live(canProceed)) throw error;
        // Refuse the second writer without replacing the first field's ledger
        // entry or aborting unrelated bindings in this page.
        return { ok: false, reason: String(error.message || error) };
      }
      // The page's operator can take this field while it is being written:
      // this writer then stops on the field only, and the run goes on.
      const revision = claim?.revision,
        owned = () => !claim || claim.revision === revision,
        run = canProceed;
      canProceed = () => owned() && run();
      const started = Date.now(),
        scans = JobsControlFields.scans?.() || 0;
      let written = null,
        why = "not committed",
        heldMs = 0,
        commitRevision;
      try {
        if (
          JobsPageCommit &&
          !(await JobsPageCommit.wait(node, { canProceed, idle: true }))
        )
          throw Error("Page definition update is not confirmed");
        commitRevision = JobsPageCommit?.revision(node);
        if (answer.checked !== undefined) {
          // A check goes through the field's setter (a widget's own); one radio
          // of a group, or a native input the scanner does not list, is set
          // with the primitive that setter uses.
          const reader = JobsControlFields.create(
            root?.ownerDocument || node.ownerDocument,
            () => root || node.ownerDocument,
            { write: true },
          );
          const row = reader.field(node),
            radio = node.matches?.('input[type="radio"]');
          if (
            radio
              ? node.checked === answer.checked
              : row && (row.raw === true) === answer.checked
          )
            written = row?.node || node;
          else if (row && !radio) {
            await reader.apply(row, answer.checked, canProceed, {
              replace: true,
              source,
              reason,
              decider,
            });
            written = row.node;
          } else {
            written = radio
              ? answer.checked &&
                (await JobsControlFields.writeChoice(node, { canProceed }))
              : await JobsControlFields.writeChecked(node, answer.checked, {
                  canProceed,
                });
            JobsDiagnostics?.trace?.(node, {
              source,
              decider,
              result: written ? "committed" : "not-committed",
            });
          }
        } else if (answer.value !== undefined) {
          const reader = JobsControlFields.create(
            root.ownerDocument || root,
            () => root,
            { write: true },
          );
          const row = reader.field(node);
          if (!row) throw Error("Field changed before writing");
          await reader.apply(row, answer.value, canProceed, {
            replace,
            source,
            reason,
            decider,
          });
          written = row.node;
        } else {
          let committed = 0,
            lastCommitted = -1;
          const missing = new Set();
          const chooseItem = async (item, spec) => {
            evidence({
              stage: "item",
              result: "started",
              item,
              total: answer.specs.length,
            });
            const chosen = await JobsControlFields.chooseSpec(node, spec, {
              canProceed,
              replace,
              source,
              decider,
            });
            if (chosen) {
              committed++;
              lastCommitted = Math.max(lastCommitted, item);
              missing.delete(item);
            } else missing.add(item);
            evidence({
              stage: "item",
              result: chosen ? "committed" : "failed",
              item,
              total: answer.specs.length,
              committed,
              ...(!chosen ? { reason: "not_committed" } : {}),
            });
          };
          for (const [item, spec] of answer.specs.entries())
            await chooseItem(item, spec);
          // A later retained selection is new evidence that the widget responds.
          // Recover earlier append failures once, inside the same writer/claim;
          // chooseSpec checks existing pills before any search or click.
          const recover = [...missing].filter(
            (item) =>
              item < lastCommitted && answer.specs[item]?.append === true,
          );
          for (const item of recover) {
            if (!act().live(canProceed) || !node.isConnected) break;
            note(
              "auto_choice_recovery",
              node,
              "Retry earlier append after a later commit",
            );
            await chooseItem(item, answer.specs[item]);
          }
          written = missing.size ? null : node;
        }
        const holding = Date.now();
        if (
          written &&
          JobsPageCommit &&
          !(await JobsPageCommit.wait(node, {
            canProceed,
            since: commitRevision,
          }))
        )
          throw Error("Page definition update is not confirmed");
        if (written && root && !(await hold(root, node, { canProceed })).kept) {
          written = null;
          why = "value not kept";
        }
        heldMs = Date.now() - holding;
      } catch (error) {
        evidence({ stage: "write", result: "failed", reason: "exception" });
        if (!act().live(run)) throw error;
        written = null;
        why = String(error?.message || error);
      }
      // One timing record per write: its duration, the kept check's share and the scans it used.
      const cost = {
        ms: Date.now() - started,
        heldMs,
        scans: (JobsControlFields.scans?.() || 0) - scans,
      };
      note("auto_write_timing", node, JSON.stringify(cost));
      if (book) {
        book.stats.writes++;
        book.stats.ms += cost.ms;
        book.stats.heldMs += cost.heldMs;
        book.stats.scans += cost.scans;
      }
      // Its result belongs to the operator who took the field, not this writer.
      if (!owned()) {
        note("auto_write_superseded", node, String(decider));
        return { ok: false, reason: "taken" };
      }
      evidence({
        stage: "write",
        result: written ? "kept" : "failed",
        ...(!written
          ? {
              reason: why === "value not kept" ? "value_lost" : "not_committed",
            }
          : {}),
      });
      if (written) book?.decide(node, decider);
      else book?.abstain(node, decider, why);
      return written ? { ok: true, node: written } : { ok: false, reason: why };
    }
    // A written value counts once the page keeps it for a quiet interval. Some
    // sites (Workday) re-render neighbouring fields shortly after a commit; the
    // next write waits for this instead of a fixed delay. Native controls commit
    // synchronously and their writer already verified them; only a registered
    // widget can re-render afterwards.
    async function hold(
      root,
      node,
      { canProceed = () => true, quiet = 200, timeout = 2000 } = {},
    ) {
      if (!JobsControlFields.component(node)) return { kept: true };
      const doc = root.ownerDocument || root,
        reader = JobsControlFields.create(doc, () => root);
      const start = reader.scan().find((row) => holds(row, node)),
        key = start && fieldKey(start);
      let row = start,
        readable = false;
      const read = () => {
        row = follow(reader.scan(), node, key);
        readable =
          !!row &&
          !row.public.invalid &&
          (row.public.type !== "combobox" || !!reader.response(row));
        // A dropdown can already hold the selected value while its popup is
        // closing. Keep that value separate from whether it is readable yet;
        // a synthetic `true` would compare unequal to the eventual answer.
        return row?.public.filled ? stableStringify(row.raw) : null;
      };
      // Kept: the field holds a value at the end, the one the write produced or
      // one that appeared late. An empty field was not kept. The field is read
      // again only after the page changed; a quiet page needs no scan.
      let dirty = false;
      const observer = new doc.defaultView.MutationObserver(() => {
        dirty = true;
      });
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      const first = read(),
        kept = (now) =>
          readable && now !== null && (now === first || first === null);
      let last = first,
        since = Date.now();
      try {
        const settled = () => {
          if (!act().live(canProceed)) return { cancelled: true };
          if (dirty) {
            dirty = false;
            const wasReadable = readable;
            const now = read();
            if (now !== last || readable !== wasReadable) {
              last = now;
              since = Date.now();
              return null;
            }
          }
          return Date.now() - since >= quiet && (readable || last === null)
            ? { kept: kept(last) }
            : null;
        };
        let done = await JobsDOMWait.until(settled, {
          root: doc,
          timeout,
          interval: 50,
        });
        // A hidden tab runs the site's timers about once a minute, so its
        // widget commits late. Not settling yet is not a lost value there;
        // give the throttled page one such period before judging.
        if (!done && doc.visibilityState === "hidden")
          done = await JobsDOMWait.until(settled, {
            root: doc,
            timeout: HIDDEN_COMMIT_MS,
            interval: 50,
          });
        const result = done ? done.kept === true : kept(last);
        note(
          "auto_control_result",
          node,
          JSON.stringify({
            component: row?.public.component,
            completion: row?.public.completion || "detached",
          }),
        );
        return { kept: result, row };
      } finally {
        observer.disconnect();
      }
    }
    const held = async (root, node, options) =>
      (await hold(root, node, options)).kept;
    // The page has stopped changing (late validation, re-render) for a quiet
    // interval; bounded, never an error.
    function quiet(root, { interval = 150, timeout = 1500 } = {}) {
      const view = (root.ownerDocument || root).defaultView;
      return new Promise((resolve) => {
        let timer;
        const done = () => {
          observer.disconnect();
          view.clearTimeout(timer);
          view.clearTimeout(limit);
          resolve(undefined);
        };
        const observer = new view.MutationObserver(() => {
          view.clearTimeout(timer);
          timer = view.setTimeout(done, interval);
        });
        observer.observe(root, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        const limit = view.setTimeout(done, timeout);
        timer = view.setTimeout(done, interval);
      });
    }
    // A binding's field: a CSS selector, an XPath (starting with / or (), or a
    // function returning the node.
    function locate(find) {
      if (typeof find === "function") return find();
      const root = active?.root || document;
      if (!/^\(*\.?\//.test(find)) return root.querySelector(find);
      const doc = root.ownerDocument || root;
      const matches = doc.evaluate(
        find,
        root,
        null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
        null,
      );
      // Absolute XPath expressions retain their document semantics. Filter all
      // results instead of silently choosing another form's first match.
      for (let i = 0; i < matches.snapshotLength; i++) {
        const node = matches.snapshotItem(i);
        if (inScope(root, node)) return node;
      }
      return null;
    }
    // Bindings locate a field and name its Profile fact; answers supports a
    // multi-value field (skills). after waits for fields revealed by this write.
    // revealsFields records fields that appeared during a verified write.
    // Only replace:true may overwrite an existing value.
    async function bind(
      bindings,
      { canProceed = active?.canProceed || (() => true) } = {},
    ) {
      canProceed = act().guard(canProceed);
      const results = [];
      for (const binding of bindings) {
        if (!act().live(canProceed)) break;
        let node = null;
        try {
          node = locate(binding.find);
        } catch {
          node = null;
        }
        if (!node || !inScope(active?.root, node)) {
          results.push(null);
          continue;
        }
        if (active?.canFill?.(node) === false) {
          note("auto_binding_disabled", node, binding.name);
          results.push(null);
          continue;
        }
        if (binding.whenEmpty) {
          const reader = JobsControlFields.create(document);
          const rows = reader.scan();
          const occupied = [binding.whenEmpty].flat().some((find) => {
            let other;
            try {
              other = locate(find);
            } catch {
              return true;
            }
            if (!other) return false;
            const row = rows.find(
              (row) => row.node === other || row.group?.includes(other),
            );
            return (
              !row ||
              row.public.filled ||
              row.public.commitState === "unconfirmed"
            );
          });
          if (occupied) {
            note("auto_binding_preserved_existing", node, binding.name);
            results.push(null);
            continue;
          }
        }
        if (binding.topic) {
          // Structure only. The topic registry decides from the actual complete
          // caption; identifying a consent control never supplies agreement.
          node.dataset.jobsTopic = String(binding.topic);
          results.push(null);
          continue;
        }
        const answer =
          binding.answers ||
          (typeof binding.answer === "function"
            ? await binding.answer(node)
            : binding.answer);
        if (
          binding.checked === undefined &&
          (answer == null || answer === "")
        ) {
          results.push(null);
          continue;
        }
        const book = active?.ledger;
        const reader =
          binding.revealsFields && book
            ? JobsControlFields.create(document, () => book.root)
            : null;
        const before = reader?.scan();
        const oldController = before?.find((row) => holds(row, node));
        const result = await write(
          node,
          binding.checked !== undefined
            ? { checked: binding.checked }
            : { specs: binding.answers || [answer] },
          {
            decider: "binding:" + binding.name,
            replace: binding.replace === true,
            canProceed,
          },
        );
        if (!result.ok)
          note(
            "auto_binding_failed",
            node,
            binding.name + ": " + result.reason.slice(0, 120),
          );
        results.push(result.ok ? result.node : null);
        if (result.ok && before && oldController && act().live(canProceed)) {
          const rows = reader.scan();
          const controller = follow(
            rows,
            oldController.node,
            fieldKey(oldController),
          );
          const value = controller && stableStringify(controller.raw);
          if (
            controller?.public.filled &&
            !controller.public.invalid &&
            value !== stableStringify(oldController.raw)
          ) {
            const existing = new Set(before.map(fieldKey));
            const nodes = new Set(before.map((row) => row.node));
            const origin = book.entry(controller);
            for (const row of rows)
              if (
                row !== controller &&
                !nodes.has(row.node) &&
                !existing.has(fieldKey(row))
              )
                book.entry(row).revealedBy = { origin, value };
          }
        }
        if (result.ok && binding.after) await binding.after(node, canProceed);
      }
      return results;
    }
    // One adapter section (contact, history, disclosures...). A failing section
    // is recorded and the fill continues; the step's final readiness check, not
    // the section, decides whether it may navigate. A replaced page still stops.
    async function section(name, run, { canProceed = () => true } = {}) {
      try {
        return await run();
      } catch (error) {
        if (!act().live(canProceed)) throw error;
        note(
          "auto_section_failed",
          null,
          name + ": " + String(error?.message || error).slice(0, 120),
        );
        return null;
      }
    }
    // A step is ready when its fields stop changing: the same controls for a
    // short quiet interval. Replaces fixed delays; bounded, never an error.
    async function settled(
      root,
      { quiet = 300, timeout = 3000, canProceed = () => true } = {},
    ) {
      if (!root?.isConnected) return false;
      const reader = JobsControlFields.create(
        root.ownerDocument || root,
        () => root,
      );
      const shape = () =>
        reader
          .scan()
          .map((row) => row.public.id + ":" + row.public.type)
          .join("|");
      let previous = null,
        since = Date.now();
      const done = await JobsDOMWait.until(
        () => {
          if (!act().live(canProceed) || !root.isConnected)
            return { cancelled: true };
          const current = shape();
          if (current !== previous || !current) {
            previous = current;
            since = Date.now();
            return null;
          }
          return Date.now() - since >= quiet ? { ready: true } : null;
        },
        { root: root.ownerDocument || root, timeout, interval: 100 },
      );
      return done?.ready === true;
    }
    // Answers a person typed for questions the rules did not answer, for the
    // original saved-response capture at submit.
    function unresolved(root, answered) {
      if (!root?.isConnected) return [];
      const reader = JobsControlFields.create(
        root.ownerDocument || root,
        () => root,
      );
      return reader
        .scan()
        .filter((row) => !answered.has(row.node))
        .map((row) => reader.response(row))
        .filter(Boolean);
    }
    JobsFormPipeline = Object.freeze({
      beginEntry(scope) {
        if (
          !act().allowed() ||
          !scope?.isConnected ||
          (active && !inScope(active.root, scope))
        )
          return false;
        JobsControlFields.beginEntry(scope);
        return true;
      },
      bind,
      write,
      unresolved,
      settled,
      held,
      quiet,
      section,
      within,
      live,
      ledger,
      ledgerFor,
      outcome,
      release,
      answered,
    });
  })();
}
