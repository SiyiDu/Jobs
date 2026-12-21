import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import vm from "node:vm";

import { readFile } from "node:fs/promises";
const plain = (value) => JSON.parse(JSON.stringify(value));
const source = await fixtureSource([
  "response-contract",
  "document-store",
  "management-model",
]);
const examples = JSON.parse(
  await readFile(
    new URL(
      "../../../services/jobs-radar/tests/fixtures/saved-response-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
function context(extra = {}) {
  const c = vm.createContext({ console, structuredClone, ...extra });
  vm.runInContext(source, c);
  return c;
}

test("session document commit isolates damaged history, persists valid edits and rejects new bad rows", async () => {
  const key = "jobsResponses:aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    good = examples[0].input,
    bad = examples[2].input;
  const data = { [key]: [good, bad, null] },
    listeners = [];
  const c = context({
    chrome: {
      runtime: {
        id: "fixture",
        onMessage: { addListener: (fn) => listeners.push(fn) },
      },
      storage: {
        local: {
          get: async () => ({}),
          set: async () => assert.fail("Personal response persisted locally"),
        },
        session: {
          getKeys: async () => Object.keys(data),
          get: async () => structuredClone(data),
          set: async (patch) => Object.assign(data, plain(patch)),
        },
      },
    },
  });

  assert.equal(listeners.length, 0);
  const write = async ({ value, replaceRejected = false }) => {
    try {
      await c.JobsDocumentStore.commit((current) => {
        const contract = c.JobsResponseContract;
        const raw = current[key],
          next = contract.parseList(value);
        return {
          [key]: replaceRejected ? next : contract.preserveRejected(raw, next),
        };
      });
      return { ok: true };
    } catch (error) {
      return { error: error.message };
    }
  };
  assert.equal(
    (await write({ value: [{ ...good, response: "Updated" }] })).ok,
    true,
  );
  assert.equal(data[key][0].response, "Updated");
  assert.deepEqual(data[key].slice(1), [bad, null]);
  const before = structuredClone(data[key]);
  assert.match(
    (await write({ value: [bad] })).error,
    /Invalid saved responses/,
  );
  assert.deepEqual(data[key], before);
  assert.equal(
    (await write({ value: [good], replaceRejected: true })).ok,
    true,
  );
  assert.equal(data[key].length, 1);
});
