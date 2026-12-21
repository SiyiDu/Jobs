import { installFormTransport } from "./helpers/question-types.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
const pageSource = await formSource([], {
  doubles: { "ai-review": ["JobsAIReview"], "page-state": ["pageFacts"] },
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a VPS failure before any fill reloads once; a continued page or a second failure does not", async () => {
  const failurePage =
    "<div><h2>Something went wrong</h2><p>Error Code: VPS|abe3be1e-c8f2-41ec-b14e-ff7b5bc12c08</p></div>";
  const open = (storage) => {
    const virtualConsole = new VirtualConsole(),
      reloads = [];
    virtualConsole.on("jsdomError", (error) => {
      if (/navigation/i.test(error.message)) reloads.push(error.message);
    });
    const dom = new JSDOM(
        "<main><button>Apply Manually</button><button>Save and Continue</button></main>",
        {
          url: "https://fixture.myworkdayjobs.com/en-US/job/apply/applyManually",
          runScripts: "outside-only",
          virtualConsole,
        },
      ),
      w = dom.window;
    for (const [key, value] of Object.entries(storage))
      w.sessionStorage.setItem(key, value);
    w.JobsAIReview = { pending: () => false };
    w.chrome ||= { runtime: {} };
    // Capture click listeners, including those registered while loading code.
    const clicks = [];
    const add = w.document.addEventListener.bind(w.document);
    w.document.addEventListener = (type, handler, ...rest) => {
      if (type === "click") clicks.push(handler);
      return add(type, handler, ...rest);
    };
    if (w.chrome.runtime.sendMessage) installFormTransport(w);
    w.eval(pageSource);
    const messages = [];
    w.JobsAutomatic.observe({
      getProfile: async () => ({}),
      setMessage: (value) => messages.push(value),
    });
    // A trusted click reaches every registered document listener.
    const press = (text) => {
      const target = [...w.document.querySelectorAll("button")].find(
        (button) => button.textContent === text,
      );
      for (const handler of clicks) handler({ isTrusted: true, target });
    };
    const fail = async () => {
      w.document.querySelector("main").innerHTML = failurePage;
      await delay(1200);
    };
    return { w, reloads, messages, press, fail };
  };
  const key = "jobs-site-error-reload:/en-US/job/apply/applyManually";
  // Opening the application is not form work: the failure reloads once.
  const first = open({});
  try {
    first.press("Apply Manually");
    await first.fail();
    assert.equal(first.messages.at(-1), "site-error");
    assert.equal(first.reloads.length, 1);
    assert.match(first.w.sessionStorage.getItem(key), /^VPS\|/);
  } finally {
    first.w.dispatchEvent(new first.w.Event("pagehide"));
    first.w.close();
  }
  // The same tab after that reload: a second failure stays on the page.
  const second = open({ [key]: "VPS|previous" });
  try {
    await second.fail();
    assert.equal(second.messages.at(-1), "site-error");
    assert.equal(second.reloads.length, 0);
  } finally {
    second.w.dispatchEvent(new second.w.Event("pagehide"));
    second.w.close();
  }
  // A continued step may hold unsaved work: never reload it.
  const continued = open({});
  try {
    continued.press("Save and Continue");
    await continued.fail();
    assert.equal(continued.messages.at(-1), "site-error");
    assert.equal(continued.reloads.length, 0);
    assert.equal(continued.w.sessionStorage.getItem(key), null);
  } finally {
    continued.w.dispatchEvent(new continued.w.Event("pagehide"));
    continued.w.close();
  }
});

test("post-navigation observation never retries Next or Submit or overrides a manual edit", async () => {
  for (const mode of ["submit", "next"]) {
    const dom = new JSDOM(
        '<main><label>Existing answer<input value="Keep"></label></main><button id="next">Continue</button>',
        {
          url: "https://fixture.myworkdayjobs.com/apply",
          runScripts: "outside-only",
        },
      ),
      w = dom.window,
      profile = { profileName: "Fixture" };
    w.chrome = {
      runtime: {
        sendMessage: async () => ({ data: { id: "fixture", profile } }),
      },
    };
    w.JobsAIReview = { pending: () => false };
    w.chrome ||= { runtime: {} };
    if (w.chrome.runtime.sendMessage) installFormTransport(w);
    w.eval(pageSource);
    w.JobsOperator.update({ mode: "person", epoch: "fixture" });
    const root = w.document.querySelector("main");
    w.pageFacts = { ...w.pageFacts, root: () => root };
    const wrapped = w.JobsAutomatic.observe({
      getProfile: async () => profile,
      setMessage: () => {},
    });
    let clicks = 0,
      resolved = 0;
    w.document.querySelector("#next").onclick = () => {
      clicks++;
      root.insertAdjacentHTML(
        "beforeend",
        `<label>Late choice ${clicks}<select required><option value="">Select One</option><option value="known">Fixture choice</option></select></label>`,
      );
    };
    try {
      await w.JobsAutomatic.advance({
        root,
        profile,
        action: mode === "submit" ? "submit" : "next",
        selector: "#next",
        setMessage: wrapped.setMessage,
        resolveAnswers: async () => {
          resolved++;
          return [{ index: 0, answer: "Fixture choice" }];
        },
      });
      root.querySelector("input").value = "Manual edit";
      await delay(600);
      assert.equal(clicks, 1, mode);
      assert.equal(resolved, 0, mode);
      assert.equal(root.querySelector("input").value, "Manual edit");
    } finally {
      w.dispatchEvent(new w.Event("pagehide"));
      w.close();
    }
  }
});
