import { installFormTransport } from "./helpers/question-types.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";

const source = await formSource(
  [
    "control-content",
    "source/content/shell.js",
    "workday-controls",
    "ashby-controls",
    "greenhouse-controls",
    "tesla-controls",
  ],
  {
    start: ["initializeAiReview", "initializeControlContent"],
    doubles: {
      "control-config": ["JobsControlConfig"],
      "automatic-fill": ["JobsAutomatic"],
      "review-presenter": ["JobsReviewPresenter"],
      "answer-memory": ["JobsAnswerMemory"],
    },
  },
);
const copy = (value) => JSON.parse(JSON.stringify(value));
function harness(
  html,
  {
    enabled = true,
    url = "https://jobs.ashbyhq.com/acme/test/application?token=private-token&email=private-mail#secret",
  } = {},
) {
  const dom = new JSDOM("<!doctype html>" + html, {
      url,
      runScripts: "outside-only",
    }),
    w = dom.window;
  const listeners = [],
    sent = [],
    messages = [],
    invalidations = [];
  w.JobsControlConfig = { enabled };
  w.JobsAnswerMemory = undefined;
  w.JobsDiagnostics = undefined;
  w.chrome = {
    runtime: {
      id: "test-extension",
      sendMessage: async (message) => {
        if (message.type === "jobs:operator-set")
          return {
            state: { mode: message.mode, epoch: "fixture-agent", since: 1 },
          };
        sent.push(copy(message));
        return message.type === "jobs:tab-profile"
          ? { data: { id: "ng", profile: { profileName: "Newgrad" } } }
          : {};
      },
      onMessage: { addListener: (callback) => listeners.push(callback) },
    },
  };
  installFormTransport(w);
  w.eval(source);
  const send = (message, sender = { id: "test-extension" }) =>
    new Promise((resolve) => {
      for (const listener of listeners)
        listener(message, sender, (value) => resolve(copy(value)));
    });
  const inspect = async () => {
    const reply = await send({ type: "jobs:control-inspect" });
    assert(!reply.error, reply.error);
    return reply.data;
  };
  const activate = async (ats = "ashby", callback, jobsRecovery = false) => {
    const script = async (options) => {
      if (callback) return callback(options);
      await options.getProfile();
      options.setMessage("autofill-complete");
      return "upstream-result";
    };
    return w.JobsPageSession.run(script, {
      jobsAdapterId: ats,
      jobsRecovery,
      getProfile: async () => ({ profileName: "Newgrad" }),
      setMessage: (value) => messages.push(value),
      autofillSettings: {
        autoSubmit: true,
        autoClickNextPage: true,
        saveApplications: true,
      },
      ctx: {
        addEventListener: (target, name, fn) =>
          target.addEventListener(name, fn),
        onInvalidated: (callback) => {
          invalidations.push(callback);
        },
      },
    });
  };
  const command = async (action, args, override = {}) => ({
    id: randomUUID(),
    target: await inspect().then(({ documentId, revision }) => ({
      documentId,
      revision,
    })),
    expiresAt: Date.now() + 60000,
    action,
    args,
    ...override,
  });
  return {
    dom,
    w,
    doc: w.document,
    listeners,
    sent,
    messages,
    send,
    inspect,
    activate,
    command,
    execute: (command) => send({ type: "jobs:control-execute", command }),
    rows: () => w.JobsControlFields.create(w.document).scan(),
    invalidate: () => invalidations.forEach((callback) => callback()),
    close: () => dom.window.close(),
  };
}
const ashby = (body) =>
  `<form aria-labelledby="job-application-form">${body}</form>`;
const textbox = '<label>Project summary<input required name="summary"></label>';
const submit =
  '<button type="button" class="ashby-application-form-submit-button">Submit application</button>';

test("resuming a bound form requires the same Profile revision", async (t) => {
  const h = harness(ashby(textbox + submit));
  t.after(h.close);
  const send = h.w.chrome.runtime.sendMessage;
  let revision = "one";
  h.w.chrome.runtime.sendMessage = async (message) => {
    const reply = await send(message);
    if (message.type === "jobs:tab-profile") reply.data.revision = revision;
    return reply;
  };
  await h.activate();
  h.invalidate();
  await h.activate("ashby", undefined, true);
  h.invalidate();
  revision = "two";
  await assert.rejects(h.activate("ashby", undefined, true), /Profile/);
  assert.equal(h.messages.at(-1), "profile-unavailable");
});

