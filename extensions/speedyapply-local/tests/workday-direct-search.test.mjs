import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";

// A search-only Workday prompt on the direct path: the phrase searched is a
// query, the candidates it lists are what gets chosen, and a search that
// lists nothing says which of three things happened.
const url =
  "https://fixture.wd1.myworkdayjobs.com/en-US/careers/job/Role_R1/apply";
const html = `<form><div data-automation-id="applyFlowPrimaryQuestionsPage">
  <div data-automation-id="formField-school"><label for="school">Which school did you attend? *</label>
    <div data-automation-id="multiSelectContainer"><input id="school" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="prompt" aria-required="true" required><ul data-automation-id="selectedItemList"></ul></div></div>
</div></form>`;

// The website: an empty list until a search, then `respond(query)`: labels,
// an empty array for "No Items", or null for no answer at all.
async function page(t, respond, answers) {
  const h = await adapterPage(t, { site: "workday", html, url });
  const { w, doc } = h,
    input = doc.querySelector("#school"),
    searches = [],
    sent = [];
  w.JobsControlFields.setAnswerFlow(doc, "direct");
  let host;
  const list = (names, searched) => {
    const group = doc.createElement("div");
    group.setAttribute("data-uxi-multiselectlist-issearch", String(searched));
    group.innerHTML =
      '<div data-automation-id="activeListContainer"><div role="presentation"></div></div>';
    const presentation = group.querySelector('[role="presentation"]');
    if (searched && !names.length) presentation.textContent = "No Items.";
    for (const name of names) {
      const option = doc.createElement("div");
      option.setAttribute("role", "option");
      option.innerHTML =
        '<div><input type="radio"></div><div data-automation-id="promptOption"></div>';
      option.lastElementChild.textContent = name;
      option.querySelector("input").onclick = () => {
        const pill = doc.createElement("li");
        pill.setAttribute("data-automation-id", "menuItem");
        pill.innerHTML =
          '<div data-automation-id="selectedItem"><p data-automation-id="promptOption"></p></div>';
        pill.querySelector("p").textContent = name;
        doc.querySelector("ul").replaceChildren(pill);
        input.value = "";
        host.remove();
      };
      presentation.append(option);
    }
    return group;
  };
  input.onclick = () => {
    if (host?.isConnected) return;
    host = doc.createElement("div");
    host.setAttribute("data-associated-widget", "prompt");
    host.setAttribute("data-automation-id", "responsiveMonikerPrompt");
    doc.body.append(host);
    host.append(list([], false));
  };
  input.onkeydown = (event) => {
    if (event.key === "Escape") return void host?.remove();
    if (event.key !== "Enter" || !host?.querySelector('[role="presentation"]'))
      return;
    searches.push(input.value);
    const results = respond(input.value),
      destination = host;
    if (results === null) return;
    w.setTimeout(() => {
      if (destination.isConnected)
        destination.replaceChildren(list(results, true));
    }, 20);
  };
  const other = w.chrome.runtime.sendMessage;
  w.chrome.runtime.sendMessage = async (message) => {
    if (message.type !== "jobs:auto-answers") return other(message);
    sent.push(JSON.parse(JSON.stringify(message.fields)));
    return {
      data: {
        answers: message.fields.map((field) =>
          confirmedAnswer(field, { fieldId: field.fieldId, ...answers(field) }),
        ),
      },
    };
  };
  return {
    ...h,
    input,
    searches,
    sent,
    values: () => [...doc.querySelectorAll("ul p")].map((n) => n.textContent),
    outcome: () => w.JobsFormPipeline.outcome(input),
  };
}
const phrase = (value) => ({ kind: "answer", value, source: "ai" });

test("an empty search gets another phrase, and the candidates a search lists are chosen from as they are", async (t) => {
  const h = await page(
    t,
    (query) =>
      query === "Example State"
        ? []
        : ["Example State University", "Example College"].filter(
            (name) => query === "Example" || name === query,
          ),
    (field) =>
      field.options?.length
        ? {
            kind: "answer",
            value: field.options.find(
              (item) => item.label === "Example State University",
            ).value,
            source: "decision",
          }
        : phrase(field.searched ? "Example" : "Example State"),
  );
  await h.fill(async () => {});
  assert.deepEqual(h.values(), ["Example State University"]);
  assert.deepEqual(
    h.sent.map(([field]) => ({
      type: field.type,
      searched: field.searched,
      options: field.options.map((item) => item.label),
    })),
    [
      { type: "search-choice", searched: undefined, options: [] },
      { type: "search-choice", searched: ["Example State"], options: [] },
      {
        type: "combobox",
        searched: ["Example State"],
        options: ["Example State University", "Example College"],
      },
    ],
  );
  assert.deepEqual(h.searches.slice(0, 2), ["Example State", "Example"]);
});

test("after three phrases that list nothing the catalog is reported as not offering the answer", async (t) => {
  let count = 0;
  const h = await page(
    t,
    () => [],
    () => phrase("Phrase " + ++count),
  );
  assert.equal(await h.fill(async () => {}), false);
  assert.deepEqual(h.values(), []);
  assert.equal(h.sent.length, 3);
  assert.deepEqual(h.sent[2][0].searched, ["Phrase 1", "Phrase 2"]);
  assert.equal(h.outcome().reason, "not_offered");
});

test("a search the page never answered is a page that was not ready, not a missing fact", async (t) => {
  const h = await page(
    t,
    () => null,
    () => phrase("Example State"),
  );
  assert.equal(await h.fill(async () => {}), false);
  assert.equal(h.sent.length, 1);
  assert.equal(h.outcome().reason, "readiness_timeout");
});
