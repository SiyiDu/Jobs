import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { JobsControlFields } from "../src/custom/control-fields.js";

const choices = (name, labels, required = false) =>
  `<ul>${labels.map((label, i) => `<li><label><input type="checkbox" name="${name}" value="${i}" ${required ? "required" : ""}><span>${label}</span></label></li>`).join("")}</ul>`;
const question = (id, title, content, required = false, multiple = false) =>
  `<li class="application-question"><div class="application-label full-width${multiple ? " multiple-select" : ""}"><div class="text">${title}${required ? "✱" : ""}</div></div><div id="${id}" class="application-field full-width${required ? " required-field" : ""}">${content}</div></li>`;
function fixture(t, html) {
  const dom = new JSDOM(`<form><ul>${html}</ul></form>`, {
    url: "https://jobs.lever.co/fixture/role/apply",
  });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  return {
    doc,
    w: dom.window,
    reader: JobsControlFields.create(doc, () => doc.querySelector("form"), {
      write: true,
    }),
  };
}

test("Lever explicit multi-selects group distinct names but keep lone acknowledgments boolean", (t) => {
  const h = fixture(
    t,
    question(
      "topics",
      "Topics",
      choices("first", ["Topic A"]) + choices("second", ["Topic B"]),
      true,
      true,
    ) + question("ack", "Acknowledgment", choices("", ["I agree"]), true, true),
  );
  const rows = h.reader.scan();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].public.type, "select-multiple");
  assert.equal(rows[0].public.required, true);
  assert.equal(rows[1].public.type, "checkbox");
});
