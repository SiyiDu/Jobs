import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";
const pageSource = await formSource(["control-config", "shadow-controls"], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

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
  w.eval(pageSource);
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    until(read, {
      ...options,
      timeout: options?.timeout == null ? null : Math.min(options.timeout, 50),
    });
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
