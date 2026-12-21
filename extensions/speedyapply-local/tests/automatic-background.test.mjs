import { fixtureSource } from "./helpers/fixture.mjs";
import { renderDocumentAnswers } from "../src/custom/document-pdf.js";

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = await fixtureSource(["automatic-background"], {
  start: ["initializeAutomaticBackground"],
  doubles: {
    "tab-profiles": ["JobsTabProfiles"],
    "profile-answers": ["JobsProfileAnswers"],
    "sync-requests": ["JobsRequests"],
  },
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
  vm.runInContext(source, ctx);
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
  vm.runInContext(source, ctx);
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
