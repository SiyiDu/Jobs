import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { JobsControlFields } from "../src/custom/control-fields.js";

const group = (id, question, options = ["YES", "NO"]) =>
  `<label id="${id}-label">${question}</label><fieldset role="radiogroup" aria-labelledby="${id}-label">${options
    .map(
      (option, index) =>
        `<div data-ui="option" role="radio" aria-checked="false" aria-required="true" aria-labelledby="${id}-label ${id}-${index}-label"><label><input type="radio" name="${id}" aria-hidden="true" required><span id="${id}-${index}-label">${option}</span></label></div>`,
    )
    .join("")}</fieldset>`;
function fixture(t, html, host = "apply.workable.com") {
  const dom = new JSDOM(`<form>${html}</form>`, {
    url: `https://${host}/fixture`,
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  const root = w.document.querySelector("form");
  // Native activation happens inside the label, not on the ARIA wrapper.
  // The site's change handler then renders the wrapper's selected state.
  for (const option of root.querySelectorAll('[role="radio"]'))
    option.querySelector("input").addEventListener("change", () => {
      for (const sibling of option.parentElement.children) {
        const selected = sibling === option;
        sibling.setAttribute("aria-checked", String(selected));
        sibling.querySelector("input").checked = selected;
      }
    });
  return {
    w,
    root,
    reader: JobsControlFields.create(w.document, () => root, {
      write: true,
    }),
  };
}

test("a rejected native activation remains an uncommitted answer", async (t) => {
  const { reader, root } = fixture(t, group("schedule", "Preferred schedule"));
  root.addEventListener("click", (event) => event.preventDefault());
  const row = reader.scan()[0];
  await assert.rejects(
    reader.apply(row, row.public.options[1].value),
    /Selection was not committed/,
  );
  assert.equal(reader.scan()[0].public.filled, false);
  assert.equal(root.querySelectorAll("input:checked").length, 0);
});