test("registration terms status publishes the remaining required fields to the panel", async (t) => {
  const h = harness(
    `<form>
    <label for="fbclc_country">居住国家/地区</label>
    <select id="fbclc_country" required>
      <option value="">- 选择 -</option>
      <option value="US">??</option>
    </select>
    <label>职位通知 <input type="checkbox"></label>
  </form>`,
    { url: "https://career41.sapsf.com/career?company=fixture" },
  );
  t.after(h.close);
  await h.activate("successfactors");
  const present = h.w.statusPresenter({ onInvalidated() {} });
  const status = () =>
    h.sent.filter((event) => event.type === "jobs:panel-status").at(-1);
  await present("review-registration-terms");
  assert.match(status().text, /条款/);
  assert.deepEqual(
    status().blockers.map(({ question, reason }) => ({ question, reason })),
    [{ question: "居住国家/地区", reason: "required-empty" }],
  );
  const country = h.doc.querySelector("select");
  country.setAttribute("aria-invalid", "true");
  await present("review-registration-terms");
  assert.equal(status().blockers[0]?.reason, "invalid");
  country.removeAttribute("aria-invalid");
  country.value = "US";
  await present("review-registration-terms");
  assert.deepEqual(status().blockers, []);
});

test("handoff reveals the first blocker once, then the live verification frame without taking focus", async (t) => {
  const h = harness(
    ashby(
      textbox +
        '<input required name="other"><iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>' +
        submit,
    ),
  );
  t.after(h.close);
  await h.activate();
  const { w, doc } = h;
  const frames = new Map(),
    scrolled = [];
  w.requestAnimationFrame = (fn) => {
    frames.set(fn, fn);
    return fn;
  };
  w.cancelAnimationFrame = (fn) => frames.delete(fn);
  const paint = () => {
    for (const fn of frames.values()) fn();
    frames.clear();
  };
  w.Element.prototype.getClientRects = () => [{}];
  w.Element.prototype.scrollIntoView = function (options) {
    assert.equal(options.block, "center");
    scrolled.push(this);
  };
  const present = w.statusPresenter({ onInvalidated() {} });
  const [first, second] = doc.querySelectorAll("input");
  second.focus();
  await present("complete-required");
  paint();
  first.value = "filled";
  await present("complete-required");
  paint();
  second.value = "filled";
  await present("human-verification-submit");
  const frame = doc.querySelector("iframe");
  frame.replaceWith(frame.cloneNode());
  paint();
  assert.deepEqual(scrolled, [first, doc.querySelector("iframe")]);
  assert.equal(doc.activeElement, second);
});

test("a filled answer awaiting confirmation is a target even without validation issues", async (t) => {
  const h = harness(ashby(textbox + submit));
  t.after(h.close);
  h.w.JobsReviewPresenter = { show() {} };
  await h.activate();
  const root = h.doc.querySelector("form");
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  const field = root.querySelector("input");
  field.value = "Draft";
  h.w.JobsAIReview.add(root, reader, reader.scan()[0], {
    needsConfirmation: true,
  });
  h.w.JobsAIReview.ready(async () => {}, "next");
  assert.equal(h.w.JobsPageSession.blockers().length, 0);
  assert.equal(h.w.JobsPageSession.attentionTarget("ai-review").node, field);
});

async function reviewedHarness({ ready = true } = {}) {
  const h = harness(
    ashby(
      '<label>Location<select required><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label><label>Unrelated<input value="Keep"></label>' +
        submit,
    ),
  );
  h.w.JobsReviewPresenter = { show() {} };

  let confirmations = 0;
  await h.activate("ashby", async (options) => {
    await options.getProfile();
    const root = h.doc.querySelector("form"),
      reader = h.w.JobsControlFields.create(h.doc, () => root);
    h.w.JobsAIReview.add(root, reader, reader.scan()[0], { needsInput: true });
    if (ready)
      h.w.JobsAIReview.ready(async (nodes, release, { canProceed }) => {
        assert(canProceed());
        confirmations++;
        release();
        options.setMessage("complete-required");
      }, "next");
    options.setMessage(ready ? "ai-review" : "ai-thinking");
  });
  return { ...h, confirmations: () => confirmations };
}

