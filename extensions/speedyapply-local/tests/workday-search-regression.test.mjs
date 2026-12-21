import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { formSource } from "./helpers/fixture.mjs";

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(["source/content/adapters/workday.js"]);

function fixture({
  major = false,
  source = false,
  delayedShell = false,
  resetOnOpen = false,
  stale = false,
  responseDelay = 20,
  unmarked = false,
  commitDelay = 0,
  minimizeOnEscape = false,
  labels = ["Python Programming", "Python Scripting"],
} = {}) {
  const single = major || source;
  const field = source ? "source" : major ? "fieldOfStudy" : "skills";
  const dom = new JSDOM(
    '<div id="field" data-automation-id="formField-' +
      field +
      '"><label for="prompt-input">' +
      (source ? "How Did You Hear About Us?" : "Question") +
      '</label><div data-automation-id="multiSelectContainer"><input id="prompt-input" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="prompt"><ul data-automation-id="selectedItemList"></ul></div></div>',
    {
      url: "https://fixture.myworkdayjobs.com/apply",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document,
    input = doc.querySelector("input"),
    trace = [],
    timeouts = [];
  w.eval(pageSource);
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = async (read, options = {}) => {
    const result = await until(read, { ...options, timeout: 180 });
    if (result === null) timeouts.push(options.timeout ?? "unbounded");
    return result;
  };
  // The fixture supplies only the website response; the prompt is written
  // through the binding the adapters declare.

  let host;
  function list(names, isSearch, fresh) {
    const group = doc.createElement("div");
    if (!unmarked)
      group.setAttribute("data-uxi-multiselectlist-issearch", String(isSearch));
    group.innerHTML =
      '<div data-automation-id="activeListContainer"><div role="presentation"></div></div>';
    const presentation = group.querySelector('[role="presentation"]');
    for (const name of names) {
      const option = doc.createElement("div");
      option.setAttribute("role", "option");
      option.innerHTML =
        '<div><input type="' +
        (single ? "radio" : "checkbox") +
        '"></div><div data-automation-id="promptOption"></div>';
      option.lastElementChild.textContent = name;
      const commit = () => {
        trace.push((fresh ? "selected:" : "stale:") + name);
        if (!fresh) return;
        const pill = doc.createElement("li");
        pill.setAttribute("data-automation-id", "menuItem");
        pill.innerHTML =
          '<div data-automation-id="selectedItem"><p data-automation-id="promptOption"></p></div>';
        pill.querySelector("p").textContent = name;
        if (single) doc.querySelector("ul").replaceChildren(pill);
        else doc.querySelector("ul").append(pill);
        input.value = "";
        host.remove();
      };
      option.querySelector("input").onclick = () =>
        commitDelay ? w.setTimeout(commit, commitDelay) : commit();
      presentation.append(option);
    }
    return group;
  }
  input.onclick = () => {
    if (host?.isConnected) return;
    host = doc.createElement("div");
    host.setAttribute("data-associated-widget", "prompt");
    host.setAttribute("data-automation-id", "responsiveMonikerPrompt");
    doc.body.append(host);
    if (resetOnOpen === "early")
      w.setTimeout(() => {
        input.value = "";
      }, 0);
    if (delayedShell) {
      host.setAttribute("aria-busy", "true");
      w.setTimeout(() => {
        if (resetOnOpen) input.value = "";
        host.removeAttribute("aria-busy");
        host.append(list(["Accounting"], false, false));
        trace.push("list-ready");
      }, 25);
    } else host.append(list(stale ? labels : ["Accounting"], stale, false));
  };
  input.onkeydown = (event) => {
    if (event.key === "Escape") {
      if (minimizeOnEscape && host?.isConnected) {
        // Workday keeps a zero-height automation node while the input remains
        // focused. Enter starts the next search; no list exists before it.
        host.replaceChildren();
        host.setAttribute("data-automation-mode", "reactminimized");
        host.style.height = "0px";
      } else host?.remove();
      return;
    }
    if (event.key !== "Enter") return;
    if (
      !host?.querySelector('[role="presentation"]') &&
      host?.getAttribute("data-automation-mode") !== "reactminimized"
    ) {
      trace.push("early-enter");
      return;
    }
    trace.push("search:" + input.value);
    const results = typeof labels === "function" ? labels(input.value) : labels;
    const destination = host;
    w.setTimeout(() => {
      if (destination.isConnected) {
        destination.removeAttribute("data-automation-mode");
        destination.style.removeProperty("height");
        destination.replaceChildren(list(results, true, true));
        trace.push("results-ready");
      }
    }, responseDelay);
  };
  const choose = (answer) =>
    w.JobsFormPipeline.bind([
      {
        name: "prompt",
        find: () => input,
        answer:
          typeof answer === "object"
            ? answer
            : w.JobsProfileAnswers.literalSpec("known-answer", answer),
      },
    ]).then((results) => results[0]);
  return {
    w,
    input,
    trace,
    timeouts,
    choose,
    values: () => [...doc.querySelectorAll("ul p")].map((n) => n.textContent),
    close: () => w.close(),
  };
}

test("identical recruiting sources commit one selection through autofill and review", async (t) => {
  for (const origin of ["autofill", "review"]) {
    await t.test(origin, async () => {
      const h = fixture({
        source: true,
        labels: ["LinkedIn", "LinkedIn"],
        commitDelay: 20,
      });
      try {
        if (origin === "autofill") {
          assert(
            await h.w.workdayFillPriorEmploymentAndSource({
              applicationData: { defaultSource: "LinkedIn" },
            }),
          );
        } else {
          const root = h.w.document.getElementById("field");
          const result = await h.w.JobsFormPipeline.write(
            h.input,
            { value: "LinkedIn" },
            {
              ledger: h.w.JobsFormPipeline.ledger(root),
              source: "review-card",
              decider: "user",
              replace: true,
            },
          );
          assert.equal(result.ok, true, result.reason);
        }
        assert.deepEqual(h.values(), ["LinkedIn"]);
        assert.deepEqual(
          h.trace.filter((item) => item.startsWith("selected:")),
          ["selected:LinkedIn"],
        );
      } finally {
        h.close();
      }
    });
  }
});

test("the actual Skills loop does not mistake an existing JavaScript pill for Java", async () => {
  const h = fixture({ labels: (query) => [query] });
  try {
    await h.w.workdayFillSkills(["JavaScript", "Java", "Java"]);
    assert.deepEqual(h.values(), ["JavaScript", "Java"]);
    assert.equal(h.trace.filter((item) => item === "selected:Java").length, 1);
  } finally {
    h.close();
  }
});

test("a reused virtual list is rewound before searching its later windows", async () => {
  const h = fixture({ labels: ["Unrelated bottom result"] });
  const observer = new h.w.MutationObserver(() => {
    const list = h.w.document.querySelector(
      '[data-uxi-multiselectlist-issearch="true"] [data-automation-id="activeListContainer"]',
    );
    if (!list || list.dataset.virtualFixture) return;
    list.dataset.virtualFixture = "true";
    Object.defineProperties(list, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 400 },
    });
    list.scrollTop = 300;
    list.addEventListener("scroll", () => {
      if (list.scrollTop !== 0) return;
      h.w.queueMicrotask(() => {
        const option = list.querySelector('[role="option"]');
        option.lastElementChild.textContent = "SQL";
        option.querySelector("input").onclick = () => {
          h.w.document.querySelector("ul").innerHTML =
            '<li data-automation-id="menuItem"><div data-automation-id="selectedItem"><p>SQL</p></div></li>';
        };
      });
    });
  });
  observer.observe(h.w.document.body, { subtree: true, childList: true });
  try {
    assert(await h.choose("SQL"));
    assert.deepEqual(h.values(), ["SQL"]);
  } finally {
    observer.disconnect();
    h.close();
  }
});

