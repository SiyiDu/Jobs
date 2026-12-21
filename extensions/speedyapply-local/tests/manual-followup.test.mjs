import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
const pageSource = await formSource(
  ["job-match", "source/content/shared/answer-ui.js", "manual-answer"],
  {
    doubles: {
      "source/content/shared/dom-controls.js": [
        "jobsFindAllXPath",
        "jobsFindXPath",
      ],
      "job-match": ["JobsJobMatch"],
    },
  },
);

const parentQuestion = "Which access category applies to you?";
const prompt =
  'If you selected "A protected Individual" OR "Other" to the above question, please explain further.';
const item = (label, control) =>
  `<li class="application-question custom-question"><div><div class="application-label"><div class="text">${label}</div></div><div class="application-field">${control}</div></div></li>`;
const radios = (options) =>
  options
    .map(
      (value, index) =>
        `<label><input type="radio" name="access" value="${index}" required><span>${value}</span></label>`,
    )
    .join("");

async function fixture(
  t,
  {
    question = prompt,
    options = ["Another category", "A protected individual", "Other"],
    separateCard = false,
    greenhouse = false,
    person = false,
  } = {},
) {
  const parent = item(parentQuestion, radios(options));
  const child = item(question, '<textarea name="explanation"></textarea>');
  const form = greenhouse
    ? '<label for="question_parent">Which category?</label><select id="question_parent"><option value="">Select...</option><option>Other</option><option>Standard</option></select><label for="question_explain">If other, please explain</label><textarea id="question_explain"></textarea>'
    : `<section data-qa="additional-cards"><ul>${parent}${separateCard ? '</ul></section><section data-qa="additional-cards"><ul>' : ""}${child}</ul></section>`;
  const dom = new JSDOM(
    `<form>${form}<label>Private unrelated field<input type="password" value="unrelated-secret"></label><label>Contact email<input type="email" value="unrelated@example.test"></label></form>`,
    {
      url: greenhouse
        ? "https://job-boards.greenhouse.io/fixture/jobs/1"
        : "https://jobs.lever.co/fixture/role/apply",
      runScripts: "outside-only",
    },
  );
  t.after(() => dom.window.close());
  const w = dom.window,
    doc = w.document,
    ports = [],
    saved = [],
    traces = [];
  const node = doc.querySelector("textarea");
  const actualPrompt = greenhouse ? "If other, please explain" : question;
  w.JobsDiagnostics = { note() {}, trace: (node, trace) => traces.push(trace) };
  w.chrome = {
    runtime: {
      connect() {
        const port = {
          onMessage: {
            addListener: (fn) => {
              port.receive = fn;
            },
          },
          onDisconnect: {
            addListener: (fn) => {
              port.lost = fn;
            },
          },
          postMessage: (message) => {
            port.request = message;
          },
          disconnect: () => {
            port.disconnected = true;
          },
        };
        ports.push(port);
        return port;
      },
    },
  };
  w.eval(pageSource);
  if (person) {
    w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
    w.JobsJobMatch = {
      companyFromKey: () => "fixture-company",
      key: () => JSON.stringify(["lever", "fixture", "1"]),
    };
  }
  w.JobsAnswerMemory.start(doc, true, (rows) => saved.push(...rows));
  w.jobsFindAllXPath = () => [node];
  w.jobsFindXPath = () => ({ textContent: actualPrompt });

  let invalidate;
  await w.jobsMountManualAnswerControls(
    {
      onInvalidated: (fn) => {
        invalidate = fn;
      },
    },
    [["textarea", "label"]],
  );
  const button = doc.querySelector("button"),
    status = doc.querySelector('[role="status"]');
  const select = (label, event = true) => {
    let target;
    if (greenhouse) {
      target = doc.querySelector("select");
      target.value = label;
    } else {
      const inputs = [...doc.querySelectorAll('[name="access"]')];
      inputs.forEach((input) => {
        input.checked = options[Number(input.value)] === label;
      });
      target = inputs.find((input) => input.checked) || inputs[0];
    }
    if (event) target.dispatchEvent(new w.Event("change", { bubbles: true }));
  };
  return {
    w,
    doc,
    node,
    ports,
    saved,
    traces,
    button,
    status,
    select,
    invalidate,
  };
}

// The person's own trusted events, delivered to a fresh memory session.
function personEvents(h) {
  const handlers = {};
  const add = h.doc.addEventListener.bind(h.doc);
  h.doc.addEventListener = (type, listener, ...rest) => {
    handlers[type] = listener;
    return add(type, listener, ...rest);
  };
  h.w.JobsAnswerMemory.start(h.doc, true, (rows) => h.saved.push(...rows));
  return (type, target) =>
    handlers[type]({
      type,
      isTrusted: true,
      target,
      composedPath: () => [target],
    });
}
async function generate(h, text) {
  h.select("Other");
  h.button.click();
  await h.ports.at(-1).receive({ type: "STREAM_UPDATE", text });
  await h.ports.at(-1).receive({ type: "STREAM_END", source: "suggestion" });
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
}
const draft = "A fixture explanation the person has not read yet.";

