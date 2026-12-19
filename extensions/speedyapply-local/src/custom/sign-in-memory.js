import { icimsPasswordPage, signInScope } from "./sign-in-scope.js";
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
export function createSignInMemory({ local, session, context }) {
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
    const current = await context(sender),
      accountUrl = current.accountSource || sender.url,
      scope = signInScope(accountUrl);
    const key =
      scope && current.profileId
        ? prefix + JSON.stringify([current.profileId, scope])
        : null;
    const saved = key ? (await local.get(key))[key] || {} : {};
    const version =
      current.version ??
      (await local.get("autofillAccount")).autofillAccount?.accountVersion ??
      0;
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
        (["login", "signup", "register"].includes(options.automatic) ||
          (options.automatic === "entry" && !saved.provider))) ||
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
      const allowed =
        options.automatic === "entry"
          ? saved.provider === "email" ||
            (!saved.provider && !!key && !!current.email && mode !== "own")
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
        !["email", "google", "linkedin"].includes(options.provider) ||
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
    if (remember) {
      next.revision = (saved.revision || 0) + 1;
      await local.set({ [key]: next });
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
        return { ok: true };
      }),
  };
}
