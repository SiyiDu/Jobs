import { renderDocumentAnswers } from "../src/custom/document-pdf.js";
import { canReadAccount } from "../source/account-access.js";
import { readModule, readTestModule } from "./helpers/module-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
const source = await readTestModule("src/custom/automatic-background.js");
const matchCode = (
  await Promise.all(
    ["job-match-rules", "job-match"].map((name) =>
      readModule(
        new URL("../src/custom/" + name + ".js", import.meta.url),
        "utf8",
      ),
    ),
  )
).join("\n");

test("review translations use the document's Profile and discard results after a Profile change", async () => {
  const url = "https://jobs.ashbyhq.com/test/role/application";
  let listener,
    version = "v1";
  const calls = [];
  const ctx = vm.createContext({
    chrome: {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => (listener = fn) },
      },
      tabs: {
        get: async () => ({ id: 1, url }),
        sendMessage: async () => ({ active: true, url }),
      },
      storage: { session: { get: async () => ({}) } },
    },
    URL,
    setTimeout,
    clearTimeout,
    JobsTabProfiles: {
      verify: async () => ({ id: "intern", lastSync: version, profile: {} }),
    },
    JobsRequests: {
      translateQuestions: async (selection) => {
        calls.push(JSON.parse(JSON.stringify(selection)));
        if (calls.length === 2) version = "v2";
        return { translations: { q: { questionZh: "到岗时间" } } };
      },
    },
  });
  vm.runInContext(matchCode + "\n" + source, ctx);
  const translate = (fieldIds) =>
    new Promise((resolve) =>
      listener(
        {
          type: "jobs:review-translations",
          requestId: "task",
          fieldIds,
          question: "excluded",
          profileId: "other",
        },
        { id: "jobs", tab: { id: 1, url }, url, frameId: 0, documentId: "doc" },
        resolve,
      ),
    );
  assert.ok((await translate([])).error);
  assert.equal(
    (await translate(["q"])).data.translations.q.questionZh,
    "到岗时间",
  );
  assert.deepEqual(calls[0], {
    requestId: "task",
    fieldIds: ["q"],
    profileId: "intern",
    profileVersion: "v1",
  });
  assert.match((await translate(["q"])).error, /Profile/);
  assert.equal(calls.length, 2);
});

for (const timing of ["before", "during", "provider-failure"])
  test(`a live ATS document can finish AI when observation registration is missing ${timing} the request`, async () => {
    const url = "https://job-boards.greenhouse.io/example/jobs/123",
      profile = { profileName: "Newgrad" },
      bound = { id: "ng", profile };
    let listener,
      registered = timing !== "before",
      calls = 0,
      probes = 0;
    const chrome = {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => (listener = fn) },
      },
      tabs: {
        get: async () => ({ id: 1, url }),
        sendMessage: async (id, message, target) => {
          assert.equal(id, 1);
          assert.equal(target.documentId, "same-document");
          assert.equal(message.type, "jobs:document-check");
          probes++;
          return { active: true, url };
        },
      },
      storage: {
        session: {
          get: async () => ({
            jobsBrowserControlV1: {
              frames: registered
                ? { "1:0": { browserDocumentId: "same-document" } }
                : {},
            },
          }),
        },
      },
    };
    const ctx = vm.createContext({
      chrome,
      URL,
      setTimeout,
      clearTimeout,
      JobsProfileAnswers: {
        signature: JSON.stringify,
        scope: (rows) => rows.find((row) => row.question === "Country")?.answer,
        today: () => "2030-05-19",
      },
      JobsTabProfiles: { verify: async () => bound },
      JobsRequests: {
        generateAnswer: async (payload) => {
          assert.equal(payload.jobCountry, "CA");
          assert.equal(payload.formContext, undefined);
          assert.equal(
            payload.formDocument.text,
            "Shared application instructions",
          );
          calls++;
          registered = false;
          const answerUsage = {
            fieldCount: 1,
            cacheHits: 0,
            modelFields: 1,
            modelCalls: 1,
          };
          if (timing === "provider-failure")
            throw Object.assign(Error("Provider failed"), { answerUsage });
          return {
            answers: [{ value: "Confirmed fixture answer" }],
            answerUsage,
          };
        },
      },
    });
    vm.runInContext(matchCode + "\n" + source, ctx);
    const result = await new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          profileStamp: JSON.stringify(profile),
          fields: [],
          formDocument: {
            version: 1,
            title: "Application",
            text: "Shared application instructions",
            fields: [{ question: "Country", answer: "CA" }],
            truncated: false,
          },
        },
        {
          id: "jobs",
          tab: { id: 1, url },
          url,
          frameId: 0,
          documentId: "same-document",
        },
        resolve,
      ),
    );
    if (timing === "provider-failure") {
      assert.match(result.error, /Provider failed/);
      assert.equal(result.answerUsage.modelCalls, 1);
    } else {
      assert.equal(result.error, undefined);
      assert.equal(result.data.answers.length, 1);
      assert.equal(result.data.answerUsage.modelCalls, 1);
    }
    assert.equal(calls, 1);
    assert.equal(probes, timing === "provider-failure" ? 1 : 2);
  });

