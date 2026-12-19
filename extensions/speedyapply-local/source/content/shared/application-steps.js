import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsAvailability } from "../../../src/custom/job-availability.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import {
  openedTabSince,
  untilAnswered,
  watchPageLeaving,
} from "../../../src/custom/page-answer.js";
import { runAccountStep } from "./account-step.js";

// How long a clicked Apply may show nothing before the person is asked to
// open the application themselves.
const ENTRY_RESPONSE_MS = 10000;

// A declaration names a platform control, never an inferred Apply/Submit.
// Pick the visible copy: career sites often keep a second mobile header hidden.
export function jobsStepControl(declaration, root = document) {
  if (!declaration) return null;
  const { find, name, shadow, match } =
    typeof declaration === "string" ? { find: declaration } : declaration;
  const nodes = /^\(*\.?\//.test(find)
    ? (() => {
        const result = document.evaluate(
          find,
          root,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null,
        );
        return Array.from({ length: result.snapshotLength }, (_, i) =>
          result.snapshotItem(i),
        );
      })()
    : Array.from(root.querySelectorAll(find));
  const reader = JobsControlFields.create(document);
  const available = (node) =>
    reader.visible(node) &&
    !node.disabled &&
    !node.matches('[disabled],[aria-disabled="true"]');
  const targets = shadow
    ? nodes
        .filter(available)
        .flatMap((host) => [
          ...(host.shadowRoot?.querySelectorAll(shadow) || []),
        ])
    : nodes;
  return (
    targets.find(
      (node) =>
        available(node) &&
        (!match || match(node)) &&
        (!name ||
          (
            node.getAttribute("aria-label") ||
            node.value ||
            node.textContent ||
            ""
          )
            .trim()
            .replace(/\s+/g, " ")
            .toLowerCase() === name.toLowerCase()),
    ) || null
  );
}

export function jobsEntryPage(entry, url = location.href) {
  return !!(
    entry?.page?.test(url) &&
    (!entry.form || !jobsStepControl(entry.form))
  );
}

export function jobsEntryStage(entry, url = location.href) {
  if (jobsEntryPage(entry?.continuation, url)) return entry.continuation;
  if (jobsEntryPage(entry, url)) return entry;
  return jobsEntryPage(entry?.alternate, url) ? entry.alternate : null;
}

async function request(type, action, extra = {}) {
  const result = await chrome.runtime.sendMessage({ type, action, ...extra });
  if (!result || result.error)
    throw Error(result?.error || "申请状态暂时不可用");
  return result.data ?? result;
}

async function waitForEntry(read, signal) {
  const visibilityChanged = Symbol();
  for (;;) {
    const hidden = document.visibilityState === "hidden";
    // Some career boards hold their first render until Chrome shows the tab.
    // An already-rendered background control is still actionable immediately.
    const found = await JobsDOMWait.until(
      () =>
        read() ||
        (hidden !== (document.visibilityState === "hidden")
          ? visibilityChanged
          : null),
      { signal, timeout: hidden ? null : 10000 },
    );
    if (found !== visibilityChanged) return found;
  }
}

// Only the extension's automatic Apply click owns the target for this instant.
// A button can be nested in the link. Keep the original click and its handlers,
// including sites that open their own window or cancel the navigation.
function clickEntry(node, press) {
  const activate = press ? JobsPageActions.press : JobsPageActions.click;
  const link = node.closest("a[href]:not([download])");
  if (
    !link ||
    window !== window.top ||
    !["https:", "http:"].includes(link.protocol)
  )
    return activate(node);
  const original = link.getAttribute("target");
  const target =
    original ?? document.querySelector("base[target]")?.getAttribute("target");
  if (target?.toLowerCase() !== "_blank") return activate(node);
  try {
    link.target = "_self";
    return activate(node);
  } finally {
    if (link.target === "_self") {
      if (original === null) link.removeAttribute("target");
      else link.target = original;
    }
  }
}

// Entry is part of the tab's application, before a Profile or form run exists.
// The worker claims it before clicking, including simultaneous iframe callers.
export async function jobsOpenApplication(
  entry,
  { ctx, setMessage, restart, autofillSettings, jobsAdapterId },
) {
  watchPageLeaving();
  const live = JobsPageActions.guard(
    () => !ctx?.isInvalid && !JobsAvailability?.unavailable(),
  );
  const here = location.href;
  const active = () => live() && location.href === here && jobsEntryPage(entry);
  const manualPhase = entry.manualPhase;
  if (
    manualPhase &&
    (!entry.steps?.length ||
      navigationAction(autofillSettings, "next") !== "next")
  ) {
    if (active()) setMessage(manualPhase);
    return;
  }
  if (entry.waitForLoad && document.readyState !== "complete") {
    setMessage("waiting-application-entry");
    await JobsDOMWait.until(
      () => document.readyState === "complete" || !active(),
      {
        signal: ctx?.signal,
        interval: 100,
      },
    );
    if (!active() || jobsEntryStage(entry) !== entry) return;
  }
  const steps = entry.steps;
  const startedAt = Date.now();
  let claimed = false;
  for (let i = 0; i < steps.length && active(); i++) {
    const read = () => {
      if (!active()) return { left: true };
      if (entry.frame && jobsStepControl(entry.frame))
        return { delegated: true };
      for (let n = i; n < steps.length; n++) {
        const node = jobsStepControl(steps[n]);
        if (node) return { node, index: n };
      }
      return null;
    };
    const current = read();
    if (!current) setMessage("waiting-application-entry");
    const found = current || (await waitForEntry(read, ctx?.signal));
    if (!live()) return;
    if (found?.left) break;
    if (found?.delegated) {
      setMessage("opening-application");
      return;
    }
    if (!found) {
      setMessage(manualPhase || "entry-unavailable");
      return;
    }
    if (!claimed) {
      const target = entry.followLink && found.node.href;
      const result = await request(
        "jobs:application-run",
        entry.action || "enter",
        target ? { entryTarget: target } : {},
      );
      if (!active()) return;
      if (target && (!found.node.isConnected || found.node.href !== target)) {
        setMessage("entry-unavailable");
        return;
      }
      if (!result.ok) {
        setMessage(manualPhase || "entry-claimed");
        return;
      }
      claimed = true;
    }
    if (!active()) return;
    // A menu can reuse a node for a different provider while the worker
    // grants the claim. Recheck the declared action before pressing it.
    const step = steps[found.index];
    if (
      (manualPhase || (typeof step === "object" && step.match)) &&
      jobsStepControl(step) !== found.node
    ) {
      setMessage(manualPhase || "entry-unavailable");
      return;
    }
    setMessage("opening-application");
    if (step.navigate?.(found.node) && window === window.top) {
      if (!JobsPageActions.allowed() || !active()) return;
      if (window.navigation?.navigate)
        window.navigation.navigate(found.node.href);
      else window.location.assign(found.node.href);
      i = found.index;
      continue;
    }
    const clicked = manualPhase
      ? JobsPageActions.click(found.node)
      : clickEntry(found.node, step.press);
    if (!clicked) return;
    i = found.index;
  }
  // The click is answered by the page: it leaves, the form appears in place,
  // or it opens the application in another tab. Until then the entry is
  // still opening.
  const elsewhere = () => openedTabSince(startedAt);
  if (claimed && active() && !elsewhere()) {
    const since = Date.now();
    const answered = await untilAnswered(() => !active() || elsewhere(), {
      since,
      wait: ENTRY_RESPONSE_MS,
      signal: ctx?.signal,
    });
    if (!answered && !ctx?.signal?.aborted && active() && !elsewhere())
      JobsDiagnostics?.entryTimeout?.(jobsAdapterId, since);
  }
  // A same-URL expansion and an SPA navigation both become a fresh form
  // session. A new tab has its own shell and inherits the run in the worker.
  if (live() && !jobsEntryPage(entry)) return restart?.();
  if (live())
    setMessage(
      manualPhase || (elsewhere() ? "application-handoff" : "entry-opened"),
    );
}

// The entry and account steps share the same declared control resolver.
export async function jobsAccountStep(options) {
  return runAccountStep(options);
}
