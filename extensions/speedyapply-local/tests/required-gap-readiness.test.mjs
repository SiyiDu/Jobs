import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";

const codes = await readCustomModules([
  "job-match-rules",
  "job-match",
  "option-match",
  "profile-answers",
  "dom-wait",
  "control-fields",
  "ashby-saved-controls",
  "workday-controls",
  "review-presenter",
  "ai-review",
  "operation-context",
  "automatic-fill",
]);
const reasons = `<fieldset><legend>Reasons for applying*</legend>
  <fieldset data-automation-id="reasons-CheckboxGroup" aria-required="true">
    <div role="grid"><div role="row">${["Career growth", "Company reputation"].map((label, i) => `<div role="cell"><input type="checkbox" id="reason-${i}"><label for="reason-${i}">${label}</label></div>`).join("")}</div></div>
  </fieldset></fieldset>`;
const veteran = `<div data-automation-id="formField-veteran">
  <label for="veteran">Veterans Status:*</label>
  <button type="button" id="veteran" aria-haspopup="listbox" aria-label="Veterans Status: Select One Required">Select One</button>
</div>`;

function setup(
  body = reasons,
  url = "https://fixture.myworkdayjobs.com/en-US/careers/job/Engineer_R123/apply",
) {
  const dom = new JSDOM(
    `<main data-automation-id="applyFlowPage"><section data-automation-id="applyFlowPrimaryQuestionsPage">${body}</section><button type="button" id="next">Save and Continue</button></main>`,
    {
      url,
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    root = w.document.querySelector("section"),
    profile = { profileName: "Fixture" },
    events = [],
    requests = [],
    phases = [];
  const waiting = Promise.withResolvers();
  let clicks = 0;
  w.JobsDiagnostics = { note: (...args) => events.push(args) };
  w.chrome = {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        assert.equal(message.type, "jobs:auto-answers");
        requests.push(message);
        return {
          data: {
            answers: message.fields.map((field) => ({
              fieldId: field.fieldId,
              state: "needs_input",
              reason: "The applicant must choose their own reasons",
            })),
          },
        };
      },
    },
  };
  codes.forEach((code) => w.eval(code));
  w.pageFacts = { ...w.pageFacts, root: () => root, profile: () => profile };
  mountReviewPanel(w);
  w.document.getElementById("next").onclick = () => clicks++;
  const reader = w.JobsControlFields.create(w.document, () => root, {
    write: true,
  });
  // Model a delayed browser callback without sleeping for a background-tab
  // throttle interval. All form reads and pipeline decisions remain real.
  function delayPoll(onWake = () => {}, repeat = false) {
    const schedule = w.setTimeout.bind(w),
      now = w.Date.now.bind(w.Date);
    let offset = 0,
      delayed = false;
    w.Date.now = () => now() + offset;
    w.setTimeout = (callback, delay, ...args) =>
      schedule(
        () => {
          if ((delay === 50 || delay === 200) && (!delayed || repeat)) {
            delayed = true;
            offset += 3000;
            onWake();
          }
          callback(...args);
        },
        delay === 50 ? 0 : delay,
      );
  }
  return {
    w,
    root,
    reader,
    events,
    requests,
    phases,
    waiting: waiting.promise,
    delayPoll,
    clicks: () => clicks,
    run: (options = {}) =>
      w.JobsAutomatic.advance({
        root,
        profile,
        action: "next",
        selector: "#next",
        autoConfirm: true,
        resolveAnswers: async () => [],
        setMessage: (phase) => {
          phases.push(phase);
          if (phase === "waiting-form") waiting.resolve();
        },
        ...options,
      }),
    close: () => w.close(),
  };
}

test("a late readiness callback still sends a stable required checkbox gap to AI and review", async () => {
  const h = setup();
  try {
    h.delayPoll();
    assert.equal(await h.run(), false);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].fields[0].type, "select-multiple");
    assert.equal(h.requests[0].fields[0].options.length, 2);
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.equal(h.phases.at(-1), "ai-review");
    assert.equal(h.clicks(), 0);
    assert.equal(h.root.querySelectorAll(":checked").length, 0);
    assert(!h.events.some(([type]) => type === "auto_readiness_timeout"));
  } finally {
    h.close();
  }
});