for (const change of ["url", "document"])
  test(`a changed ${change} while AI is pending cannot return an answer to the old form`, async () => {
    const url = "https://jobs.ashbyhq.com/company/role/application",
      profile = { profileName: "Intern" },
      bound = { id: "intern", profile };
    let listener,
      currentUrl = url,
      documentId = "before";
    const chrome = {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => (listener = fn) },
      },
      tabs: {
        get: async () => ({ id: 1, url: currentUrl }),
        sendMessage: async (_, message, target) => {
          assert.equal(message.type, "jobs:document-check");
          if (target.documentId !== documentId) throw Error("No document");
          return { active: true, url: currentUrl };
        },
      },
      storage: {
        session: {
          get: async () => ({
            jobsBrowserControlV1: {
              frames: { "1:0": { browserDocumentId: documentId } },
            },
          }),
        },
      },
    };
    const ctx = vm.createContext({
      chrome,
      URL,
      setTimeout,
      clearTimeout,
      JobsProfileAnswers: {
        signature: JSON.stringify,
        today: () => "2030-05-19",
      },
      JobsTabProfiles: { verify: async () => bound },
      JobsRequests: {
        generateAnswer: async () => {
          if (change === "url") currentUrl = url.replace("/role/", "/another/");
          else documentId = "after";
          return { answers: [{ value: "Old answer" }] };
        },
      },
    });
    vm.runInContext(matchCode + "\n" + source, ctx);
    const result = await new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          profileStamp: JSON.stringify(profile),
          fields: [],
        },
        {
          id: "jobs",
          tab: { id: 1, url },
          url,
          frameId: 0,
          documentId: "before",
        },
        resolve,
      ),
    );
    assert.match(result.error, /已变化/);
    assert.equal(result.data, undefined);
  });

test("a replacement document can ask while the old answer is pending, without losing its own lock", async () => {
  const url = "https://jobs.ashbyhq.com/company/role/application",
    profile = { profileName: "Intern" },
    first = Promise.withResolvers(),
    next = Promise.withResolvers();
  let listener,
    active = "before",
    calls = 0;
  const ctx = vm.createContext({
    chrome: {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => (listener = fn) },
      },
      tabs: {
        get: async () => ({ id: 1, url }),
        sendMessage: async (_, message, target) => ({
          active: target.documentId === active,
          url,
        }),
      },
      storage: { session: { get: async () => ({}) } },
    },
    URL,
    setTimeout,
    clearTimeout,
    JobsProfileAnswers: {
      signature: JSON.stringify,
      today: () => "2030-05-19",
    },
    JobsTabProfiles: { verify: async () => ({ id: "intern", profile }) },
    JobsRequests: {
      generateAnswer: () => (++calls === 1 ? first.promise : next.promise),
    },
  });
  vm.runInContext(matchCode + "\n" + source, ctx);
  const ask = (documentId = active, frameId = 0) =>
    new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          profileStamp: JSON.stringify(profile),
          fields: [{ fieldId: "q", question: "Why this role?", type: "text" }],
        },
        { id: "jobs", tab: { id: 1, url }, url, frameId, documentId },
        resolve,
      ),
    );
  const old = ask();
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.match((await ask()).error, /已有 Luna/);
  assert.match((await ask("iframe", 1)).error, /已有 Luna/);
  active = "after";
  const current = ask();
  await new Promise(setImmediate);
  assert.equal(calls, 2);
  first.resolve({ answers: [] });
  assert.match((await old).error, /已变化/);
  assert.match((await ask()).error, /已有 Luna/);
  next.resolve({ answers: [] });
  assert.equal((await current).error, undefined);
  assert.equal((await ask()).error, undefined);
  assert.equal(calls, 3);
});

