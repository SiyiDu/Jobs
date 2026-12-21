import { JobsControlFields } from "../src/custom/control-fields.js";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

const group = (question, options, selected = []) =>
  `<fieldset class="ashby-application-form-input-checkbox-group"><label class="ashby-application-form-question-title">${question}</label>${options.map((label, i) => `<label>${label}<input type="checkbox" ${selected.includes(i) ? "checked" : ""}></label>`).join("")}</fieldset>`;
function setup(html) {
  const dom = new JSDOM(`<form>${html}</form>`, {
    url: "https://jobs.ashbyhq.com/fixture/application",
  });
  return {
    w: dom.window,
    doc: dom.window.document,
    reader: JobsControlFields.create(
      dom.window.document,
      () => dom.window.document,
      { write: true },
    ),
  };
}
test("group apply uses option clicks, preserves existing answers by default and supports exact review replacement", async () => {
  const h = setup(group("Tools", ["A", "B", "C"]));
  try {
    let changes = 0;
    h.doc.querySelector("fieldset").addEventListener("change", () => changes++);
    const row = h.reader.scan()[0],
      values = [row.public.options[0].value, row.public.options[2].value];
    await h.reader.apply(row, values);
    assert.equal(changes, 2);
    const after = h.reader.scan()[0];
    assert.equal(h.reader.response(after).response, "A; C");
    await assert.rejects(
      h.reader.apply(after, [row.public.options[1].value]),
      /editable empty/,
    );
    await h.reader.apply(after, [row.public.options[1].value], () => true, {
      replace: true,
    });
    assert.equal(h.reader.response(h.reader.scan()[0]).response, "B");
    assert.equal(h.reader.scan()[0].public.id, row.public.id);
  } finally {
    h.w.close();
  }
});
test("a group rejects unknown, disabled or replaced options before changing any checkbox", async () => {
  for (const cause of ["unknown", "disabled", "replaced"]) {
    const h = setup(group("Tools", ["A", "B"]));
    try {
      const row = h.reader.scan()[0];
      const values = row.public.options.map((o) => o.value);
      if (cause === "unknown") values.push("not-an-option");
      if (cause === "disabled") row.group[1].disabled = true;
      if (cause === "replaced")
        row.group[1].replaceWith(row.group[1].cloneNode());
      await assert.rejects(h.reader.apply(row, values));
      assert.equal(h.doc.querySelectorAll("input:checked").length, 0);
    } finally {
      h.w.close();
    }
  }
});
