import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsOperator } from "../../../src/custom/operator-state.js";
import {
  accountFieldHolds,
  observeAccount,
} from "../../../src/custom/account-observation.js";
import { signInPlatform } from "../../../src/custom/sign-in-scope.js";
import { jobsStepControl } from "./application-steps.js";

const LOGIN_PRESS_AFTER_MS = 1200;

export async function runAccountStep({
  kind = "sign-in",
  fill,
  button = undefined,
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
}) {
  const url = location.href;
  // Login forms may drop a submit made sooner after they appear than a
  // person could press (Workday: 500 ms, silently). Never press before this.
  const shownAt = Date.now();
  const live = JobsPageActions.guard(
    () => !ctx?.isInvalid && canProceed() && location.href === url,
  );
  if (!live()) return;
  const emailOnly = ["identify", "reset", "verification"].includes(kind);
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
  const initialActivity = activity;
  if (enrolled) state = await memory("read", { kind });
  if (!live() || activity !== initialActivity || state?.active === false)
    return;
  if (
    kind !== "choose-sign-in" &&
    (state?.mode !== "own" || state.flow?.overridden || state.flow?.force) &&
    (state?.defaultsCurrent === false ||
      (state?.version !== undefined && state.version !== version))
  )
    return report("sign-in-yours");
  const automatic = async (name, declaration) => {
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
      (name === "login" &&
        (latest.mode !== "default" ||
          latest.version !== version ||
          latest.defaultsCurrent === false)) ||
      (name === "switch" && latest.mode === "unknown") ||
      latest.revision !== claimed.revision ||
      latest.flow.revision !== claimed.flow.revision ||
      latest.flow.overridden
    )
      return false;
    // A person's Sign In works where a bare click() on the same control was
    // observed to leave the form untouched; press it as a person does.
    return name === "login"
      ? JobsPageActions.press(target)
      : JobsPageActions.click(target);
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
    },
  );
  if (!live()) return;
  if (own) return report("own-credentials", { ownCredentials: true });
  if (kind === "identify" && button) {
    if (!filled || filled.kept || !filled.entered || !defaultCredentials())
      return report("sign-in-yours");
    if (!settings?.autoClickNextPage) return report("ready-identify");
    const target = jobsStepControl(button);
    if (!target || target.closest("form")?.querySelector(":invalid"))
      return report("ready-account");
    // Email identification precedes the password/registration decision. Use
    // its existing application-scoped claim without learning a login mode.
    const response = await chrome.runtime.sendMessage({
      type: "jobs:sign-in-attempt",
      action: "begin",
      kind,
      documentUrl: url,
    });
    if (!live()) return;
    if (response?.error) throw Error(response.error);
    if (
      !(response?.data ?? response)?.ok ||
      jobsStepControl(button) !== target ||
      !defaultCredentials() ||
      target.closest("form")?.querySelector(":invalid")
    )
      return report("ready-account");
    report("identifying-account");
    if (JobsPageActions.press(target) && live()) report("awaiting-transition");
    return;
  }
  if (emailOnly)
    return report(kind === "reset" ? "reset-account" : "ready-account");
  if (kind === "create-account") return report("create-account");
  if (!state || state.mode === "unknown") return report("unknown-account");
  if (state.flow?.overridden || activity !== initialActivity)
    return report("manual-account");
  if (state.flow?.login) return report("sign-in-attempted");
  if (!filled || filled.kept || filled.entered < 2 || !defaultCredentials())
    return report("sign-in-yours");
  if (!button) return report("ready-account");
  if (!settings?.autoClickNextPage && !state.flow?.force)
    return report("ready-sign-in");
  const target = jobsStepControl(button);
  if (!target || target.closest("form")?.querySelector(":invalid"))
    return report("sign-in-yours");
  const early = LOGIN_PRESS_AFTER_MS - (Date.now() - shownAt);
  if (early > 0) await new Promise((done) => setTimeout(done, early));
  if (!live()) return;
  if (await automatic("login", button)) {
    // An attempt is a fact, not authentication success. No long-term write.
    if (live()) report("sign-in-attempted");
  } else if (live()) report("manual-account");
}