test("reusing a tab for a new job cannot send the previous employer context to AI", async () => {
  const url = "https://jobs.ashbyhq.com/new-company/new-role/application",
    profile = { profileName: "Intern" },
    bound = { id: "intern", profile };
  let listener, payload;
  const storage = {
    job_1: {
      appUrl: "https://jobs.ashbyhq.com/old-company/old-role",
      title: "Old company title",
      description: "Old company private application context",
    },
  };
  const chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    tabs: { get: async () => ({ id: 1, url }) },
    storage: { session: { get: async () => storage } },
  };
  const ctx = vm.createContext({
    chrome,
    URL,
    JobsProfileAnswers: {
      signature: JSON.stringify,
      today: () => "2030-05-19",
    },
    JobsTabProfiles: { verify: async () => bound },
    JobsRequests: {
      generateAnswer: async (data) => {
        payload = data;
        return { answers: [] };
      },
    },
  });
  vm.runInContext(matchCode + "\n" + source, ctx);
  const result = await new Promise((resolve) =>
    listener(
      {
        type: "jobs:auto-answers",
        profileStamp: JSON.stringify(profile),
        fields: [],
        jobTitle: "Current company title",
        additionalContext: "Untrusted page says today is 1999-01-01",
      },
      { id: "jobs", tab: { id: 1, url }, url, frameId: 0 },
      resolve,
    ),
  );
  assert(result.data);
  assert.equal(payload.jobTitle, "Current company title");
  assert.equal(payload.jobDescription, "");
  assert.equal(payload.jobUrl, url);
  assert.equal(payload.jobCountry, "");
  const calendar = JSON.parse(payload.additionalContext);
  assert.equal(calendar.currentLocalDate, "2030-05-19");
  assert.equal(
    calendar.timeZone,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  assert.equal(calendar.dateAnswerFormat, "YYYY-MM-DD");
});
test("Oracle sends the current requisition's qualifications from a direct application step", async () => {
  const base =
    "https://example.fa.us6.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_8/job/";
  const url = base + "114/apply/section/2?session=private";
  const profile = { profileName: "Test" };
  let listener,
    payload,
    itemId = "114",
    cachedJob = { appUrl: base + "113", description: "Previous job" };
  const chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    tabs: { get: async () => ({ id: 1, url }) },
    storage: { session: { get: async () => ({ job_1: cachedJob }) } },
  };
  let request;
  const ctx = vm.createContext({
    chrome,
    URL,
    AbortSignal,
    fetch: async (endpoint, init) => {
      request = { endpoint, init };
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              Id: itemId,
              Title: "Test role",
              ExternalDescriptionStr: "<p>Overview</p>",
              ExternalResponsibilitiesStr: "<p>Role responsibilities</p>",
              ExternalQualificationsStr:
                "<ul><li>Education &amp; experience required</li></ul>",
            },
          ],
        }),
      };
    },
    JobsProfileAnswers: {
      signature: JSON.stringify,
      today: () => "2030-05-19",
    },
    JobsTabProfiles: { verify: async () => ({ id: "test", profile }) },
    JobsRequests: {
      generateAnswer: async (data) => {
        payload = data;
        return { answers: [] };
      },
    },
  });
  vm.runInContext(matchCode + "\n" + source, ctx);
  const answer = () =>
    new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          profileStamp: JSON.stringify(profile),
          fields: [],
        },
        { id: "jobs", tab: { id: 1, url }, url, frameId: 0 },
        resolve,
      ),
    );
  assert((await answer()).data);
  assert.equal(request.endpoint.origin, new URL(url).origin);
  assert.equal(
    request.endpoint.pathname,
    "/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails",
  );
  assert.equal(
    request.endpoint.searchParams.get("finder"),
    'ById;Id="114",siteNumber=CX_8',
  );
  assert.equal(request.endpoint.searchParams.has("session"), false);
  assert.equal(request.init.credentials, "omit");
  assert.equal(payload.jobUrl, base + "114");
  assert.equal(
    payload.jobDescription,
    "Education & experience required\n\nOverview\n\nRole responsibilities",
  );
  // A stale response must not replace the current posting or borrow a previous job.
  itemId = "113";
  assert((await answer()).data);
  assert.equal(payload.jobDescription, "");
  cachedJob = { appUrl: base + "114", description: "Current overview" };
  assert((await answer()).data);
  assert.equal(payload.jobDescription, "Current overview");
});

