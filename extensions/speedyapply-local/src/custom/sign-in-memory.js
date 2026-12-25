import {
  bookKey,
  siteKey,
  promptKey,
  rememberChoice,
  clearBook,
} from "./account-book.js";
import { registrationRoute } from "./successfactors-entry.js";
import {
  icimsPasswordPage,
  signInPlatform,
  signInScope,
} from "./sign-in-scope.js";
import { clearSignInAttempts } from "./application-run.js";
import {
  accountRunKey,
  accountRunPrefix,
  emptyAccountRun,
  changeAccountRun,
  canRegisterAccount,
} from "./account-run.js";

const prefix = "jobsSignInMemory:";
const keys = async (storage) =>
  storage.getKeys ? storage.getKeys() : Object.keys(await storage.get(null));
const humanActions = new Set([
  "submitted",
  "edit",
  "switch",
  "provider",
  "reset",
]);
// Person actions and a claimed automatic registration press remember account
// choice, never authentication success. Claims alone do not teach a choice.
export function createSignInMemory({
  local,
  session,
  context,
  prompts = undefined,
}) {
  let queue = Promise.resolve();
  let migrated = false;
  const serial = (run) => {
    const result = queue.catch(() => {}).then(run);
    queue = result;
    return result;
  };
  const migrate = async () => {
    if (migrated) return;
    await session.remove(
      (await keys(session)).filter((key) =>
        /^jobsSignIn(?:(?:Pending|Claims))?:/.test(key),
      ),
    );
    for (const key of (await keys(local)).filter((key) =>
      key.startsWith(prefix),
    )) {
      const old = (await local.get(key))[key];
      if (old && !old.mode)
        await local.set({
          [key]: {
            mode: old.ownCredentials
              ? "own"
              : old.registered || ["allowed", "blocked"].includes(old.state)
                ? "default"
                : "unknown",
            email: old.email,
            version: 0,
            modeAt: old.at || 0,
            revision: 0,
          },
        });
    }
    migrated = true;
  };
  async function act(sender, action, options = {}) {
    await migrate();
    const current = await context(sender);
    let accountUrl = current.accountSource || sender.url;
    if (
      options.registrationUrl &&
      !current.accountSource &&
      signInPlatform(sender.url) === "successfactors" &&
      !signInScope(sender.url) &&
      new URL(sender.url).pathname === "/career"
    ) {
      accountUrl =
        registrationRoute(new URL(sender.url), options.registrationUrl) ||
        sender.url;
    }
    const scope = signInScope(accountUrl);
    const key =
      scope && current.profileId
        ? prefix + JSON.stringify([current.profileId, scope])
        : null;
    let saved = key ? (await local.get(key))[key] || {} : {};
    const shared = key && prompts && siteKey(scope, current.email);
    const row = shared && (await local.get(bookKey))[bookKey]?.rows[shared];
    const version =
      current.version ??
      (await local.get("autofillAccount")).autofillAccount?.accountVersion ??
      0;
    if (row) {
      const entry = row.value;
      saved = {
        ...saved,
        mode: entry?.mode === "saved" ? "default" : entry?.mode || "unknown",
        email: current.email,
        version,
        provider: entry?.provider || "",
      };
    }
    const promptId = prompts && sender.tab && promptKey(sender.tab.id);
    if (action === "authenticated") {
      if (
        !promptId ||
        !shared ||
        !current.active ||
        current.actor?.mode !== "person" ||
        sender.frameId !== 0
      )
        return { ok: false };
      const pending = (await prompts.get(promptId))[promptId];
      if (
        !pending ||
        pending.key !== shared ||
        pending.run !== current.applicationId ||
        pending.profile !== current.profileId ||
        pending.epoch !== current.actor.epoch ||
        pending.expires <= Date.now() ||
        pending.origin !== new URL(sender.url).origin
      )
        return { ok: false };
      if (!pending.ready)
        await prompts.set({ [promptId]: { ...pending, ready: true } });
      return { ok: true };
    }
    const mode =
      saved.mode === "own"
        ? "own"
        : saved.mode === "default" &&
            saved.email === current.email &&
            saved.version === version
          ? "default"
          : "unknown";
    const runKey = accountRunKey(current.applicationId, accountUrl);
    // The hosted password step follows identification. One default login
    // attempt here need not create a remembered account choice.
    const identifiedLogin =
      !!key &&
      mode === "unknown" &&
      (!saved.provider || saved.provider === "email") &&
      icimsPasswordPage.test(sender.url);
    let flow = {
      ...emptyAccountRun(),
      ...(runKey ? (await session.get(runKey))[runKey] : {}),
    };
    // Keep an automatic login used by a pre-upgrade document consumed.
    const oldKey =
      "jobsApplicationSignIn:" +
      current.applicationId +
      ":" +
      (scope || new URL(accountUrl).host) +
      ":sign-in";
    if (!flow.login && (await session.get(oldKey))[oldKey]) flow.login = true;
    const read = () => ({
      remembered: !!key,
      active: current.active,
      mode,
      identifiedLogin,
      provider: saved.provider || "",
      version,
      defaultsCurrent:
        options.email === undefined || options.email === current.email,
      revision: saved.revision || 0,
      registered: mode !== "unknown",
      ownCredentials: mode === "own",
      flow,
    });
    if (action === "read") {
      // A remembered account establishes the login direction even when its
      // credentials or the next click belong to the person. No action is used.
      if (
        current.active &&
        runKey &&
        ["sign-in", "create-account"].includes(options.kind) &&
        mode !== "unknown"
      ) {
        flow = changeAccountRun(flow, "plan").next;
        await session.set({ [runKey]: flow });
      }
      return read();
    }
    if (![...humanActions, "claim", "pressed"].includes(action))
      throw Error("Unknown sign-in action");
    if (!runKey || !current.active) return { ok: false };
    if (
      humanActions.has(action) &&
      current.actor &&
      (current.actor.mode !== "person" ||
        options.actorEpoch !== current.actor.epoch)
    )
      return { ok: false };
    const usesDefault =
      action === "reset" ||
      action === "pressed" ||
      (action === "claim" &&
        ["login", "signup", "register"].includes(options.automatic)) ||
      (action === "submitted" && options.mode === "default");
    if (
      usesDefault &&
      options.version !== undefined &&
      options.version !== version
    )
      return { ok: false };
    if (
      usesDefault &&
      options.email !== undefined &&
      options.email !== current.email
    )
      return { ok: false };
    if (action === "claim" || action === "pressed") {
      if (
        options.revision !== (saved.revision || 0) ||
        options.flowRevision !== flow.revision
      )
        return { ok: false };
      if (
        action === "pressed" &&
        (!flow.pendingPress ||
          flow.pendingPress.automatic !== options.automatic ||
          flow.overridden ||
          !key ||
          flow.pendingPress.profileId !== current.profileId ||
          flow.pendingPress.email !== current.email ||
          flow.pendingPress.version !== version ||
          flow.pendingPress.documentId !== sender.documentId)
      )
        return { ok: false };
    }
    if (action === "claim") {
      if (
        options.afterVerification &&
        (options.automatic !== "login" ||
          !scope?.startsWith("workday:") ||
          mode !== "default")
      )
        return { ok: false };
      const allowed =
        options.automatic === "entry"
          ? saved.provider === "email"
          : options.automatic === "switch"
            ? mode !== "unknown"
            : options.automatic === "signup"
              ? !!key &&
                !flow.register &&
                (mode === "default"
                  ? flow.loginPressedAt > 0
                  : mode === "unknown" &&
                    !flow.login &&
                    (!saved.provider || saved.provider === "email"))
              : options.automatic === "register"
                ? !!key && canRegisterAccount(mode, flow)
                : mode === "default" ||
                  (options.automatic === "login" && identifiedLogin);
      if (!allowed) return { ok: false };
    }
    const at = Number(options.at) || Date.now();
    const change = changeAccountRun(flow, action, { ...options, at });
    if (!change.ok) return { ok: false };
    if (action === "claim" && ["login", "register"].includes(options.automatic))
      change.next.pendingPress = {
        automatic: options.automatic,
        profileId: current.profileId,
        email: current.email,
        version,
        documentId: sender.documentId,
      };
    const next = { ...saved, mode: saved.mode || "unknown" };
    let remember = false;
    if (
      action === "submitted" ||
      action === "reset" ||
      (action === "pressed" &&
        options.automatic === "register" &&
        mode === "unknown")
    ) {
      if (
        !key ||
        (action === "submitted" && !["default", "own"].includes(options.mode))
      )
        return { ok: false };
      if (at < (saved.modeAt || 0)) return { ok: false };
      Object.assign(next, {
        mode: action === "submitted" ? options.mode : "default",
        email: current.email,
        version,
        modeAt: at,
      });
      remember = true;
    }
    if (action === "provider") {
      if (
        !key ||
        !["email", "google", "linkedin", "apple"].includes(options.provider) ||
        at < (saved.providerAt || 0)
      )
        return { ok: false };
      Object.assign(next, { provider: options.provider, providerAt: at });
      remember = true;
    }
    // Recheck ownership after async storage reads. A pause cannot commit a
    // late action and a changed default cannot learn an obsolete credential.
    const latest = await context(sender);
    if (
      !latest.active ||
      latest.applicationId !== current.applicationId ||
      latest.profileId !== current.profileId ||
      latest.accountSource !== current.accountSource ||
      (usesDefault &&
        (latest.email !== current.email ||
          (latest.version ?? version) !== version))
    )
      return { ok: false };
    if (
      humanActions.has(action) &&
      latest.actor &&
      (latest.actor.mode !== "person" ||
        latest.actor.epoch !== options.actorEpoch)
    )
      return { ok: false };
    if (
      scope?.startsWith("workday:") &&
      ((action === "pressed" && options.automatic === "register") ||
        (action === "submitted" &&
          options.kind === "create-account" &&
          options.mode === "default"))
    ) {
      // The account step and its verification notice can be different documents.
      change.next.registrationMail = {
        at,
        profileId: current.profileId,
        version,
      };
    }
    if (remember) {
      next.revision = (saved.revision || 0) + 1;
      await local.set({ [key]: next });
      if (shared && (row || (await local.get(bookKey))[bookKey]?.imported))
        await rememberChoice(local, shared, next, action);
    }
    if (
      promptId &&
      ["submitted", "edit", "reset", "provider", "switch", "pressed"].includes(
        action,
      )
    ) {
      await prompts.remove(promptId);
      if (
        action === "submitted" &&
        options.mode === "own" &&
        shared &&
        sender.frameId === 0 &&
        options.email === current.email &&
        options.version === version &&
        typeof options.candidate === "string" &&
        /^[0-9a-f-]{36}$/.test(options.candidate)
      ) {
        const currentRow = (await local.get(bookKey))[bookKey]?.rows[shared];
        await prompts.set({
          [promptId]: {
            key: shared,
            id: options.candidate,
            run: current.applicationId,
            origin: new URL(sender.url).origin,
            profile: current.profileId,
            documentId: sender.documentId,
            epoch: current.actor.epoch,
            revision: currentRow?.pending || currentRow?.version || 0,
            expires: Date.now() + 300000,
          },
        });
      }
    }
    flow = change.next;
    await session.set({ [runKey]: flow });
    if (action === "reset") await session.remove(oldKey);
    return {
      ok: true,
      flow,
      revision: remember ? next.revision : saved.revision || 0,
    };
  }
  return {
    act: (sender, action, options = {}) =>
      serial(() => act(sender, action, options)),
    migrate: () => serial(migrate),
    clear: () =>
      serial(async () => {
        await local.remove(
          (await keys(local)).filter((key) => key.startsWith(prefix)),
        );
        await session.remove(
          (await keys(session)).filter(
            (key) =>
              key.startsWith(accountRunPrefix) ||
              /^jobsSignIn(?:(?:Pending|Claims))?:/.test(key),
          ),
        );
        await clearSignInAttempts(session);
        if (prompts) {
          await prompts.remove(
            (await keys(prompts)).filter((key) =>
              key.startsWith("jobsAccountPrompt:"),
            ),
          );
          await clearBook(local);
        }
        return { ok: true };
      }),
  };
}
