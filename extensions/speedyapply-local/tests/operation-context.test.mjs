import { installFormTransport } from "./helpers/question-types.mjs";
import { formSource } from "./helpers/fixture.mjs";
import { confirmedDraft } from "./helpers/verified-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

const source = await formSource(["control-content"], {
  doubles: { "control-config": ["JobsControlConfig"] },
});
async function setup(entry, { complete = false } = {}) {
  const dom = new JSDOM(
    `<form aria-labelledby="job-application-form"><label>Question<input required value="${complete ? "Ready" : ""}"></label><button type="button" class="ashby-application-form-submit-button">Submit</button></form>`,
    {
      url: "https://jobs.ashbyhq.com/fixture/role/application",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document,
    profile = { profileName: "Fixture", personalData: { firstName: "Test" } },
    listeners = [],
    storage = new Set(),
    trusted = new Map(),
    checks = [];
  let live = profile,
    clicks = 0,
    hook = async () => {},
    invalidated = [],
    known = async () => [{ index: 0, answer: "Confirmed answer" }];
  w.JobsControlConfig = { enabled: entry === "remote", observe: true };
  w.chrome = {
    storage: {
      onChanged: {
        addListener: (fn) => storage.add(fn),
        removeListener: (fn) => storage.delete(fn),
      },
    },
    runtime: {
      id: "fixture",
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async (message) => {
        if (message.type === "jobs:operator-set")
          return {
            state: { mode: message.mode, epoch: "fixture-agent", since: 1 },
          };
        if (message.type === "jobs:tab-profile") {
          checks.push(message.verify === true);
          await hook(message);
          return {
            data:
              live === null
                ? null
                : {
                    id: "fixture",
                    tabId: 1,
                    profile: message.verify ? live : profile,
                  },
          };
        }
        if (message.type === "jobs:auto-answers")
          return {
            data: {
              answers: message.fields.map((field) =>
                confirmedDraft(field, "Fixture draft"),
              ),
            },
          };
        return {};
      },
    },
  };
  const add = doc.addEventListener.bind(doc),
    remove = doc.removeEventListener.bind(doc);
  doc.addEventListener = (type, fn, ...args) => {
    if (!trusted.has(type)) trusted.set(type, new Set());
    trusted.get(type).add(fn);
    return add(type, fn, ...args);
  };
  doc.removeEventListener = (type, fn, ...args) => {
    trusted.get(type)?.delete(fn);
    return remove(type, fn, ...args);
  };
  installFormTransport(w);
  const api = w.eval(source);
  const root = doc.querySelector("form");
  doc.querySelector("button").onclick = () => clicks++;
  const send = (message) =>
    new Promise((resolve) => {
      for (const listener of listeners)
        listener(message, { id: "fixture" }, resolve);
    });
  const inspect = async () => {
    const reply = await send({ type: "jobs:control-inspect" });
    assert(!reply.error, reply.error);
    return reply.data;
  };
  const command = async (action = "fill_answers") => {
    const page = await inspect();
    return {
      id: "once",
      target: { documentId: page.documentId, revision: page.revision },
      expiresAt: Date.now() + 10000,
      action,
      args:
        action === "fill_answers"
          ? {
              answers: [
                {
                  fieldId: page.fields[0].id,
                  value: "Confirmed answer",
                  replace: true,
                },
              ],
            }
          : undefined,
    };
  };
  if (entry === "remote") {
    w.initializeAiReview();
    w.initializeControlContent();
    await api.JobsPageSession.run(
      async (options) => {
        await options.getProfile();
        options.setMessage("autofill-complete");
      },
      {
        jobsAdapterId: "ashby",
        getProfile: async () => profile,
        setMessage() {},
        ctx: { onInvalidated: (fn) => invalidated.push(fn) },
      },
    );
  } else {
    w.initializeReviewPresenter();
    w.initializeAiReview();
  }
  const run = async (action = "fill") =>
    entry === "remote"
      ? send({
          type: "jobs:control-execute",
          command: await command(
            action === "submit" ? "submit" : "fill_answers",
          ),
        })
      : w.JobsAutomatic.advance({
          root,
          profile,
          action,
          selector: "button",
          resolveAnswers: (...args) => known(...args),
        });
  return {
    w,
    doc,
    root,
    profile,
    checks,
    run,
    command,
    execute: (command) => send({ type: "jobs:control-execute", command }),
    clicks: () => clicks,
    setProfile: (value) => {
      live = value;
    },
    onCheck: (fn) => {
      hook = fn;
    },
    resolve: (fn) => {
      known = fn;
    },
    invalidate: () => invalidated.forEach((fn) => fn()),
    edit: () => {
      const node = doc.querySelector("input");
      for (const fn of trusted.get("keydown") || [])
        fn({ type: "keydown", isTrusted: true, target: node });
      node.value = "User answer";
    },
    storageChange: (tabId = 1, stored = { id: "fixture", profile: live }) => {
      for (const fn of storage)
        fn(
          {
            ["profile_" + tabId]: {
              oldValue: { id: "fixture", profile },
              newValue: stored,
            },
          },
          "session",
        );
    },
    close: () => w.close(),
  };
}

test("shared resume references preserve unchanged runs and still invalidate changed attachments", async () => {
  const h = await setup("automatic");
  let operation;
  try {
    h.profile.resumeData = {
      resumeBase64: "synthetic-content",
      fileName: "synthetic.pdf",
    };
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) => {
      const response = await send(message);
      if (response?.data?.profile)
        response.data.resumeRef = "original-attachment";
      return response;
    };
    operation = h.w.JobsOperationContext.create({
      root: h.root,
      profile: h.profile,
      profileId: "fixture",
    });
    await operation.verify();
    const stored = {
      id: "fixture",
      resumeRef: "original-attachment",
      profile: { ...h.profile, resumeData: { fileName: "synthetic.pdf" } },
    };
    h.storageChange(1, stored);
    operation.assertCurrent();
    h.storageChange(1, { ...stored, resumeRef: "changed-attachment" });
    assert.throws(() => operation.assertCurrent(), /Profile 已改变/);
  } finally {
    operation?.release();
    h.close();
  }
});

for (const entry of ["automatic", "remote"]) {
  test(`${entry} bound Profile invalidation prevents navigation`, async () => {
    const h = await setup(entry, { complete: true });
    try {
      let scheduled = false;
      h.onCheck(() => {
        if (scheduled) return;
        scheduled = true;
        h.w.setTimeout(() => {
          h.setProfile({
            ...h.profile,
            personalData: { firstName: "Updated" },
          });
          h.storageChange();
        }, 0);
      });
      await h.run("submit");
      assert.equal(h.clicks(), 0);
      assert.equal(h.doc.querySelector("input").value, "Ready");
    } finally {
      h.close();
    }
  });
  test(`${entry} unchanged Profile fills or submits once`, async () => {
    const h = await setup(entry);
    try {
      if (entry === "remote") {
        const command = await h.command(),
          results = await Promise.all([h.execute(command), h.execute(command)]);
        assert.equal(results[0].state, "completed");
        assert.equal(results[0].data.appliedFieldIds.length, 1);
        assert.deepEqual(results[0], results[1]);
      } else {
        assert.equal(await h.run(), true);
        assert.equal(await h.run(), true);
      }
      assert.equal(h.doc.querySelector("input").value, "Confirmed answer");
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });
}

test("remote profile edits between fields preserve the accepted value and stop remaining writes", async () => {
  const h = await setup("remote");
  try {
    h.root.insertAdjacentHTML(
      "beforeend",
      "<label>Second question<input required></label>",
    );
    const reader = h.w.JobsControlFields.create(h.doc, () => h.root),
      rows = reader.scan();
    const command = await h.command();
    command.args.answers = rows.map((row) => ({
      fieldId: row.public.id,
      value: "Confirmed answer",
    }));
    h.doc.querySelector("input").addEventListener("input", () => {
      h.setProfile({ ...h.profile, personalData: { firstName: "Updated" } });
      h.storageChange();
    });
    const result = await h.execute(command);
    assert.equal(h.doc.querySelectorAll("input")[1].value, "");
    assert.equal(h.clicks(), 0);
    assert(
      result.data.failedFieldIds.includes(rows[1].public.id),
      "subsequent field is never written after the cache invalidates the operation",
    );
  } finally {
    h.close();
  }
});
