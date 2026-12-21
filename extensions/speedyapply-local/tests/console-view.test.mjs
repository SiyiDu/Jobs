import { supportView } from "./helpers/native-package.mjs";
import { Script } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

// The real answer console, mounted in a container that is not the page's own
// root, driven by synthetic tabs through a fake extension API.
const bundle = (
  await build({
    stdin: {
      contents:
        'import React from "react"; import {createRoot} from "react-dom/client"; import {ConsoleApp} from "./src/custom/console.jsx"; window.mountConsole = () => { const root = createRoot(document.getElementById("console-test")); root.render(React.createElement(ConsoleApp)); return () => root.unmount(); };',
      resolveDir: new URL("../", import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  })
).outputFiles[0].text;

const script = new Script(bundle);
async function until(check) {
  for (let i = 0; i < 150 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert(check(), "the console did not update");
}

function mountConsole(t, review = {}) {
  const dom = new JSDOM('<div id="console-test"></div>', {
    url: "chrome-extension://jobs/console.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const doc = w.document;
  const page = {
    tabId: 1,
    windowId: 1,
    url: "https://fixture.test/job/1",
    jobTitle: "Synthetic role",
    company: "Fixture",
    profileId: "p1",
    operator: "person",
    status: { id: "s1", phase: "ai-review" },
    reviewPending: true,
    review: {
      id: "r1",
      documentId: "d1",
      data: {
        id: "r1",
        canConfirm: true,
        action: "submit",
        items: [
          {
            id: "0",
            fieldId: "f0",
            question: "Work onsite?",
            answer: "Yes",
            reviewState: "ready",
          },
        ],
        ...review,
      },
    },
  };
  const confirmations = [];
  const answers = [];
  const event = { addListener() {}, removeListener() {} };
  w.chrome = {
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: event,
      sendMessage: async (message) => {
        if (message.type === "jobs:console-read")
          return { data: { tabs: [page] } };
        if (
          message.type === "jobs:review-action" &&
          message.action === "answer"
        )
          answers.push(structuredClone(message.payload));
        if (
          message.type === "jobs:review-action" &&
          message.action === "confirm"
        )
          confirmations.push(structuredClone(message.payload));
        return { ok: true };
      },
    },
    tabs: { onRemoved: event, onUpdated: event },
  };
  supportView(w);
  script.runInContext(dom.getInternalVMContext());
  const unmount = w.mountConsole();
  t.after(() => {
    unmount();
    w.close();
  });
  function press(target, key) {
    for (const type of ["keydown", "keyup"])
      target.dispatchEvent(
        new w.KeyboardEvent(type, { key, bubbles: true, cancelable: true }),
      );
  }
  const submit = () => doc.querySelector(".console-card-footer button");
  return { doc, press, submit, confirmations, answers };
}

test("only an explicit click can confirm a submission in the answer console", async (t) => {
  const { doc, press, submit, confirmations } = mountConsole(t);
  await until(() => submit()?.textContent.includes("确认并提交"));
  press(doc.body, "Enter");
  await until(() =>
    doc
      .querySelector(".console-notice")
      ?.textContent.includes("手动提交请点击「确认并提交」"),
  );
  submit().focus();
  press(submit(), "Enter");
  press(submit(), " ");
  assert.equal(confirmations.length, 0);
  submit().click();
  await until(() => confirmations.length > 0);
  assert.deepEqual(confirmations, [{ action: "submit", keyboard: false }]);
});

test("console N/A waits for an unsaved scope on another answer and flushes it without accepting it", async (t) => {
  const { doc, answers, submit, confirmations } = mountConsole(t, {
    action: "next",
    advanceOnAnswer: true,
    items: ["Answer", ""].map((value, i) => ({
      id: String(i),
      fieldId: "f" + i,
      question: "Question " + i,
      answer: value,
      empty: !value,
      reviewState: "pending",
      editor: { kind: "text", value, valid: !!value, version: 1 },
    })),
  });
  const heads = () => doc.querySelectorAll(".console-question-head");
  await until(() => heads().length === 2);
  if (heads()[0].getAttribute("aria-expanded") !== "true") heads()[0].click();
  const toggle = () =>
    doc.querySelector('.console-scope input[type="checkbox"]');
  await until(toggle);
  toggle().click();
  await until(() => toggle().checked);
  heads()[1].click();
  const shortcut = () =>
    [...doc.querySelectorAll("button")].find((b) => b.textContent === "N/A");
  await until(shortcut);
  shortcut().click();
  await new Promise(setImmediate);
  await until(() => answers.length === 1 && !submit().disabled);
  assert.deepEqual(answers[0], { value: "N/A", version: 1 });
  submit().click();
  await until(() => confirmations.length === 1);
  assert.deepEqual(answers[1], {
    value: "Answer",
    version: 1,
    scope: "global",
    scopeOnly: true,
    acceptCurrent: true,
  });
});
