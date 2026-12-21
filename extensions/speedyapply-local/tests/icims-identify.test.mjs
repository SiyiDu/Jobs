import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { storage } from "./helpers/account-memory.mjs";
import { signInAttempt } from "../src/custom/application-run.js";
import { bindAnswerEvidence } from "../src/custom/answer-proof.js";

const account = {
  accountEmail: "applicant@example.test",
  accountPassword: "synthetic-local-only",
};
const form = (label = "Next", extra = "") =>
  `<div class="iCIMS_LoginPage"><form id="enterEmailForm">
    <label>Email<input id="email" type="email" required></label>${extra}
    <input id="enterEmailSubmitButton" type="submit" value="${label}">
  </form></div>`;

async function identifyPage(
  t,
  { html = form(), store = storage(), frame = false, getProfile } = {},
) {
  const p = await adapterPage(t, {
    site: "icims",
    url:
      "https://fixture.icims.com/jobs/123/engineer/login" +
      (frame ? "?in_iframe=1" : ""),
    html,
  });
  const controller = new p.w.AbortController();
  p.w.jobsBindLifecycle(controller.signal);
  p.w.addEventListener("pagehide", () => controller.abort());
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
  };
  const messages = [];
  const send = async (message) => {
    messages.push(message);
    assert.equal(message.type, "jobs:sign-in-attempt");
    assert.equal(message.kind, "identify");
    assert(!JSON.stringify(message).includes(account.accountEmail));
    assert(!JSON.stringify(message).includes(account.accountPassword));
    return {
      data: await signInAttempt(
        message.documentUrl,
        message.action,
        message.kind,
        store,
        "application",
      ),
    };
  };
  p.w.chrome.runtime.sendMessage = send;
  p.w.jobsWaitForXPathNodes = (xpath) => {
    const node = p.w.jobsFindXPath(xpath);
    return node ? Promise.resolve([node]) : new Promise(() => {});
  };
  let work;
  const step = p.w.jobsAccountStep;
  p.w.jobsAccountStep = (options) => (work = step(options));
  let clicks = 0;
  p.doc.addEventListener("submit", (event) => {
    event.preventDefault();
    clicks++;
  });
  const run = async (autoNext = true, onPhase = () => {}) => {
    work = null;
    await p.w.icimsRunApplication({
      accountSettings: account,
      autofillSettings: { autoClickNextPage: autoNext },
      ctx,
      setMessage: (phase) => {
        p.phases.push(phase);
        onPhase(phase);
      },
      getProfile:
        getProfile || (() => assert.fail("email entry uses the local account")),
    });
    assert(work, "the real adapter enters the account step");
    await work;
  };
  return {
    ...p,
    run,
    controller,
    messages,
    send,
    get clicks() {
      return clicks;
    },
  };
}

