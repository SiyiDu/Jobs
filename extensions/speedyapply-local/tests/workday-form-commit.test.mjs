import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";
import { JSDOM } from "jsdom";
import { readFile } from "node:fs/promises";

const observer = await readFile(
  new URL("../src/startup/workday-page-state.js", import.meta.url),
  "utf8",
);
const source = await formSource(
  ["page-commit", "source/content/adapters/workday.js"],
  {
    doubles: {
      "source/content/shared/profile-format.js": ["jobsFormatFullName"],
    },
  },
);
const tick = () => new Promise((resolve) => setImmediate(resolve));
function page() {
  const w = new JSDOM("<main><input></main>", {
    url: "https://fixture.myworkdayjobs.com/apply",
    runScripts: "outside-only",
  }).window;
  Object.assign(w, { Headers, MessageChannel });
  w.eval(source);
  return w;
}
const endpoint = "/wday/cxs/fixture/jobapplication/fixture-id/selfidentify";
const calypsoEndpoint =
  "/wday/calypso/cxs/jobapplication/another-tenant/jobapplication/fixture-id/selfidentify";
const endpoints = { CXS: endpoint, Calypso: calypsoEndpoint };
const init = { method: "POST", headers: { "form-definition": "true" } };

test("definition tracking preserves origin, service and header boundaries for both routes", async () => {
  const w = page();
  const calls = [];
  w.fetch = async (...args) => {
    calls.push(args);
    return new Response("{}");
  };
  w.eval(observer);
  const state = () =>
    JSON.parse(
      w.document.documentElement.getAttribute("data-jobs-form-commit"),
    );
  try {
    const ignored = [
      [endpoint, {}],
      [calypsoEndpoint, { headers: { "form-definition": "false" } }],
      [`https://other.myworkdayjobs.com${endpoint}`, init],
      [`https://other.myworkdayjobs.com${calypsoEndpoint}`, init],
      [
        "/wday/calypso/cxs/another-tenant/jobapplication/fixture-id/selfidentify",
        init,
      ],
      [
        "/wday/calypso/cxs/other-service/another-tenant/jobapplication/fixture-id/selfidentify",
        init,
      ],
      [
        "/wday/calypso/cxs/jobapplication/another-tenant/jobapplication//selfidentify",
        init,
      ],
      ["/wday/cxs/fixture/jobs", init],
    ];
    for (const args of ignored) {
      await (await w.fetch(...args)).json();
      assert.deepEqual(state(), { pending: 0, revision: 0, failed: false });
    }
    const request = new Request(
      new URL(calypsoEndpoint, w.location.href),
      init,
    );
    const response = await w.fetch(request);
    assert.deepEqual(state(), { pending: 1, revision: 1, failed: false });
    await response.json();
    assert.equal(await w.JobsPageCommit.wait(w.document), true);
    assert.deepEqual(state(), { pending: 0, revision: 2, failed: false });
    assert.equal(calls.length, ignored.length + 1, "no extra requests");
    assert.equal(
      calls.at(-1)[0],
      request,
      "the site's request is passed through",
    );
  } finally {
    w.close();
  }
});

test("network failure or cancellation never acknowledges a pending form update", async () => {
  const w = page();
  w.fetch = async () => {
    throw Error("fixture network failure");
  };
  w.eval(observer);
  try {
    await assert.rejects(w.fetch(endpoint, init));
    await tick();
    assert.equal(await w.JobsPageCommit.wait(w.document), false);
    assert.equal(
      await w.JobsPageCommit.wait(w.document, { canProceed: () => false }),
      false,
    );
  } finally {
    w.close();
  }
});

async function assertSelfIdentifyWaitsForDate(endpoint) {
  const w = page();
  w.document.body.innerHTML = `<main data-automation-id="applyFlowPage"><section data-automation-id="applyFlowSelfIdentifyPage">
    <fieldset><legend>Date*</legend><div id="date" data-automation-id="dateInputWrapper" role="group">
    ${["Month", "Day", "Year"].map((part) => `<input role="spinbutton" data-automation-id="dateSection${part}-input" aria-label="${part}">`).join("")}</div></fieldset>
    <fieldset data-automation-id="disabilityStatus-CheckboxGroup"><legend>Please check one of the boxes below:*</legend><div role="grid">
    ${["Yes, I have a disability, or have had one in the past", "No, I do not have a disability and have not had one in the past", "I do not want to answer"].map((label, i) => `<div role="row"><div role="cell"><input type="checkbox" id="choice-${i}" aria-required="true"><label for="choice-${i}">${label}</label></div></div>`).join("")}</div></fieldset>
    </section></main>`;

  w.jobsFormatFullName = () => "Fixture Applicant";
  const root = w.document.querySelector("section"),
    date = w.document.querySelector("#date"),
    parts = [...date.querySelectorAll("input")],
    choices = [...root.querySelectorAll('input[type="checkbox"]')],
    requests = [],
    updates = [];
  let state = { date: "", choice: null };
  w.fetch = async () => ({
    ok: true,
    json: () => new Promise((resolve) => (requests.at(-1).finish = resolve)),
  });
  w.eval(observer);
  const render = () =>
    choices.forEach((input, i) => {
      input.checked = state.choice === i;
      input.setAttribute("aria-checked", String(input.checked));
      input.disabled = state.choice !== null && !input.checked;
    });
  const setValue = (field, value) => {
    const captured = { ...state, [field]: value };
    state = captured;
    render();
    requests.push({ field });
    updates.push(
      (async () => {
        await (await w.fetch(endpoint, init)).json();
        state = captured;
        render();
      })(),
    );
  };
  date.addEventListener("focusout", (event) => {
    if (
      date.contains(event.relatedTarget) ||
      !parts.every((input) => input.value)
    )
      return;
    const value = parts.map((input) => input.value).join("/");
    if (state.date !== value) setValue("date", value);
  });
  choices.forEach((input, i) =>
    input.addEventListener("change", () =>
      setValue("choice", input.checked ? i : null),
    ),
  );
  try {
    const book = w.JobsFormPipeline.ledger(root);
    const fill = w.JobsFormPipeline.within(
      { root, ledger: book, canProceed: () => true },
      () =>
        w.workdayFillSelfIdentification({
          nameData: {},
          employmentData: { disability: false },
        }),
    );
    const waitFor = (condition) =>
      w.JobsDOMWait.until(condition, { root, timeout: 3000, interval: 10 });
    assert(await waitFor(() => requests[0]?.finish));
    assert.deepEqual(
      requests.map((request) => request.field),
      ["date"],
    );
    assert.equal(
      choices[1].checked,
      false,
      "choice must not overlap the pending date definition",
    );
    requests[0].finish({});
    assert(await waitFor(() => requests[1]?.finish));
    assert.deepEqual(
      requests.map((request) => request.field),
      ["date", "choice"],
    );
    requests[1].finish({});
    await Promise.all(updates);
    await fill;
    assert.equal(choices[1].checked, true);
    assert.equal(book.get(choices[1]).state, "decided");
  } finally {
    w.close();
  }
}

for (const [route, endpoint] of Object.entries(endpoints))
  test(`the actual Self Identify adapter awaits the ${route} date update before selecting disability`, () =>
    assertSelfIdentifyWaitsForDate(endpoint));
