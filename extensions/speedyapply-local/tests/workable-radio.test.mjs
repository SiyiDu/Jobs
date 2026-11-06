import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const source = await readWithDependencies(
  new URL("../src/custom/control-fields.js", import.meta.url),
  "utf8",
);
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
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(source);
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
    reader: w.JobsControlFields.create(w.document, () => root, {
      write: true,
    }),
  };
}

test("Workable ARIA radios with hidden native inputs remain distinct required questions and commit through visible options", async (t) => {
  const { reader, root } = fixture(
    t,
    group("schedule", "Available for this schedule?") +
      group("travel", "Available for travel?"),
  );
  let rows = reader.scan();
  assert.equal(rows.length, 2);
  assert.equal(reader.state().ready, false);
  assert.deepEqual(
    Array.from(rows, (row) => row.public.question),
    ["Available for this schedule?", "Available for travel?"],
  );
  for (const row of rows) {
    assert.equal(row.public.type, "custom-radio");
    assert.equal(row.public.required, true);
    assert.equal(row.public.supported, true);
    assert.equal(row.public.filled, false);
    assert.deepEqual(
      Array.from(row.public.options, (o) => o.label),
      ["YES", "NO"],
    );
  }
  await reader.apply(rows[0], rows[0].public.options[1].value);
  rows = reader.scan();
  assert.equal(rows[0].public.filled, true);
  assert.equal(rows[1].public.filled, false);
  assert.equal(reader.state().ready, false);
  assert.equal(reader.response(rows[0]).response, "NO");
  await reader.apply(rows[1], rows[1].public.options[0].value);
  assert.equal(reader.scan().length, 2);
  assert.equal(reader.state().ready, true);
  assert.equal(root.querySelectorAll("input:checked").length, 2);
  await reader.apply(
    reader.scan()[0],
    rows[0].public.options[0].value,
    () => true,
    { replace: true },
  );
  assert.equal(reader.response(reader.scan()[0]).response, "YES");
  assert.equal(reader.response(reader.scan()[1]).response, "YES");
});

test("ARIA groups fall back to their visible radios on other hosts without exposing hidden questions", (t) => {
  const { reader, root } = fixture(
    t,
    group("visible", "Preferred schedule", [
      "Morning",
      "Afternoon",
      "Evening",
    ]) + `<div hidden>${group("hidden", "Hidden question")}</div>`,
    "example.com",
  );
  const rows = reader.scan();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].public.type, "custom-radio");
  assert.equal(rows[0].public.options.length, 3);
  root.querySelector("input").removeAttribute("aria-hidden");
  assert.equal(reader.scan()[0].public.type, "radio");
});

test("backed radio activation works on other hosts and without a nested label", async (t) => {
  const { reader, root } = fixture(
    t,
    group("schedule", "Preferred schedule", ["Morning", "Evening"]),
    "example.com",
  );
  for (const label of root.querySelectorAll('[role="radio"] label'))
    label.replaceWith(...label.childNodes);
  const row = reader.scan()[0];
  await reader.apply(row, row.public.options[1].value);
  assert.equal(root.querySelectorAll("input:checked").length, 1);
  assert.equal(reader.scan()[0].public.filled, true);
});

test("pure ARIA radios still activate their wrapper and do not click again when selected", async (t) => {
  const { w, root } = fixture(t, group("schedule", "Preferred schedule"));
  for (const input of root.querySelectorAll("input")) input.remove();
  const option = root.querySelector('[role="radio"]');
  let clicks = 0;
  option.addEventListener("click", () => {
    clicks++;
    option.setAttribute("aria-checked", "true");
  });
  const options = { attribute: "aria-checked" };
  assert.equal(await w.JobsControlFields.writeChoice(option, options), option);
  assert.equal(await w.JobsControlFields.writeChoice(option, options), option);
  assert.equal(clicks, 1);
});

test("backed radio activation respects disabled inputs and interrupted writes", async (t) => {
  const { w, root } = fixture(t, group("schedule", "Preferred schedule"));
  const option = root.querySelector('[role="radio"]');
  const input = option.querySelector("input");
  let clicks = 0;
  option.addEventListener("click", () => clicks++);
  input.disabled = true;
  assert.equal(
    await w.JobsControlFields.writeChoice(option, {
      attribute: "aria-checked",
    }),
    null,
  );
  input.disabled = false;
  assert.equal(
    await w.JobsControlFields.writeChoice(option, {
      attribute: "aria-checked",
      canProceed: () => false,
    }),
    null,
  );
  assert.equal(clicks, 0);
  assert.equal(input.checked, false);
});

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
