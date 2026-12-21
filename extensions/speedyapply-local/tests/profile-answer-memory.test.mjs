import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";
const pageSource = await formSource(["job-match"]);

const profile = {
  addressData: { country: "United States" },
  employmentData: { sponsorship: true },
  educationData: [{ endDate: "2027-05" }],
  contactData: { email: "person@example.test" },
};
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function fixture(
  question,
  boundProfile = profile,
  { countryQuestion, save } = {},
) {
  const dom = new JSDOM("<form><label><span></span><input></label></form>", {
    url: "https://jobs.ashbyhq.com/test/role/application",
    runScripts: "outside-only",
  });
  const w = dom.window,
    doc = w.document,
    node = doc.querySelector("input"),
    saved = [];
  doc.querySelector("span").textContent = question;
  if (countryQuestion) {
    const label = doc.createElement("label");
    label.textContent = countryQuestion;
    label.append(doc.createElement("input"));
    doc.querySelector("form").append(label);
  }
  w.eval(pageSource);
  w.pageSessionState.profile = boundProfile;
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  const memory = w.JobsAnswerMemory.start(
    doc,
    true,
    save ||
      ((rows) => {
        for (const row of rows) {
          assert.equal(row.origin, "person");
          assert.equal(row.operatorEpoch, "fixture");
          assert.equal(row.context.jobKey, row.jobKey);
          const { origin, context, ruleVersion, operatorEpoch, ...answer } =
            row;
          saved.push(JSON.parse(JSON.stringify(answer)));
        }
        return Promise.resolve();
      }),
  );
  return {
    saved,
    w,
    node,
    memory,
    remember(value) {
      node.value = value;
      memory.remember(question, node);
    },
    close: () => w.close(),
  };
}

test("captured corrections that disagree with Profile retain their original answer and precision", async () => {
  for (const [question, value] of [
    ["Will you require sponsorship?", "No"],
    ["Graduation year", "2028"],
    ["Graduation month", "December"],
    ["Graduation date (MM/DD/YYYY)", "05/18/2027"],
  ]) {
    const h = fixture(question);
    try {
      h.remember(value);
      await settle();
      assert.deepEqual(h.saved, [
        {
          question,
          response: value,
          jobKey: h.w.JobsJobMatch.key(h.w.location.href),
        },
      ]);
    } finally {
      h.close();
    }
  }
});

test("correcting a failed queued capture back to the Profile value does not retry the stale answer", async () => {
  const attempts = [];
  const h = fixture("Email", profile, {
    save: (rows) => {
      attempts.push(...JSON.parse(JSON.stringify(rows)));
      return Promise.reject(Error("offline"));
    },
  });
  try {
    h.remember("old@example.test");
    await settle();
    assert.equal(attempts.length, 1);
    h.remember("person@example.test");
    h.memory.flush();
    await settle();
    assert.deepEqual(
      attempts.map(
        ({ origin, context, ruleVersion, operatorEpoch, ...answer }) => answer,
      ),
      [
        {
          question: "Email",
          response: "old@example.test",
          jobKey: h.w.JobsJobMatch.key(h.w.location.href),
        },
      ],
    );
  } finally {
    h.close();
  }
});
