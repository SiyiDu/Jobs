import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { readerWindow } from "../scripts/corpus-runner.mjs";

const codes = await readCustomModules([
  "control-fields",
  "review-presenter",
  "ai-review",
]);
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
  codes.forEach((code) => w.eval(code));
  const root = w.document.querySelector("form"),
    node = root.querySelector("#date"),
    reader = w.JobsControlFields.create(w.document, () => root, {
      write: true,
    });
  return { w, root, node, reader, row: () => reader.scan()[0] };
}

test("text calendar metadata reaches the date reviewer and answer request without changing ordinary text", (t) => {
  const h = setup(t),
    row = h.row();
  assert.equal(row.public.type, "date");
  assert.equal(row.public.component, "text-date");
  assert.equal(row.public.required, true);
  assert.equal(row.public.supported, true);
  assert.equal(h.reader.scan()[1].public.type, "text");
  assert.equal(h.node.type, "text", "the site's DOM type stays unchanged");
  const [field] = h.w.JobsControlFields.describeQuestions([
    { node: h.node, question: "Fixture deadline *", type: "text" },
  ]);
  assert.equal(field.type, "date");
  assert.equal(field.inputType, "date");
  mountReviewPanel(h.w);
  h.w.JobsAIReview.add(h.root, h.reader, row, { needsInput: true });
  h.w.JobsAIReview.ready(async () => {}, "fill");
  const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
  assert.equal(shadow.querySelector("input").type, "date");
  assert.equal(h.node.value, "");
});

test("complete calendar dates write the widget format, blur, and read back as ISO", async (t) => {
  for (const answer of ["2028-02-29", "2/29/2028"]) {
    const h = setup(t),
      committed = [];
    h.node.addEventListener("focusout", () => committed.push(h.node.value));
    await h.reader.apply(h.row(), answer);
    assert.equal(h.node.value, "02/29/2028");
    assert.deepEqual(committed, ["02/29/2028"]);
    assert.equal(h.row().raw, "2028-02-29");
    assert.equal(h.row().public.invalid, false);
    assert.equal(h.reader.response(h.row()).response, "2028-02-29");
  }
});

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

test("text calendars preserve cancellation and existing answers", async (t) => {
  const h = setup(t);
  await assert.rejects(h.reader.apply(h.row(), "2030-06-10", () => false));
  assert.equal(h.node.value, "");
  h.node.value = "06/11/2030";
  await assert.rejects(h.reader.apply(h.row(), "2030-06-10"));
  assert.equal(h.node.value, "06/11/2030");
});

test("offline corpus replay uses the same text calendar component", (t) => {
  const dom = readerWindow(
    '<form><label>Fixture deadline *<input type="text" class="resumator-datepicker hasDatepicker" aria-required="true"></label></form>',
    "https://fixture.applytojob.com/apply/example",
  );
  t.after(() => dom.window.close());
  const [row] = dom.window.JobsControlFields.create(dom.window.document).scan();
  assert.equal(row.public.type, "date");
  assert.equal(row.public.component, "text-date");
});

for (const [display, field] of [
  ["05/2031", "start_date"],
  ["May 2031", "start_date"],
  ["05/2031", "expected_availability"],
])
  test(`Workable ${field} month accepts its retained ${display} display without inventing a day`, async (t) => {
    const dom = new JSDOM(
      `<form><label>${field === "start_date" ? "From" : "Available"}<input name="${field}" placeholder="mm/yyyy"></label></form>`,
      {
        url: "https://apply.workable.com/example/j/1/apply",
        runScripts: "outside-only",
      },
    );
    t.after(() => dom.window.close());
    const w = dom.window;
    w.chrome = { runtime: { onMessage: { addListener() {} } } };
    codes.forEach((code) => w.eval(code));
    const input = w.document.querySelector("input");
    input.addEventListener("blur", () => {
      input.value = display;
    });
    const reader = w.JobsControlFields.create(
      w.document,
      () => w.document.querySelector("form"),
      { write: true },
    );
    assert.equal(reader.scan()[0].public.type, "month");
    await reader.apply(reader.scan()[0], "2031-05");
    assert.equal(reader.scan()[0].raw, "2031-05");
    assert.equal(input.value, display);
  });

test("a 3302-option school list remains selectable beyond the old cutoff", async (t) => {
  const dom = new JSDOM(
    '<form><label>University<select><option value="">Select</option>' +
      Array.from(
        { length: 3302 },
        (_, i) => `<option value="${i}">Institution ${i}</option>`,
      ).join("") +
      "</select></label></form>",
    { url: "https://jobs.lever.co/example/job", runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());
  const w = dom.window;
  w.chrome = { runtime: { onMessage: { addListener() {} } } };
  codes.forEach((code) => w.eval(code));
  const reader = w.JobsControlFields.create(
    w.document,
    () => w.document.querySelector("form"),
    { write: true },
  );
  const row = reader.scan()[0];
  assert.equal(row.public.supported, true);
  assert.equal(row.public.options.length, 3303);
  await reader.apply(row, "3301");
  assert.equal(w.document.querySelector("select").value, "3301");
});