test(
  "parallel hidden forms resume on load completion in their own order, with one answer request each",
  { timeout: 15000 },
  async () => {
    const pages = Array.from({ length: 8 }, (_, index) =>
      setup(index % 2 ? reasons : ""),
    );
    try {
      const tasks = pages.map((h) => {
        Object.defineProperty(h.w.document, "visibilityState", {
          value: "hidden",
        });
        h.root.setAttribute("aria-busy", "true");
        return h.run();
      });
      await Promise.all(pages.map((h) => h.waiting));
      // Advance the clock independently of the page. All previous wall-clock
      // deadlines have expired and half of the forms have yet to mount fields.
      for (const h of pages) {
        const now = h.w.Date.now.bind(h.w.Date);
        h.w.Date.now = () => now() + 120000;
        assert.equal(h.requests.length, 0);
        assert.equal(h.w.JobsAIReview.pending(), false);
      }
      for (const index of [7, 2, 0, 6, 3, 1, 5, 4]) {
        const h = pages[index];
        if (!h.root.querySelector("fieldset")) h.root.innerHTML = reasons;
        h.root.removeAttribute("aria-busy");
        await tasks[index];
        assert.equal(h.requests.length, 1);
        assert.equal(h.requests[0].fields[0].type, "select-multiple");
        assert.equal(h.clicks(), 0);
      }
    } finally {
      pages.forEach((h) => {
        h.w.JobsAutomatic.cancel(h.root);
        h.close();
      });
    }
  },
);

test(
  "cancelling a page that remains busy releases the wait and leaves its gaps open",
  { timeout: 3000 },
  async () => {
    const h = setup();
    try {
      h.root.setAttribute("aria-busy", "true");
      const task = h.run();
      await h.waiting;
      h.w.JobsAutomatic.cancel(h.root);
      assert.equal(await task, false);
      h.root.removeAttribute("aria-busy");
      assert.equal(h.requests.length, 0);
      assert.equal(h.w.JobsAIReview.pending(), false);
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  },
);

test("an Oracle picker loading its own value does not starve unrelated questions", async () => {
  const h = setup(
    '<div class="input-row"><div class="cx-select-container"><div class="cx-select--loading" role="progressbar" aria-busy="true"></div></div></div>' +
      '<label>Preferred shift<select required><option value=""></option><option>Day</option><option>Night</option></select></label>' +
      '<label>Preferred location<select required><option value=""></option><option>North</option><option>South</option></select></label>',
    "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
  );
  try {
    h.delayPoll();
    await h.run();
    assert.deepEqual(
      Array.from(
        h.requests.flatMap((request) =>
          Array.from(request.fields, (field) => field.question),
        ),
      ),
      ["Preferred shift", "Preferred location"],
    );
    assert.equal(h.clicks(), 0);
    assert.equal(h.reader.state().busy, true);
    assert.equal(h.reader.state().ready, false);
    h.root.querySelector('[role="progressbar"]').remove();
    assert.equal(h.reader.state().busy, false);
  } finally {
    h.close();
  }
});

test(
  "when a busy page becomes ready, only current unanswered fields reach the answer service",
  { timeout: 5000 },
  async () => {
    const h = setup(
      '<label>Availability<input id="edit" required></label><label>Notes<input id="optional"></label><label>Preferred team<input id="answer" required></label>',
      "https://jobs.ashbyhq.com/fixture/role/application",
    );
    try {
      const send = h.w.chrome.runtime.sendMessage;
      h.w.chrome.runtime.sendMessage = async (message) => {
        if (message.type !== "jobs:auto-answers") return send(message);
        h.requests.push(message);
        return {
          data: {
            answers: message.fields.map((field) =>
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                state: "answer",
                value: "Platform",
                source: "ai",
                needsConfirmation: true,
              }),
            ),
          },
        };
      };
      h.root.setAttribute("aria-busy", "true");
      const task = h.run({
        action: "fill",
        autoConfirm: false,
        resolveAnswers: async (fields) =>
          fields.flatMap((field, index) =>
            field.required
              ? []
              : [{ index, status: "omit", reason: "optional_skipped" }],
          ),
      });
      await h.waiting;
      h.root.querySelector("#edit").value = "Operator entry";
      h.root.removeAttribute("aria-busy");
      await task;
      assert.equal(h.root.querySelector("#edit").value, "Operator entry");
      assert.equal(h.requests.length, 1);
      assert.equal(h.requests[0].fields.length, 1);
      assert.match(h.requests[0].fields[0].question, /Preferred team/);
      assert.equal(h.root.querySelector("#answer").value, "Platform");
      assert.equal(h.clicks(), 0);
      assert.equal(
        h.root.querySelector("#optional").hasAttribute("data-jobs-ai-review"),
        false,
      );
    } finally {
      h.close();
    }
  },
);

