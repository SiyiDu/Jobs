import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
const pageSource = await formSource([], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

function setup(t) {
  const dom = new JSDOM(
    '<form><label for="date">Fixture deadline *</label><input id="date" type="text" class="form-control resumator-field resumator-datepicker resumator-textfield-small hasDatepicker" aria-required="true"><label>Describe a date<input id="plain"></label></form>',
    {
      url: "https://fixture.applytojob.com/apply/example",
      runScripts: "outside-only",
    },
  );
  t.after(() => dom.window.close());
  const w = dom.window;
  w.chrome = { runtime: { onMessage: { addListener() {} } } };
  w.eval(pageSource);
  const root = w.document.querySelector("form"),
    node = root.querySelector("#date"),
    reader = w.JobsControlFields.create(w.document, () => root, {
      write: true,
    });
  return { w, root, node, reader, row: () => reader.scan()[0] };
}

test("non-dates and incomplete dates remain invalid and never get written as text", async (t) => {
  const h = setup(t);
  for (const answer of ["unavailable", "2027-05", "2027-02-29", "02/30/2028"]) {
    await assert.rejects(
      h.reader.apply(h.row(), answer),
      /complete calendar date/,
    );
    assert.equal(h.node.value, "");
  }
  h.node.value = "unavailable";
  assert.equal(h.row().public.invalid, true);
  assert.equal(h.reader.response(h.row()), null);
  assert.equal(h.reader.state().ready, false);
  await h.reader.apply(h.row(), "2030-06-10", () => true, { replace: true });
  assert.equal(h.node.value, "06/10/2030");
  assert.equal(h.row().public.invalid, false);
});
