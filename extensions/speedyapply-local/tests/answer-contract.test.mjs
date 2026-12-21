import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
import { questionTypeRuntime } from "./helpers/question-types.mjs";
const pageSource = await formSource();

test("sponsorship uses the country of the current form even when the Profile and another form say US", async (t) => {
  const w = new JSDOM(
    `<form><label>Are you authorized to work in Canada?<input value="No"></label>
       <label>Do you need sponsorship?<input id="sponsor"></label></form>
     <form><label>Are you authorized to work in the United States?<input value="Yes"></label></form>`,
    { url: "https://example.test/apply", runScripts: "outside-only" },
  ).window;
  t.after(() => w.close());
  const countries = [];
  w.JobsDiagnostics = {
    note() {},
    answers: (questions) => countries.push(questions[0].country),
  };

  w.eval(pageSource);
  w.chrome = questionTypeRuntime();
  const resolve = w.JobsAnswerResolver.resolve;
  const root = w.document.querySelector("form");
  const row = w.JobsControlFields.create(w.document, () => root)
    .scan()
    .find((row) => row.node.id === "sponsor");
  const answers = await resolve(
    [{ ...row.public, node: row.node }],
    {
      addressData: { country: "United States" },
      employmentData: { eligibilityUS: true, sponsorship: false },
    },
    { root },
  );
  assert.deepEqual(countries, ["CA"]);
  assert.equal(answers.length, 0);
});