test("an unconfirmed save stops the page without assigning failures to unrelated fields", async () => {
  const h = setup(
    '<div data-field-path="already"><label>Saved item<input required value="Present"></label></div><label>Availability<input required></label>',
    "https://jobs.ashbyhq.com/fixture/role/application",
  );
  try {
    const send = h.w.chrome.runtime.sendMessage;
    let reads = 0;
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type !== "jobs:ashby-commit") return send(message);
      reads++;
      return { data: { state: "rejected" } };
    };
    assert.equal(await h.run(), false);
    assert(reads > 0);
    assert.equal(h.phases.at(-1), "page-save-unconfirmed");
    assert.equal(h.requests.length, 0);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("a field changed during a delayed poll is reviewed without sending the obsolete question to AI", async () => {
  const h = setup();
  try {
    h.delayPoll(() => {
      h.root.querySelector("legend").textContent = "New required question*";
    });
    assert.equal(await h.run(), false);
    assert.equal(h.requests.length, 1);
    assert.match(h.requests[0].fields[0].question, /New required question/);
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.equal(
      h.w.document
        .getElementById("jobs-ai-review")
        .shadowRoot.querySelector(".question").textContent,
      "New required question*",
    );
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("cancellation at a delayed readiness callback creates no AI request, card or navigation", async () => {
  const h = setup();
  let current = true;
  try {
    h.delayPoll(() => {
      current = false;
    });
    assert.equal(await h.run({ canProceed: () => current }), false);
    assert.equal(h.requests.length, 0);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("late final-readiness callbacks never authorize a stale or busy form", async () => {
  for (const change of ["empty", "busy", "button"]) {
    const h = setup('<label>Name*<input required value="Example"></label>');
    try {
      h.delayPoll(() => {
        if (change === "empty") h.root.querySelector("input").value = "";
        if (change === "busy")
          h.root.insertAdjacentHTML(
            "beforeend",
            '<div aria-busy="true"></div>',
          );
        if (change === "button")
          h.w.document.getElementById("next").disabled = true;
      });
      const settled = await h.reader.settle({ selector: "#next" });
      assert.equal(settled, null, change);
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  }
});

// Regression: a background tab whose readiness poll woke after the deadline
// reported a stable, ready page as unready and stopped at complete-manually.
test("a ready form read after a throttled wake past the deadline proceeds", async () => {
  for (const beforeReady of [undefined, async () => {}]) {
    const h = setup('<label>Name*<input required value="Example"></label>');
    try {
      h.delayPoll();
      const settled = await h.reader.settle({ selector: "#next", beforeReady });
      assert.equal(settled?.button, h.w.document.getElementById("next"));
      assert(!h.events.some(([type]) => type === "auto_readiness_timeout"));
    } finally {
      h.close();
    }
  }
});

test("a form that changed during a throttled sleep is read again before timing out", async () => {
  const h = setup('<label>Name*<input required value="Example"></label>');
  let wakes = 0;
  try {
    h.delayPoll(() => {
      if (!wakes++) h.root.querySelector("input").value = "Changed";
    }, true);
    const settled = await h.reader.settle({ selector: "#next" });
    assert.equal(settled?.button, h.w.document.getElementById("next"));
    assert.equal(wakes, 2);
  } finally {
    h.close();
  }
});

test("an unready form in a throttled tab still times out after a bounded number of reads", async () => {
  const h = setup("<label>Name*<input required></label>");
  let wakes = 0;
  try {
    h.delayPoll(() => wakes++, true);
    assert.equal(await h.reader.settle({ selector: "#next" }), null);
    assert.equal(wakes, 2);
    assert.equal(h.clicks(), 0);
    assert(h.events.some(([type]) => type === "auto_readiness_timeout"));
  } finally {
    h.close();
  }
});

test("an unanswered required consent box is a gap, not the answer No, and a later page answer is not a change", async () => {
  const h = setup(`<div data-automation-id="formField-terms">
    <input type="checkbox" id="terms" aria-required="true">
    <label for="terms">Terms and Conditions — Yes, I have read and consent to the terms and conditions*</label>
  </div>`);
  try {
    assert.equal(await h.run(), false);
    assert.equal(h.requests.length, 1);
    const card = h.w.document.getElementById("jobs-ai-review").shadowRoot;
    assert.notEqual(card.querySelector(".answer").textContent, "否");
    const box = h.root.querySelector("#terms");
    box.click();
    h.w.JobsAIReview.remoteState(h.root);
    await new Promise((resolve) => h.w.setTimeout(resolve, 0));
    const item = h.w.JobsAIReview.remoteState(h.root).items[0];
    assert.notEqual(item.reason, "网页答案已变化，请核对当前内容");
    assert.equal(card.querySelector(".answer").textContent, "是");
  } finally {
    h.close();
  }
});

test("an automatic answer the site re-renders after the write is not reported as a changed page answer", async () => {
  const h = setup(`<div data-automation-id="formField-team">
    <label for="team">Which team are you most interested in?*</label>
    <input type="text" id="team" aria-required="true">
  </div>`);
  try {
    const input = h.root.querySelector("#team");
    // The site re-renders the committed text a moment after the write, after
    // the review card already read it.
    input.addEventListener("blur", () =>
      h.w.setTimeout(() => {
        input.value = input.value.toUpperCase();
        input.setAttribute("data-normalized", "");
      }, 50),
    );
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:tab-profile")
        return { data: { id: "fixture", profile: { profileName: "Fixture" } } };
      return {
        data: {
          answers: message.fields.map((field) =>
            confirmedAnswer(field, {
              fieldId: field.fieldId,
              state: "answer",
              value: "Platform",
              source: "ai",
              questionZh: "最感兴趣的团队",
              answerZh: "平台团队",
              reason: "依据资料",
              needsConfirmation: true,
            }),
          ),
        },
      };
    };
    await h.run({ autoConfirm: false });
    await new Promise((resolve) => h.w.setTimeout(resolve, 0));
    h.w.JobsAIReview.remoteState(h.root);
    const card = h.w.document.getElementById("jobs-ai-review").shadowRoot;
    assert.equal(input.value, "PLATFORM");
    assert.doesNotMatch(card.textContent, /网页答案已变化|已手动修改/);
    assert.equal(card.querySelector(".answer").textContent, "平台团队");
    assert.match(card.textContent, /待核对/);
  } finally {
    h.close();
  }
});

test("an AI choice judged lost that later lands on the page is settled, not asked again", async () => {
  const h = setup(`<div>
    <label for="shift">Which shift do you prefer?*</label>
    <select id="shift" required><option value="">Select</option><option value="day">Day</option><option value="night">Night</option></select>
  </div>`);
  try {
    const select = h.root.querySelector("#shift");
    // A slow page drops the first write and commits it after the check.
    let dropped = false;
    select.addEventListener("change", () => {
      if (dropped || select.value !== "night") return;
      dropped = true;
      select.value = "";
      h.w.setTimeout(() => {
        select.value = "night";
        select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
      }, 2600);
    });
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:tab-profile")
        return { data: { id: "fixture", profile: { profileName: "Fixture" } } };
      return {
        data: {
          answers: message.fields.map((field) =>
            confirmedAnswer(field, {
              fieldId: field.fieldId,
              state: "answer",
              value: "night",
              source: "ai",
              questionZh: "偏好班次",
              answerZh: "夜班",
              reason: "依据资料",
              needsConfirmation: false,
            }),
          ),
        },
      };
    };
    await h.run({ autoConfirm: false });
    const card = () => h.w.document.getElementById("jobs-ai-review").shadowRoot;
    assert.match(card().textContent, /填写失败/);
    await new Promise((resolve) => h.w.setTimeout(resolve, 2800));
    h.w.JobsAIReview.remoteState(h.root);
    assert.equal(select.value, "night");
    assert.doesNotMatch(card().textContent, /填写失败|在这里回答 · 1/);
  } finally {
    h.close();
  }
});
