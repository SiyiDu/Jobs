import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { invisibleHCaptchaInitializing } from "../../../src/custom/human-verification.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsOperator } from "../../../src/custom/operator-state.js";
import {
  accountFieldHolds,
  observeAccount,
} from "../../../src/custom/account-observation.js";
import { signInPlatform } from "../../../src/custom/sign-in-scope.js";
import { jobsStepControl } from "./application-steps.js";

const LOGIN_PRESS_AFTER_MS = 1200;

function accountForm(target) {
  for (let control = target; control;) {
    const form = control.closest("form");
    if (form) return form;
    const root = control.getRootNode();
    control = root instanceof ShadowRoot ? root.host : null;
  }
  return null;
}

export async function runAccountStep({
  kind = "sign-in",
  notice = "",
  fill,
  button = undefined,
  manualSubmit = false,
  settings,
  report,
  email = undefined,
  password = undefined,
  version = 0,
  credentialFields = "",
  switchToSignIn = undefined,
  switchToCreateAccount = undefined,
  providers = /** @type {Record<string, any>} */ ({}),
  ctx = undefined,
  canProceed = () => true,
  pageKey = (/** @type {string} */ href) => href,
  prepareIdentification = /** @type {((live: () => boolean) => Promise<() => string | null>) | undefined} */ (
    undefined
  ),
}) {
  const url = location.href;
  const startKey = pageKey(url);
  // Login forms may drop a submit made sooner after they appear than a
  // person could press (Workday: 500 ms, silently). Never press before this.
  const shownAt = Date.now();
  const live = JobsPageActions.guard(
    () =>
      !ctx?.isInvalid && canProceed() && pageKey(location.href) === startKey,
  );
  if (!live()) return;
  const emailOnly = ["identify", "reset", "verification"].includes(kind);
  const registering = kind === "create-account";
  const enrolled = !!signInPlatform(url) && !emailOnly;
  let nodes = [
    ...document.querySelectorAll(credentialFields || "input[type=password]"),
  ];
  const reader = JobsControlFields.create(document);
  const currentFields = () =>
    (credentialFields
      ? [...document.querySelectorAll(credentialFields)]
      : nodes
    ).filter((node) => node.isConnected && reader.visible(node));
  const holdsDefault = (node) =>
    accountFieldHolds(node, node.type === "password" ? password : email);
  const defaultCredentials = () =>
    currentFields().length > 0 && currentFields().every(holdsDefault);
  let activity = 0,
    own = false,
    state = null;
  const memory = async (action, extra = {}) => {
    const response = await chrome.runtime.sendMessage({
      type: "jobs:sign-in-memory",
      action,
      email,
      version,
      documentUrl: url,
      ...extra,
    });
    if (!response || response.error)
      throw Error(response?.error || "申请状态暂时不可用");
    return response.data ?? response;
  };
  const human = (action, extra = {}) => {
    activity++;
    const data = {
      ...extra,
      at: performance.timeOrigin + performance.now(),
      actorEpoch: JobsOperator.read().epoch,
    };
    // Send during capture, before the site's handler can replace this form.
    void memory(action, data).catch(() => {});
  };
  if (enrolled)
    observeAccount(currentFields, {
      live,
      signal: ctx?.signal,
      target: () => jobsStepControl(button),
      links: () => [
        { kind: "sign-in", node: jobsStepControl(switchToSignIn) },
        {
          kind: "create-account",
          node: jobsStepControl(switchToCreateAccount),
        },
      ],
      providers: () =>
        Object.entries(providers).map(([kind, control]) => ({
          kind,
          node: jobsStepControl(control),
        })),
      pressed: () =>
        human("submitted", {
          mode: defaultCredentials() ? "default" : "own",
        }),
      edited: ({ owned, node }) => {
        // A refill with the default credential changes nothing.
        if (holdsDefault(node)) return;
        own = true;
        human("edit", { owned });
        report("own-credentials", { ownCredentials: true });
      },
      switched: (next) => human("switch", { kind: next }),
      chosen: (provider) => human("provider", { provider }),
    });
  // Keep observing manual edits and presses on a form showing a response,
  // but do not fill, switch, or use another attempt while it is blocked.
  if (notice) return report(notice);
  const initialActivity = activity;
  if (enrolled) state = await memory("read", { kind });
  if (!live() || activity !== initialActivity || state?.active === false)
    return;
  // Keep a registration error/verification page visible, including after a
  // re-render or reload. Remembering the default must not bounce it to login.
  if (registering && state?.flow?.register && !state.flow.force)
    return report("registration-attempted");
  if (
    kind !== "choose-sign-in" &&
    (state?.mode !== "own" || state.flow?.overridden || state.flow?.force) &&
    (state?.defaultsCurrent === false ||
      (state?.version !== undefined && state.version !== version))
  )
    return report("sign-in-yours");
  const registrationBlocker = (target) => {
    if (!registering) return null;
    const current = JobsControlFields.create(
      document,
      () => accountForm(target) || document.body,
    ).state();
    return current.failure ||
      current.verification.pending ||
      current.errors.length ||
      current.invalid.length ||
      current.busy
      ? current.phase
      : null;
  };
  const automatic = async (name, declaration) => {
    const submitting = name === "login" || name === "register";
    const target = jobsStepControl(declaration);
    if (!target || !live() || activity !== initialActivity || !state)
      return false;
    const claimed = await memory("claim", {
      automatic: name,
      revision: state.revision,
      flowRevision: state.flow.revision,
    });
    if (!live() || activity !== initialActivity || !claimed.ok) return false;
    // A delayed claim response must not undo a newer choice in another tab.
    const latest = await memory("read");
    if (
      !live() ||
      activity !== initialActivity ||
      jobsStepControl(declaration) !== target ||
      !latest.active ||
      (submitting &&
        ((name === "register"
          ? latest.mode !== "unknown"
          : latest.mode !== "default" && !latest.identifiedLogin) ||
          latest.version !== version ||
          latest.defaultsCurrent === false ||
          !defaultCredentials() ||
          accountForm(target)?.querySelector(":invalid"))) ||
      (name === "switch" && latest.mode === "unknown") ||
      latest.revision !== claimed.revision ||
      latest.flow.revision !== claimed.flow.revision ||
      latest.flow.overridden
    )
      return false;
    if (submitting && registrationBlocker(target)) return false;
    // A person's Sign In works where a bare click() on the same control was
    // observed to leave the form untouched; press it as a person does.
    const pressed = submitting
      ? JobsPageActions.press(target)
      : JobsPageActions.click(target);
    // Dispatch immediately after the actual click, even if it navigated. The
    // worker accepts only this still-current claim and default generation.
    if (pressed && name === "register")
      await memory("registration-submitted", {
        revision: claimed.revision,
        flowRevision: claimed.flow.revision,
      });
    return pressed;
  };
  if (kind === "choose-sign-in") {
    const provider = state?.provider;
    if (provider === "email" && (await automatic("entry", providers.email)))
      return;
    return report(
      provider === "google"
        ? "choose-google"
        : provider === "linkedin"
          ? "choose-linkedin"
          : "choose-sign-in",
    );
  }
  if (
    kind === "create-account" &&
    state?.mode !== "unknown" &&
    state?.mode &&
    (await automatic("switch", switchToSignIn))
  )
    return;
  if (state?.mode === "own" && !state.flow?.force && !state.flow?.overridden)
    return report("own-credentials", { ownCredentials: true });
  await JobsFormPipeline.settled(document.body, { canProceed: live });
  if (!live()) return;
  const filled = await fill(
    () => live() && (!state?.flow?.force || activity === initialActivity),
    (fields) => {
      nodes = fields;
    },
    {
      overwrite: !!state?.flow?.force,
      emailOnly,
      allowConsent: !emailOnly || kind === "identify",
    },
  );
  if (!live()) return;
  if (
    filled?.review?.(
      afterFill,
      settings?.autoClickNextPage && button && !manualSubmit ? "next" : "fill",
    )
  )
    return report("ai-review");
  return afterFill();

  async function afterFill() {
    if (!live()) return;
    if (own) return report("own-credentials", { ownCredentials: true });
    if (kind === "identify" && button) {
      if (!filled || filled.kept || !filled.entered || !defaultCredentials())
        return report("sign-in-yours");
      const detailsBlocker = await prepareIdentification?.(
        () => live() && defaultCredentials(),
      );
      if (!live()) return;
      const detailsIssue = detailsBlocker?.();
      if (detailsIssue) return report(detailsIssue);
      if (!settings?.autoClickNextPage) return report("ready-identify");
      const target = jobsStepControl(button);
      if (!target) return report("ready-account");
      const current = () =>
        live() && jobsStepControl(button) === target && defaultCredentials();
      const blocked = () =>
        detailsBlocker?.() ||
        (!current() || accountForm(target)?.querySelector(":invalid")
          ? "ready-account"
          : null);
      const issue = blocked();
      if (issue) return report(issue);
      const verificationReady = () =>
        !invisibleHCaptchaInitializing(accountForm(target));
      if (!verificationReady()) {
        report("identifying-account");
        await JobsDOMWait.until(
          () => !live() || !!blocked() || verificationReady(),
          { signal: ctx?.signal, timeout: 10_000 },
        );
        if (!live()) return;
        const issue = blocked();
        if (issue || !verificationReady())
          return report(issue || "ready-account");
      }
      // Email identification precedes the password/registration decision. Use
      // its existing application-scoped claim without learning a login mode.
      // Bind the claim and press to the exact URL after any tracking changes.
      const documentUrl = location.href;
      const response = await chrome.runtime.sendMessage({
        type: "jobs:sign-in-attempt",
        action: "begin",
        kind,
        documentUrl,
      });
      if (!live()) return;
      if (response?.error) throw Error(response.error);
      const changed = blocked();
      if (changed) return report(changed);
      if (
        !(response?.data ?? response)?.ok ||
        location.href !== documentUrl ||
        !verificationReady()
      )
        return report("ready-account");
      report("identifying-account");
      if (JobsPageActions.press(target) && live())
        report("awaiting-transition");
      return;
    }
    if (emailOnly)
      return report(kind === "reset" ? "reset-account" : "ready-account");
    if (
      registering &&
      (state?.mode !== "unknown" ||
        state.flow?.overridden ||
        activity !== initialActivity)
    )
      return report("create-account");
    if (
      !state ||
      (!registering && state.mode === "unknown" && !state.identifiedLogin)
    )
      return report("unknown-account");
    if (state.flow?.overridden || activity !== initialActivity)
      return report("manual-account");
    const attempt = registering ? "register" : "login";
    const attempted = registering
      ? "registration-attempted"
      : "sign-in-attempted";
    const manual = registering ? "create-account" : "sign-in-yours";
    if (state.flow?.[attempt]) return report(attempted);
    if (!filled || filled.kept || filled.entered < 2 || !defaultCredentials())
      return report(manual);
    if (!button || manualSubmit)
      return report(registering ? "create-account" : "ready-account");
    if (!settings?.autoClickNextPage && !state.flow?.force)
      return report(registering ? "ready-register" : "ready-sign-in");
    const target = jobsStepControl(button);
    if (!target || accountForm(target)?.querySelector(":invalid"))
      return report(manual);
    const blocker = registrationBlocker(target);
    if (blocker) return report(blocker);
    const early = LOGIN_PRESS_AFTER_MS - (Date.now() - shownAt);
    if (early > 0) await new Promise((done) => setTimeout(done, early));
    if (!live()) return;
    if (await automatic(attempt, button)) {
      if (live()) report(attempted);
    } else if (live()) report("manual-account");
  }
}
