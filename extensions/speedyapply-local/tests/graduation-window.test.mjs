import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readTestModule } from "./helpers/module-source.mjs";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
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

test("handles a past cohort or future deadline as alternatives", () => {
  const question =
    "have you graduated in august 2028 or going to graduate by april 2030?";
  assert.equal(judge(question, late), false);
  assert.equal(judge(question, spring), true);
  assert.equal(judge(question, { graduationDate: "2028-08-16" }), true);
});

test("the shared resolver reads the bound education date and writes the offered choice", async () => {
  const context = vm.createContext({
    chrome: {
      runtime: {
        sendMessage: async ({ type, fields }) => {
          assert.equal(type, "jobs:question-types");
          return {
            data: {
              types: Object.fromEntries(
                fields.map((field) => [
                  field.fieldId,
                  { type: "graduation_detail" },
                ]),
              ),
            },
          };
        },
      },
    },
  });
  for (const module of ["option-match", "profile-answers"])
    vm.runInContext(await readTestModule(`src/custom/${module}.js`), context);
  const resolve = installAnswerResolver(context);
  const questions = [
    {
      question:
        "Have you graduated in August 2028 or going to graduate by April 2030?",
      description: "The position is full time.",
      inputType: "yesno",
      options: ["Yes", "No"],
      required: true,
    },
  ];
  const applicationData = { earliestStartDate: "2030-04-01" };
  for (const [row, expected] of [
    [late, "No"],
    [spring, "Yes"],
  ]) {
    const [answer] = await resolve(questions, {
      educationData: [row],
      applicationData,
    });
    assert.equal(answer.answer, expected);
    assert.equal(answer.source, "profile");
    assert.equal(answer.field, "educationData.graduationDate");
  }
});
