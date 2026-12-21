import { installFormTransport } from "./helpers/question-types.mjs";
import { formSource } from "./helpers/fixture.mjs";

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(["control-config"], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
  doubles: { "control-config": ["JobsControlConfig"] },
});

const questions = [
  "Are you able to perform the essential functions of the job for which you are applying, either with or without accommodation?",
  "Are you at 18 years old? (If under 18, hire is subject to verification that you are of minimum legal age.)",
  "Are you currently subject to a non-compete agreement?",
  "If hired can you present evidence of your U.S. citizenship or proof of your legal right to live and work in this country?",
  "Were you referred by a current employee? If so, who and do you have any friends or relatives working for the Allen Lund Company?",
  "Did you notice the location of the role and are you able to commute there daily?",
  "I certify that I have read and understand the applicant instructions included with this application and that the answers given by me to the foregoing questions and statements made by me are complete and true to the best of my knowledge and belief. I understand that any false information, omissions or misrepresentations of facts called for in this application, whether on this document or not, may result in rejection of my application or discharge at any time during my employment. I understand that this application form is intended for use in evaluating my qualifications for employment and that this application is not an offer of employment. I further understand that if hired, my employment will be considered at-will and that my employment may be terminated for any reason, with or without cause or notice, at any time by me or the Company and that this application is not intended to constitute a contract of continued employment.",
  "Do you have a College Degree?",
];
const select = (question, id, extra = "") =>
  `<div class="form-group"><label for="${id}">${question}*</label><select id="${id}" class="resumator-select-field" ${extra}><option value="resumator_no_selection">-- No answer --</option><option value="Yes">Yes</option><option value="No">No</option><option value="0">Zero</option></select></div>`;
function setup({
  host = "fixture.applytojob.com",
  html = questions.map((q, i) => select(q, "question-" + i)).join(""),
  answer = () => [],
} = {}) {
  const dom = new JSDOM(
    "<form>" + html + '</form><button id="submit">Submit</button>',
    {
      url: "https://" + host + "/apply/fixture/role",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    profile = { profileName: "Fixture", employmentData: {} },
    messages = [];
  let calls = 0,
    clicks = 0;
  w.JobsControlConfig = { enabled: false, observe: true };
  w.chrome = {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:review-present") return { ok: true };
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        calls++;
        return { data: { answers: await answer(message) } };
      },
    },
  };
  installFormTransport(w);
  w.eval(pageSource);
  w.document.querySelector("#submit").onclick = () => clicks++;
  const root = w.document.querySelector("form"),
    reader = w.JobsControlFields.create(w.document, () => root, {
      write: true,
    });
  return {
    w,
    reader,
    messages,
    calls: () => calls,
    clicks: () => clicks,
    close: () => w.close(),
    run: (options) =>
      w.JobsAutomatic.advance({
        root,
        profile,
        selector: "#submit",
        action: "fill",
        autoConfirm: false,
        setMessage: (value) => messages.push(value),
        ...options,
      }),
  };
}

test("JazzHR real No and zero answers are preserved, while placeholder writes are rejected", async () => {
  const h = setup({ html: select("Fixture choice", "choice") });
  try {
    await assert.rejects(
      h.reader.apply(h.reader.scan()[0], "resumator_no_selection"),
      /not committed/,
    );
    for (const value of ["No", "0"]) {
      h.w.document.querySelector("select").value = "resumator_no_selection";
      await h.reader.apply(h.reader.scan()[0], value);
      const row = h.reader.scan()[0];
      assert.equal(row.public.filled, true);
      assert.equal(h.reader.state().ready, true);
      assert.equal(
        h.reader.response(row).response,
        value === "No" ? "No" : "Zero",
      );
      await assert.rejects(
        h.reader.apply(row, "Yes"),
        /editable empty control/,
      );
    }
  } finally {
    h.close();
  }
});

test("JazzHR never reports a filled page or submits while its Human Check awaits the person", async () => {
  const h = setup({
    html: '<label>Name<input required value="Fixture"></label><div class="form-group"><label>Human Check *</label><div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe><textarea name="g-recaptcha-response" hidden></textarea></div></div>',
  });
  try {
    assert.equal(await h.run(), false);
    assert.equal(h.messages.at(-1), "human-verification");
    assert(!h.messages.includes("page-complete"));
    assert.equal(h.reader.state().ready, false);
    assert.equal(h.calls(), 0);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});
