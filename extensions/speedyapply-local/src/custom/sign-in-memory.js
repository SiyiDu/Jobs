import { signInScope } from "./sign-in-scope.js";

const prefix = "jobsSignInMemory:";
const pendingKey = (id) => "jobsSignInPending:" + id;
const claimsKey = (id) => "jobsSignInClaims:" + id;
const keyFor = (profileId, scope) =>
  prefix + JSON.stringify([profileId, scope]);

// The worker serializes all transitions, including clearing while a form starts.
// No method accepts a password; values contain status, email and time only.
export function createSignInMemory({ local, session, context }) {
  let queue = Promise.resolve();
  const serial = (run) => {
    const result = queue.catch(() => {}).then(run);
    queue = result;
    return result;
  };
  const read = async (storage, key) => (await storage.get(key))[key];
  const drop = async (tabId) =>
    session.remove([pendingKey(tabId), claimsKey(tabId)]);
  async function act(sender, action, { email = undefined, pageId = "" } = {}) {
    const tabId = sender.tab.id,
      scope = signInScope(sender.url);
    const current = await context(sender);
    const recordKey =
      scope && current.profileId && current.email
        ? keyFor(current.profileId, scope)
        : null;
    const pending = await read(session, pendingKey(tabId));
    if (
      pending &&
      (pending.scope !== scope ||
        pending.profileId !== current.profileId ||
        pending.email !== current.email)
    )
      await session.remove(pendingKey(tabId));
    if (action === "abandon") {
      if (pending?.documentId === sender.documentId)
        await session.remove(pendingKey(tabId));
      return { ok: true };
    }
    const record = recordKey && (await read(local, recordKey));
    const state = record?.email === current.email ? record.state : "unknown";
    if (action === "read") return { remembered: !!recordKey, state };
    if (action === "reset") {
      if (state !== "blocked" || !current.active) return { ok: false };
      if (recordKey) await local.remove(recordKey);
      await drop(tabId);
      return { ok: true };
    }
    if (!["begin", "manual", "credit"].includes(action))
      throw Error("Unknown sign-in action");
    if (
      !recordKey ||
      !current.active ||
      (email !== undefined && email !== current.email)
    )
      return { ok: false };
    if (action === "credit") {
      if (
        !pending ||
        pending.scope !== scope ||
        pending.profileId !== current.profileId ||
        pending.email !== current.email
      )
        return { ok: false };
      await local.set({
        [recordKey]: { state: "allowed", email: current.email, at: Date.now() },
      });
      await session.remove(pendingKey(tabId));
      return { ok: true };
    }
    if (!pageId || !sender.documentId) return { ok: false };
    if (action === "begin") {
      const claim = JSON.stringify([
        sender.documentId,
        pageId,
        scope,
        current.profileId,
        current.email,
      ]);
      const claims = (await read(session, claimsKey(tabId))) || [];
      if (state === "blocked" || claims.includes(claim)) return { ok: false };
      await local.set({
        [recordKey]: { state: "blocked", email: current.email, at: Date.now() },
      });
      await session.set({ [claimsKey(tabId)]: [...claims, claim] });
    }
    await session.set({
      [pendingKey(tabId)]: {
        scope,
        profileId: current.profileId,
        email: current.email,
        documentId: sender.documentId,
        at: Date.now(),
      },
    });
    return { ok: true };
  }
  return {
    act: (sender, action, options = {}) =>
      serial(() => act(sender, action, options)),
    forget: (tabId) => serial(() => drop(tabId)),
    navigate: (tabId, url) =>
      serial(async () => {
        const pending = await read(session, pendingKey(tabId));
        if (pending && pending.scope !== signInScope(url)) await drop(tabId);
      }),
    clear: () =>
      serial(async () => {
        const keys = async (storage) =>
          storage.getKeys
            ? storage.getKeys()
            : Object.keys(await storage.get(null));
        await local.remove(
          (await keys(local)).filter((key) => key.startsWith(prefix)),
        );
        await session.remove(
          (await keys(session)).filter((key) =>
            /^jobsSignIn(?:Pending:|Claims:|:)/.test(key),
          ),
        );
        return { ok: true };
      }),
  };
}
