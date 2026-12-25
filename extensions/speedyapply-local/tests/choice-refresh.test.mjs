import test from "node:test";
import assert from "node:assert/strict";
import { legacySelectFixture } from "./helpers/legacy-select-fixtures.mjs";
import { formSource } from "./helpers/fixture.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
const pageSource = await formSource(["control-config"], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

const original = "Fixtureville, California, 美国";
const localized = [
  "Other City, 加利福尼亚美国",
  "Fixtureville, 西班牙",
  "Fixtureville, 加利福尼亚美国",
];

test("a query-only dropdown can discover the site's applicability option before answering it", async (t) => {
  const label = "N/A (currently authorized to work in the United States)";
  const f = legacySelectFixture("ashby", { options: [label] });
  t.after(() => f.close());
  const w = f.window,
    root = f.input.closest("form"),
    profile = { profileName: "Fixture" },
    requests = [],
    queries = [];
  root.querySelector("label").textContent = "If applicable, choose a visa";
  f.input.addEventListener("input", () => {
    queries.push(f.input.value);
    f.input.setAttribute("aria-expanded", "true");
    f.doc.querySelector('[role="option"]').hidden = f.input.value !== "N/A";
  });
  f.input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    f.doc.getElementById("location-options").hidden = true;
    f.input.setAttribute("aria-expanded", "false");
    f.input.value = "";
  });
  w.JobsControlConfig = { enabled: false, observe: true };
  w.chrome = {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type !== "jobs:auto-answers") return { ok: true };
        const [field] = message.fields;
        requests.push({
          type: field.type,
          options: Array.from(field.options, (option) => option.label),
        });
        assert.equal(f.controls.value(f.input), "");
        const value = field.options[0]?.value || "Not applicable";
        return {
          data: {
            answers: [
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                kind: "answer",
                value,
                source: "ai",
              }),
            ],
          },
        };
      },
    },
  };
  w.eval(pageSource);

  await withFixtureClock(w, () =>
    w.JobsAutomatic.advance({ root, profile, action: "fill", fill: () => {} }),
  );

  assert.deepEqual(requests, [
    { type: "search-choice", options: [] },
    { type: "combobox", options: [label] },
  ]);
  assert.deepEqual(queries, ["Not applicable", "N/A", "N/A"]);
  assert.equal(f.controls.value(f.input), label);
});

function fixture(
  t,
  {
    kind = "rippling-location",
    cycle = false,
    committed = true,
    dismissBeforeAnswer = true,
  } = {},
) {
  const f = legacySelectFixture(kind, {
    options: [original],
    committed,
  });
  t.after(() => f.close());
  const w = f.window,
    root = f.doc.querySelector("form"),
    requests = [];
  let clicks = 0,
    searchesAfterAI = 0;
  root.addEventListener("click", (event) => {
    if (event.target.closest("li")) clicks++;
  });
  f.input.addEventListener("input", () => {
    if (!requests.length) return;
    searchesAfterAI++;
    const labels = cycle && requests.length > 1 ? [original] : localized;
    const popup = f.doc.querySelector("ul");
    popup.replaceChildren();
    for (const label of labels) {
      const option = f.doc.createElement("li");
      option.textContent = label;
      option.onclick = () => {
        if (!committed) return;
        f.input.value = label;
        option.setAttribute("aria-selected", "true");
        f.input.setAttribute("aria-expanded", "false");
        popup.hidden = true;
      };
      popup.append(option);
    }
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
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type !== "jobs:auto-answers") return { ok: true };
        requests.push(message);
        if (dismissBeforeAnswer) f.doc.querySelector("ul").hidden = true;
        return {
          data: {
            answers: message.fields.map((field) =>
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                kind: "answer",
                value:
                  field.question === "Location"
                    ? field.options.find((o) => o.label === localized[2])
                        ?.value || field.options[0].value
                    : "Example response",
                source: "ai",
              }),
            ),
          },
        };
      },
    },
  };
  w.eval(pageSource);
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    until(read, {
      ...options,
      timeout: options?.timeout == null ? null : Math.min(options.timeout, 50),
    });
  return {
    ...f,
    root,
    requests,
    clicks: () => clicks,
    searchesAfterAI: () => searchesAfterAI,
    run: () =>
      w.JobsAutomatic.advance({
        root,
        profile,
        action: "fill",
        fill: () =>
          w.JobsFormPipeline.bind([
            {
              name: "location",
              find: '[data-testid="location"] input',
              answer: w.JobsProfileAnswers.locationSpec(profile.addressData),
            },
          ]),
      }),
  };
}

test("a direct candidate click that fails does not fall through to another search or click", async (t) => {
  const f = fixture(t, { dismissBeforeAnswer: false, committed: false });
  await f.run();
  assert.equal(f.requests.length, 1);
  assert.equal(f.clicks(), 1);
  assert.equal(f.searchesAfterAI(), 0);
  assert.equal(f.controls.value(f.input), "");
  assert.equal(f.window.JobsAIReview.pending(), true);
});

test("AI reselects from changed live candidates without rerunning the original search or other fields", async (t) => {
  const f = fixture(t);
  f.root.insertAdjacentHTML(
    "beforeend",
    '<label>Custom question<input id="other" required></label>',
  );
  await f.run();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[0].fields.length, 2);
  assert.equal(f.requests[1].fields.length, 1);
  assert.deepEqual(
    Array.from(f.requests[1].fields[0].options, (o) => o.label),
    localized,
  );
  assert.equal(f.controls.value(f.input), localized[2]);
  assert.equal(f.doc.getElementById("other").value, "Example response");
  assert.equal(f.window.fieldDecision(f.input).by, "ai");
  assert.equal(f.reader.state().ready, true);
  assert.equal(f.clicks(), 1);
});

test("a masking search commits its live choice before the remaining batch", async (t) => {
  const f = fixture(t, { kind: "rippling", dismissBeforeAnswer: false });
  f.doc.querySelector("label").textContent = "Location";
  f.root.insertAdjacentHTML(
    "beforeend",
    '<label>Custom question<input id="other" required></label>',
  );
  const other = f.doc.getElementById("other");
  f.input.addEventListener("input", () => {
    other.setAttribute("aria-hidden", "true");
    f.input.setAttribute("aria-expanded", "true");
  });
  f.input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    f.input.setAttribute("aria-expanded", "false");
    f.doc.querySelector("ul").hidden = true;
    other.removeAttribute("aria-hidden");
  });
  f.root.addEventListener("click", (event) => {
    if (event.target.closest("li")) other.removeAttribute("aria-hidden");
  });
  await f.run();
  assert.deepEqual(
    f.requests.map((r) => Array.from(r.fields, (field) => field.question)),
    [["Location"], ["Custom question"]],
  );
  assert.equal(f.searchesAfterAI(), 0);
  assert.equal(f.clicks(), 1);
  assert.equal(f.controls.value(f.input), original);
  assert.equal(other.value, "Example response");
});