test("remote review rejects unrelated fields, changed answers, expired commands, and changed Profiles", async () => {
  const h = await reviewedHarness();
  try {
    const state = await h.inspect(),
      id = state.review.items[0].fieldId,
      other = state.fields.find((f) => f.id !== id).id;
    const unrelated = await h.execute(
      await h.command("answer_review", {
        answers: [{ fieldId: other, value: "Overwrite" }],
      }),
    );
    assert.deepEqual(unrelated.data.failedFieldIds, [other]);
    assert.equal(h.doc.querySelector("input").value, "Keep");
    const stale = await h.command("answer_review", {
      answers: [{ fieldId: id, value: "yes" }],
    });
    h.doc.querySelector("select").value = "no";
    assert.match((await h.execute(stale)).error, /Page changed/);
    assert.equal(h.doc.querySelector("select").value, "no");
    assert.match(
      (
        await h.execute(
          await h.command("confirm_review", {}, { expiresAt: Date.now() - 1 }),
        )
      ).error,
      /expired/,
    );
    h.w.chrome.runtime.sendMessage = async (message) =>
      message.type === "jobs:operator-set"
        ? { state: { mode: "agent", epoch: "fixture-agent", since: 1 } }
        : {
            data: { id: "ng", profile: { profileName: "Changed" } },
          };
    assert.match(
      (await h.execute(await h.command("confirm_review"))).error,
      /Profile/,
    );
    assert.equal(h.confirmations(), 0);
    assert(h.w.JobsAIReview.pending());
  } finally {
    h.close();
  }
});

test("private snapshot includes current ordinary values but omits secrets and hidden controls", async () => {
  const h = harness(
    ashby(`<label>Email<input type="email" value="private@example.test"></label>
  <label>Password<input type="password" value="private-password"></label>
  <label>Verification code<input autocomplete="one-time-code" value="123456"></label>
  <label>Social Security Number<input name="ssn" value="999-99-9999"></label>
  <div hidden><label>Hidden answer<input value="hidden-secret"></label></div>
  <div style="display:none"><label>Not rendered<input></label></div>
  <label>Resume<input type="file" required></label><div role="radiogroup" aria-label="Willing to relocate?"><span role="radio" aria-checked="false">Yes</span><span role="radio" aria-checked="false">No</span></div>
  ${textbox}${submit}`),
  );
  try {
    await h.activate();
    const snapshot = await h.inspect(),
      serialized = JSON.stringify(snapshot);
    for (const secret of [
      "private-password",
      "123456",
      "999-99-9999",
      "hidden-secret",
      "private-token",
      "private-mail",
      "#secret",
    ])
      assert(!serialized.includes(secret));
    assert.equal(
      snapshot.fields.find((field) => field.type === "email").value,
      "private@example.test",
    );
    assert.equal(snapshot.counts.total, 4);
    assert.equal(snapshot.counts.unsupported, 1);
    const custom = snapshot.fields.find(
      (field) => field.type === "custom-radio",
    );
    assert(custom);
    assert.equal(custom.filled, false);
    assert.equal(custom.supported, true);
    assert(!snapshot.actions.includes("submit"));
    assert(snapshot.actions.includes("fill_answers"));
  } finally {
    h.close();
  }
});

test("wrong document, changed revision and expired commands cannot write fields", async () => {
  const h = harness(ashby(textbox));
  try {
    await h.activate();
    const snapshot = await h.inspect(),
      args = {
        answers: [{ fieldId: snapshot.fields[0].id, value: "API answer" }],
      };
    const wrong = await h.command("fill_answers", args);
    wrong.target.documentId = "old-document";
    assert.match((await h.execute(wrong)).error, /replaced/);
    const expired = await h.command("fill_answers", args, {
      expiresAt: Date.now() - 1,
    });
    assert.match((await h.execute(expired)).error, /expired/);
    const stale = await h.command("fill_answers", args);
    h.doc.querySelector("input").value = "New manual answer";
    assert.match((await h.execute(stale)).error, /changed/);
    assert.equal(h.doc.querySelector("input").value, "New manual answer");
  } finally {
    h.close();
  }
});

