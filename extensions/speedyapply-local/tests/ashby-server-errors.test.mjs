import { JobsControlFields } from "../src/custom/control-fields.js";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

const summary =
  '<div role="alert"><h2>Your form needs corrections</h2><ul><li>Missing entry for required field: <button type="button">Name</button></li></ul></div>';
function fixture(body, url = "https://jobs.ashbyhq.com/fixture/application") {
  const dom = new JSDOM("<form>" + body + "</form>", {
    url,
  });
  return {
    dom,
    doc: dom.window.document,
    reader: JobsControlFields.create(dom.window.document, () =>
      dom.window.document.querySelector("form"),
    ),
  };
}
test("Ashby server summary blocks but does not guess which duplicate label owns an error", () => {
  const f = fixture(
    summary +
      '<label>Name*<input value="First"></label><label>Name*<input value="Second"></label>',
  );
  try {
    const state = f.reader.state();
    assert.equal(state.ready, false);
    assert(state.rows.every((row) => !row.public.invalid));
  } finally {
    f.dom.window.close();
  }
});
