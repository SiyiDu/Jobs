import { manualCandidate } from "../../../src/custom/account-success.js";
import { navigationAction } from "../../../src/custom/autofill-settings.js";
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
import { canRegisterAccount } from "../../../src/custom/account-run.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import {
  untilAnswered,
  watchPageLeaving,
} from "../../../src/custom/page-answer.js";
import { jobsStepControl } from "./step-control.js";

const LOGIN_PRESS_AFTER_MS = 1200;
// How long a pressed login or registration may show nothing before the person
// is asked to look. Real Workday logins took up to 14 seconds to reach the
// form; the status stays "working" for the whole wait.
const ACCOUNT_RESPONSE_MS = 30000;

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
  afterVerification = false,
  fill,
  button = undefined,
  manualSubmit = false,
  settings,
  report,
  email = undefined,
  password = undefined,
  version = 0,
  credentialFields = "",
  registrationConsent = /** @type {string | {pending: (root: Document | Element) => boolean, complete: (root: Document | Element, current: () => boolean) => Promise<boolean | void>}} */ (
    ""
  ),
  switchToSignIn = undefined,
  switchToCreateAccount = undefined,
  separateRegistrationEntry = false,
  registrationUrl = "",
  loginRejected = /** @type {(() => boolean) | undefined} */ (undefined),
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
  watchPageLeaving();
  // Login forms may drop a submit made sooner after they appear than a
  // person could press (Workday: 500 ms, silently). Never press before this.
  const shownAt = Date.now();
  const live = JobsPageActions.guard(
    () =>
      !ctx?.isInvalid &&
      !ctx?.signal?.aborted &&
      canProceed() &&
      pageKey(location.href) === startKey,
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
  // Some choosers expose a separate link to a full registration wizard.
  // Opening it does not need a password in the unrelated login form.
  const mayOpenRegistration = () => {
    if (!separateRegistrationEntry) return defaultCredentials();
    const fields = currentFields();
    return (
      fields.length > 0 &&
      fields.every(
        (node) =>
          node instanceof HTMLInputElement &&
          (!node.value || holdsDefault(node)),
      )
    );
  };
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
      ...(registrationUrl ? { registrationUrl } : {}),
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
  const editedPasswords = new WeakSet();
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
      pressed: () => {
        const mode = defaultCredentials() ? "default" : "own";
        const candidate =
          mode === "own" && own
            ? manualCandidate(
                currentFields(),
                editedPasswords,
                email,
                password,
                ctx?.signal,
              )
            : undefined;
        human("submitted", { kind, mode, ...(candidate ? { candidate } : {}) });
      },
      edited: ({ owned, node }) => {
        // A refill with the default credential changes nothing.
        if (holdsDefault(node)) return;
        if (node.type === "password") editedPasswords.add(node);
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
  if (
    afterVerification &&
    (state?.mode !== "default" ||
      state.flow.overridden ||
      navigationAction(settings, "next") !== "next")
  )
    return report("mail-opened");
  const currentStep = () => live() && activity === initialActivity;
  const registrationState = (target) =>
    JobsControlFields.create(
      document,
      () => accountForm(target) || document.body,
    ).state();
  // What the page shows in answer to a registration: its own error, a field
  // it rejected, a verification or a dialog. An empty required field or a busy
  // form is not an answer.
  const registrationAnswer = (target) => {
    const current = registrationState(target);
    return current.failure ||
      current.verification.pending ||
      current.errors.length ||
      current.rows.some((row) => row.public.invalid) ||
      ["email-verification", "application-dialog"].includes(current.phase)
      ? current.phase
      : null;
  };
  // Sites can enforce consent in their submit handler without HTML required.
  const consentRoot = (target) => accountForm(target) || document;
  const needsRegistrationConsent = (target) => {
    if (!registering || !registrationConsent) return false;
    const root = consentRoot(target);
    if (typeof registrationConsent !== "string")
      return registrationConsent.pending(root);
    return Array.from(root.querySelectorAll(registrationConsent)).some(
      (node) => reader.visible(node) && !node.checked,
    );
  };
  const registrationBlocker = (target) => {
    if (!registering) return null;
    if (needsRegistrationConsent(target)) return "review-registration-terms";
    const current = registrationState(target);
    return current.failure ||
      current.verification.pending ||
      current.errors.length ||
      current.invalid.length ||
      current.busy
      ? current.phase
      : null;
  };
  // After the press the status follows the page: working until the form
  // leaves or shows its answer, and "no response" only after the whole wait.
  const unconfirmed = () => report("manual-account", { reason: "unconfirmed" });
  const observeRegistration = async (form, attemptedAt) => {
    const current = () => currentStep() && (!form || form.isConnected);
    const answer = () => registrationAnswer(jobsStepControl(button));
    const waiting =
      attemptedAt > 0 && attemptedAt + ACCOUNT_RESPONSE_MS > Date.now();
    if (current() && waiting && !answer()) {
      report("registering");
      const answered = await untilAnswered(() => !current() || !!answer(), {
        since: attemptedAt,
        wait: ACCOUNT_RESPONSE_MS,
        signal: ctx?.signal,
      });
      if (!answered && current())
        JobsDiagnostics?.note?.("auto_wait_expired", null, kind);
    }
    if (!current()) return;
    const shown = answer();
    if (shown) return report(shown);
    if (!attemptedAt) return unconfirmed();
    return report(
      "registration-attempted",
      waiting ? undefined : { reason: "pressed" },
    );
  };
  // Keep a registration error/verification page visible, including after a
  // re-render or reload. Remembering the default must not bounce it to login.
  if (
    registering &&
    !afterVerification &&
    state?.flow?.register &&
    !state.flow.force
  )
    return observeRegistration(null, state.flow.registerPressedAt);
  if (
    kind !== "choose-sign-in" &&
    (state?.mode !== "own" || state.flow?.overridden || state.flow?.force) &&
    (state?.defaultsCurrent === false ||
      (state?.version !== undefined && state.version !== version))
  )
    return report("sign-in-yours", { reason: "defaults_changed" });
  const automatic = async (name, declaration) => {
    const submitting = name === "login" || name === "register";
    const target = jobsStepControl(declaration);
    const href = target?.getAttribute("href");
    if (
      !target ||
      !live() ||
      activity !== initialActivity ||
      !state ||
      (submitting && needsRegistrationConsent(target))
    )
      return false;
    const mode = state.mode;
    const claimed = await memory("claim", {
      automatic: name,
      ...(afterVerification && name === "login"
        ? { afterVerification: true }
        : {}),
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
          ? !canRegisterAccount(latest.mode, latest.flow)
          : latest.mode !== "default" && !latest.identifiedLogin) ||
          latest.version !== version ||
          latest.defaultsCurrent === false ||
          !defaultCredentials() ||
          accountForm(target)?.querySelector(":invalid"))) ||
      (name === "entry" && latest.provider !== "email") ||
      (name === "switch" && latest.mode === "unknown") ||
      (name === "signup" &&
        (latest.remembered !== state.remembered ||
          latest.mode !== mode ||
          latest.version !== version ||
          latest.defaultsCurrent === false ||
          href !== target.getAttribute("href") ||
          (mode === "default"
            ? !loginRejected?.()
            : !mayOpenRegistration()))) ||
      latest.revision !== claimed.revision ||
      latest.flow.revision !== claimed.flow.revision ||
      latest.flow.overridden
    )
      return false;
    if (submitting && registrationBlocker(target)) return false;
    state = latest;
    // A person's Sign In works where a bare click() on the same control was
    // observed to leave the form untouched; press it as a person does.
    if (name === "entry") return JobsPageActions.press(target);
    if (!submitting) return JobsPageActions.click(target);
    if (!JobsPageActions.press(target)) return false;
    // Record the click immediately, even if it navigated. A reservation
    // alone cannot tell a reloaded step whether the click happened.
    const at = Date.now();
    const ack = await memory("pressed", {
      automatic: name,
      at,
      revision: claimed.revision,
      flowRevision: claimed.flow.revision,
    });
    if (ack.ok) state.flow = ack.flow;
    return at;
  };
  const openAccountStep = async (
    name,
    control,
    phase,
    current = currentStep,
  ) => {
    if (!(await automatic(name, control)) || !current()) return false;
    report(phase);
    await JobsDOMWait.until(() => !current(), {
      signal: ctx?.signal,
      timeout: ACCOUNT_RESPONSE_MS,
    });
    return true;
  };
  const openRegistration = (current) => {
    if (navigationAction(settings, "next") === "next" && !state.flow?.signup)
      return openAccountStep(
        "signup",
        switchToCreateAccount,
        "opening-registration",
        current,
      );
  };
  const observeLogin = async (form, attemptedAt) => {
    if (!attemptedAt) return unconfirmed();
    const current = () => currentStep() && (!form || form.isConnected);
    const answered = () => !current() || !!loginRejected?.();
    const remaining = attemptedAt + ACCOUNT_RESPONSE_MS - Date.now();
    if (!answered() && remaining > 0) {
      report("signing-in");
      const heard = await untilAnswered(answered, {
        since: attemptedAt,
        wait: ACCOUNT_RESPONSE_MS,
        signal: ctx?.signal,
      });
      if (!heard && current())
        JobsDiagnostics?.note?.("auto_wait_expired", null, kind);
    }
    if (!current()) return;
    if (!loginRejected?.()) {
      report("sign-in-attempted");
      if (!loginRejected || !ctx?.signal) return;
      // A late credentials error can still arrive on this document.
      await JobsDOMWait.until(answered, { signal: ctx.signal });
      if (!current()) return;
    }
    if (!jobsStepControl(switchToCreateAccount))
      return report("sign-in-failed");
    await openRegistration(current);
    if (current()) report("sign-in-rejected-with-registration");
  };
  if (afterVerification && registering) {
    if (!(await automatic("switch", switchToSignIn)) && currentStep())
      report("mail-opened");
    return;
  }
  if (kind === "choose-sign-in") {
    const provider = state?.provider;
    if (provider === "email" && !state.flow.entry)
      await openAccountStep("entry", providers.email, "opening-email-login");
    if (!currentStep()) return;
    const control = (method) =>
      jobsStepControl(providers[method], document, true);
    const methods = Object.keys(providers).filter(control);
    const phase = {
      google: "choose-google",
      linkedin: "choose-linkedin",
      apple: "choose-apple",
    };
    return report(phase[provider] || "choose-sign-in", {
      signInChoice: {
        methods,
        select(method) {
          if (!live() || !JobsOperator.canLearn() || !methods.includes(method))
            return false;
          const node = control(method);
          if (!node) return false;
          // Extension clicks are untrusted DOM events. Record the explicit
          // panel choice before Workday replaces the document.
          human("provider", { provider: method });
          return JobsPageActions.press(node);
        },
      },
    });
  }
  if (
    kind === "create-account" &&
    state?.mode &&
    !canRegisterAccount(state.mode, state.flow) &&
    (await automatic("switch", switchToSignIn))
  )
    return;
  if (state?.mode === "own" && !state.flow?.force && !state.flow?.overridden)
    return report("own-credentials", { ownCredentials: true });
  await JobsFormPipeline.settled(document.body, { canProceed: live });
  if (!live()) return;
  if (
    separateRegistrationEntry &&
    kind === "sign-in" &&
    state?.mode === "unknown" &&
    !state.identifiedLogin &&
    !state.flow?.overridden &&
    navigationAction(settings, "next") === "next"
  ) {
    if (!currentStep()) return;
    if (!mayOpenRegistration()) return report("sign-in-yours");
    if (registrationUrl && state.remembered === false)
      return report("profile-unavailable", { reason: "unmatched" });
    const clicked = await openRegistration(currentStep);
    if (currentStep())
      report(clicked ? "registration-attempted" : "unknown-account");
    return;
  }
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
      navigationAction(settings, button && !manualSubmit ? "next" : undefined),
    )
  )
    return report("ai-review");
  return afterFill();

  async function afterFill() {
    if (!live()) return;
    if (own) return report("own-credentials", { ownCredentials: true });
    if (registering && typeof registrationConsent !== "string") {
      const root = consentRoot(jobsStepControl(button));
      if (registrationConsent.pending(root)) {
        const complete = await registrationConsent.complete(root, currentStep);
        if (!currentStep()) return;
        if (!complete) return report("review-registration-terms");
      }
    }
    if (kind === "identify" && button) {
      // Values the person entered themselves are theirs to submit.
      if (!filled || filled.kept || !filled.entered || !defaultCredentials())
        return report(
          "sign-in-yours",
          filled?.kept ? undefined : { reason: "not_entered" },
        );
      const detailsBlocker = await prepareIdentification?.(
        () => live() && defaultCredentials(),
      );
      if (!live()) return;
      const detailsIssue = detailsBlocker?.();
      if (detailsIssue) return report(detailsIssue);
      if (navigationAction(settings, "next") !== "next")
        return report("ready-identify");
      const target = jobsStepControl(button);
      if (!target) return report("ready-account", { reason: "no_button" });
      const current = () =>
        live() && jobsStepControl(button) === target && defaultCredentials();
      const invalid = () => !!accountForm(target)?.querySelector(":invalid");
      const blocked = () =>
        detailsBlocker?.() ||
        (!current() || invalid() ? "ready-account" : null);
      const reportBlocked = (issue) =>
        report(
          issue,
          issue === "ready-account" && current() && invalid()
            ? { reason: "invalid" }
            : undefined,
        );
      const issue = blocked();
      if (issue) return reportBlocked(issue);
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
        if (issue) return reportBlocked(issue);
        if (!verificationReady())
          return report("ready-account", { reason: "verification" });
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
      if (changed) return reportBlocked(changed);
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
      (!state ||
        !canRegisterAccount(state.mode, state.flow) ||
        state.flow?.overridden ||
        activity !== initialActivity)
    )
      return report("create-account");
    if (!state) return report("unknown-account");
    if (
      kind === "sign-in" &&
      state.mode === "unknown" &&
      !state.identifiedLogin
    ) {
      if (!state.flow?.overridden && defaultCredentials())
        await openRegistration(currentStep);
      if (currentStep()) return report("unknown-account");
      return;
    }
    if (state.flow?.overridden || activity !== initialActivity)
      return report("manual-account");
    const attempt = registering ? "register" : "login";
    const manual = registering ? "registration-incomplete" : "sign-in-yours";
    if (state.flow?.[attempt] && !afterVerification)
      return registering
        ? observeRegistration(null, state.flow.registerPressedAt)
        : observeLogin(null, state.flow.loginPressedAt);
    if (filled?.kept)
      return report(registering ? "create-account" : "sign-in-yours");
    if (!filled || filled.entered < 2 || !defaultCredentials())
      return report(manual, { reason: "not_entered" });
    // No declared control, or one this platform leaves to the person.
    if (!button || manualSubmit)
      return report(registering ? "create-account" : "ready-account");
    const target = jobsStepControl(button);
    const blocker = target && registrationBlocker(target);
    if (blocker) return report(blocker);
    if (navigationAction(settings, "next") !== "next" && !state.flow?.force)
      return report(registering ? "ready-register" : "ready-sign-in");
    if (!target || accountForm(target)?.querySelector(":invalid"))
      return report(manual, { reason: target ? "invalid" : "no_button" });
    const early = LOGIN_PRESS_AFTER_MS - (Date.now() - shownAt);
    if (early > 0) await new Promise((done) => setTimeout(done, early));
    if (!live()) return;
    const form = accountForm(target);
    const pressedAt = await automatic(attempt, button);
    if (pressedAt) {
      if (!live()) return;
      return registering
        ? observeRegistration(form, pressedAt)
        : observeLogin(form, pressedAt);
    } else if (live()) {
      if (needsRegistrationConsent(jobsStepControl(button)))
        return report("review-registration-terms");
      report("manual-account", { reason: "cancelled" });
    }
  }
}