test("submit click is pending without proof and cannot be replayed under a new command ID", async () => {
  const h = harness(
    ashby('<label>Complete<input required value="Ready"></label>' + submit),
  );
  let clicks = 0;
  try {
    await h.activate();
    h.doc.querySelector("button").addEventListener("click", () => clicks++);
    const command = await h.command("submit");
    const result = await h.execute(command);
    assert.equal(result.state, "completed");
    assert.equal(result.data.phase, "submitting");
    assert.deepEqual(result.data.evidence, { type: "none", text: "" });
    assert.equal(clicks, 1);
    assert.deepEqual(await h.execute(command), result);
    assert.equal(clicks, 1);
    assert(!(await h.inspect()).actions.includes("submit"));
    assert.match(
      (await h.execute(await h.command("submit"))).error,
      /unavailable/,
    );
    assert.equal(clicks, 1);
    h.w.JobsPageSession.confirmed();
    assert.equal((await h.inspect()).phase, "confirmed");
    assert(!(await h.inspect()).actions.includes("submit"));
  } finally {
    h.close();
  }
});

test("an interrupted submit remains unknown and blocks every automatic retry", async () => {
  const h = harness(
    ashby('<label>Complete<input required value="Ready"></label>' + submit),
  );
  let clicks = 0;
  try {
    await h.activate();
    h.doc.querySelector("button").click = () => {
      clicks++;
      throw Error("Page navigated during click");
    };
    const command = await h.command("submit"),
      result = await h.execute(command);
    assert.equal(result.state, "unknown");
    assert.equal(clicks, 1);
    assert.deepEqual(await h.execute(command), result);
    assert.equal(clicks, 1);
    assert.match(
      (await h.execute(await h.command("submit"))).error,
      /unavailable/,
    );
    assert.equal(clicks, 1);
  } finally {
    h.close();
  }
});

test("Workday review never exposes its shared final-submit button as Next", async () => {
  const h = harness(
    '<main data-automation-id="ApplyFlowPage"><section data-automation-id="contactInformationPage"><label>Complete<input value="Ready" required></label></section><button type="button" data-automation-id="bottom-navigation-next-button">Next</button></main>',
    { url: "https://acme.myworkdayjobs.com/en-US/jobs/apply" },
  );
  let clicks = 0;
  try {
    await h.activate("workday");
    h.doc.querySelector("button").addEventListener("click", () => clicks++);
    assert((await h.inspect()).actions.includes("next"));
    h.doc
      .querySelector("section")
      .setAttribute("data-automation-id", "reviewJobApplicationPage");
    h.doc.querySelector("button").textContent = "Submit";
    const snapshot = await h.inspect();
    assert(!snapshot.actions.includes("next"));
    assert(!snapshot.actions.includes("submit"));
    assert.match(
      (await h.execute(await h.command("next"))).error,
      /unavailable/,
    );
    assert.equal(clicks, 0);
  } finally {
    h.close();
  }
});

test("page and foreign-extension senders cannot invoke the control listener", async () => {
  const h = harness(ashby(textbox));
  try {
    await h.activate();
    for (const sender of [
      { id: "foreign" },
      { id: "test-extension", tab: { id: 1 } },
    ])
      assert.match(
        (await h.send({ type: "jobs:control-inspect" }, sender)).error,
        /background only/,
      );
  } finally {
    h.close();
  }
});

test("a reused form drops its completed binding before the next posting can request a draft", async (t) => {
  const h = harness(ashby(textbox));
  t.after(() => h.close());
  await h.activate();
  assert.equal((await h.inspect()).profileId, "ng");
  h.w.history.replaceState({}, "", "/acme/another/application");
  // The remote control can inspect the form before the route event fires.
  const changed = await h.inspect();
  assert.equal(changed.profileId, null);
  assert.deepEqual(changed.actions, ["inspect"]);
  await assert.rejects(h.w.JobsPageSession.draft(), /Profile/);
  h.w.dispatchEvent(new h.w.Event("jobs:locationchange"));
  assert.equal((await h.inspect()).profileId, null);
  await assert.rejects(h.w.JobsPageSession.draft(), /Profile/);
});

test("a route change during Next drops the binding without undoing the pending click", async (t) => {
  const h = harness(ashby(textbox), {
    url: "https://jobs.ashbyhq.com/acme/test/application",
  });
  t.after(h.close);
  await h.activate("ashby", async ({ getProfile, setMessage }) => {
    await getProfile();
    setMessage("awaiting-transition");
  });
  h.w.history.replaceState({}, "", "?step=2");
  h.w.dispatchEvent(new h.w.Event("jobs:locationchange"));
  const next = await h.inspect();
  assert.equal(next.profileId, null);
  assert.equal(next.phase, "awaiting-transition");
});

