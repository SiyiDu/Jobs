import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readCustomModules } from "./helpers/runtime-source.mjs";

const sources = await readCustomModules([
  "job-match-rules",
  "job-match",
  "submission-guard",
]);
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
  for (const source of sources) w.eval(source);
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

for (const code of ["submission_pending", "submission_confirmed"])
  test(`worker duplicate stop reaches the page without an attempt: ${code}`, async () => {
    const h = fixture((message) =>
      message.type === "jobs:submission-prepare"
        ? { error: "Existing submission record", code }
        : undefined,
    );
    try {
      await assert.rejects(
        h.api.beforeNavigate(
          "submit",
          h.w.document.querySelector("form"),
          h.button,
        ),
        { code },
      );
      assert(
        !h.messages.some(
          (message) => message.type === "jobs:submission-attempted",
        ),
      );
    } finally {
      h.w.close();
    }
  });

test("only local employer evidence stops this form; a catalogue removal leaves the guard usable", async () => {
  const h = fixture();
  try {
    assert.equal(h.messages.length, 0);
    const guard = h.w.JobsPageActions.guard(() => true);
    h.remove();
    assert.equal(guard(), true);
    await h.api.beforeNavigate(
      "next",
      h.w.document.querySelector("form"),
      h.button,
    );
    assert.deepEqual(h.messages, []);
    h.api.stopUnavailable();
    assert.equal(guard(), false);
    assert.equal(h.api.clickNavigate("next", h.button), false);
    assert.throws(() => h.api.verify());
  } finally {
    h.w.close();
  }
});

test("a new job can start after removal without reactivating the old operation", () => {
  const h = fixture();
  try {
    const actions = h.w.JobsPageActions;
    const old = actions.guard(() => true);
    h.api.stopUnavailable();
    assert.equal(actions.allowed(), false);
    h.w.history.replaceState(null, "", "/other/application");
    assert.equal(actions.allowed(), true);
    const current = actions.guard(() => true);
    assert.equal(current(), true);
    assert.equal(old(), false);
    h.w.dispatchEvent(new h.w.Event("pagehide"));
    assert.equal(current(), false);
    assert.equal(actions.allowed(), false);
  } finally {
    h.w.close();
  }
});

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

test("only an actually dispatched submit click records attempted, then synchronous validation", async () => {
  const h = fixture();
  try {
    const form = h.w.document.querySelector("form");
    await h.api.beforeNavigate("submit", form, h.button);
    h.button.addEventListener("click", () =>
      h.w.document.querySelector("input").checkValidity(),
    );
    assert.equal(h.api.clickNavigate("submit", h.button), true);
    assert.deepEqual(
      h.messages
        .filter((message) => message.type.startsWith("jobs:submission-"))
        .map((message) => message.type),
      [
        "jobs:submission-prepare",
        "jobs:submission-attempted",
        "jobs:submission-validation-error",
      ],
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