for (const [scenario, savedAnswers, autoNext, phase] of [
  ["all authorized", [true, true], true, "awaiting-transition"],
  ["one unresolved", [true, null], true, "ai-review"],
  ["old negative answer", [false, true], true, "ai-review"],
  ["manual Next", [true, true], false, "ready-identify"],
]) {
  test(`iCIMS identify with two required consent checkboxes: ${scenario}`, async (t) => {
    const p = await identifyPage(t, {
      frame: true,
      html: form(
        "Next",
        '<label><input type="checkbox" id="accept_privacy" aria-required="true">I accept the Privacy Policy</label>' +
          '<div id="gdpr_legal_text">This notice covers how we process applicant data during recruiting.</div>' +
          '<label><input type="checkbox" id="accept_gdpr" aria-required="true">I acknowledge the applicant notice</label>',
      ),
    });
    const consents = [...p.doc.querySelectorAll('input[type="checkbox"]')];
    const button = p.doc.querySelector("#enterEmailSubmitButton");
    button.disabled = true;
    p.doc.querySelector("form").addEventListener("change", () => {
      button.disabled = !consents.every((consent) => consent.checked);
    });
    const questions = [];
    p.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:review-present") {
        // The account step can expose the consent editor, never a credential.
        assert(!JSON.stringify(message).includes(account.accountEmail));
        assert(!JSON.stringify(message).includes(account.accountPassword));
        return { ok: true };
      }
      if (message.type !== "jobs:account-consents") return p.send(message);
      assert(!JSON.stringify(message).includes(account.accountEmail));
      assert(!JSON.stringify(message).includes(account.accountPassword));
      const [field] = message.fields;
      const value = savedAnswers[questions.length];
      assert.equal(
        field.description,
        questions.length === 0
          ? "This notice covers how we process applicant data during recruiting."
          : "",
      );
      questions.push(field.question);
      const bound = { id: "fixture", lastSync: "v1" };
      const answer = {
        fieldId: field.fieldId,
        kind: value === null ? "unknown" : "answer",
        value,
        source: "saved",
        binding: { profileId: bound.id, profileVersion: bound.lastSync, field },
      };
      return { data: { answers: [bindAnswerEvidence(answer, field, bound)] } };
    };
    await p.run(autoNext);
    assert.deepEqual(questions, [
      "I accept the Privacy Policy",
      "I acknowledge the applicant notice",
    ]);
    assert.deepEqual(
      consents.map((consent) => consent.checked),
      savedAnswers.map((value) => value === true),
    );
    assert.equal(p.phases.at(-1), phase);
    const clicks = phase === "awaiting-transition" ? 1 : 0;
    assert.equal(p.messages.length, clicks);
    assert.equal(p.clicks, clicks);
    if (savedAnswers.some((value) => value !== true)) {
      const consent =
        consents[savedAnswers.findIndex((value) => value !== true)];
      const root = consent.form;
      const state = p.w.JobsAIReview.remoteState(root);
      assert.equal(state.items.length, 1);
      const { itemId, version } = state.items[0];
      const edited = await p.w.JobsAIReview.remoteAnswer(
        root,
        state.id,
        itemId,
        { version, value: true },
        () => true,
      );
      assert.equal(edited.ok, true, edited.error);
      assert.equal(consent.checked, true);
      assert.equal(p.clicks, 0);
      assert.equal(
        await p.w.JobsAIReview.remoteConfirm(root, state.id, () => true),
        true,
      );
      assert.equal(p.clicks, autoNext ? 1 : 0);
    }
    if (clicks) {
      await p.run();
      assert.equal(p.clicks, 1);
      assert.equal(questions.length, 2);
    }
  });
}

test("iCIMS identification rechecks the page after its asynchronous claim", async (t) => {
  for (const change of [
    (p) => p.controller.abort(),
    (p) => {
      p.doc.querySelector("#email").value = "person@example.test";
    },
    (p) => {
      p.doc.querySelector("#enterEmailSubmitButton").remove();
    },
    (p) => {
      p.doc.querySelector("#email").setCustomValidity("Invalid email");
    },
    (p) => {
      p.doc
        .querySelector("form")
        .insertAdjacentHTML("beforeend", invisibleCaptcha);
    },
  ]) {
    const p = await identifyPage(t);
    p.w.chrome.runtime.sendMessage = async (message) => {
      const result = await p.send(message);
      change(p);
      return result;
    };
    await p.run();
    assert.equal(p.clicks, 0);
  }
});

const invisibleCaptcha = '<div class="h-captcha" data-size="invisible"></div>';

test("iCIMS does not press Next on a URL that changed after the claim", async (t) => {
  const p = await identifyPage(t, { frame: true });
  p.w.chrome.runtime.sendMessage = async (message) => {
    const result = await p.send(message);
    p.w.history.replaceState(null, "", p.w.location.href + "&_sp=fixture");
    return result;
  };
  await p.run();

  assert.equal(p.messages.length, 1);
  assert.equal(p.clicks, 0);
  assert.equal(p.phases.at(-1), "ready-account");
});