test("a delayed verification cannot bind the old Profile to a reused form or populate a draft", async (t) => {
  const h = harness(
    '<form aria-labelledby="job-application-form"><input name="email"></form>',
  );
  t.after(() => h.close());
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:tab-profile")
      h.w.history.replaceState({}, "", "/acme/another/application");
    return send(message);
  };
  await assert.rejects(h.activate(), /页面已改变/);
  assert.equal(
    h.doc.querySelector("form").hasAttribute("data-jobs-profile-id"),
    false,
  );
  assert.notEqual((await h.inspect()).phase, "in-progress");
  await assert.rejects(h.w.JobsPageSession.draft(), /Profile/);
});

test("connection invalidation releases the page and a late Profile cannot reactivate it", async () => {
  const h = harness("<form><label>First name<input required></label></form>");
  try {
    const started = Promise.withResolvers(),
      late = Promise.withResolvers();
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:tab-profile") {
        started.resolve();
        return late.promise;
      }
      return {};
    };
    const task = h.activate();
    await started.promise;
    const denied = await h.send(
      { type: "jobs:private-session-invalidated" },
      { id: "test-extension", tab: { id: 1 } },
    );
    assert.match(denied.error, /background only/);
    assert.equal(
      (await h.send({ type: "jobs:private-session-invalidated" })).ok,
      true,
    );
    late.resolve({ data: { id: "ng", profile: { profileName: "Newgrad" } } });
    await assert.rejects(task, /连接已改变/);
    const status = await h.send({ type: "jobs:document-check" });
    assert.equal(status.active, false);
    assert.match(
      (await h.send({ type: "jobs:control-inspect" })).error,
      /No active/,
    );
  } finally {
    h.dom.window.close();
  }
});

test("prepare answers uses the live Oracle field pass without replaying its automatic navigation", async (t) => {
  const h = harness(
    '<main id="main"><label>First Name<input name="firstName"></label></main>',
    {
      url: "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
    },
  );
  t.after(() => h.close());
  await h.activate("oracle");
  const main = h.doc.querySelector("#main");
  let active = true,
    written = 0;
  h.w.JobsPageSession.setAutofill(() => assert.fail("replayed navigation"), {
    current: (scope) => active && scope === main,
    fill(proceed, data) {
      assert.equal(proceed(), true);
      assert.equal(data.profileName, "Newgrad");
      written++;
    },
  });
  h.w.JobsAutomatic = {
    ...h.w.JobsAutomatic,
    advance(options) {
      assert.equal(options.action, "fill");
      assert.equal(options.review, true);
      assert.equal(options.resolveNavigation, undefined);
      options.fill(options.canProceed);
      active = false;
      assert.equal(options.canProceed(), false);
      return true;
    },
  };
  await h.w.JobsPageSession.draft();
  await assert.rejects(h.w.JobsPageSession.draft(), /页面已改变/);
  assert.equal(written, 1);
});

test("prepare answers retries a failed Profile lookup before filling the current form", async (t) => {
  const h = harness(
    '<form id="registrationDetailsForm"><input name="firstName"></form>',
    {
      url: "https://recruiting.ultipro.com/example/AuthCode/Register",
    },
  );
  t.after(() => h.close());
  let reads = 0;
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (msg) => {
    if (msg.type === "jobs:tab-profile" && ++reads === 1)
      return { error: "岗位匹配暂不可用，未选择默认 Profile，请稍后重试" };
    return send(msg);
  };
  await assert.rejects(h.activate("ultipro"), /岗位匹配/);
  assert.equal((await h.inspect()).phase, "profile-unavailable");
  let run;
  h.w.JobsAutomatic = {
    ...h.w.JobsAutomatic,
    advance(options) {
      run = options;
      return true;
    },
  };
  await h.w.JobsPageSession.draft();
  assert.equal(reads, 2);
  assert.equal(run.profile.profileName, "Newgrad");
  assert.equal(run.root, h.doc.querySelector("form"));
  assert.equal(run.action, "fill");
  assert.equal(run.review, true);
});