test("Luna accepts an active ATS iframe without observation registration and rejects unrelated frames", async () => {
  const profile = { profileName: "Intern" },
    bound = { id: "intern", profile };
  let listener,
    calls = 0;
  const chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    tabs: {
      get: async () => ({
        id: 1,
        url: "https://example.icims.com/jobs/1/questions",
      }),
      sendMessage: async (_, message, target) => ({
        active: target.documentId === "doc-frame",
        url: "https://example.icims.com/jobs/1/questions?in_iframe=1",
      }),
    },
    storage: { session: { get: async () => ({}) } },
  };
  const ctx = vm.createContext({
    chrome,
    URL,
    setTimeout,
    clearTimeout,
    JobsProfileAnswers: {
      signature: JSON.stringify,
      today: () => "2030-05-19",
    },
    JobsTabProfiles: { verify: async () => bound },
    JobsRequests: {
      generateAnswer: async (payload) => {
        calls++;
        assert.equal(payload.profileId, bound.id);
        assert.equal(payload.profile, undefined);
        return { answers: [] };
      },
    },
  });
  vm.runInContext(source, ctx);
  const ask = (sender) =>
    new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          profileStamp: JSON.stringify(profile),
          fields: [],
        },
        sender,
        resolve,
      ),
    );
  const tab = { id: 1, url: "https://example.icims.com/jobs/1/questions" };
  assert(
    (
      await ask({
        id: "jobs",
        tab,
        frameId: 4,
        documentId: "doc-frame",
        url: tab.url + "?in_iframe=1",
      })
    ).data,
  );
  assert(
    (
      await ask({
        id: "jobs",
        tab,
        frameId: 5,
        url: "https://thirdparty.example/form",
      })
    ).error,
  );
  assert(
    (
      await ask({
        id: "jobs",
        tab,
        frameId: 5,
        documentId: "unrelated-frame",
        url: "https://thirdparty.example/form",
      })
    ).error,
  );
  assert(
    (
      await ask({
        id: "jobs",
        tab: { id: 1, url: "https://example.com" },
        frameId: 5,
        url: "https://example.com/form",
      })
    ).error,
  );
  assert.equal(calls, 1);
});

test("a stale matching registration cannot authorize an inactive document", async () => {
  const url = "https://jobs.ashbyhq.com/company/role/application",
    profile = { profileName: "Newgrad" };
  let listener,
    calls = 0;
  const chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    tabs: {
      get: async () => ({ id: 1, url }),
      sendMessage: async () => ({ active: false, url }),
    },
    storage: {
      session: {
        get: async () => ({
          jobsBrowserControlV1: {
            frames: { "1:0": { browserDocumentId: "old" } },
          },
        }),
      },
    },
  };
  const ctx = vm.createContext({
    chrome,
    URL,
    setTimeout,
    clearTimeout,
    JobsProfileAnswers: {
      signature: JSON.stringify,
      today: () => "2030-05-19",
    },
    JobsTabProfiles: { verify: async () => ({ id: "ng", profile }) },
    JobsRequests: {
      generateAnswer: async () => {
        calls++;
        return { answers: [] };
      },
    },
  });
  vm.runInContext(source, ctx);
  const result = await new Promise((resolve) =>
    listener(
      {
        type: "jobs:auto-answers",
        profileStamp: JSON.stringify(profile),
        fields: [],
      },
      { id: "jobs", tab: { id: 1, url }, url, frameId: 0, documentId: "old" },
      resolve,
    ),
  );
  assert.match(result.error, /文档已变化/);
  assert.equal(calls, 0);
});

