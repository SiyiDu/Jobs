import { typedAnswer } from "./helpers/typed-answer.mjs";
// One EEO rule for every ATS: the site vocabularies the adapters used to map by
// hand must still produce the same option, from the shared rule.
import test from "node:test";
import assert from "node:assert/strict";
import { JobsProfileAnswers as rules } from "../src/custom/profile-answers.js";
import { JobsOptionMatch as match } from "../src/custom/option-match.js";
const pick = (topic, employment, labels) =>
  match.pick(labels, rules.eeoSpec(topic, employment) ?? { tiers: [] })
    ?.label ?? null;

test("unknown or ambiguous EEO facts are never guessed", () => {
  // An empty fact does not establish a nondisclosure preference.
  for (const [topic, field] of [
    ["gender", "gender"],
    ["race", "ethnicity"],
    ["hispanic", "hispanicOrLatino"],
    ["disability", "disability"],
    ["veteran", "veteran"],
  ])
    assert.equal(pick(topic, { [field]: "" }, ["Decline"]), null, topic);
  assert.equal(
    pick("disability", { disability: "" }, [
      "Yes",
      "No",
      "I do not want to answer",
    ]),
    null,
  );
  assert.equal(
    pick("disability", {}, ["Yes", "No", "I do not want to answer"]),
    null,
  );
  assert.equal(pick("hispanic", {}, ["Yes", "No", "Decline"]), null);
  assert.equal(
    pick("hispanic", { ethnicity: "Asian" }, ["Yes", "No", "Decline"]),
    null,
  );
  assert.equal(pick("race", {}, ["Asian", "Decline"]), null);
  assert.equal(
    pick("race", { ethnicity: "Asian" }, ["South Asian", "Decline"]),
    null,
    "a single subtype is still unconfirmed",
  );
  assert.equal(
    pick("race", { ethnicity: "Asian" }, ["Asian (Not Hispanic or Latino)"]),
    null,
    "the second identity needs its own fact",
  );
  assert.equal(
    pick("gender", { gender: "Male" }, ["Transgender Male", "Decline"]),
    null,
  );
  assert.equal(
    pick("gender", { gender: "I choose not to disclose" }, [
      "I wish to answer",
      "Male",
    ]),
    null,
  );
  assert.equal(
    pick("race", { ethnicity: "Asian" }, [
      "East Asian",
      "South Asian",
      "Decline",
    ]),
    null,
    "two Asian subgroups: refuse",
  );
  assert.equal(
    pick("race", { ethnicity: "American Indian or Alaska Native" }, [
      "Alaskan Native",
      "Decline",
    ]),
    null,
  );
  assert.equal(
    pick("race", { ethnicity: "Native Hawaiian or Other Pacific Islander" }, [
      "Native Hawaiian",
      "Decline",
    ]),
    null,
  );
  assert.equal(
    pick("hispanic", { hispanicOrLatino: true }, [
      "I do not wish to answer",
      "Not Hispanic",
    ]),
    null,
  );
});

test("split and combined ethnicity questions use only their confirmed identity facts", () => {
  const employmentData = { ethnicity: "Asian", hispanicOrLatino: true };
  assert.equal(
    pick("race", employmentData, ["Asian", "White", "Hispanic or Latino"]),
    "Hispanic or Latino",
  );
  assert.equal(
    pick("race", employmentData, ["Asian", "White"]),
    "Asian",
    "split race still has a known answer",
  );
  assert.equal(
    pick("ethnicity", employmentData, [
      "Hispanic or Latino",
      "Not Hispanic or Latino",
    ]),
    "Hispanic or Latino",
  );
  const nonHispanic = { ethnicity: "Asian", hispanicOrLatino: false };
  assert.equal(
    pick("ethnicity", nonHispanic, [
      "Hispanic or Latino",
      "Not Hispanic or Latino",
    ]),
    "Not Hispanic or Latino",
  );
  assert.equal(
    pick("ethnicity", nonHispanic, ["Asian", "White", "Hispanic or Latino"]),
    "Asian",
  );
  assert.equal(
    typedAnswer(rules, "Ethnicity", { employmentData: nonHispanic }).answer,
    "Asian",
    "free text is a category, not the boolean No",
  );
  assert.equal(
    pick("ethnicity", { ethnicity: "Asian" }, [
      "Hispanic or Latino",
      "Not Hispanic or Latino",
    ]),
    null,
  );
});

test("presentation never widens an EEO fact", () => {
  // Military service is a different question from veteran status.
  for (const labels of [
    [
      "Yes, I am either currently serving or have served, in the Armed Forces of the United States of America",
      "No, I have never served in the U.S. Armed Forces, reserves or national guard",
    ],
    ["Protected Veteran", "Veteran (Non-Protected)", "No military service"],
    [
      "Yes, I am a veteran, active member or reservist",
      "No, I am not a veteran, active member or reservist",
    ],
  ])
    assert.equal(pick("veteran", { veteran: false }, labels), null, labels[1]);
  const asian = { ethnicity: "Asian", hispanicOrLatino: false };
  for (const labels of [
    ["Asian - Chinese (United States of America)", "Asian - Other"],
    ["2 - East Asian", "3 - South Asian"],
    ["Asian (East, South, and Southeast)", "White"],
    ["Asian – Not Listed (Not Latinx or Hispanic)", "East Asian"],
  ])
    assert.equal(pick("race", asian, labels), null, labels[0]);
  assert.equal(
    pick("gender", { gender: "Male" }, ["1. Woman", "2. Transgender Man"]),
    null,
  );
  assert.equal(
    pick("disability", { disability: false }, [
      "Yes, I have a disability",
      "No, I do not wish to say",
    ]),
    null,
  );
  assert.equal(
    pick("hispanic", { hispanicOrLatino: false }, [
      "Yes, Hispanic or Latino",
      "No, not Hispanic or Latino",
    ]),
    "No, not Hispanic or Latino",
  );
});

test("a refusal to state the fact is the same choice however the site words it", () => {
  const undisclosed = { gender: "I choose not to disclose" };
  for (const refusal of [
    "I prefer not to say",
    "Do not wish to identify (United States of America)",
    "Declined to State (United States of America)",
    "Prefer not to self-identify (United States of America)",
    "Undeclared",
  ])
    assert.equal(
      pick("gender", undisclosed, ["Female", "Male", refusal]),
      refusal,
      refusal,
    );
  for (const refusal of [
    "I decline to self-identify for protected veteran status",
    "I CHOOSE NOT TO SELF-IDENTIFY MY PROTECTED VETERAN STATUS",
  ])
    assert.equal(
      pick("veteran", { veteran: "undisclosed" }, [
        "I am not a protected veteran",
        refusal,
      ]),
      refusal,
    );
  // Two different refusals in one list stay two options: the usual one wins.
  assert.equal(
    pick("gender", undisclosed, [
      "Male",
      "I don't wish to answer",
      "Decline to self-identify",
    ]),
    "Decline to self-identify",
  );
  // What is declined must be the answer itself.
  for (const other of [
    "I prefer to self-describe",
    "I do not wish to be contacted",
    "I prefer not to answer by phone",
    "I wish to answer",
    "Not listed",
  ])
    assert.equal(pick("gender", undisclosed, ["Male", other]), null, other);
  // A refusal is chosen only for a Profile that declines.
  assert.equal(
    pick("gender", {}, ["Male", "Female", "I prefer not to say"]),
    null,
  );
  assert.equal(
    pick("gender", { gender: "Male" }, ["Female", "I prefer not to say"]),
    null,
  );
});
