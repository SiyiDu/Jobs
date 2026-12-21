import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const source = await fixtureSource(["private-session", "recovery-pause"], {
  doubles: { "document-store": ["JobsDocumentStore"] },
});
const pause = () =>
  Response.json({ code: "recovery_application_pause" }, { status: 503 });

function setup(retain = async () => ({})) {
  const session = { profile_1: { profile: "old synthetic profile" } };
  const context = vm.createContext({
    JobsDocumentStore: { pendingSnapshot: retain },
    chrome: {
      storage: {
        session: {
          getKeys: async () => Object.keys(session),
          set: async (values) =>
            Object.assign(session, structuredClone(values)),
          remove: async (keys) => {
            for (const key of keys) delete session[key];
          },
        },
      },
    },
  });
  vm.runInContext(source, context);
  return {
    context,
    session,
    async switchConnection() {
      await context.JobsPrivateSession.clear();
      session.profile_2 = { profile: "new synthetic profile" };
    },
  };
}

test("an old connection pause response cannot clear the replacement connection", async () => {
  const h = setup(),
    epoch = h.context.JobsPrivateSession.epoch;
  await h.switchConnection();
  await assert.rejects(
    h.context.checkRecoveryPause(pause(), epoch),
    /连接已改变/,
  );
  assert.deepEqual(h.session.profile_2, { profile: "new synthetic profile" });
});

test("a current authenticated pause clears private facts and retains pending work", async () => {
  const pendingKey = "jobsResponses:synthetic";
  const pending = [{ question: "Synthetic question", response: "Pending" }];
  const h = setup(async () => ({ [pendingKey]: pending }));
  await assert.rejects(
    h.context.checkRecoveryPause(pause(), h.context.JobsPrivateSession.epoch),
    { code: "recovery_application_pause" },
  );
  assert.equal(h.session.profile_1, undefined);
  assert.deepEqual(h.session[pendingKey], pending);
});
