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
  let clicks = 0;
  w.JobsDiagnostics = { note: (...args) => events.push(args) };
  w.JobsPageSession = { root: () => root, profile: () => profile };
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
          if (delay === 50 && (!delayed || repeat)) {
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
        setMessage: (phase) => phases.push(phase),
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

test("parallel hidden forms finish discovering gaps after several throttled busy polls", async () => {
  const pages = Array.from({ length: 6 }, () => setup());
  try {
    await Promise.all(
      pages.map(async (h, index) => {
        Object.defineProperty(h.w.document, "visibilityState", {
          value: "hidden",
        });
        const spinner = h.w.document.createElement("div");
        spinner.setAttribute("aria-busy", "true");
        h.root.append(spinner);
        assert.equal(h.reader.state().pageBusy, true);
        let wakes = 0;
        h.delayPoll(() => {
          if (++wakes === 3 + index) spinner.remove();
        }, true);
        await h.run();
        assert.equal(h.requests.length, 1);
        assert.equal(h.requests[0].fields[0].type, "select-multiple");
        assert.equal(h.clicks(), 0);
      }),
    );
  } finally {
    pages.forEach((h) => h.close());
  }
});

test("a persistently busy hidden form still stops without requesting answers", async () => {
  const h = setup();
  try {
    Object.defineProperty(h.w.document, "visibilityState", { value: "hidden" });
    h.root.insertAdjacentHTML("beforeend", '<div aria-busy="true"></div>');
    let wakes = 0;
    h.delayPoll(() => wakes++, true);
    const settled = await h.reader.settle({ pending: () => true });
    assert.equal(settled, null);
    assert(wakes > 2 && wakes <= 13);
    assert.equal(h.requests.length, 0);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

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

for (const scenario of ["required", "invalid-optional", "optional-only"])
  test(`readiness timeout leaves valid optional blanks out of review: ${scenario}`, async () => {
    const h = setup(
      `<label>Website<input id="website"></label>
       <label>Extra details<textarea id="details"></textarea></label>
       <fieldset><legend>Preferred session</legend>
         <label><input type="radio" name="session" value="a">Session A</label>
         <label><input type="radio" name="session" value="b">Session B</label>
       </fieldset>
       ${scenario === "optional-only" ? "" : `<label>Availability<input id="gap" ${scenario === "required" ? "required" : 'aria-invalid="true"'}></label>`}
       <div aria-busy="true"></div>`,
      "https://jobs.ashbyhq.com/fixture/role/application",
    );
    try {
      h.delayPoll();
      assert.equal(await h.run(), false);
      assert.equal(h.requests.length, 0);
      assert.equal(h.clicks(), 0, "a busy page still cannot continue");
      const review = h.w.JobsAIReview.remoteState(h.root);
      const expected = scenario === "optional-only" ? [] : ["Availability"];
      const rows = h.reader.scan();
      assert.deepEqual(
        Array.from(
          review?.items || [],
          (item) =>
            rows.find((row) => row.public.id === item.fieldId).public.question,
        ),
        expected,
      );
      for (const row of rows.filter((row) => row.node.id !== "gap")) {
        assert.equal(row.public.required, false);
        assert.equal(row.node.hasAttribute("data-jobs-ai-review"), false);
        assert.equal(h.w.JobsFormPipeline.outcome(row.node).review, undefined);
      }
    } finally {
      h.close();
    }
  });

for (const unconfirmed of [false, true])
  test(`an unsettled gap names ${unconfirmed ? "an unconfirmed earlier save" : "the readiness timeout"}`, async () => {
    const h = setup(
      `<label>Availability<input id="gap" required></label><div aria-busy="true"></div>`,
      "https://jobs.ashbyhq.com/fixture/role/application",
    );
    // The site never confirmed an earlier answer's save (Ashby holds later
    // writes until it does); everything else on the page is unchanged.
    const create = h.w.JobsControlFields.create;
    h.w.JobsControlFields.create = (...args) => {
      const reader = create(...args);
      if (unconfirmed) reader.verify = async () => false;
      return reader;
    };
    try {
      h.delayPoll();
      assert.equal(await h.run(), false);
      assert.equal(h.requests.length, 0);
      const gap = h.w.document.getElementById("gap");
      assert.equal(
        h.w.JobsFormPipeline.outcome(gap).reason,
        unconfirmed ? "page_unconfirmed" : "readiness_timeout",
      );
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });

for (const [name, body] of [
  ["reasons", reasons],
  ["veteran", veteran],
])
  test(`a busy ${name} form exposes its required gap for manual review after timeout`, async () => {
    const h = setup(body);
    try {
      h.root.insertAdjacentHTML("beforeend", '<div aria-busy="true"></div>');
      h.delayPoll();
      assert.equal(await h.run(), false);
      assert.equal(
        h.requests.length,
        0,
        "no AI request from an unsettled form",
      );
      assert.equal(h.w.JobsAIReview.pending(), true);
      assert.equal(h.phases.at(-1), "ai-review");
      const review = h.w.JobsAIReview.remoteState(h.root);
      assert.equal(review.items.length, 1);
      assert.equal(review.items[0].fieldId, h.reader.scan()[0].public.id);
      const card = h.w.document.getElementById("jobs-ai-review").shadowRoot;
      assert.equal(card.querySelector("[data-group='pending']").hidden, false);
      assert.equal(card.querySelector(".answer").textContent, "待补充");
      assert.equal(
        card.querySelector(".question").textContent,
        h.reader.scan()[0].public.question,
      );
      assert.equal(await h.w.JobsAIReview.confirm(), true);
      assert.equal(h.w.JobsAIReview.pending(), false);
      assert.equal(h.w.JobsAIReview.remoteState(h.root), null);
      assert.equal(h.phases.at(-1), "review-unconfirmed");
      assert.equal(
        h.clicks(),
        0,
        "acknowledging an empty card cannot continue",
      );
      assert.equal(h.reader.scan()[0].public.filled, false);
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
    assert.equal(h.requests.length, 0);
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
