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
const question = (id, title, content, required = false) =>
  `<li class="application-question"><div class="application-label full-width"><div class="text">${title}${required ? "✱" : ""}</div></div><div id="${id}" class="application-field full-width${required ? " required-field" : ""}">${content}</div></li>`;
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
