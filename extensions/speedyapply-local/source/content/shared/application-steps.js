import { jobsStepControl } from "./step-control.js";
export { jobsStepControl };
import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsAvailability } from "../../../src/custom/job-availability.js";
import { manualEntryPhases } from "../../../src/custom/status-catalog.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import {
  openedTabSince,
  untilAnswered,
  watchPageLeaving,
} from "../../../src/custom/page-answer.js";
import {
  jobsPdfFileFromBase64,
  uploadPdf,
} from "../../../src/custom/pdf-upload.js";
import { runAccountStep } from "./account-step.js";

// How long a clicked Apply may show nothing before the person is asked to
// open the application themselves.
const ENTRY_RESPONSE_MS = 10000;

export function jobsEntryPage(entry, url = location.href) {
  return !!(
    entry?.page?.test(url) &&
    (!entry.form || !jobsStepControl(entry.form))
  );
}

export function jobsEntryStage(entry, url = location.href) {
  if (jobsEntryPage(entry?.preliminary, url)) return entry.preliminary;
  if (jobsEntryPage(entry?.continuation, url)) return entry.continuation;
  if (jobsEntryPage(entry, url)) return entry;
  return jobsEntryPage(entry?.alternate, url) ? entry.alternate : null;
}

const manualStep = (entry) =>
  Object.hasOwn(manualEntryPhases, entry.manualPhase)
    ? entry.manualPhase
    : undefined;

