import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readModule, readTestModule } from "./helpers/module-source.mjs";
const scripts = await Promise.all(
  [
    "response-contract",
    "document-store",
    "response-scope",
    "answer-resolver",
  ].map((name) =>
    readModule(
      new URL("../src/custom/" + name + ".js", import.meta.url),
      "utf8",
    ),
  ),
);
const writer = await readTestModule("source/saved-responses.js");
const A = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  B = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  question = "Are you willing to work in this office?";
function setup(local = {}, session = {}) {
  const bound = new Map([
      [1, { id: A }],
      [2, { id: B }],
    ]),
    listeners = [];
  let sender = { id: "extension", tab: { id: 1 } };
  const area = (store) => ({
    getKeys: async () => Object.keys(store),
    get: async () => structuredClone(store),
    set: async (update) => Object.assign(store, structuredClone(update)),
  });
  const c = vm.createContext({
    console,
    location: { href: "https://jobs.ashbyhq.com/example/role/application" },
    JobsJobMatch: {
      key: () => "fixture-job",
      companyFromKey: () => "fixture-company",
    },
    structuredClone,
    readOperator: async () => ({ mode: "person", epoch: "fixture" }),
    chrome: {
      storage: { local: area(local), session: area(session) },
      runtime: {
        id: "extension",
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (message) =>
          new Promise((resolve) =>
            listeners.forEach((fn) => fn(message, sender, resolve)),
          ),
      },
    },
    JobsTabProfiles: { ensure: async (from) => bound.get(from.tab.id) },
  });
  for (const source of scripts) vm.runInContext(source, c);
  vm.runInContext(writer, c);
  const readSaved = async () => {
    const api = c.JobsResponseScope;
    const raw = await api.read(await api.storageKey(api.scopeFor(sender)));
    return c.JobsResponseContract.readList(raw).data;
  };
  return {
    readSaved,
    c,
    local,
    session,
    bound,
    scope: c.JobsResponseScope,
    save: (response, tab = 1, extra = {}) =>
      c.saveResponses(
        [
          {
            question,
            response,
            jobKey: "fixture-job",
            origin: "person",
            operatorEpoch: "fixture",
            ...extra,
          },
        ],
        { id: "extension", tab: { id: tab } },
      ),
    respondsTo: (message) =>
      listeners.some(
        (fn) =>
          fn(message, sender, () => assert.fail("retired response API")) ===
          true,
      ),
    sendAs: (value) => (sender = value),
    storedAnswer: async () =>
      (await readSaved()).find((row) => row.question === question)?.response ??
      null,
  };
}
test("retired global answers are never migrated or used as a new source of personal facts", async () => {
  const local = {
      lastSyncProfile: { id: A },
      responseList: [{ question, response: "Old private answer" }],
    },
    h = setup(local);
  assert.deepEqual(h.session, {});
  assert.equal(await h.storedAnswer(), null);
  assert.deepEqual(Object.keys(local), ["lastSyncProfile", "responseList"]);
});
test("opposite answers remain separated by the active tab Profile and session-only cache", async () => {
  const h = setup();
  await h.save("Yes", 1);
  await h.save("No", 2);
  assert.equal(await h.storedAnswer(), "Yes");
  h.sendAs({ id: "extension", tab: { id: 2 } });
  assert.equal(await h.storedAnswer(), "No");
  assert.deepEqual(h.local, {});
  assert.equal(h.session["jobsResponses:" + A][0].response, "Yes");
  assert.equal(h.session["jobsResponses:" + B][0].response, "No");
  h.session["jobsResponses:" + B] = [];
  assert.equal(await h.storedAnswer(), null);
  h.sendAs({ id: "extension", tab: { id: 1 } });
  assert.equal(await h.storedAnswer(), "Yes");
});
test("switching one tab changes only that tab saved-answer scope", async () => {
  const h = setup();
  await h.save("Original", 1);
  h.bound.set(1, { id: B });
  await h.save("New selection", 1);
  assert.equal(h.session["jobsResponses:" + A][0].response, "Original");
  assert.equal(h.session["jobsResponses:" + B][0].response, "New selection");
  await assert.rejects(h.scope.scopeFor({ tab: { id: 99 } }), /Profile/);
  await assert.rejects(h.scope.storageKey(), /Profile/);
});
test("concurrent saves in separate Profiles do not overwrite each other and no runtime listener returns the answer list", async () => {
  const h = setup();
  await Promise.all([h.save("Alpha", 1), h.save("Beta", 2)]);
  assert.equal(h.session["jobsResponses:" + A][0].response, "Alpha");
  assert.equal(h.session["jobsResponses:" + B][0].response, "Beta");
  h.sendAs({ id: "other-extension", tab: { id: 1 } });
  assert.equal(h.respondsTo({ type: "jobs:responses-read" }), false);
  assert.equal(h.respondsTo({ type: "jobs:responses-edit" }), false);
});

