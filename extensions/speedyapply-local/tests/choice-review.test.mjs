import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const options =
  '<label><input type="checkbox">One</label><label><input type="checkbox">Two</label>';
test("checkboxes distinguish repeated options by their visible prompt, not a generated key", async (t) => {
  const { w, doc } = await adapterPage(t, {
    html: `<form>
  <div><label>Completed?</label><fieldset aria-label="GROUP-2-17">${options}</fieldset></div>
  <fieldset><legend>QUESTIONS_8</legend><p>Currently pursuing?</p><div>${options}</div></fieldset>
  <div><h3>Available locations</h3><div>${options}</div></div>
  <fieldset><legend>Languages</legend>${options}</fieldset>
  <div><label for="prior">Unrelated</label><input id="prior"><div>${options}</div></div>
  </form>`,
  });
  const reader = w.JobsControlFields.create(
    doc,
    () => doc.querySelector("form"),
    { write: true },
  );
  const questions = Array.from(reader.scan())
    .filter((r) => r.public.type === "checkbox")
    .map((r) => r.public.question);
  assert.deepEqual(
    questions,
    [
      "Completed?",
      "Currently pursuing?",
      "Available locations",
      "Languages",
      "",
    ].flatMap((q) => ["One", "Two"].map((o) => (q ? q + " — " + o : o))),
  );
});
for (const step of ["applicationReview", "summary", "jobSpecificQuestions"])
  test(
    "Phenom identifies step " +
      step +
      " without treating every submit as review",
    async (t) => {
      const { w, doc } = await adapterPage(t, {
        site: "phenom",
        html: `<form><div class="${step}-step"><p>Summary</p><button type="button" class="btn-submit">Submit</button></div></form>`,
      });
      let clicks = 0;
      doc.querySelector("button").onclick = () => clicks++;
      const phases = [];
      const advance = w.JobsAutomatic.advance;
      const { promise, resolve } = Promise.withResolvers();
      w.JobsAutomatic = { ...w.JobsAutomatic, advance: resolve };
      await w.phenomRunApplication({
        getProfile: async () => profile,
        autofillSettings: { autoSubmit: false },
        setMessage: (m) => phases.push(m),
      });
      const args = await promise;
      assert.equal(args.review, step !== "jobSpecificQuestions");
      assert.equal(args.action, "fill");
      if (args.review) {
        await advance({
          ...args,
          root: doc.querySelector("form"),
          resolveAnswers: w.JobsAnswerResolver.resolve,
        });
        assert.ok(phases.at(-1) === "ready-submit", JSON.stringify(phases));
        assert.equal(clicks, 0);
      }
    },
  );
