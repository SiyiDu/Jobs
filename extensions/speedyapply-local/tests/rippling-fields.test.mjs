import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { installLegacyFixtureLibraries } from "./helpers/legacy-select-fixtures.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const aria = await readWithDependencies(
  new URL("../src/custom/aria-controls.js", import.meta.url),
  "utf8",
);
const review = await readWithDependencies(
  new URL("../src/custom/ai-review.js", import.meta.url),
  "utf8",
);
function fixture(html, withReview = false) {
  const window = new JSDOM(`<form>${html}</form>`, {
    url: "https://ats.rippling.com/fixture/jobs/example/apply",
    runScripts: "outside-only",
  }).window;
  installLegacyFixtureLibraries(window);
  window.eval(aria);
  let presentation;
  if (withReview) {
    window.chrome = {
      runtime: {
        id: "fixture",
        getURL: (p) => p,
        sendMessage: async () => ({}),
        onMessage: { addListener() {} },
      },
    };
    window.eval(review);
    window.JobsReviewPresenter = {
      show: (data) => {
        presentation = data;
      },
    };
  }
  const root = window.document.querySelector("form");
  return {
    window,
    root,
    presentation: () => presentation,
    reader: window.JobsControlFields.create(window.document, () => root, {
      write: true,
    }),
  };
}
const custom = (title, control) =>
  `<div><div><div><p>${title}<span>*</span></p></div></div><div data-testid="field"><div><div data-testid="customQuestions.fixture">${control}</div></div></div></div>`;

test("Rippling custom question headings name text and choice controls without their own labels", () => {
  const f = fixture(
    custom(
      "Expected compensation",
      '<input id="amount" aria-required="true">',
    ) +
      custom(
        "Availability for travel",
        '<div role="combobox" id="travel" aria-label="Select" aria-required="true" aria-expanded="false">Selected answer</div>',
      ),
  );
  try {
    const rows = f.reader.scan();
    assert.deepEqual(
      Array.from(rows, (r) => r.public.question),
      ["Expected compensation*", "Availability for travel*"],
    );
    assert(rows.every((r) => r.public.supported));
    assert.equal(
      rows.find((r) => r.node.id === "amount").public.completion,
      "required-empty",
    );
    assert.equal(
      rows.find((r) => r.node.id === "travel").public.completion,
      "filled",
    );
  } finally {
    f.window.close();
  }
});

test("Rippling searchable country selector reads its retained selection and has a usable name", () => {
  const f = fixture(
    '<div data-testid="field"><div data-testid="phone_number-code"><div data-testid="select-controller"><input role="combobox" data-pebble-searchable-select="true" aria-label="Search" aria-required="true" aria-expanded="false" value="+44 GB"></div></div></div>',
  );
  try {
    const [row] = f.reader.scan();
    assert.equal(row.public.question, "Phone number country code");
    assert.equal(row.public.completion, "filled");
    assert.equal(f.reader.response(row)?.response, "+44 GB");
    row.node.setAttribute("aria-expanded", "true");
    row.node.value = "Unselected query";
    assert.equal(f.reader.response(f.reader.scan()[0]), null);
  } finally {
    f.window.close();
  }
});

test("Rippling location keeps a selected matching candidate without a collapsed flag", async () => {
  const f = fixture(
    '<div data-testid="field"><div id="place-label">Location*</div><div data-testid="location"><div><input aria-labelledby="place-label" aria-required="true" aria-controls="places" value="Example City, Region, Country"></div><ul id="places" role="listbox"><li role="option" aria-selected="true">Example City, Region, Country</li></ul></div></div>',
  );
  try {
    const row = f.reader.scan()[0];
    assert.equal(row.public.completion, "filled");
    let writes = 0;
    f.root.addEventListener("input", () => writes++);
    const outcome = await f.window.JobsFormPipeline.write(
      row.node,
      { value: "Example City, Region, Country" },
      { root: f.root, decider: "user", source: "review-card", replace: true },
    );
    assert.equal(outcome.ok, true, outcome.reason);
    assert.equal(writes, 0);
  } finally {
    f.window.close();
  }
});

test("an observed selected location survives popup removal but a later query does not", () => {
  const f = fixture(
    '<div data-testid="field"><div id="place-label">Location*</div><div data-testid="location"><input aria-labelledby="place-label" aria-required="true" aria-controls="places" value="Example City"><ul id="places" role="listbox"><li role="option" aria-selected="true">Example City</li></ul></div></div>',
  );
  try {
    const row = f.reader.scan()[0];
    assert.equal(row.public.completion, "filled");
    f.root.querySelector("ul").remove();
    assert.equal(
      f.reader.response(f.reader.scan()[0])?.response,
      "Example City",
    );
    row.node.value = "Another City";
    row.node.dispatchEvent(new f.window.Event("input", { bubbles: true }));
    assert.equal(f.reader.response(f.reader.scan()[0]), null);
    assert.equal(f.reader.scan()[0].public.completion, "unconfirmed");
  } finally {
    f.window.close();
  }
});

test("a delayed option selection retires a failed location review without another input event or navigation", async () => {
  const f = fixture(
    '<div data-testid="field"><div id="place-label">Location*</div><div data-testid="location"><input aria-labelledby="place-label" aria-required="true" aria-controls="places"><ul id="places" role="listbox"><li role="option" aria-selected="false">Example City</li></ul></div></div>',
    true,
  );
  try {
    const api = f.window.JobsAIReview;
    api.add(f.root, f.reader, f.reader.scan()[0], { needsInput: true });
    let navigations = 0;
    api.ready(() => navigations++, "next");
    const state = api.remoteState(f.root);
    const item = state.items[0];
    const failed = await api.remoteAnswer(
      f.root,
      state.id,
      item.itemId,
      { value: "Example City", version: item.version },
      () => true,
    );
    assert(failed.error);
    assert(f.presentation().items[0].error);
    f.root
      .querySelector('[role="option"]')
      .setAttribute("aria-selected", "true");
    for (let n = 0; n < 50 && f.presentation().items[0].error; n++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(f.presentation().items[0].error, "");
    assert.equal(f.reader.scan()[0].public.completion, "filled");
    assert.equal(
      f.root.querySelector("input").getAttribute("data-jobs-ai-review"),
      "confirm",
    );
    assert.equal(navigations, 0);
    assert.equal(api.canAutoConfirm(f.root), false);
    api.release(f.root);
  } finally {
    f.window.close();
  }
});
