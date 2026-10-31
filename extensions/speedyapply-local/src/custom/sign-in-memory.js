import { signInScope } from "./sign-in-scope.js";
import { signInAttempt, clearSignInAttempts } from "./application-run.js";

const prefix = "jobsSignInMemory:";
const keys = async (storage) =>
  storage.getKeys ? storage.getKeys() : Object.keys(await storage.get(null));
const empty = () => ({ registered: false, ownCredentials: false });

// Observed actions only. Passwords and login outcomes never enter this store.
export function createSignInMemory({ local, session, context }) {
  let queue = Promise.resolve();
  const serial = (run) => {
    const result = queue.catch(() => {}).then(run);
    queue = result;
    return result;
  };
  const migrate = async () => {
    await session.remove(
      (await keys(session)).filter((key) =>
        /^jobsSignIn(?:(?:Pending|Claims))?:/.test(key),
      ),
    );
    const names = (await keys(local)).filter((key) => key.startsWith(prefix));
    for (const key of names) {
      const record = (await local.get(key))[key];
      if (["allowed", "blocked"].includes(record?.state))
        await local.set({
          [key]: {
            registered: true,
            ownCredentials: false,
            email: record.email,
            at: record.at,
          },
        });
    }
  };
  async function act(sender, action, { email = undefined } = {}) {
    await migrate();
    const scope = signInScope(sender.url),
      current = await context(sender);
    const key =
      scope && current.profileId && current.email
        ? prefix + JSON.stringify([current.profileId, scope])
        : null;
    const saved = key && (await local.get(key))[key];
    const record =
      saved?.email === current.email
        ? {
            registered: saved.registered === true,
            ownCredentials: saved.ownCredentials === true,
          }
        : empty();
    if (action === "read") return { remembered: !!key, ...record };
    if (!["registered", "own", "reset"].includes(action))
      throw Error("Unknown sign-in action");
    if (
      !key ||
      !current.active ||
      (email !== undefined && email !== current.email)
    )
      return { ok: false };
    if (action === "reset" && !record.ownCredentials) return { ok: false };
    const next = {
      ...record,
      ...(action === "registered"
        ? { registered: true }
        : { ownCredentials: action === "own" }),
      email: current.email,
      at: Date.now(),
    };
    await local.set({ [key]: next });
    if (action === "reset")
      await signInAttempt(
        sender.url,
        "reset",
        "sign-in",
        session,
        current.applicationId,
      );
    return { ok: true };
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
          (await keys(session)).filter((key) =>
            /^jobsSignIn(?:(?:Pending|Claims))?:/.test(key),
          ),
        );
        await clearSignInAttempts(session);
        return { ok: true };
      }),
  };
}
