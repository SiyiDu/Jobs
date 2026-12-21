import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = await fixtureSource(
  [
    "response-contract",
    "response-scope",
    "answer-resolver",
    "source/saved-responses.js",
  ],
  {
    doubles: {
      "tab-profiles": ["JobsTabProfiles"],
      "job-match": ["JobsJobMatch"],
      "operator-background": ["readOperator"],
    },
  },
);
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
    operator: { mode: "person", epoch: "fixture" },
    readOperator: async () => c.operator,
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
  vm.runInContext(source, c);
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

test("operator changes while a save waits for its Profile cannot promote stale input", async () => {
  const h = setup(),
    reached = Promise.withResolvers(),
    release = Promise.withResolvers();
  const original = { ...h.c.JobsResponseScope };
  Object.assign(h.c.JobsResponseScope, {
    ...original,
    storageKey: async (...args) => {
      reached.resolve();
      await release.promise;
      return original.storageKey(...args);
    },
  });
  const pending = h.save("Stale input");
  await reached.promise;
  h.c.operator = { mode: "agent", epoch: "changed" };
  release.resolve();
  const result = await pending;
  assert.equal(result.saved, 0);
  assert.equal(h.session["jobsResponses:" + A], undefined);
});

// Synthetic job keys name their company as "<company>/<job>"; "plain-…" keys
// have no company identity.
function companies(h) {
  Object.assign(h.c.JobsJobMatch, {
    key: () => "acme/1",
    companyFromKey: (key) =>
      /^[a-z]+\/\d+$/.test(key || "") ? key.split("/")[0] : null,
  });
  const rows = () => h.session["jobsResponses:" + A] || [];
  return {
    rows,
    at: (jobKey, response, extra = {}) =>
      h.save(response, 1, { jobKey, ...extra }),
    scopes: () =>
      rows().map(({ scope, response, jobKey }) => [scope, response, jobKey]),
  };
}

test("saved responses do not suppress a question resolved from work history", async () => {
  const employment = "Were you ever employed at Example Systems?";
  const h = setup(
    {},
    {
      ["jobsResponses:" + A]: [
        { question: employment, origin: "person" },
        { question, origin: "person" },
      ],
    },
  );
  const history = { employer: "Example Systems", label: "Yes" };
  const types = {
    employment: { type: "employer_history", factChoice: history },
    other: { type: "special_disclosure", factChoice: { label: "No" } },
  };
  await h.scope.deferRecordedChoices(
    { tab: { id: 1 } },
    [
      { fieldId: "employment", question: employment },
      { fieldId: "other", question },
    ],
    types,
  );
  assert.equal(types.employment.factChoice, history);
  assert.equal(types.other.factChoice, undefined);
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
