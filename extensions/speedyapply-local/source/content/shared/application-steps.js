import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import {
  accountFieldOwned,
  observeDefaultAccount,
} from "../../../src/custom/account-observation.js";
import { signInPlatform } from "../../../src/custom/sign-in-scope.js";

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

const accountPages = new WeakMap();
const switchedAccounts = new WeakSet();
// Account fields use only local settings. Success comes from the common form
// run, never from elapsed time, a disappearing button, a URL or an error.
export async function jobsAccountStep({
  kind = "sign-in",
  fill,
  button = undefined,
  settings,
  report,
  email = undefined,
  switchToSignIn = undefined,
  ctx = undefined,
}) {
  if (ctx?.isInvalid) return;
  const url = location.href;
  const live = JobsPageActions.guard(
    () => !ctx?.isInvalid && location.href === url,
  );
  if (!live()) return;
  await JobsFormPipeline.settled(document.body, { canProceed: live });
  if (!live()) return;
  const enrolled = !!signInPlatform(url) && kind !== "reset";
  const memory = (action, extra = {}) =>
    request("jobs:sign-in-memory", action, {
      email,
      documentUrl: url,
      ...extra,
    });
  const remembered = enrolled ? await memory("read") : null;
  if (!live()) return;
  if (
    kind === "create-account" &&
    remembered?.state === "allowed" &&
    switchToSignIn
  ) {
    const control = jobsStepControl(switchToSignIn);
    if (control && !switchedAccounts.has(document)) {
      switchedAccounts.add(document);
      if (live()) JobsPageActions.click(control);
      return;
    }
  }
  const filled = await fill(live);
  if (!live()) return;
  const form = filled?.credentialNodes
    ?.find((node) => node.matches('input[type="password"]'))
    ?.closest("form");
  const owner = form || document.body;
  const pageId = accountPages.get(owner) || crypto.randomUUID();
  accountPages.set(owner, pageId);
  const clean = filled && !filled.kept && filled.entered >= 2;
  // Reuse a default we wrote in this document, without reading/comparing the
  // password. Trusted edits invalidate its provenance in jobsFillAccount.
  if (enrolled && clean) {
    observeDefaultAccount(filled.credentialNodes || [], {
      live,
      signal: ctx?.signal,
      target: button ? () => jobsStepControl(button) : undefined,
      pressed: () => {
        if (live())
          void memory("manual", { pageId, email: filled.email || email }).catch(
            () => {},
          );
      },
      edited: () => {
        void memory("abandon").catch(() => {});
      },
    });
  }
  if (kind === "create-account") return report("create-account");
  if (kind === "reset") return report("reset-account");
  if (remembered?.state === "blocked")
    return report("sign-in-blocked", { signInBlocked: true });
  const count = kind === "identify" ? 1 : 2;
  if (!filled || filled.kept || filled.entered < count)
    return report("sign-in-yours");
  if (!button) return report("ready-account");
  if (!settings?.autoClickNextPage)
    return report(kind === "identify" ? "ready-identify" : "ready-sign-in");
  const target = jobsStepControl(button);
  if (!target || target.closest("form")?.querySelector(":invalid"))
    return report("sign-in-yours");
  const attempt = (action) => request("jobs:sign-in-attempt", action, { kind });
  let result;
  if (remembered?.remembered) result = await memory("begin", { pageId });
  else {
    if ((await attempt("check")).attempted) return report("sign-in-attempted");
    if (!live()) return;
    result = await attempt("begin");
  }
  if (!live()) {
    if (enrolled) await memory("abandon");
    return;
  }
  if (!result.ok)
    return report(
      remembered?.remembered ? "sign-in-blocked" : "sign-in-attempted",
      { signInBlocked: remembered?.remembered === true },
    );
  // A person may edit while the worker claims the attempt. Never press a
  // changed password, and revoke the pending attribution without reading it.
  if (
    filled.credentialNodes?.some(
      (node) =>
        node.matches('input[type="password"]') && !accountFieldOwned(node),
    )
  ) {
    if (enrolled) await memory("abandon");
    if (live()) report("sign-in-yours");
    return;
  }
  if (!live()) return;
  if (!JobsPageActions.click(target)) {
    if (enrolled) await memory("abandon");
    if (live()) report("sign-in-yours");
    return;
  }
  if (live())
    report(kind === "identify" ? "identifying-account" : "sign-in-tried", {
      signInBlocked: remembered?.remembered === true,
    });
}