for (const everywhere of [false, true])
  test(`a generated answer is saved ${everywhere ? "for all companies once the person continues the page they have seen" : "without a global scope by default"}`, async (t) => {
    const h = await fixture(t, { person: true }),
      choice = h.doc.querySelectorAll("button")[1],
      person = personEvents(h),
      next = h.doc.createElement("button");
    next.textContent = "Next";
    h.doc.querySelector("form").append(next);
    assert.equal(choice.getAttribute("aria-pressed"), "false");
    assert.equal(choice.textContent, "以后所有公司都这样答");
    choice.onclick({ isTrusted: false });
    assert.equal(choice.getAttribute("aria-pressed"), "false");
    if (everywhere) {
      choice.onclick({ isTrusted: true });
      assert.equal(choice.getAttribute("aria-pressed"), "true");
    }
    await generate(h, draft);
    // The unread draft is this company's answer only.
    assert.deepEqual(
      h.saved.map(({ scope, via }) => ({ scope, via })),
      [{ scope: undefined, via: "generated" }],
    );
    assert.match(
      h.status.textContent,
      everywhere ? /点下一步后存为所有公司通用/ : /^已生成，请检查答案$/,
    );
    // Leaving the page unconfirmed saves nothing for all companies.
    h.w.dispatchEvent(new h.w.Event("pagehide"));
    await new Promise(setImmediate);
    assert.equal(h.saved.length, 1);
    person("click", next);
    await new Promise(setImmediate);
    assert.deepEqual(
      h.saved
        .slice(1)
        .map(({ scope, via, response }) => ({ scope, via, response })),
      everywhere
        ? [{ scope: "global", via: "generated", response: draft }]
        : [],
    );
  });

test("an all-companies answer edited and then cleared on the page saves nothing for all companies", async (t) => {
  // Regression: the held choice's capture skipped dropping the value an
  // earlier edit had queued, so text the person removed was saved.
  const h = await fixture(t, { person: true }),
    choice = h.doc.querySelectorAll("button")[1],
    person = personEvents(h);
  choice.onclick({ isTrusted: true });
  await generate(h, draft);
  h.node.value = draft + " Edited";
  person("input", h.node);
  h.node.value = "D";
  person("input", h.node);
  h.node.value = "";
  person("input", h.node);
  person("focusout", h.node);
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert.deepEqual(
    h.saved.filter((row) => row.scope === "global"),
    [],
    "nothing on the page is saved for all companies",
  );
  // The choice stays for the person's next answer.
  h.node.value = "The person's new explanation.";
  person("input", h.node);
  person("focusout", h.node);
  await new Promise(setImmediate);
  assert.deepEqual(
    h.saved.filter((row) => row.scope === "global").map((row) => row.response),
    ["The person's new explanation."],
  );
});

test("a follow-up cannot borrow a radio answer from another Lever card", async (t) => {
  const h = await fixture(t, { separateCard: true });
  h.select("Other");
  h.button.click();
  assert.equal(h.ports.length, 0);
  assert.match(h.status.textContent, /先完成关联问题/);
});

test("parent edits cancel partial answers immediately and late responses cannot restore them", async (t) => {
  for (const event of [true, false]) {
    const h = await fixture(t);
    h.node.value = "Original";
    h.select("Other");
    h.button.click();
    const port = h.ports[0];
    await port.receive({ type: "STREAM_UPDATE", text: "Partial old answer" });
    h.select("A protected individual", event);
    await port.receive({ type: "STREAM_END", source: "suggestion" });
    await port.receive({ type: "STREAM_UPDATE", text: "Late answer" });
    assert.equal(h.node.value, "Original");
    assert.equal(h.saved.length, 0);
    assert.match(h.status.textContent, /关联答案已变化/);
    assert(port.disconnected);
  }
});

test("user corrections survive a parent change, whether generation is pending or complete", async (t) => {
  for (const finished of [false, true]) {
    const h = await fixture(t);
    h.select("Other");
    h.button.click();
    const port = h.ports[0];
    await port.receive({ type: "STREAM_UPDATE", text: "Generated draft" });
    if (finished) await port.receive({ type: "STREAM_END", source: "profile" });
    h.node.value = "My edited explanation";
    h.node.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    h.select("Another category");
    await port.receive({ type: "STREAM_END", source: "suggestion" });
    assert.equal(h.node.value, "My edited explanation");
  }
});
