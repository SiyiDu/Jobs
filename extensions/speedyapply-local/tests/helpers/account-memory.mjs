import { createSignInMemory } from "../../src/custom/sign-in-memory.js";

export const account = {
  accountEmail: "account@example.test",
  accountPassword: "synthetic-default-only",
  accountVersion: 0,
};
export const url =
  "https://fixture.wd5.myworkdayjobs.com/en-US/careers/job/City/Role_R1/apply/applyManually";
export const storage = () => {
  const values = {};
  return {
    values,
    get: async (key) =>
      structuredClone(key === null ? values : { [key]: values[key] }),
    set: async (value) => Object.assign(values, structuredClone(value)),
    remove: async (keys) => {
      for (const key of [keys].flat()) delete values[key];
    },
    getKeys: async () => Object.keys(values),
  };
};
export function device() {
  const store = storage();
  const get = store.get;
  store.get = async (keys) =>
    Array.isArray(keys)
      ? structuredClone(
          Object.fromEntries(keys.map((k) => [k, store.values[k]])),
        )
      : get(keys);
  store.values.jobsSyncV1 = {
    accountToken: "grant",
    profileToken: "profile",
    token: "device",
  };
  return store;
}
export function memoryFixture() {
  const local = storage(),
    session = storage();
  const current = {
    profileId: "profile",
    email: account.accountEmail,
    version: 0,
    active: true,
    applicationId: "application",
    actor: { mode: "person", epoch: "person-1" },
  };
  const context = async (sender) => ({ ...current, ...sender.fixtureContext });
  const api = createSignInMemory({ local, session, context });
  const sender = { url, documentId: "doc", tab: { id: 1 } };
  const act = (action, extra = {}, from = sender) =>
    api.act(from, action, { actorEpoch: current.actor.epoch, ...extra });
  const read = () => act("read");
  const claim = async (automatic, snapshot) => {
    const s = snapshot || (await read());
    return act("claim", {
      automatic,
      revision: s.revision,
      flowRevision: s.flow.revision,
    });
  };
  return { local, session, current, context, api, sender, act, read, claim };
}
