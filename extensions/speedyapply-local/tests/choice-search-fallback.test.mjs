import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";

const scripts = await Promise.all(
  [
    "control-fields",
    "shadow-controls",
    "answer-resolver",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);
function fixture(t) {
  const w = new JSDOM(
    '<form><spl-autocomplete required label="What is your current location?"></spl-autocomplete></form>',
    { url: "https://example.test/apply", runScripts: "outside-only" },
  ).window;
  t.after(() => w.close());
  const doc = w.document,
    root = doc.querySelector("form"),
    host = root.firstElementChild,
    shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML =
    '<spl-internal-form-field><spl-dropdown></spl-dropdown><spl-input></spl-input><div slot="menu"></div></spl-internal-form-field>';
  const inner = shadow.querySelector("spl-input");
  inner.attachShadow({ mode: "open" }).innerHTML =
    '<input role="combobox" aria-expanded="true">';
  const input = inner.shadowRoot.querySelector("input"),
    menu = shadow.querySelector('[slot="menu"]'),
    queries = [],
    requests = [];
  let clicks = 0;
  for (const label of ["Northern Region", "Southern Region", "Other"]) {
    const option = doc.createElement("spl-select-option");
    option.setAttribute("label", label);
    option.innerHTML = `<div class="c-spl-autocomplete-default-option"><spl-typography-body>${label}</spl-typography-body></div>`;
    option.onclick = () => {
      clicks++;
      option.setAttribute("selected", "");
      input.value = "";
    };
    menu.append(option);
  }
  input.addEventListener("input", () => {
    queries.push(input.value);
    for (const option of menu.children)
      option.hidden = !option.textContent
        .toLowerCase()
        .includes(input.value.toLowerCase());
  });
  const profile = {
    profileName: "Fixture",
    addressData: {
      city: "Fixtureville",
      state: "California",
      country: "United States",
    },
  };
  w.JobsControlConfig = { enabled: false, observe: true };
  w.chrome = {
    runtime: {
      sendMessage: withQuestionTypes(async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:auto-answers") {
          requests.push(message);
          return {
            data: {
              answers: message.fields.map((field) =>
                confirmedAnswer(field, {
                  fieldId: field.fieldId,
                  kind: "answer",
                  value: "Northern Region",
                  source: "ai",
                }),
              ),
            },
          };
        }
        return { ok: true };
      }),
    },
  };
  scripts.forEach((code) => w.eval(code));
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: Math.min(options?.timeout || 50, 50) });
  const reader = w.JobsControlFields.create(doc, () => root, { write: true });
  return {
    w,
    root,
    host,
    input,
    profile,
    reader,
    queries,
    requests,
    clicks: () => clicks,
  };
}

test("an empty search reads the unfiltered SPL list without selecting or losing prior text", async (t) => {
  const h = fixture(t);
  h.input.value = "Previous search";
  h.input.dispatchEvent(new h.w.Event("input"));
  const options = await h.w.JobsShadowControls.readOptions(h.host, () => true, {
    answer: "",
  });
  assert.deepEqual(
    Array.from(options, (o) => o.label),
    ["Northern Region", "Southern Region", "Other"],
  );
  assert.equal(h.input.value, "Previous search");
  assert.equal(h.clicks(), 0);
});

test("unmatched city searches fall back to the actual region options for AI", async (t) => {
  const h = fixture(t);
  assert.equal(
    await h.w.JobsAutomatic.advance({
      root: h.root,
      profile: h.profile,
      action: "fill",
      resolveAnswers: h.w.JobsAnswerResolver.resolve,
    }),
    true,
  );
  assert.equal(h.requests.length, 1);
  const field = h.requests[0].fields[0];
  assert.equal(field.type, "combobox");
  assert.deepEqual(
    Array.from(field.options, (o) => o.label),
    ["Northern Region", "Southern Region", "Other"],
  );
  assert.ok(h.queries.includes("Fixtureville"));
  assert.ok(h.queries.includes(""));
  assert.equal(h.w.JobsShadowControls.value(h.host), "Northern Region");
  assert.equal(h.w.JobsFormPipeline.outcome(h.host).by, "ai");
  assert.equal(h.reader.state().ready, true);
  assert.equal(h.clicks(), 1);
});

test("cancelling an unfiltered read preserves a newer edit", async (t) => {
  const h = fixture(t);
  let active = true;
  h.input.addEventListener("input", () => {
    if (!h.input.value) {
      h.input.value = "Newer edit";
      active = false;
    }
  });
  h.input.value = "Prior search";
  const options = await h.w.JobsShadowControls.readOptions(
    h.host,
    () => active,
    { answer: "" },
  );
  assert.equal(options.length, 0);
  assert.equal(h.input.value, "Newer edit");
  assert.equal(h.clicks(), 0);
});

test("a matching search does not need an unfiltered fallback", async (t) => {
  const h = fixture(t),
    terms = [],
    read = h.w.JobsShadowControls.readOptions;
  h.w.JobsShadowControls.readOptions = (node, current, options) => {
    terms.push(options.answer);
    return read(node, current, options);
  };
  const options = await h.reader.readOptions(h.reader.scan()[0], () => true, {
    optionSpec: {
      tiers: [["Northern Region"]],
      queries: ["Northern"],
    },
  });
  assert.deepEqual(terms, ["Northern"]);
  assert.deepEqual(
    Array.from(options, (o) => o.label),
    ["Northern Region"],
  );
  assert.equal(h.clicks(), 0);
});

test("a remote search keeps its candidates when the unfiltered list is empty", async (t) => {
  const h = fixture(t);
  h.input.addEventListener("input", () => {
    if (!h.input.value)
      for (const option of h.host.shadowRoot.querySelectorAll(
        "spl-select-option",
      ))
        option.hidden = true;
  });
  const options = await h.reader.readOptions(h.reader.scan()[0], () => true, {
    optionSpec: { tiers: [["Unmatched"]], queries: ["Northern"] },
  });
  assert.deepEqual(
    Array.from(options, (o) => o.label),
    ["Northern Region"],
  );
  assert.equal(h.clicks(), 0);
});
