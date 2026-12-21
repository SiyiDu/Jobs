import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource([], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

function fixture({
  addressData = { line1: "10 Example Street" },
  required = false,
  initial = "",
} = {}) {
  const dom = new JSDOM(
    `<form><label for="line1">Address*</label><input id="line1" required value="10 Example Street"><label for="line2">Address 2</label><input id="line2" ${required ? "required" : ""}></form>`,
    {
      url: "https://careers.example.icims.com/jobs/1/profile",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    profile = addressData === null ? {} : { addressData },
    events = [],
    requests = [];
  w.document.getElementById("line2").value = initial;
  w.JobsDiagnostics = { note: (...args) => events.push(args) };
  w.chrome = {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:review-present") return { ok: true };
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        requests.push(message);
        return {
          data: {
            answers: message.fields.map((f) => ({
              fieldId: f.fieldId,
              state: "answer",
              source: "profile",
              needsConfirmation: false,
              value: "10 Example Street, Example City",
              reason: "Incorrect full-address fallback",
            })),
          },
        };
      },
    },
  };
  w.eval(pageSource);
  const run = (options = {}) =>
    w.JobsAutomatic.advance({
      root: w.document.querySelector("form"),
      profile,
      action: "fill",
      ...options,
    });
  return { w, events, requests, run, close: () => w.close() };
}

test("empty optional line two stays blank before either saved answers or AI can copy the full address", async () => {
  for (const line2 of [undefined, "", "   "]) {
    const f = fixture({ addressData: { line1: "10 Example Street", line2 } });
    try {
      assert.equal(await f.run(), true);
      assert.equal(f.w.document.getElementById("line2").value, "");
      assert.equal(
        f.w.document.getElementById("line1").value,
        "10 Example Street",
      );
      assert.equal(f.requests.length, 0);
      assert(!f.events.some(([type]) => type === "auto_field_omitted"));
      assert.equal(f.w.JobsAIReview.pending(), false);
    } finally {
      f.close();
    }
  }
});

test("required second address line without a value remains unresolved instead of copying line one", async () => {
  const f = fixture({ required: true });
  try {
    assert.equal(await f.run(), false);
    assert.equal(f.w.document.getElementById("line2").value, "");
    assert.equal(f.requests.length, 1);
    assert(f.w.JobsAIReview.pending());
  } finally {
    f.close();
  }
});
