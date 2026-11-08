import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const code = await readWithDependencies(
  new URL("../src/custom/control-fields.js", import.meta.url),
  "utf8",
);
const choices = (name, labels, required = false) =>
  `<ul>${labels.map((label, i) => `<li><label><input type="checkbox" name="${name}" value="${i}" ${required ? "required" : ""}><span>${label}</span></label></li>`).join("")}</ul>`;
const question = (id, title, content, required = false, multiple = false) =>
  `<li class="application-question"><div class="application-label full-width${multiple ? " multiple-select" : ""}"><div class="text">${title}${required ? "✱" : ""}</div></div><div id="${id}" class="application-field full-width${required ? " required-field" : ""}">${content}</div></li>`;
function fixture(t, html) {
  const dom = new JSDOM(`<form><ul>${html}</ul></form>`, {
    url: "https://jobs.lever.co/fixture/role/apply",
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  dom.window.eval(code);
  const doc = dom.window.document;
  return {
    doc,
    w: dom.window,
    reader: dom.window.JobsControlFields.create(
      doc,
      () => doc.querySelector("form"),
      { write: true },
    ),
  };
}

test("Lever checkbox lists are one multi-select question each, with complete options and group requiredness", async (t) => {
  const labels = [
    "English (ENG)",
    "Mandarin (MAN)",
    ...Array.from({ length: 31 }, (_, i) => `Language ${i + 1}`),
  ];
  const h = fixture(
    t,
    question(
      "languages",
      "Language Skill(s) (Check all that apply)",
      choices("cards[fixture][field0]", labels),
      true,
    ) +
      question(
        "locations",
        "Preferred office locations",
        choices("cards[fixture][field1]", ["Office A", "Office B", "Office C"]),
        true,
      ) +
      question(
        "dates",
        "Upcoming dates",
        choices("cards[fixture][field2]", ["Date A", "Date B"]),
      ) +
      question(
        "consent",
        "Please confirm",
        choices("cards[fixture][field3]", ["Yes"]),
      ),
  );
  const rows = h.reader.scan();
  assert.equal(rows.length, 4);
  const language = rows.find((row) => row.node.id === "languages");
  assert.equal(language.public.type, "select-multiple");
  assert.equal(
    language.public.question,
    "Language Skill(s) (Check all that apply)✱",
  );
  assert.equal(language.public.required, true);
  assert.equal(language.public.options.length, 33);
  assert.deepEqual(
    Array.from(language.public.options, (option) => option.label),
    labels,
  );
  assert.equal(h.reader.state().ready, false);
  await h.reader.apply(
    language,
    language.public.options.slice(0, 2).map((option) => option.value),
  );
  const current = h.reader.scan();
  const filled = current.find((row) => row.node.id === "languages");
  assert.equal(filled.public.filled, true);
  assert.equal(filled.public.invalid, false);
  assert.equal(
    current.find((row) => row.node.id === "dates").public.required,
    false,
  );
  assert.equal(
    current.find((row) => row.node.name === "cards[fixture][field3]").public
      .type,
    "checkbox",
  );
  assert.equal(h.doc.querySelectorAll("#languages input:checked").length, 2);
  assert.equal(
    h.doc.querySelectorAll(
      "#locations input:checked,#dates input:checked,#consent input:checked",
    ).length,
    0,
  );
  const location = current.find((row) => row.node.id === "locations");
  await h.reader.apply(location, [location.public.options[0].value]);
  assert.equal(h.reader.state().ready, true);
  const described = h.w.JobsControlFields.describeQuestions(
    [
      {
        node: h.doc.querySelector("#languages input"),
        question: "English (ENG)",
      },
    ],
    { root: h.doc.querySelector("form") },
  )[0];
  assert.equal(described.fieldId, filled.public.id);
  assert.equal(described.type, "select-multiple");
  assert.equal(described.options.length, 33);
});

test("Lever required attributes on individual choices accept a selected subset but retain site errors", async (t) => {
  const h = fixture(
    t,
    question(
      "group",
      "Select areas",
      choices("cards[fixture][field0]", ["Area A", "Area B", "Area C"], true),
      true,
    ),
  );
  const row = h.reader.scan()[0];
  assert.equal(row.public.type, "select-multiple");
  assert.equal(row.public.completion, "required-empty");
  assert.equal(row.public.invalid, false);
  await h.reader.apply(row, [row.public.options[0].value]);
  assert.equal(h.reader.state().ready, true);
  h.doc.querySelectorAll("input")[1].setCustomValidity("Site validation error");
  assert.equal(h.reader.state().ready, false);
});

test("Lever does not merge unrelated checkbox names within one field", (t) => {
  const h = fixture(
    t,
    question(
      "separate",
      "Independent permissions",
      choices("permission-a", ["Permission A"]) +
        choices("permission-b", ["Permission B"]),
    ),
  );
  const rows = h.reader.scan();
  assert.equal(rows.length, 2);
  assert(rows.every((row) => row.public.type === "checkbox"));
});

test("Lever declared multi-selects keep unnamed auxiliary choices in one question", async (t) => {
  const h = fixture(
    t,
    question(
      "areas",
      "Preferred areas",
      choices("areas", ["Area A", "Area B"]) +
        choices("", ["Custom"]) +
        '<input name="areas" aria-label="Custom area" hidden>',
      false,
      true,
    ) + question("consent", "Please confirm", choices("consent", ["I agree"])),
  );
  const rows = h.reader.scan();
  assert.equal(rows.length, 2);
  const row = rows.find((row) => row.node.id === "areas");
  assert.equal(row.public.type, "select-multiple");
  assert.equal(row.public.question, "Preferred areas");
  assert.equal(row.public.required, false);
  assert.deepEqual(
    Array.from(row.public.options, (option) => option.label),
    ["Area A", "Area B", "Custom"],
  );
  const checks = [...h.doc.querySelectorAll("#areas input[type=checkbox]")];
  checks[1].checked = true;
  const current = h.reader.scan().find((row) => row.node.id === "areas");
  assert.equal(current.public.filled, true);
  assert.equal(h.reader.response(current).response, "Area B");
  assert.equal(
    await h.w.JobsControlFields.chooseSpec(
      row.node,
      h.w.JobsControlFields.literalSpec(row.node, ["Area A"], row),
      { replace: true, source: "ai:profile" },
    ),
    row.node,
  );
  assert.deepEqual(
    checks.map((node) => node.checked),
    [true, false, false],
  );
  assert.equal(h.doc.querySelector("#consent input").checked, false);

  await h.reader.apply(
    h.reader.scan()[0],
    [row.public.options[0].value, row.public.options[2].value],
    () => true,
    { replace: true },
  );
  assert.deepEqual(
    checks.map((node) => node.checked),
    [true, false, true],
  );
  const described = h.w.JobsControlFields.describeQuestions(
    [{ node: checks[2], question: "Custom" }],
    { root: h.doc.querySelector("form") },
  )[0];
  assert.equal(described.fieldId, row.public.id);
  assert.equal(described.type, "select-multiple");
  assert.equal(described.options.length, 3);
});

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

test("Lever pronoun groups use the existing Profile rule and leave unchecked alternatives complete", async (t) => {
  const h = fixture(
    t,
    question(
      "pronouns",
      "Pronouns",
      choices("pronouns", ["He/him", "She/her", "They/them"]) +
        choices("", ["Custom"]),
      false,
      true,
    ),
  );
  const [row] = h.reader.scan();
  assert.equal(h.reader.scan().length, 1);
  const rules = h.w.JobsProfileAnswers;
  assert.equal(rules.resolve(row.public.question, {})?.answer ?? null, null);
  const answer = rules.resolve(row.public.question, {
    applicationData: { pronouns: "They/them" },
  });
  assert.equal(answer.field, "applicationData.pronouns");
  assert.equal(
    await h.w.JobsControlFields.chooseSpec(row.node, rules.answerSpec(answer)),
    row.node,
  );
  const [filled] = h.reader.scan();
  assert.equal(h.reader.response(filled).response, "They/them");
  assert.equal(filled.public.completion, "filled");
  assert.equal(h.reader.state().ready, true);
  assert.equal(h.doc.querySelectorAll("input:checked").length, 1);
});