test("operator changes while a save waits for its Profile cannot promote stale input", async () => {
  const h = setup(),
    reached = Promise.withResolvers(),
    release = Promise.withResolvers();
  const original = h.c.JobsResponseScope;
  h.c.JobsResponseScope = {
    ...original,
    storageKey: async (...args) => {
      reached.resolve();
      await release.promise;
      return original.storageKey(...args);
    },
  };
  const pending = h.save("Stale input");
  await reached.promise;
  h.c.readOperator = async () => ({ mode: "agent", epoch: "changed" });
  release.resolve();
  const result = await pending;
  assert.equal(result.saved, 0);
  assert.equal(h.session["jobsResponses:" + A], undefined);
});

// Direct reuse of a choice answer requires the option labels it was confirmed
// against; the capture sends them, so the background save must keep them.
test("a confirmed choice keeps the option labels it was answered against", async () => {
  const h = setup(),
    stored = () => h.session["jobsResponses:" + A][0];
  await h.save("Yes", 1, { options: ["No", "Yes"] });
  assert.deepEqual([...stored().options], ["No", "Yes"]);
  assert.equal(stored().scope, "company");
  await h.save("Yes", 1, { options: ["Yes", "No", "Prefer not to say"] });
  assert.deepEqual([...stored().options], ["Yes", "No", "Prefer not to say"]);
  await h.save("Yes", 1, { options: Array.from({ length: 301 }, String) });
  assert.equal(stored().options, undefined);
  await h.save("No", 1, { options: ["No", "Yes"] });
  await h.save("Written answer", 1);
  assert.equal(stored().response, "Written answer");
  assert.equal(stored().options, undefined);
});

// Synthetic job keys name their company as "<company>/<job>"; "plain-…" keys
// have no company identity.
function companies(h) {
  h.c.JobsJobMatch = {
    key: () => "acme/1",
    companyFromKey: (key) =>
      /^[a-z]+\/\d+$/.test(key || "") ? key.split("/")[0] : null,
  };
  const rows = () => h.session["jobsResponses:" + A] || [];
  return {
    rows,
    at: (jobKey, response, extra = {}) =>
      h.save(response, 1, { jobKey, ...extra }),
    scopes: () =>
      rows().map(({ scope, response, jobKey }) => [scope, response, jobKey]),
  };
}

test("a record without a scope is a job answer and never moves to the company", async () => {
  const h = setup(),
    s = companies(h);
  h.session["jobsResponses:" + A] = [
    {
      key: "legacy-plain",
      question,
      response: "Old",
      origin: "person",
      jobKey: "plain-1",
    },
    {
      key: "legacy-company",
      question,
      response: "Old at Acme",
      origin: "person",
      jobKey: "acme/1",
    },
  ];
  await s.at("acme/2", "New at Acme");
  await s.at("plain-1", "Renewed");
  await s.at("plain-2", "Elsewhere");
  assert.deepEqual(s.scopes(), [
    ["job", "Renewed", "plain-1"],
    [undefined, "Old at Acme", "acme/1"],
    ["company", "New at Acme", "acme/2"],
    ["job", "Elsewhere", "plain-2"],
  ]);
});

test("global only when the person chose it; a different answer at a company becomes its exception", async () => {
  const h = setup(),
    s = companies(h);
  await s.at("acme/1", "Yes", { scope: "global", via: "review" });
  assert.deepEqual(s.scopes(), [["global", "Yes", "acme/1"]]);
  assert.equal(s.rows()[0].via, "review");
  // The same answer at another company renews the global answer.
  await s.at("beta/1", "Yes");
  assert.deepEqual(s.scopes(), [["global", "Yes", "beta/1"]]);
  assert.equal(s.rows()[0].via, undefined, "given on the page itself");
  // A different answer is this company's exception.
  await s.at("acme/2", "No");
  assert.deepEqual(s.scopes(), [
    ["global", "Yes", "beta/1"],
    ["company", "No", "acme/2"],
  ]);
  // A new global answer elsewhere keeps Acme's exception.
  await s.at("beta/2", "Maybe", { scope: "global" });
  assert.deepEqual(s.scopes(), [
    ["company", "No", "acme/2"],
    ["global", "Maybe", "beta/2"],
  ]);
  // Chosen for every company at Acme, it also replaces Acme's exception.
  await s.at("acme/3", "Sure", { scope: "global", via: "generated" });
  assert.deepEqual(
    s
      .rows()
      .map(({ scope, response, via }) => [scope, response, via])
      .sort(),
    [
      ["company", "Sure", "generated"],
      ["global", "Sure", "generated"],
    ],
  );
  // The page cannot claim another source or scope.
  await s.at("gamma/1", "Other", { scope: "company", via: "website" });
  assert.deepEqual(s.scopes().at(-1), ["company", "Other", "gamma/1"]);
  assert.equal(s.rows().at(-1).via, undefined);
});

