import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
const pageSource = await formSource(["submission-guard"], {
  start: ["initializeSubmissionGuard"],
});

function fixture(respond) {
  const w = new JSDOM(
    '<form><input required><button type="button">Submit</button></form>',
    {
      url: "https://jobs.ashbyhq.com/example/role/application",
      runScripts: "outside-only",
    },
  ).window;
  const messages = [],
    listeners = [];
  w.setInterval = () => assert.fail("No periodic queue work");
  w.chrome = {
    runtime: {
      id: "test",
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async (message) => {
        messages.push(message);
        return (
          (await respond?.(message)) || {
            data:
              message.type === "jobs:submission-prepare"
                ? { id: "guard" }
                : { removed: false },
          }
        );
      },
    },
  };
  w.eval(pageSource);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  return {
    w,
    messages,
    api: w.JobsSubmissionGuard,
    remove: (sender = { id: "test" }) =>
      listeners.forEach((fn) =>
        fn(
          { type: "jobs:job-removed", url: w.location.href },
          sender,
          () => {},
        ),
      ),
    button: w.document.querySelector("button"),
  };
}

test("a terminal observation during submission preparation cancels the click", async () => {
  const gate = Promise.withResolvers();
  const h = fixture(() => gate.promise);
  try {
    const task = h.api.beforeNavigate(
      "submit",
      h.w.document.querySelector("form"),
      h.button,
    );
    h.api.stopUnavailable();
    gate.resolve({ data: { id: "guard" } });
    await assert.rejects(task);
    assert.equal(h.api.clickNavigate("submit", h.button), false);
    assert(
      !h.messages.some(
        (message) => message.type === "jobs:submission-attempted",
      ),
    );
  } finally {
    h.w.close();
  }
});

test("an undispatched click retains preparation without inventing an attempt", async () => {
  const h = fixture();
  try {
    await h.api.beforeNavigate(
      "submit",
      h.w.document.querySelector("form"),
      h.button,
    );
    h.button.click = () => {};
    assert.equal(h.api.clickNavigate("submit", h.button), false);
    assert.equal(
      h.messages.some(
        (message) => message.type === "jobs:submission-attempted",
      ),
      false,
    );
  } finally {
    h.w.close();
  }
});

test("an earlier submit attempt permits Next without recording another submission and blocks every automatic final retry", async () => {
  const h = fixture();
  try {
    const root = h.w.document.querySelector("form");
    let attempted = 0,
      clicks = 0;
    h.api.attach({ attempted: () => attempted++ });
    h.button.onclick = () => clicks++;
    await h.api.beforeNavigate("submit", root, h.button);
    assert.equal(h.api.clickNavigate("submit", h.button), true);
    assert.equal(attempted, 1);
    await h.api.beforeNavigate("next", root, h.button);
    assert.equal(h.api.clickNavigate("next", h.button), true);
    assert.equal(attempted, 1, "Next is not another submission attempt");
    assert.equal(
      h.messages.filter((m) => m.type === "jobs:submission-attempted").length,
      1,
    );
    await assert.rejects(h.api.beforeNavigate("submit", root, h.button), {
      code: "submission_pending",
    });
    assert.equal(h.api.clickNavigate("submit", h.button), false);
    assert.equal(clicks, 2, "no second automatic final click");
    h.button.click();
    assert.equal(
      clicks,
      3,
      "the guard does not intercept the person's website button",
    );
  } finally {
    h.w.close();
  }
});

test("an unchecked human check prevents final submission and remains operable by the person", async () => {
  const h = fixture();
  try {
    const root = h.w.document.querySelector("form");
    root.insertAdjacentHTML(
      "beforeend",
      '<div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe><textarea name="g-recaptcha-response" hidden></textarea></div>',
    );
    await assert.rejects(
      h.api.beforeNavigate("submit", root, h.button),
      /等待你完成人机验证/,
    );
    assert(!h.messages.some((m) => m.type === "jobs:submission-attempted"));
    root.querySelector("textarea").value = "synthetic-response";
    await h.api.beforeNavigate("submit", root, h.button);
    assert(!h.messages.some((m) => m.type === "jobs:submission-attempted"));
  } finally {
    h.w.close();
  }
});

test("the prepared click and Greenhouse continuation lose authority on operator handoff", async (t) => {
  const h = fixture();
  t.after(() => h.w.close());
  const root = h.button.closest("form");
  await h.api.beforeNavigate("submit", root, h.button);
  h.w.JobsOperator.update({ mode: "agent", epoch: "assisted" });
  assert.equal(h.api.clickNavigate("submit", h.button), false);
  h.w.JobsOperator.update({ mode: "person", epoch: "handback" });
  assert.equal(h.api.clickNavigate("submit", h.button), false);
  await h.api.beforeNavigate("submit", root, h.button);
  assert.equal(h.api.clickNavigate("submit", h.button), true);
  h.w.JobsOperator.update({ mode: "page-tool", epoch: "tool" });
  assert.equal(
    await h.api.confirmEmail({ numeric: false }, root, h.button, () => true),
    false,
  );
  assert.equal(
    await h.api.confirmEmail({ numeric: true }, root, h.button, () => true),
    true,
  );
});

test("a page change before the worker replies cannot transfer the prepared click", async (t) => {
  const gate = Promise.withResolvers();
  const h = fixture(() => gate.promise);
  t.after(() => h.w.close());
  const preparing = h.api.beforeNavigate(
    "submit",
    h.button.closest("form"),
    h.button,
  );
  h.w.history.pushState(null, "", "/another/posting");
  gate.resolve({ data: { id: "previous" } });
  await assert.rejects(preparing, /页面已变化/);
  assert.equal(h.api.clickNavigate("submit", h.button), false);
});
