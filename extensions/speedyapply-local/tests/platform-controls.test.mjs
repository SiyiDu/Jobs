import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";

test("native radio groups keep separate prompts above identical options", async (t) => {
  const choices = (key) =>
    ["Yes", "No"]
      .map(
        (value) =>
          `<div><label><input type="radio" name="${key}" value="${value}">${value}</label></div>`,
      )
      .join("");
  const { doc, w } = await adapterPage(t, {
    site: "gusto",
    url: "https://jobs.gusto.com/apply",
    html: `<form>
      <div><label for="q1">Available now?</label><div>${choices("q1")}</div></div>
      <div><p>Can you travel?</p>${choices("q2")}</div>
      <div>${choices("q3")}</div>
    </form>`,
  });
  const form = doc.querySelector("form");
  const reader = w.JobsControlFields.create(doc, () => form, { write: true });
  const rows = Array.from(
    form.querySelectorAll("input"),
    (node) => reader.field(node).public,
  );
  assert.deepEqual(
    rows.slice(0, 4).map((row) => row.question),
    ["Available now?", "Available now?", "Can you travel?", "Can you travel?"],
  );
  for (const row of rows) {
    assert.deepEqual(
      Array.from(row.options, (o) => o.label),
      ["Yes", "No"],
    );
  }
  assert.doesNotMatch(rows[4].question, /travel|Available/);
});

test("Gusto reads the wrapper prompt and the radio options independently", async (t) => {
  const questions = ["Can you start in June?", "Can you travel?"];
  const options = [
    ["Yes", "No"],
    ["No", "Yes"],
  ];
  const groups = questions.map((question, index) => {
    const key = `job_applicant_custom_form_answer_${index}`;
    const choices = options[index].map(
      (label, position) => `<label for="${key}_${position}">
        <input id="${key}_${position}" type="radio" name="${key}" value="option-${position}" required>
        <span>${label}</span>
      </label>`,
    );
    return `<div><label for="${key}">${question}</label><div>${choices.join("")}</div></div>`;
  });
  const { doc, w } = await adapterPage(t, {
    site: "gusto",
    url: "https://jobs.gusto.com/postings/example/applicants/new",
    html: `<form id="job-applicant-form">${groups.join("")}
      <div><label>Which tools have you used?</label>
        <div><input id="job_applicant_custom_form_tools"></div>
      </div>
    </form>`,
  });
  const form = doc.querySelector("form");
  const reader = w.JobsControlFields.create(doc, () => form, { write: true });
  const [start, travel, tools] = reader.scan();
  assert.equal(tools.public.question, "Which tools have you used?");
  assert.deepEqual([start.public.question, travel.public.question], questions);
  assert.deepEqual(
    [start, travel].map((row) =>
      Array.from(row.public.options, (o) => o.label),
    ),
    options,
  );
  await w.JobsControlFields.chooseSpec(start.node, "No", { root: form });
  await w.JobsControlFields.chooseSpec(travel.node, "No", { root: form });
  assert.deepEqual(
    Array.from(form.querySelectorAll("input:checked"), (input) => input.value),
    ["option-1", "option-0"],
  );
});
