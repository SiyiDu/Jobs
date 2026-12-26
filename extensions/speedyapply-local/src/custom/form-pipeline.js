import { resumePending } from "./upload-completion.js";
import { pageLifetime } from "./page-lifetime.js";
import { shape } from "./automatic-field-policy.js";
import { optionalBlank } from "./completion-issues.js";
import { sameValue, stableStringify } from "./stable-value.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsDOMWait } from "./dom-wait.js";
import { JobsPageCommit } from "./page-commit.js";
import { createLedger, fieldKey, inScope, holds } from "./field-ledger.js";
// About one timer period of a hidden tab under intensive throttling, plus margin.
const HIDDEN_COMMIT_MS = 65000;
const note = (type, node, detail) => JobsDiagnostics?.note(type, node, detail);
let diagnosticOperation = 0;
let active = null,
  fillTail = Promise.resolve(undefined);
const ledger = (root) =>
  createLedger(root, note, (node, detail) =>
    JobsDiagnostics?.trace?.(node, detail),
  );
const follow = (rows, node, key) => JobsControlFields.follow(rows, node, key);
// One fill at a time owns the binding context, so a binding always reaches
// the run whose fill declared it.
async function within(context, fill) {
  const before = fillTail;
  let release;
  fillTail = new Promise((resolve) => {
    release = resolve;
  });
  await before;
  active = { ...context };
  const unbind = pageLifetime.bindFill(
    () => !active?.sectionHold && context.canProceed?.() !== false,
  );
  try {
    const result = await fill();
    // An ignored section result must never turn into permission to navigate.
    return active.sectionHold || result;
  } finally {
    unbind();
    active = null;
    release();
  }
}
// Re-read after a write or a later validation. Never replay a write into
// a replacement. A matching caption alone cannot transfer an answer.
export function readWrittenRow(reader, row, value, book, record) {
  if (row.node.isConnected) return reader.read(row);
  const next = reader.replacement(row);
  if (
    !record ||
    !next ||
    shape(next) !== shape(row) ||
    book?.peek(next.node) !== record ||
    !sameValue(next.raw, value) ||
    !(value === "" ? optionalBlank(next.public) : reader.response(next))
  )
    return null;
  return next;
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
  canProceed = JobsPageActions.guard(canProceed);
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
    if (!JobsPageActions.live(canProceed)) throw error;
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
    commitRevision,
    retryEmpty,
    resolvedRow,
    resolvedValue;
  // Both literal answers and adapter specs ultimately resolve to the
  // control's value (which may differ from its displayed option label).
  const onResolved = (row, value) => {
    resolvedRow = row;
    resolvedValue = value;
  };
  // Reuse the exact selection after asynchronous validation. A newer
  // claim invalidates this read even if the new answer happens to match.
  const readback = (
    reader = JobsControlFields.create(
      node.ownerDocument,
      () => root || node.ownerDocument,
    ),
  ) => {
    if (!owned()) return null;
    return resolvedRow
      ? readWrittenRow(reader, resolvedRow, resolvedValue, book, claim)
      : reader.field(written);
  };
  const quiet = JobsControlFields.component(node)?.api?.settleMs?.(node);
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
          onResolved,
          replace: true,
          source,
          reason,
          decider,
        });
        written = row.node;
      } else {
        written = radio
          ? answer.checked &&
            (await JobsControlFields.writeChoice(node, {
              canProceed,
              scope: root,
            }))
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
      onResolved(row, answer.value);
      const apply = () =>
        reader.apply(row, answer.value, canProceed, {
          onResolved,
          replace,
          source,
          reason,
          decider,
        });
      const url = node.ownerDocument.location.href;
      if (
        quiet &&
        decider === "ai" &&
        !replace &&
        claim &&
        !row.public.filled
      ) {
        // reader.apply revalidates the question, scope and conditions.
        const options = stableStringify(row.public.options);
        // One retry under the original claim. Never replay over a different
        // question, a replacement node, a retained answer or a human edit.
        retryEmpty = async () => {
          if (
            !(await JobsPageCommit.wait(node, {
              canProceed,
              since: commitRevision,
            }))
          )
            return false;
          if (
            !canProceed() ||
            !inScope(root, node) ||
            node.ownerDocument.location.href !== url
          )
            return false;
          const fresh = reader.field(node);
          if (
            !fresh ||
            fresh.node !== node ||
            fresh.public.filled ||
            fresh.public.required !== row.public.required ||
            stableStringify(fresh.public.options) !== options
          )
            return false;
          note("auto_choice_recovery", node, "Retry rolled-back selection");
          await apply();
          return true;
        };
      }
      await apply();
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
          onResolved,
          root,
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
        (item) => item < lastCommitted && answer.specs[item]?.append === true,
      );
      for (const item of recover) {
        if (!JobsPageActions.live(canProceed) || !node.isConnected) break;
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
    const waitForCommit = async () => {
      if (
        JobsPageCommit &&
        !(await JobsPageCommit.wait(node, {
          canProceed,
          since: commitRevision,
        }))
      )
        throw Error("Page definition update is not confirmed");
    };
    const kept = async () => {
      await waitForCommit();
      if (!root) return true;
      const before = quiet && JobsPageCommit.revision(node);
      const control =
        !node.isConnected && resolvedRow ? readback()?.node : node;
      if (!control) return false;
      const result = await hold(root, control, { canProceed, quiet });
      // A definition fetch can start after the first idle check. Its response
      // may replace the visible selection while the next field waits.
      if (quiet && before !== JobsPageCommit.revision(node)) {
        await waitForCommit();
        return result.kept && (await hold(root, control, { canProceed })).kept;
      }
      return result.kept;
    };
    if (
      written &&
      !(await kept()) &&
      !(retryEmpty && (await retryEmpty()) && (await kept()))
    ) {
      written = null;
      why = "value not kept";
    }
    if (written && !written.isConnected && resolvedRow) {
      written = readback()?.node;
      if (!written) why = "value not kept";
    }
    heldMs = Date.now() - holding;
  } catch (error) {
    evidence({ stage: "write", result: "failed", reason: "exception" });
    if (!JobsPageActions.live(run)) throw error;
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
  // The ledger may have followed a replacement while the write committed.
  const target = claim?.node ?? node;
  if (written) book?.decide(target, decider);
  else book?.abstain(target, decider, why);
  return written
    ? { ok: true, node: written, readback }
    : { ok: false, reason: why };
}
// A written value counts once the page keeps it for a quiet interval. Some
// sites (Workday) re-render neighbouring fields shortly after a commit; the
// next write waits for this instead of a fixed delay. Native controls commit
// synchronously and their writer already verified them; only a registered
// widget can re-render afterwards.
async function hold(
  root,
  node,
  {
    canProceed = /** @type {() => boolean} */ (() => true),
    quiet = 200,
    timeout = 2000,
  } = {},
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
  // again on mutations and once at the boundary. A direct .value reset
  // (including an inner shadow input) need not emit any DOM mutation.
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
      if (!JobsPageActions.live(canProceed)) return { cancelled: true };
      const due =
        Date.now() - since >= (last === null ? Math.min(quiet, 200) : quiet);
      if (dirty || due) {
        dirty = false;
        const wasReadable = readable;
        const now = read();
        if (now !== last || readable !== wasReadable) {
          last = now;
          since = Date.now();
          return null;
        }
      }
      return due && (readable || last === null) ? { kept: kept(last) } : null;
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
    const result = done
      ? done.kept === true
      : JobsPageActions.live(canProceed) && kept(read());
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
function locate(find, root = active?.root || document) {
  if (typeof find === "function") return find();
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
  {
    canProceed = active?.canProceed || (() => true),
    preserve = false,
    onWrite = undefined,
    beforeBinding = undefined,
  } = {},
) {
  canProceed = JobsPageActions.guard(canProceed);
  const results = [];
  for (const binding of bindings) {
    if (
      !JobsPageActions.live(canProceed) ||
      (beforeBinding && !beforeBinding())
    )
      break;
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
          !row || row.public.filled || row.public.commitState === "unconfirmed"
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
    // No fresh ownership evidence survives a reload. Keep populated controls
    // and outstanding review cards even if a binding normally replaces them.
    const restoring = (preserve || active?.resume) && !binding.repairInvalid;
    if (restoring) {
      const reader = active
        ? (active.reader ??= JobsControlFields.create(
            document,
            () => active?.root || document,
          ))
        : JobsControlFields.create(document);
      const row = reader.field(node);
      if (
        row?.public.filled ||
        row?.public.commitState === "unconfirmed" ||
        node.matches?.("[data-jobs-ai-review],[data-jobs-review-pending]") ||
        (!row && (node.checked || node.value?.trim?.()))
      ) {
        note("auto_binding_preserved_existing", node, binding.name);
        results.push(null);
        continue;
      }
    }
    const answer =
      binding.answers ||
      (typeof binding.answer === "function"
        ? await binding.answer(node)
        : binding.answer);
    if (binding.checked === undefined && (answer == null || answer === "")) {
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
        replace: !restoring && binding.replace === true,
        canProceed,
      },
    );
    if (!result.ok)
      note(
        "auto_binding_failed",
        node,
        binding.name + ": " + result.reason.slice(0, 120),
      );
    onWrite?.(binding, result);
    results.push(result.ok ? result.node : null);
    if (
      result.ok &&
      before &&
      oldController &&
      JobsPageActions.live(canProceed)
    ) {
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
    if (result.ok && binding.after)
      await binding.after(result.node, canProceed);
  }
  return results;
}
function reportSection(name, state, count = undefined) {
  active?.onSection?.(name, state, count);
}
// A caller may use the result to continue an editor. A dropped hold must
// still reach the owning run, even for an optional, collapsed section.
async function section(
  name,
  run,
  { canProceed = /** @type {() => boolean} */ (() => true) } = {},
) {
  const history = {
    employment: "experience",
    experience: "experience",
    education: "education",
    "education-history": "education",
    languages: "languages",
    skills: "skills",
  }[name];
  if (active?.sectionHold) return active.sectionHold;
  if (!JobsPageActions.live(canProceed)) return;
  const previous = active?.section;
  if (active) active.section = name;
  reportSection(name, "running");
  note("auto_section_started", null, name);
  const remember = (result) => {
    reportSection(
      name,
      result?.hold || result?.continueFill
        ? "held"
        : result === false
          ? "skipped"
          : "checked",
    );
    if (!result?.hold || result.continueFill) return result;
    const held = { ...result, stopForSection: true };
    if (history) held.historySection ??= history;
    if (name === "resume") held.waitForAttachment = true;
    if (active) active.sectionHold ??= held;
    return held;
  };
  try {
    const result = await run();
    if (!JobsPageActions.live(canProceed)) return;
    note(
      result?.hold ? "auto_section_held" : "auto_section_finished",
      null,
      name,
    );
    return remember(result);
  } catch (error) {
    if (!JobsPageActions.live(canProceed)) throw error;
    note("auto_section_failed", null, name);
    return remember(
      history
        ? { hold: "Review existing history rows", manualReview: true }
        : name === "resume"
          ? resumePending
          : { hold: "Section filling stopped", manualReview: true },
    );
  } finally {
    if (active) active.section = previous;
  }
}
// Sections run in site order. Never continue a parser, editor or a replaced
// application by running the next callback against whatever is now visible.
async function sections(steps, canProceed = () => true) {
  const pending = Object.entries(steps).filter(([, run]) => run);
  for (const [name] of pending) reportSection(name, "waiting");
  async function advance(live) {
    while (pending.length && JobsPageActions.live(live)) {
      const [name, run] = pending.shift();
      const result = await section(name, () => run(live), { canProceed: live });
      if (result?.continueFill) {
        // The same editor must finish after review, before any later steps.
        pending.unshift([name, result.continueFill]);
        return { ...result, continueFill: advance };
      }
      if (result?.hold) return result;
    }
  }
  return advance(canProceed);
}
// A step is ready when its fields stop changing: the same controls for a
// short quiet interval. Replaces fixed delays; bounded, never an error.
async function settled(
  root,
  {
    quiet = 300,
    timeout = 3000,
    canProceed = /** @type {() => boolean} */ (() => true),
  } = {},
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
      if (!JobsPageActions.live(canProceed) || !root.isConnected)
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
export const JobsFormPipeline = Object.freeze({
  // The adapter can interleave ordinary decisions with its own bindings.
  // The field writer and the ledger still belong to a single attempt.
  planRules: (include) => active?.planRules?.(include) ?? [],
  beginEntry(scope) {
    if (
      !JobsPageActions.allowed() ||
      !scope?.isConnected ||
      (active && !inScope(active.root, scope))
    )
      return false;
    JobsControlFields.beginEntry(scope);
    return true;
  },
  bind,
  locate,
  write,
  unresolved,
  settled,
  // A country selection can replace its dependent region controls.
  settleForm(node, canProceed) {
    return settled(node.closest("form") || active?.root || document.body, {
      canProceed,
    });
  },
  held,
  quiet,
  section,
  sections,
  reportSection,
  progress(done, total) {
    if (active?.section)
      reportSection(active.section, "running", { done, total });
  },
  within,
  ledger,
});