test("renewing a global answer from a page with a country keeps it for every country", async () => {
  const h = setup(),
    s = companies(h);
  await s.at("acme/1", "Yes", { scope: "global" });
  assert.equal(s.rows()[0].context.country, "");
  await s.at("beta/1", "Yes", { context: { country: "Canada" } });
  assert.deepEqual(s.scopes(), [["global", "Yes", "beta/1"]]);
  assert.equal(s.rows()[0].context.country, "");
  // An answer for the company alone still records where it was given.
  await s.at("gamma/1", "No", { context: { country: "Canada" } });
  assert.equal(s.rows().at(-1).scope, "company");
  assert.equal(s.rows().at(-1).context.country, "Canada");
});

test("an unchanged confirmation of a preselected saved answer renews only its capture time", async () => {
  const h = setup(),
    s = companies(h),
    old = "2026-01-01T00:00:00.000Z",
    row = (key, response, extra = {}) => ({
      key,
      question,
      response,
      origin: "person",
      scope: "company",
      jobKey: "acme/1",
      context: { jobKey: "acme/1", companyKey: "acme", capturedAt: old },
      ...extra,
    });
  h.session["jobsResponses:" + A] = [
    row("text", "Ten years"),
    row("yes", "Yes"),
    row("agent", "Agent answer", { origin: "agent" }),
    row("twice", "One"),
    row("twice", "Two"),
  ];
  const renew = (entries, sender = { id: "extension", tab: { id: 1 } }) =>
    h.c.reconfirmResponses(
      entries.map((entry) => ({ operatorEpoch: "fixture", ...entry })),
      sender,
    );
  const captured = (key) =>
    s.rows().find((row) => row.key === key).context.capturedAt;
  assert.equal(
    (await renew([{ savedKey: "text", response: "Eleven years" }])).renewed,
    0,
    "a changed answer is captured as a new answer instead",
  );
  for (const entry of [
    { savedKey: "agent", response: "Agent answer" },
    { savedKey: "twice", response: "One" },
    { savedKey: "missing", response: "Yes" },
    { savedKey: "text", response: "Ten years", operatorEpoch: "previous" },
  ])
    assert.equal((await renew([entry])).renewed, 0);
  await assert.rejects(
    renew([{ savedKey: "text", response: "Ten years" }], {
      id: "other-extension",
      tab: { id: 1 },
    }),
    /Application tab required/,
  );
  h.c.readOperator = async () => ({ mode: "agent", epoch: "fixture" });
  assert.equal(
    (await renew([{ savedKey: "text", response: "Ten years" }])).renewed,
    0,
  );
  h.c.readOperator = async () => ({ mode: "person", epoch: "fixture" });
  assert.equal(captured("text"), old);
  const result = await renew([
    { savedKey: "text", response: "Ten years" },
    { savedKey: "yes", response: "Checked", value: true },
  ]);
  assert.equal(result.renewed, 2);
  assert(captured("text") > old && captured("yes") > old);
  const renewed = s.rows().find((row) => row.key === "text");
  assert.deepEqual(
    [renewed.scope, renewed.jobKey, renewed.response, renewed.context.jobKey],
    ["company", "acme/1", "Ten years", "acme/1"],
  );
});

test("a recorded personal answer defers that choice only on the bound Profile", async () => {
  const h = setup(
    {},
    { ["jobsResponses:" + A]: [{ origin: "person", question }] },
  );
  const fields = [
    { question: question.toUpperCase(), fieldId: "a" },
    { question: "Another question", fieldId: "b" },
  ];
  for (const id of [1, 2]) {
    const types = {
      a: { factChoice: { label: "No" } },
      b: { factChoice: { label: "No" } },
    };
    await h.scope.deferRecordedChoices({ tab: { id } }, fields, types);
    assert.equal(types.a.factChoice?.label, id === 1 ? undefined : "No");
    assert.equal(types.b.factChoice.label, "No");
  }
});
