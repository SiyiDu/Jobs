import test from "node:test";
import assert from "node:assert/strict";
import { legacySelectFixture } from "./helpers/legacy-select-fixtures.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";

const automatic = await Promise.all(
  ["ai-review", "operation-context", "automatic-fill"].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);
const original = "Fixtureville, California, 美国";
const localized = [
  "Other City, 加利福尼亚美国",
  "Fixtureville, 西班牙",
  "Fixtureville, 加利福尼亚美国",
];

function fixture(
  t,
  { cycle = false, committed = true, dismissBeforeAnswer = true } = {},
) {
  const f = legacySelectFixture("rippling-location", {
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
  automatic.forEach((code) => w.eval(code));
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: Math.min(options?.timeout || 50, 50) });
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

test("AI selects its still-visible observed candidate without a second search or model call", async (t) => {
  const f = fixture(t, { dismissBeforeAnswer: false });
  await f.run();
  assert.equal(f.requests.length, 1);
  assert.equal(f.controls.value(f.input), original);
  assert.equal(f.clicks(), 1);
  assert.equal(f.searchesAfterAI(), 0);
  assert.equal(
    f.window.corpusOptions(f.input).some((entry) => entry.query === original),
    false,
  );
  assert.equal(f.window.JobsFormPipeline.outcome(f.input).by, "ai");
  assert.equal(f.reader.state().ready, true);
});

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
  assert.equal(f.window.JobsFormPipeline.outcome(f.input).by, "ai");
  assert.equal(f.reader.state().ready, true);
  assert.equal(f.clicks(), 1);
});

test("cycling candidates do not send the same choices back to AI indefinitely", async (t) => {
  const f = fixture(t, { cycle: true });
  await f.run();
  assert.equal(f.requests.length, 2);
  assert.equal(f.controls.value(f.input), "");
  assert.equal(f.clicks(), 0);
  assert.equal(f.window.JobsAIReview.pending(), true);
});

test("a failed commit with unchanged choices remains for review without another AI call or click", async (t) => {
  const f = fixture(t, { committed: false });
  await f.run();
  assert.equal(f.requests.length, 2);
  assert.equal(f.clicks(), 1);
  assert.equal(f.controls.value(f.input), "");
  assert.equal(f.window.JobsAIReview.pending(), true);
});