// Reuse the route's live controls, including a form or a later entry stage
// that has replaced the posting while its old notice is still visible.
export function jobsEmptyPosting(entry) {
  return !!(
    entry?.steps?.length &&
    jobsEntryStage(entry) === entry &&
    !manualStep(entry) &&
    !jobsStepControl(entry.frame) &&
    !entry.steps.some((step) => jobsStepControl(step))
  );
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
function clickEntry(node, press, popupEvent) {
  const activate = press ? JobsPageActions.press : JobsPageActions.click;
  if (popupEvent) {
    window.dispatchEvent(new Event(popupEvent));
    try {
      return activate(node);
    } finally {
      window.dispatchEvent(new Event(popupEvent + "-end"));
    }
  }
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

// Only on a declared application-method chooser. A hidden file control
// needs a visible associated label or the adapter's explicit device trigger.
function resumeChoice(method) {
  const reader = JobsControlFields.create(document);
  const inputs = Array.from(document.querySelectorAll("input")).filter(
    (input) => {
      if (input.type !== "file") return false;
      if (
        method &&
        input.matches(method.input) &&
        jobsStepControl(method.trigger)
      )
        return true;
      const labels = Array.from(input.labels || []);
      return (
        (reader.visible(input) ||
          labels.some((label) => reader.visible(label))) &&
        [
          input.name,
          input.id,
          input.getAttribute("aria-label"),
          ...labels.map((label) => label.textContent),
        ].some((value) =>
          /^(?:upload[ _-]*)?(?:resume|résumé|cv)(?:[ _-]*file)?$/i.test(
            value?.trim(),
          ),
        )
      );
    },
  );
  if (!inputs.length) return null;
  const [input] = inputs;
  if (
    inputs.length !== 1 ||
    input.files.length ||
    input.matches(":disabled,[aria-disabled=true]") ||
    (input.accept &&
      !input.accept
        .split(",")
        .some((type) =>
          /^(?:\.pdf|application\/pdf|\*\/\*)$/i.test(type.trim()),
        )) ||
    chooserInUse(method)
  )
    return { blocked: true };
  return {
    input,
    method: method && input.matches(method.input) ? method : null,
  };
}

function chooserInUse(method) {
  const reader = JobsControlFields.create(document);
  return (
    !!jobsStepControl(method?.alternate) ||
    [
      ...document.querySelectorAll("textarea"),
      ...document.querySelectorAll("input"),
    ].some(
      (field) =>
        ["text", "email", "password", "textarea"].includes(field.type) &&
        field.value &&
        reader.visible(field),
    )
  );
}

// Run the site's method selection before filling. Cancel only the native
// picker requested synchronously for this input, leaving page handlers intact.
function selectResumeMethod(input, method) {
  if (!method?.trigger) return true;
  const trigger = jobsStepControl(method.trigger, document, true);
  if (!trigger || !input.form) return false;
  const preventPicker = (event) => event.preventDefault();
  input.addEventListener("click", preventPicker, true);
  try {
    return JobsPageActions.click(trigger);
  } finally {
    input.removeEventListener("click", preventPicker, true);
  }
}

// A direct upload can advance the page itself. Only a declared file-step
// Continue may be pressed, and only for the very file we supplied.
async function uploadChoice(choice, resume, done, signal, setMessage) {
  const { input, method } = choice;
  setMessage("uploading-resume");
  const file = jobsPdfFileFromBase64(resume.resumeBase64, resume.fileName);
  const form = input.form;
  const current = () =>
    !done() &&
    input.isConnected &&
    input.form === form &&
    input.type === "file" &&
    !input.matches(":disabled,[aria-disabled=true]") &&
    (!method || input.matches(method.input)) &&
    !chooserInUse(method);
  if (!selectResumeMethod(input, method) || !current() || input.files.length) {
    if (!done()) setMessage("choose-application-method");
    return;
  }
  const uploaded = await JobsDiagnostics.perform(
    "upload",
    () => input,
    () =>
      uploadPdf(input, file, () => current() && !input.files.length, {
        canProceed: current,
        signal,
      }),
  );
  if (done()) return;
  if (!uploaded) return void setMessage("resume-upload-failed");
  if (!method?.next) return true;
  const unchanged = () => current() && input.files?.[0] === file && input.form;
  const button = () =>
    unchanged() && jobsStepControl(method.next, input.form, true);
  await JobsDOMWait.until(() => !unchanged() || button(), {
    signal,
    timeout: ENTRY_RESPONSE_MS,
  });
  if (done()) return;
  const control = button();
  if (
    !control ||
    control.form !== input.form ||
    !JobsPageActions.click(control)
  )
    return void setMessage("resume-save-unconfirmed");
  if (!done()) setMessage("opening-application");
  return true;
}

// The worker claims the entry before a click or upload, including across frames.
export async function jobsOpenApplication(
  entry,
  { ctx, setMessage, restart, autofillSettings, jobsAdapterId, getProfile },
) {
  watchPageLeaving();
  const live = JobsPageActions.guard(
    () => !ctx?.isInvalid && !JobsAvailability?.unavailable(),
  );
  const here = location.href;
  const active = () =>
    live() &&
    !ctx?.signal?.aborted &&
    location.href === here &&
    jobsEntryStage(entry) === entry;
  const manualPhase = manualStep(entry);
  const chooser = manualPhase === "choose-application-method";
  if (
    manualPhase &&
    ((!entry.steps?.length && !chooser) ||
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
  const steps = entry.steps || [];
  const startedAt = Date.now();
  const elsewhere = () => openedTabSince(startedAt);
  const done = () => !active() || elsewhere();
  const blocked = () => {
    if (!entry.retryPosting) return false;
    // The backdrop itself can be aria-hidden even while intercepting clicks.
    const filter = document.querySelector(".onetrust-pc-dark-filter");
    return !!(
      jobsStepControl(
        '[role=dialog][aria-modal=true][aria-label*="cookie" i]',
      ) ||
      (filter &&
        jobsStepControl("#onetrust-banner-sdk") &&
        !filter.hasAttribute("hidden") &&
        getComputedStyle(filter).display !== "none" &&
        getComputedStyle(filter).visibility !== "hidden")
    );
  };
  async function attempt() {
    let resumeAttempt = false,
      claimed = false,
      canRetry = false;
    const count = steps.length || (chooser ? 1 : 0);
    for (let i = 0; i < count && active(); i++) {
      const read = () => {
        if (done()) return { left: true };
        if (blocked()) return { cookie: true };
        if (entry.frame && jobsStepControl(entry.frame))
          return { delegated: true };
        if (chooser && i === 0 && entry.resumeMethod !== false) {
          const choice = resumeChoice(entry.resumeMethod);
          if (choice) return { choice };
          if (!steps.length && document.readyState === "complete")
            return { manual: true };
        }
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
      if (found?.left) return;
      if (found?.cookie) {
        setMessage("entry-cookie");
        await JobsDOMWait.until(() => done() || !blocked(), {
          signal: ctx?.signal,
        });
        if (done()) return;
        i = -1;
        continue;
      }
      if (found?.delegated) {
        setMessage("opening-application");
        return;
      }
      if (!found) {
        if (canRetry) return true;
        setMessage(
          manualPhase ||
            (claimed && entry.retryPosting
              ? "entry-menu"
              : "entry-unavailable"),
        );
        return;
      }
      if (found.manual || found.choice?.blocked)
        return void setMessage(manualPhase);
      let resume;
      if (found.choice) {
        resume = (await getProfile()).resumeData;
        if (done()) return;
        if (resumeChoice(entry.resumeMethod)?.input !== found.choice.input)
          return void setMessage(manualPhase);
        if (!resume?.resumeBase64 || !resume.fileName)
          return void setMessage(manualPhase);
      }
      if (!claimed) {
        const target = entry.followLink && found.node?.href;
        const requisition = entry.requisition?.(document);
        const result = await request(
          "jobs:application-run",
          entry.action || "enter",
          target
            ? {
                entryTarget: entry.requisition
                  ? { href: target, requisition }
                  : target,
              }
            : entry.retryPosting
              ? { retryPosting: true }
              : {},
        );
        if (done()) return;
        if (
          target &&
          (!found.node.isConnected ||
            found.node.href !== target ||
            entry.requisition?.(document) !== requisition)
        ) {
          setMessage("entry-unavailable");
          return;
        }
        if (result.waitMs && entry.retryPosting) {
          setMessage("entry-retry");
          await untilAnswered(() => done() || blocked(), {
            since: Date.now(),
            wait: result.waitMs,
            signal: ctx?.signal,
          });
          return !done();
        }
        if (!result.ok) {
          setMessage(
            manualPhase ||
              (result.answered === "tab"
                ? "application-handoff"
                : "entry-claimed"),
          );
          return;
        }
        claimed = true;
        canRetry = entry.retryPosting && result.canRetry;
        if (blocked()) {
          i = -1;
          continue;
        }
      }
      if (!active()) return;
      if (found.choice) {
        if (resumeChoice(entry.resumeMethod)?.input !== found.choice.input)
          return void setMessage(manualPhase);
        resumeAttempt = true;
        if (
          !(await uploadChoice(
            found.choice,
            resume,
            done,
            ctx?.signal,
            setMessage,
          ))
        )
          return;
        break;
      }
      // A menu can reuse a node for a different provider while the worker
      // grants the claim. Recheck the declared action before pressing it.
      const step = steps[found.index];
      if (
        (manualPhase || (typeof step === "object" && step.match)) &&
        jobsStepControl(step) !== found.node
      ) {
        if (canRetry) return true;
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
      // Standalone Apply buttons may call window.open in the page world.
      // Leave multi-step menus, method choosers and actual links alone.
      let popupEvent;
      if (
        !manualPhase &&
        steps.length === 1 &&
        window === window.top &&
        !found.node.closest("a[href],[download]")
      ) {
        try {
          popupEvent = (
            await chrome.runtime.sendMessage({
              type: "jobs:prepare-entry-popup",
            })
          )?.eventName;
        } catch {
          // Injection unavailable: keep the site's normal click behavior.
        }
        if (done()) return;
        if (jobsStepControl(step) !== found.node || blocked()) {
          if (canRetry) return true;
          return void setMessage("entry-unavailable");
        }
      }
      const clicked = manualPhase
        ? JobsPageActions.click(found.node)
        : clickEntry(found.node, step.press, popupEvent);
      if (!clicked) {
        if (canRetry && !done()) return true;
        if (!done()) setMessage(manualPhase || "entry-unavailable");
        return;
      }
      i = found.index;
    }
    // The click is answered by the page: it leaves, the form appears in place,
    // or it opens the application in another tab. Until then the entry is
    // still opening.
    if (claimed && !done()) {
      const since = Date.now();
      const answered = await untilAnswered(
        () => done() || (canRetry && blocked()),
        {
          since,
          wait: ENTRY_RESPONSE_MS,
          signal: ctx?.signal,
        },
      );
      if (done()) return;
      if (!answered) JobsDiagnostics?.entryTimeout?.(jobsAdapterId, since);
      if (canRetry) return true;
      setMessage(
        resumeAttempt
          ? "resume-save-unconfirmed"
          : manualPhase || "entry-opened",
      );
    }
  }
  while (!done() && (await attempt())) {
    if (!done()) setMessage("entry-retry");
  }
  // A same-URL expansion and an SPA navigation both become a fresh form
  // session. A new tab has its own shell and inherits the run in the worker.
  if (live() && jobsEntryStage(entry) !== entry) return restart?.();
  if (live() && elsewhere()) setMessage(manualPhase || "application-handoff");
}

// The entry and account steps share the same declared control resolver.
export async function jobsAccountStep(options) {
  return runAccountStep(options);
}
