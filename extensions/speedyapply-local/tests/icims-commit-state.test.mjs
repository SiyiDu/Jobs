import { chooseAnswer } from "./helpers/choose-answer.mjs";

import test from "node:test";
import assert from "node:assert/strict";

import { icimsFixture } from "./helpers/icims-fixture.mjs";

// This reproduces the observed iCIMS split state: a populated native select,
// a visible placeholder and no State options. No applicant data is retained.
function display(h, placeholder = true) {
  const span = h.doc.createElement("span");
  span.className = "dropdown-text";
  span.innerHTML = placeholder
    ? '<span class="dropdown-placeholder">Make a Selection</span>'
    : "California";
  h.trigger.append(span);
  return span;
}
test("native-only writes cannot report completion; a later display reset is visible to all entrances", async () => {
  const h = icimsFixture({ selected: "California" });
  try {
    const shown = display(h);
    assert.equal(await chooseAnswer(h.trigger, "California"), null);
    assert.equal(h.api.value(h.trigger), "");
    assert(h.diagnostics.some((e) => e.detail === "selection_not_committed"));
    h.list
      .querySelector('[title="California"]')
      .addEventListener("click", () => {
        shown.textContent = "California";
      });
    assert.equal(await chooseAnswer(h.trigger, "California"), h.trigger);
    assert.equal(h.api.value(h.trigger), "California");
    shown.innerHTML =
      '<span class="dropdown-placeholder">Make a Selection</span>';
    assert.equal(h.api.value(h.trigger), "");
    assert.equal(
      h.w.JobsControlFields.create(h.doc)
        .scan()
        .find((r) => r.node === h.trigger).public.filled,
      false,
    );
  } finally {
    h.close();
  }
});
