import { JobsControlFields } from "../src/custom/control-fields.js";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

function setup(html) {
  const dom = new JSDOM("<form>" + html + "</form>", {
      url: "https://employer.myworkdayjobs.com/apply",
    }),
    w = dom.window;

  return {
    w,
    reader: JobsControlFields.create(
      w.document,
      () => w.document.querySelector("form"),
      { write: true },
    ),
    close: () => w.close(),
  };
}

test("optional Workday currently-work-here stays unchecked without dates and is never an AI candidate", () => {
  const h = setup(
    '<div data-automation-id="formField-currentlyWorkHere"><label>I currently work here<input type="checkbox" aria-required="false"></label></div><label>Other question<input type="checkbox"></label>',
  );
  try {
    const [current, other] = h.reader.scan();
    assert.equal(current.node.checked, false);
    assert.equal(current.public.supplement, false);
    assert.equal(JobsControlFields.needsAnswer(current.public), false);
    assert.equal(JobsControlFields.complete(current.public), true);
    assert.equal(
      JobsControlFields.needsAnswer(other.public),
      false,
      "other optional Workday questions also stay out of supplemental AI",
    );
    current.node.required = true;
    assert.equal(
      JobsControlFields.needsAnswer(h.reader.scan()[0].public),
      true,
      "an actual required field stays visible",
    );
  } finally {
    h.close();
  }
});
