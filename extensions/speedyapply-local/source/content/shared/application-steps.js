import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";

// A declaration names a platform control, never an inferred Apply/Submit.
// Pick the visible copy: career sites often keep a second mobile header hidden.
export function jobsStepControl(declaration, root = document) {
  if (!declaration) return null;
  const { find, name } =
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
  return (
    nodes.find(
      (node) =>
        reader.visible(node) &&
        !node.disabled &&
        node.getAttribute("aria-disabled") !== "true" &&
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

async function request(type, action, extra = {}) {
  const result = await chrome.runtime.sendMessage({ type, action, ...extra });
  if (!result || result.error)
    throw Error(result?.error || "申请状态暂时不可用");
  return result.data ?? result;
}

// Entry is part of the tab's application, before a Profile or form run exists.
// The worker claims it before clicking, including simultaneous iframe callers.
export async function jobsOpenApplication(entry, { ctx, setMessage, restart }) {
  const live = JobsPageActions.guard(() => !ctx?.isInvalid);
  const here = location.href;
  const active = () => live() && location.href === here && jobsEntryPage(entry);
  const steps = entry.steps;
  let claimed = false;
  for (let i = 0; i < steps.length && active(); i++) {
    const found = await JobsDOMWait.until(
      () => {
        if (!active()) return { left: true };
        if (entry.frame && jobsStepControl(entry.frame))
          return { delegated: true };
        for (let n = i; n < steps.length; n++) {
          const node = jobsStepControl(steps[n]);
          if (node) return { node, index: n };
        }
        return null;
      },
      { signal: ctx?.signal, timeout: 10000 },
    );
    if (!live()) return;
    if (found?.left) break;
    if (found?.delegated) {
      setMessage("opening-application");
      return;
    }
    if (!found) {
      setMessage("entry-unavailable");
      return;
    }
    if (!claimed) {
      const result = await request("jobs:application-run", "enter");
      if (!active()) return;
      if (!result.ok) {
        setMessage("entry-opened");
        break;
      }
      claimed = true;
    }
    if (!active()) return;
    setMessage("opening-application");
    if (!JobsPageActions.click(found.node)) return;
    i = found.index;
  }
  // A same-URL expansion and an SPA navigation both become a fresh form
  // session. A new tab has its own shell and inherits the run in the worker.
  if (live() && !jobsEntryPage(entry)) return restart?.();
  if (live()) setMessage("entry-opened");
}

// Account fields use the local account settings only. This step never calls
// AI, creates an account, resets a password, or presses a provider's SSO.
export async function jobsAccountStep({
  kind = "sign-in",
  fill,
  button = undefined,
  settings,
  report,
  ctx = undefined,
}) {
  const url = location.href;
  const live = JobsPageActions.guard(
    () => !ctx?.isInvalid && location.href === url,
  );
  if (!live()) return;
  await JobsFormPipeline.settled(document.body, { canProceed: live });
  if (!live()) return;
  const filled = await fill(live);
  if (!live()) return;
  if (kind === "create-account") return report("create-account");
  if (kind === "reset") return report("reset-account");
  const count = kind === "identify" ? 1 : 2;
  if (!filled || filled.kept || filled.entered < count)
    return report("sign-in-yours");
  if (!button) return report("ready-account");
  if (!settings?.autoClickNextPage)
    return report(kind === "identify" ? "ready-identify" : "ready-sign-in");
  const target = jobsStepControl(button);
  const form = target?.closest("form");
  if (!target || form?.querySelector(":invalid"))
    return report("sign-in-yours");
  const attempt = (action) => request("jobs:sign-in-attempt", action, { kind });
  if ((await attempt("check")).attempted) return report("sign-in-attempted");
  if (!live()) return;
  if (!(await attempt("begin")).ok) return report("sign-in-attempted");
  if (!live()) return;
  report(kind === "identify" ? "identifying-account" : "signing-in");
  if (!JobsPageActions.click(target)) return report("sign-in-yours");
  const left = await JobsDOMWait.until(
    () =>
      location.href !== url ||
      !target.isConnected ||
      !JobsControlFields.create(document).visible(target),
    { signal: ctx?.signal, timeout: 20000 },
  );
  if (ctx?.isInvalid) return;
  if (!left) return void (live() && report("sign-in-failed"));
  // A rejected password can re-render the form at the same address, replacing
  // the pressed node. Signed in is a new address, or the step's control
  // staying away; otherwise the attempt stays recorded and is not repeated.
  const back =
    location.href === url &&
    (await JobsDOMWait.until(
      () =>
        location.href !== url
          ? { moved: true }
          : jobsStepControl(button) && { back: true },
      { signal: ctx?.signal, timeout: 10000 },
    ));
  if (ctx?.isInvalid) return;
  if (back?.back) report("sign-in-failed");
  else await attempt("succeeded");
}
