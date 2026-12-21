import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource();

// The major is one binding, as the education adapter declares it: the
// Profile's field of study chosen from the prompt's own search results.
const choose = (h, answer = "Physics") =>
  h.w.JobsFormPipeline.bind([
    {
      name: "major",
      find: () => h.w.document.querySelector("#major input"),
      answer: h.w.JobsProfileAnswers.knownSpec("Field of study", answer),
    },
  ]).then((results) => results[0]);
function setup() {
  const dom = new JSDOM(
      '<div id="major" data-automation-id="multiSelectContainer"><input aria-label="Field of Study" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="major"><ul data-automation-id="selectedItemList"></ul></div><div data-uxi-popup-anchor="major"></div><div data-uxi-popup-anchor="other"></div>',
      {
        url: "https://fixture.myworkdayjobs.com/apply",
        runScripts: "outside-only",
      },
    ),
    w = dom.window;
  const root = w.document.querySelector('[data-uxi-popup-anchor="major"]');
  w.jobsFindAllXPath = (path) => {
    const out = w.document.evaluate(
      path,
      w.document,
      null,
      w.XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
    return Array.from({ length: out.snapshotLength }, (_, i) =>
      out.snapshotItem(i),
    );
  };
  w.jobsFindXPath = (path) => w.jobsFindAllXPath(path)[0] || null;
  w.jobsClick = (selector, xpath) => {
    const node = xpath
      ? w.jobsFindXPath(selector)
      : w.document.querySelector(selector);
    node?.click();
    return node;
  };
  w.jobsLowercaseXPath = (path) =>
    `translate(${path}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`;
  w.eval(pageSource);

  const until = w.JobsDOMWait.until;
  // Keep the real MutationObserver scheduler; shorten only the missing-case deadline.
  const waits = [];
  w.JobsDOMWait.until = (read, options) => {
    waits.push(options?.timeout);
    return until(read, { ...options, timeout: 80 });
  };
  const clicks = [];
  function option(text, parent = root, commit = true) {
    const node = w.document.createElement("div");
    node.setAttribute("role", "option");
    node.innerHTML =
      '<div><input type="checkbox"></div><div data-automation-id="promptOption"></div>';
    node.lastElementChild.textContent = text;
    parent.append(node);
    node.querySelector("input").addEventListener("click", () => {
      clicks.push(text);
      if (commit) {
        const pill = w.document.createElement("li");
        pill.dataset.automationId = "selectedItem";
        const label = w.document.createElement("span");
        label.dataset.automationId = "promptOption";
        label.textContent = text;
        pill.append(label);
        w.document
          .querySelector('[data-automation-id="selectedItemList"]')
          .replaceChildren(pill);
      }
    });
    return node;
  }
  return { w, root, clicks, option, waits, close: () => w.close() };
}

test("major waits for the asynchronous exact result instead of clicking the first similar result", async () => {
  const h = setup();
  try {
    h.option("Applied Physics");
    h.option(
      "Physics",
      h.w.document.querySelector('[data-uxi-popup-anchor="other"]'),
    );
    const result = choose(h);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(h.clicks, []);
    h.option(" PHYSICS ");
    assert((await result) === h.w.document.querySelector("#major input"));
    assert.deepEqual(h.clicks, [" PHYSICS "]);
  } finally {
    h.close();
  }
});
test("missing or disabled exact major does not select a different major", async () => {
  const h = setup();
  try {
    h.option("Applied Physics");
    h.option("Engineering");
    h.option("Physics").querySelector("input").disabled = true;
    assert.equal(await choose(h), null);
    assert.deepEqual(h.clicks, []);
  } finally {
    h.close();
  }
});

test("a checked option without a committed pill is not reported as successful", async () => {
  const h = setup();
  try {
    h.option("Physics", h.root, false);
    assert.equal(await choose(h), null);
    // Empty is unanswered, not a wrong choice; the run puts the Profile answer on the card.
    const row = h.w.JobsControlFields.create(h.w.document, () =>
      h.w.document.querySelector("#major"),
    ).scan()[0];
    assert.equal(row.public.invalid, false);
    assert.equal(row.public.filled, false);
  } finally {
    h.close();
  }
});