for (const when of ["before", "during"])
  test(`a Profile update ${when} AI blocks stale answers`, async () => {
    const url = "https://jobs.ashbyhq.com/example/role";
    const profile = {
        profileName: "Intern",
        applicationData: { willingToWorkOnsite: true },
      },
      bound = { id: "intern", profile };
    let listener,
      calls = 0,
      verifications = 0;
    const chrome = {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => (listener = fn) },
      },
      tabs: {
        get: async () => ({ id: 1, url }),
      },
      storage: { session: { get: async () => ({}) } },
    };
    const ctx = vm.createContext({
      chrome,
      URL,
      JobsProfileAnswers: {
        signature: JSON.stringify,
        today: () => "2030-05-19",
      },
      JobsTabProfiles: {
        verify: async () => {
          verifications++;
          if (when === "before" || verifications === 2)
            throw Error("Profile 已更新");
          return bound;
        },
      },
      JobsRequests: {
        generateAnswer: async () => {
          calls++;
          return { answers: [{ value: "Old answer" }] };
        },
      },
    });
    vm.runInContext(source, ctx);
    const result = await new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          profileStamp: JSON.stringify(profile),
          fields: [],
        },
        { id: "jobs", tab: { id: 1, url }, url, frameId: 0 },
        resolve,
      ),
    );
    assert.match(result.error, /Profile 已更新/);
    assert.equal(result.data, undefined);
    assert.equal(calls, when === "before" ? 0 : 1);
  });

test("a single-page ATS that moved from Overview to Application keeps its document and may ask AI", async () => {
  // Ashby: sender.url is the URL the document was created with; the document and
  // tab report the live /application location (live G2 case, 2026-09-23).
  const overview =
      "https://jobs.ashbyhq.com/g2/64dcc04a-a0e7-493b-b899-dd4c56e561fd",
    application = overview + "/application",
    profile = { profileName: "Intern" };
  for (const [tabUrl, expectError] of [
    [application, false],
    [overview + "/other", true],
  ]) {
    let listener,
      calls = 0;
    const chrome = {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => (listener = fn) },
      },
      tabs: {
        get: async () => ({ id: 1, url: tabUrl }),
        sendMessage: async (_, message, target) => ({
          active: target.documentId === "spa",
          url: application,
        }),
      },
      storage: { session: { get: async () => ({}) } },
    };
    const ctx = vm.createContext({
      chrome,
      URL,
      setTimeout,
      clearTimeout,
      JobsJobMatch: { same: () => false },
      JobsProfileAnswers: {
        signature: JSON.stringify,
        today: () => "2030-05-19",
      },
      JobsTabProfiles: { verify: async () => ({ id: "intern", profile }) },
      JobsRequests: {
        generateAnswer: async () => {
          calls++;
          return { answers: [] };
        },
      },
    });
    vm.runInContext(source, ctx);
    const result = await new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          profileStamp: JSON.stringify(profile),
          fields: [],
        },
        {
          id: "jobs",
          tab: { id: 1, url: tabUrl },
          url: overview,
          frameId: 0,
          documentId: "spa",
        },
        resolve,
      ),
    );
    if (expectError) {
      assert.match(result.error, /页面已变化/);
      assert.equal(calls, 0);
    } else {
      assert.equal(result.error, undefined);
      assert.equal(calls, 1);
    }
  }
});

