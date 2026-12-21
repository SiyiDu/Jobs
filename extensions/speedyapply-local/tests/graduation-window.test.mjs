import assert from "node:assert/strict";
import test from "node:test";

import {
  graduationWindow,
  graduationWindowAnswer,
} from "../src/custom/graduation-window.js";

const today = "2030-01-10";
const late = { graduationDate: "2030-11-15", endDate: "2030-11" };
const spring = { graduationDate: "2030-04-20", endDate: "2030-04" };
const judge = (question, ...education) =>
  graduationWindowAnswer(graduationWindow(question), education, today);

test("compares strict, inclusive and bounded calendar deadlines", () => {
  assert.equal(judge("will you graduate before april 2030?", spring), false);
  assert.equal(judge("will you graduate by april 2030?", spring), true);
  assert.equal(
    judge("do you expect to graduate on or after april 20, 2030?", spring),
    true,
  );
  assert.equal(judge("will you graduate after 2030-04-20?", spring), false);
  assert.equal(
    judge("are you graduating between march 2030 and june 2030?", spring),
    true,
  );
  assert.equal(
    judge("will you graduate from march 2030 through june 2030?", late),
    false,
  );
  assert.equal(judge("will you graduate by 2030?", late), true);
});

test("uses date precision and retains unresolved or conflicting education", () => {
  const month = { endDate: "2030-04" };
  assert.equal(judge("will you graduate by april 2030?", month), true);
  assert.equal(judge("will you graduate by april 15, 2030?", month), undefined);
  assert.equal(
    judge("will you graduate by april 2030?", late, spring),
    undefined,
  );
  assert.equal(judge("will you graduate by april 2030?", {}), undefined);
  assert.equal(
    judge("will you graduate by april 2030?", {
      ...spring,
      endDate: "2030-10",
    }),
    undefined,
  );
  assert.equal(graduationWindow("will you graduate by april 31, 2030?"), null);
  assert.equal(
    graduationWindow(
      "will you graduate by april 2030 and be eligible to work?",
    ),
    null,
  );
  assert.equal(
    graduationWindow("did you graduate from high school in april 2030?"),
    null,
  );
});
