import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const modules = await Promise.all(
  ["control-fields", "answer-memory", "manual-answer"].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);
const ui = await readModule(
  new URL("../source/content/shared/answer-ui.js", import.meta.url),
  "utf8",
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
  modules.forEach((code) => w.eval(code));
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
  w.eval(ui);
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

test("manual generation sends the current parent label and selected option, without unrelated fields", async (t) => {
  for (const selection of ["Other", "A protected individual"]) {
    const h = await fixture(t);
    h.select(selection);
    h.button.click();
    const request = h.ports[0].request;
    const context = JSON.parse(request.additionalContext);
    assert.equal(context.formDependency.parentQuestion, parentQuestion);
    assert.equal(context.formDependency.parentAnswer, selection);
    assert.equal(context.formDependency.active, true);
    assert.equal(context.contextKind, "untrusted_form_state");
    assert(request.prompt.includes(parentQuestion));
    assert(request.prompt.endsWith(prompt));
    assert(!JSON.stringify(request).includes("unrelated"));
    await h.ports[0].receive({
      type: "STREAM_UPDATE",
      text: "A fixture explanation supported by the selected Profile.",
    });
    await h.ports[0].receive({ type: "STREAM_END", source: "profile" });
    assert.match(h.node.value, /fixture explanation/);
    assert.equal(h.saved.length, 0);
    assert(
      h.traces.some(
        (trace) => trace.decider === "user" && trace.result === "decided",
      ),
    );
    assert.match(h.status.textContent, /已生成/);
  }
});

test("the generation button leaves a restricted question and existing text alone", async (t) => {
  const h = await fixture(t, {
    question: "Explain your experience. Please do not use AI in your answer.",
  });
  h.node.value = "My own answer";
  h.button.click();
  assert.equal(h.ports.length, 0);
  assert.equal(h.node.value, "My own answer");
  assert.match(h.status.textContent, /独立作答/);
});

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

test("the person's correction of a generated answer is the answer saved for all companies", async (t) => {
  // Regression: the unread draft was saved for all companies at once and the
  // person's correction became only this company's exception.
  const h = await fixture(t, { person: true }),
    choice = h.doc.querySelectorAll("button")[1],
    person = personEvents(h);
  choice.onclick({ isTrusted: true });
  await generate(h, draft);
  const corrected = "The person's corrected explanation.";
  h.node.value = corrected;
  person("input", h.node);
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert.deepEqual(
    h.saved.map(({ scope, response }) => ({ scope, response })),
    [
      { scope: undefined, response: draft },
      { scope: "global", response: corrected },
    ],
  );
  // Later edits keep updating the all-companies answer.
  h.node.value = corrected + " Updated.";
  person("input", h.node);
  person("focusout", h.node);
  await new Promise(setImmediate);
  assert.deepEqual(
    h.saved.slice(2).map(({ scope, response }) => ({ scope, response })),
    [{ scope: "global", response: corrected + " Updated." }],
  );
  // Withdrawing the choice now names the saved answer the website holds.
  choice.onclick({ isTrusted: true });
  assert.match(h.status.textContent, /网站「答过的题」删除/);
});

test("withdrawing 以后所有公司都这样答 before the person saw the answer saves nothing for all companies", async (t) => {
  const h = await fixture(t, { person: true }),
    choice = h.doc.querySelectorAll("button")[1],
    person = personEvents(h);
  choice.onclick({ isTrusted: true });
  await generate(h, draft);
  choice.onclick({ isTrusted: true });
  assert.equal(h.status.textContent, "已改为只用于本公司");
  person("focusout", h.node);
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert(h.saved.every((row) => row.scope === undefined));
});

for (const ending of ["cancelled", "failed"])
  test(`withdrawing 以后所有公司都这样答 after a ${ending} regeneration saves nothing for all companies`, async (t) => {
    // Regression: the regeneration dropped the field's saved generation, so
    // the page button showed the choice withdrawn while the earlier answer's
    // held choice still saved it for all companies on Next.
    const h = await fixture(t, { person: true }),
      choice = h.doc.querySelectorAll("button")[1],
      person = personEvents(h),
      next = h.doc.createElement("button");
    next.textContent = "Next";
    h.doc.querySelector("form").append(next);
    choice.onclick({ isTrusted: true });
    await generate(h, draft);
    assert.equal(h.w.JobsAnswerMemory.scopeOf(h.node), "global");
    h.button.click();
    if (ending === "cancelled") h.button.click();
    else
      await h.ports
        .at(-1)
        .receive({ type: "STREAM_ERROR", error: "fixture failure" });
    assert.equal(h.node.value, draft, "the earlier answer stays");
    assert.equal(
      choice.getAttribute("aria-pressed"),
      String(h.w.JobsAnswerMemory.scopeOf(h.node) === "global"),
      "the button shows the earlier answer's choice",
    );
    if (choice.getAttribute("aria-pressed") === "true")
      choice.onclick({ isTrusted: true });
    assert.equal(choice.getAttribute("aria-pressed"), "false");
    assert.equal(h.w.JobsAnswerMemory.scopeOf(h.node), "");
    person("click", next);
    h.w.JobsAnswerMemory.flush();
    await new Promise(setImmediate);
    assert.deepEqual(
      h.saved.filter((row) => row.scope === "global"),
      [],
      "nothing is saved for all companies",
    );
  });

test("the page's latest 以后所有公司都这样答 choice for a field under review is the one its confirmation saves", async (t) => {
  // Regression: a review entry from an earlier card answer kept its own scope
  // through a generation on the page, so confirming dropped the page's held
  // choice (or saved a withdrawn one).
  const generated = "A fixture explanation generated on the page.";
  for (const [card, page, expected] of [
    [undefined, true, [generated]],
    ["global", false, []],
  ]) {
    const h = await fixture(t, { person: true }),
      choice = h.doc.querySelectorAll("button")[1];
    // The person answered this field on the review card (ai-review write).
    h.node.value = "The person's card answer.";
    h.w.JobsAnswerMemory.remember(prompt, h.node, {
      requireReview: true,
      learn: true,
      origin: "person",
      scope: card,
      via: "review",
    });
    assert.equal(h.w.JobsAnswerMemory.scopeOf(h.node), card ? "global" : "");
    if (page) choice.onclick({ isTrusted: true });
    await generate(h, generated);
    assert.equal(h.w.JobsAnswerMemory.scopeOf(h.node), page ? "global" : "");
    // The person confirms the page in the console or on the card.
    h.w.JobsAnswerMemory.confirmReview([h.node]);
    h.w.JobsAnswerMemory.flush();
    await new Promise(setImmediate);
    assert.deepEqual(
      h.saved
        .filter((row) => row.scope === "global")
        .map((row) => row.response),
      expected,
    );
  }
});

test("a choice beside 生成回答 withdrawn on the review card or in the console shows on the page and holds for the next generation", async (t) => {
  // Regression: the page button kept showing the withdrawn choice and its
  // promise, the next generation held it again, and the edited answer stayed
  // only in the all-companies row.
  const h = await fixture(t, { person: true }),
    choice = h.doc.querySelectorAll("button")[1],
    person = personEvents(h);
  choice.onclick({ isTrusted: true });
  await generate(h, draft);
  h.node.value = "Edited by the person";
  person("input", h.node);
  person("focusout", h.node);
  await new Promise(setImmediate);
  assert.equal(h.w.JobsAnswerMemory.scopeOf(h.node), "global");
  // The card's and the console's withdrawal (ai-review.js write).
  assert.deepEqual(
    { ...h.w.JobsAnswerMemory.withdrawGlobal(h.node) },
    { hadGlobal: true },
  );
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert.deepEqual(
    [h.saved.at(-1).scope, h.saved.at(-1).response],
    [undefined, "Edited by the person"],
    "the current answer is this company's again",
  );
  assert.equal(choice.getAttribute("aria-pressed"), "false");
  assert.equal(choice.textContent, "以后所有公司都这样答");
  // The answer already saved for all companies stays on the website.
  assert.match(h.status.textContent, /网站「答过的题」删除/);
  // The next generation follows the withdrawn choice.
  const count = h.saved.length;
  await generate(h, "A second generated explanation.");
  assert.equal(h.w.JobsAnswerMemory.scopeOf(h.node), "");
  h.node.value = "A second edit.";
  person("input", h.node);
  person("focusout", h.node);
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert(h.saved.slice(count).every((row) => row.scope === undefined));
  // A choice the card makes for the generated answer shows here too.
  h.w.JobsAnswerMemory.remember(prompt, h.node, {
    requireReview: true,
    learn: true,
    origin: "person",
    scope: "global",
    via: "review",
  });
  assert.equal(choice.getAttribute("aria-pressed"), "true");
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

test("choosing 以后所有公司都这样答 after a saved generation saves that answer again for all companies", async (t) => {
  const h = await fixture(t, { person: true }),
    choice = h.doc.querySelectorAll("button")[1];
  h.select("Other");
  h.button.click();
  await h.ports[0].receive({
    type: "STREAM_UPDATE",
    text: "A fixture explanation the person accepted.",
  });
  await h.ports[0].receive({ type: "STREAM_END", source: "suggestion" });
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert.equal(h.saved.length, 1);
  assert.equal(h.saved[0].scope, undefined);
  assert.equal(choice.disabled, false);
  choice.onclick({ isTrusted: true });
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert.equal(h.saved.length, 2);
  assert.equal(h.saved[1].scope, "global");
  assert.equal(h.saved[1].via, "generated");
  assert.equal(
    h.saved[1].response,
    "A fixture explanation the person accepted.",
  );
  assert.match(h.status.textContent, /所有公司通用/);
});

test("a generation that saves nothing leaves 以后所有公司都这样答 unavailable", async (t) => {
  const h = await fixture(t, { person: true }),
    choice = h.doc.querySelectorAll("button")[1];
  h.select("Other");
  h.button.click();
  await h.ports[0].receive({
    type: "STREAM_UPDATE",
    text: "A fixture explanation from recorded facts.",
  });
  await h.ports[0].receive({ type: "STREAM_END", source: "profile" });
  h.w.JobsAnswerMemory.flush();
  await new Promise(setImmediate);
  assert.equal(h.saved.length, 0);
  assert.equal(choice.disabled, true);
  assert.equal(h.w.JobsManualAnswer.rescope(h.node, "global"), false);
  assert.equal(h.saved.length, 0);
});

test("inapplicable or unanswered parents do not request a fabricated follow-up or erase existing text", async (t) => {
  for (const selection of ["Another category", ""]) {
    const h = await fixture(t);
    h.node.value = "Prior user text";
    h.select(selection);
    h.button.click();
    assert.equal(h.ports.length, 0);
    assert.equal(h.node.value, "Prior user text");
    assert.match(
      h.status.textContent,
      selection ? /无需生成/ : /先完成关联问题/,
    );
    assert.equal(h.button.textContent, "生成回答");
  }
});

test("a follow-up cannot borrow a radio answer from another Lever card", async (t) => {
  const h = await fixture(t, { separateCard: true });
  h.select("Other");
  h.button.click();
  assert.equal(h.ports.length, 0);
  assert.match(h.status.textContent, /先完成关联问题/);
});

test("quoted and Yes/No alternatives use committed values, while unmatched option wording stays unresolved", async (t) => {
  for (const [question, options, selected, requests] of [
    ["If yes, please explain.", ["Yes", "No"], "Yes", 1],
    ["If no, please explain.", ["Yes", "No"], "Yes", 0],
    [
      'If "Conference" or "Other," please provide details:',
      ["Conference", "Other"],
      "Conference",
      1,
    ],
    [
      'If "Conference" or "Other", please provide details:',
      ["Conference", "Other"],
      "Other",
      1,
    ],
    [
      "If you selected “Other” please share details.",
      ["Standard", "Other"],
      "Other",
      1,
    ],
    ["If yes, please explain.", ["Standard", "Other"], "Other", 0],
  ]) {
    const h = await fixture(t, { question, options });
    h.select(selected);
    h.button.click();
    assert.equal(h.ports.length, requests, question);
  }
});

test("the shared manual path also uses existing Greenhouse dependency descriptions", async (t) => {
  const h = await fixture(t, { greenhouse: true });
  h.select("Other");
  h.button.click();
  assert.equal(
    JSON.parse(h.ports[0].request.additionalContext).formDependency
      .parentAnswer,
    "Other",
  );
  h.select("Standard");
  await h.ports[0].receive({ type: "STREAM_UPDATE", text: "Stale answer" });
  assert.equal(h.node.value, "");
  assert(h.ports[0].disconnected);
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

test("a parent change after completion withdraws only generated text and permits fresh generation", async (t) => {
  const h = await fixture(t);
  h.select("Other");
  h.button.click();
  const port = h.ports[0];
  await port.receive({
    type: "STREAM_UPDATE",
    text: "Old completed explanation",
  });
  await port.receive({ type: "STREAM_END", source: "profile" });
  h.select("A protected individual");
  assert.equal(h.node.value, "");
  assert.equal(h.node.hasAttribute("data-jobs-answer-source"), false);
  assert.equal(
    h.w.JobsFormPipeline.ledgerFor(h.node.form).peek(h.node).state,
    "abstained",
  );
  assert.match(h.status.textContent, /关联答案已变化/);
  h.button.click();
  assert.equal(h.ports.length, 2);
  assert.equal(
    JSON.parse(h.ports[1].request.additionalContext).formDependency
      .parentAnswer,
    "A protected individual",
  );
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

test("dependency changes during final blur cannot complete or learn the obsolete answer", async (t) => {
  const h = await fixture(t);
  h.select("Other");
  h.button.click();
  const port = h.ports[0];
  await port.receive({ type: "STREAM_UPDATE", text: "Old draft" });
  h.node.addEventListener("blur", () => h.select("Another category"), {
    once: true,
  });
  await port.receive({ type: "STREAM_END", source: "suggestion" });
  assert.equal(h.node.value, "");
  assert.equal(h.saved.length, 0);
  assert.match(h.status.textContent, /关联答案已变化/);
});

test("removing or invalidating a completed form releases its dependency watcher", async (t) => {
  const h = await fixture(t);
  h.select("Other");
  h.button.click();
  await h.ports[0].receive({ type: "STREAM_UPDATE", text: "Finished" });
  await h.ports[0].receive({ type: "STREAM_END", source: "profile" });
  h.invalidate();
  h.select("Another category");
  assert.equal(h.node.value, "Finished");
});

test("ordinary and hypothetical essays do not collect unrelated choices", async (t) => {
  for (const question of [
    "Why this team?",
    "If you could build anything, what would it be?",
  ]) {
    const h = await fixture(t, { question });
    h.select("Other");
    h.button.click();
    assert.equal(h.ports[0].request.additionalContext, "");
    assert.equal(h.ports[0].request.prompt, question);
  }
});

test("parent re-render invalidates stale output but unrelated edits do not", async (t) => {
  const h = await fixture(t);
  h.select("Other");
  h.button.click();
  const port = h.ports[0];
  const unrelated = h.doc.querySelector('[type="email"]');
  unrelated.value = "changed@example.test";
  unrelated.dispatchEvent(new h.w.Event("input", { bubbles: true }));
  assert.equal(port.disconnected, undefined);
  await port.receive({ type: "STREAM_UPDATE", text: "Partial" });
  const parent = h.doc.querySelector("li.application-question");
  parent.replaceWith(parent.cloneNode(true));
  h.select("Another category", false);
  await new Promise((resolve) => h.w.setTimeout(resolve, 0));
  assert.equal(h.node.value, "");
  assert(port.disconnected);
  assert.match(h.status.textContent, /关联答案已变化/);
});