test("account consent uses the bound Profile answer path with checkbox metadata only", async () => {
  const url = "https://fixture.wd5.myworkdayjobs.com/en-US/careers/login";
  const bound = {
    id: "bound-profile",
    lastSync: "v3",
    profile: { profileName: "Fixture" },
  };
  let listener, payload;
  const chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    tabs: {
      get: async () => ({ id: 1, url }),
      sendMessage: async () => ({ active: true, url }),
    },
    storage: { session: { get: async () => ({}) } },
  };
  const ctx = vm.createContext({
    chrome,
    URL,
    setTimeout,
    clearTimeout,
    canReadAccount,
    JobsProfileAnswers: { today: () => "2030-05-19" },
    JobsTabProfiles: { verify: async () => bound },
    JobsRequests: {
      generateAnswer: async (data) => {
        payload = data;
        return {
          answers: [{ fieldId: "consent", kind: "answer", value: true }],
        };
      },
    },
  });
  vm.runInContext(matchCode + "\n" + source, ctx);
  const sender = {
    id: "jobs",
    tab: { id: 1, url },
    url,
    frameId: 0,
    documentId: "doc",
  };
  const request = (message, from = sender) =>
    new Promise((resolve) =>
      listener({ type: "jobs:account-consents", ...message }, from, resolve),
    );
  const field = {
    fieldId: "consent",
    question: "Candidate privacy notice",
    type: "checkbox",
    required: true,
    description: "Privacy policy",
    options: [],
  };
  const result = await request({
    fields: [{ ...field, value: "must-not-forward" }],
    formDocument: { text: "must-not-forward" },
    formContext: ["must-not-forward"],
    jobTitle: "must-not-forward",
  });
  assert.equal(result.error, undefined);
  assert.equal(payload.profileId, bound.id);
  assert.equal(payload.profileVersion, bound.lastSync);
  assert.deepEqual(JSON.parse(JSON.stringify(payload.fields)), [field]);
  assert.equal(payload.formDocument, undefined);
  assert.equal(payload.formContext, undefined);
  assert(!JSON.stringify(payload).includes("must-not-forward"));
  assert.equal(result.data.answers[0].value, true);
  assert.equal(
    (await request({ fields: [{ ...field, type: "password" }] })).data,
    undefined,
  );
  assert.equal(
    (
      await request(
        { fields: [field] },
        { ...sender, url: "https://unrelated.test/login" },
      )
    ).data,
    undefined,
  );
});

test("worker sends only document instructions and returns a PDF only for the bound upload", async () => {
  const url = "https://apply.workable.com/example/j/123/apply/";
  const profile = {
    profileName: "Test",
    transcriptData: { transcriptBase64: "fixture-file-bytes" },
  };
  const bound = { id: "intern", lastSync: "v1", profile };
  const fields = ["attached", "text", "stale"].map((fieldId) => ({
    fieldId,
    question: "Describe your work",
    type: "textarea",
    options: [],
    required: true,
    description: "",
  }));
  let listener;
  const ctx = vm.createContext({
    chrome: {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => (listener = fn) },
      },
      tabs: {
        get: async () => ({ id: 1, url }),
        sendMessage: async () => ({ active: true, url }),
      },
      storage: { session: { get: async () => ({}) } },
    },
    URL,
    setTimeout,
    clearTimeout,
    renderDocumentAnswers,
    JobsProfileAnswers: {
      signature: JSON.stringify,
      today: () => "2030-05-19",
    },
    JobsTabProfiles: { verify: async () => bound },
    JobsRequests: {
      generateAnswer: async (payload) => {
        assert.doesNotMatch(
          JSON.stringify(payload),
          /documentUploads|profileStamp|fixture-file-bytes/,
        );
        return {
          answers: payload.fields.map((field) => ({
            fieldId: field.fieldId,
            kind: "draft",
            value: "Selected Work\nA course planner.",
            source: "suggestion",
            binding: {
              field,
              profileId: bound.id,
              profileVersion: field.fieldId === "stale" ? "v0" : "v1",
            },
          })),
        };
      },
    },
  });
  vm.runInContext(matchCode + "\n" + source, ctx);
  const result = await new Promise((resolve) =>
    listener(
      {
        type: "jobs:auto-answers",
        profileStamp: JSON.stringify(profile),
        fields,
        documentUploads: [
          { fieldId: "stale", title: "" },
          { fieldId: "attached", title: "" },
        ],
      },
      { id: "jobs", tab: { id: 1, url }, url, frameId: 0, documentId: "doc" },
      resolve,
    ),
  );
  assert.equal(result.error, undefined);
  const [attached, text, stale] = result.data.answers;
  assert.equal(attached.documentPdf.fileName, "Selected Work.pdf");
  assert.ok(attached.documentPdf.base64.startsWith("JVBER"));
  assert.equal(text.documentPdf, undefined);
  assert.equal(stale.documentPdf, undefined);
});
