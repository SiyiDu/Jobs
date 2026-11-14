import { readModule } from "./helpers/module-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
const c = vm.createContext({});
vm.runInContext(
  await readModule(
    new URL("../src/custom/management-model.js", import.meta.url),
    "utf8",
  ),
  c,
);
const m = c.JobsManagementModel;
const profiles = [
  { id: "ng", profileName: "Newgrad" },
  { id: "intern", profileName: "Intern" },
];
const responseKey = "jobsResponses:00000000-0000-4000-8000-000000000001";
const row = (key) => ({
  key,
  question: "Question " + key,
  response: "Answer " + key,
  keywords: [key],
  appearances: 1,
});
test("an untagged list from an older server maps kinds by explicit bindings or unique names and never classifies application records", () => {
  assert.deepEqual(
    { ...m.mappings(profiles) },
    { intern: "intern", newgrad: "ng" },
  );
  assert.deepEqual(
    { ...m.mappings(profiles, { intern: "intern", newgrad: "missing" }) },
    { intern: "intern", newgrad: "ng" },
  );
  assert.equal(
    m.mappings([...profiles, { id: "second", profileName: "Intern" }]).intern,
    undefined,
  );
  assert.equal(m.classify, undefined);
});
const tagged = [
  { id: "ng", profileName: "Main", tag: "newgrad", isDefault: true },
  { id: "ng2", profileName: "Backend", tag: "newgrad", isDefault: false },
  { id: "intern", profileName: "Summer", tag: "internship", isDefault: true },
  { id: "loose", profileName: "Draft", tag: null, isDefault: false },
];
test("tags name each kind's default and outrank names and old bindings", () => {
  assert.deepEqual(
    { ...m.mappings(tagged, { intern: "ng" }) },
    { intern: "intern", newgrad: "ng" },
  );
  assert.deepEqual({ ...m.mappings(tagged.slice(0, 2)) }, { newgrad: "ng" });
});
test("a job's Profile is its launched link, its own choice, then its kind's default; never the other kind's", () => {
  const job = "a".repeat(24);
  const pick = (value) => m.profileFor(tagged, value);
  assert.equal(pick({ kind: "newgrad" }), "ng");
  assert.equal(pick({ kind: "intern" }), "intern");
  assert.equal(pick({ kind: "newgrad", linked: "ng2" }), "ng2");
  assert.equal(
    pick({ kind: "newgrad", jobId: job, choices: { [job]: "ng2" } }),
    "ng2",
  );
  assert.equal(
    pick({
      kind: "newgrad",
      linked: "ng",
      jobId: job,
      choices: { [job]: "ng2" },
    }),
    "ng",
    "the link the person opened wins",
  );
  // A link or choice naming the other kind, an untagged or a deleted Profile
  // falls back to the job's kind default.
  for (const id of ["intern", "loose", "deleted"])
    assert.equal(
      pick({ kind: "newgrad", linked: id, jobId: job, choices: { [job]: id } }),
      "ng",
    );
  // Unknown kind: its own choice, else only a single tag in use decides.
  assert.equal(pick({ jobId: job, choices: { [job]: "intern" } }), "intern");
  assert.equal(pick({}), null);
  assert.equal(m.profileFor(tagged.slice(0, 2), {}), "ng");
  assert.equal(m.profileFor(tagged.slice(0, 2), { kind: "intern" }), null);
  assert.equal(m.profileFor([], { kind: "newgrad" }), null);
  // An older server's untagged list keeps its name-based kinds.
  assert.equal(m.profileFor(profiles, { kind: "intern" }), "intern");
  assert(m.allowed("jobsProfileChoices"));
});
test("a job in both pools takes the opened link's Profile only from the pool it was opened from", () => {
  const pick = (value) => m.profileFor(tagged, value);
  // Both kinds: the job's kind is unknown, the opened link names its pool.
  assert.equal(pick({ linked: "intern", linkedKind: "intern" }), "intern");
  assert.equal(pick({ linked: "ng2", linkedKind: "newgrad" }), "ng2");
  assert.equal(
    pick({ linked: "intern", linkedKind: "newgrad" }),
    null,
    "another pool's Profile on the link is not used",
  );
});
test("a posting in both pools keeps one Profile choice per pool", () => {
  // Regression: one slot per job id, so one board's choice erased the other's.
  const job = "a".repeat(24);
  const rows = [
    ...tagged,
    { id: "intern2", profileName: "Lab", tag: "internship", isDefault: false },
  ];
  const pick = (value) => m.profileFor(rows, { jobId: job, ...value });
  const choices = {
    [job + ":newgrad"]: "ng2",
    [job + ":internship"]: "intern2",
  };
  assert.equal(pick({ kind: "newgrad", choices }), "ng2");
  assert.equal(pick({ kind: "intern", choices }), "intern2");
  assert.equal(pick({ linkedKind: "intern", choices }), "intern2");
  // Without a pool, two different choices leave the person to choose.
  assert.equal(pick({ choices }), null);
  // An older one-slot choice is the choice of its Profile's own pool.
  const old = { [job]: "intern2" };
  assert.equal(pick({ kind: "intern", choices: old }), "intern2");
  assert.equal(pick({ kind: "newgrad", choices: old }), "ng");
  assert.equal(pick({ choices: old }), "intern2");
  assert.equal(
    pick({ kind: "newgrad", choices: { ...old, [job + ":newgrad"]: "ng2" } }),
    "ng2",
  );
});
test("three way merge keeps independent additions, modifications and deletions", () => {
  const a = row("A"),
    b = row("B"),
    d = row("D");
  const result = m.merge(
    responseKey,
    [a, b],
    [{ ...a, response: "Updated answer" }],
    [a, b, d],
  );
  assert.equal(result.length, 2);
  assert.equal(result[0].response, "Updated answer");
  assert.equal(result[1].key, "D");
});
test("conflicting edits and deletion of remotely modified responses stop without overwriting", () => {
  const a = { key: "a", response: "before" };
  assert.throws(
    () =>
      m.merge(
        responseKey,
        [a],
        [{ ...a, response: "local" }],
        [{ ...a, response: "remote" }],
      ),
    /两处修改/,
  );
  assert.throws(
    () => m.merge(responseKey, [a], [], [{ ...a, response: "remote" }]),
    /两处修改/,
  );
});
test("no credentials or global response list accepted; canonical object order is equal", () => {
  for (const k of [
    "profile",
    "autofillAccount",
    "jobsSyncV1",
    "responseList",
    "subscription",
    "appliedList",
    "dailyGoal",
    "jobsResponses:id",
  ]) {
    assert.equal(m.allowed(k), false);
    assert.throws(
      () => m.merge(k, undefined, [], []),
      "unsupported keys cannot bypass validation even when both sides match",
    );
  }
  assert(m.same({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }));
  const remote = { autofillSettings: { autoSubmit: false } };
  assert.equal(
    m.merge(
      "settings",
      undefined,
      { autofillSettings: { autoSubmit: true } },
      remote,
    ),
    remote,
  );
});