test("cancellation during a deferred search preserves a manual value and never selects", async () => {
  const h = fixture({ labels: ["SQL"], responseDelay: 280 });
  let live = true;
  try {
    h.w.setTimeout(() => {
      live = false;
      h.input.value = "Manual query";
      h.w.document.dispatchEvent(new h.w.Event("visibilitychange"));
    }, 220);
    assert.equal(
      await chooseAnswer(h.input, "SQL", { canProceed: () => live }),
      null,
    );
    assert.equal(h.input.value, "Manual query");
    assert.deepEqual(h.values(), []);
    assert.equal(
      h.trace.filter((item) => item.startsWith("selected:")).length,
      0,
    );
  } finally {
    h.close();
  }
});

test("a persistent absent skill receives at most one recovery and keeps committed skills", async () => {
  const h = fixture({
    labels: (query) => (query === "Java" ? ["JavaScript"] : [query]),
  });
  try {
    assert.equal(await h.w.workdayFillSkills(["Java", "SQL", "SQL"]), null);
    assert.deepEqual(h.values(), ["SQL"]);
    assert.deepEqual(
      h.trace.filter((item) => item.startsWith("search:")),
      ["search:Java", "search:SQL", "search:Java"],
    );
  } finally {
    h.close();
  }
});

test("candidate evidence from a recycled virtual row cannot authorize its new label", async () => {
  const h = fixture({ labels: ["SQL"] });
  let clicks = 0;
  const observer = new h.w.MutationObserver(() => {
    const list = h.w.document.querySelector(
      '[data-uxi-multiselectlist-issearch="true"] [data-automation-id="activeListContainer"]',
    );
    if (!list || list.dataset.virtualFixture) return;
    list.dataset.virtualFixture = "true";
    Object.defineProperties(list, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 180 },
    });
    list.addEventListener("scroll", () =>
      h.w.queueMicrotask(() => {
        const option = list.querySelector('[role="option"]');
        option.lastElementChild.textContent = "Python";
        option.querySelector("input").onclick = () => clicks++;
      }),
    );
  });
  observer.observe(h.w.document.body, { subtree: true, childList: true });
  try {
    assert.equal(
      await h.choose({
        tiers: [["SQL"]],
        select: (labels) =>
          labels.includes("SQL") && labels.includes("Python") ? "SQL" : null,
      }),
      null,
    );
    assert.equal(clicks, 0);
    assert.deepEqual(h.values(), []);
  } finally {
    observer.disconnect();
    h.close();
  }
});
