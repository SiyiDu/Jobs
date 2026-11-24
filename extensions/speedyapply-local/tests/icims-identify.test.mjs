import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { storage } from "./helpers/account-flow.mjs";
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

const splitPhone = `
  <div class="country-phone-group">
    <div class="country-code">
      <label for="countryCode">Phone Country Code</label>
      <div class="country-code iCIMS_InfoData">
        <input id="selectedCountryCode" name="countryCodeSelect" aria-hidden="true" style="display:none">
        <a id="dropdown" role="combobox" aria-expanded="false" aria-controls="dropdownOptions"
          aria-label="Country Code — Make a Selection —" aria-required="true" tabindex="0">
          <span class="dropdown-text"><span class="dropdown-placeholder">— Make a Selection —</span></span>
        </a>
        <div class="dropdown-container" id="dropdownOptions" hidden>
          <input id="countryCode" type="text">
          <ul id="dropdownResults" role="listbox" name="countryCodeSelect">
            <li role="option" dropdown-result="-1">— Make a Selection —</li>
            <li role="option" value="US" dropdown-result="US">(+1) United States</li>
            <li role="option" value="CA" dropdown-result="CA">(+1) Canada</li>
            <li role="option" value="CN" dropdown-result="CN">(+86) China</li>
          </ul>
        </div>
      </div>
    </div>
    <label for="phoneNumber">Number</label>
    <input id="phoneNumber" name="css_phoneNumber" type="text" autocomplete="tel-national">
  </div>`;
const contactProfile = {
  // The recorded dial code takes priority over the current address country.
  addressData: { country: "United States" },
  contactData: { phoneNumber: "+86 138-0013-8000", phoneCountryCode: "+86" },
};
function attachCountryPicker(p, { keepsValue = true } = {}) {
  const trigger = p.doc.querySelector("#dropdown");
  const popup = p.doc.querySelector("#dropdownOptions");
  const toggle = () =>
    p.w.requestAnimationFrame(() => {
      popup.hidden = !popup.hidden;
      trigger.setAttribute("aria-expanded", String(!popup.hidden));
    });
  trigger.addEventListener("click", toggle);
  for (const option of popup.querySelectorAll("li")) {
    option.addEventListener("click", () => {
      if (keepsValue)
        p.doc.querySelector("#selectedCountryCode").value =
          option.getAttribute("value") || "";
      trigger.querySelector(".dropdown-text").textContent = option.textContent;
      toggle();
    });
  }
}

test("iCIMS identify fills a committed country and national number before claiming Next", async (t) => {
  const p = await identifyPage(t, {
    frame: true,
    html: form("Next", splitPhone),
    getProfile: () => contactProfile,
  });
  attachCountryPicker(p);
  const country = p.doc.querySelector("#dropdown");
  const reader = p.w.JobsControlFields.create(p.doc);
  assert.equal(reader.field(country).public.filled, false);
  assert.equal(
    reader.field(p.doc.querySelector("#phoneNumber")).public.required,
    true,
  );
  p.w.chrome.runtime.sendMessage = (message) => {
    assert.equal(p.value("#selectedCountryCode"), "CN");
    assert.equal(p.value("#phoneNumber"), "13800138000");
    return p.send(message);
  };
  await p.run();
  assert.equal(p.clicks, 1);
  assert.equal(p.requests.length, 0);
  assert.equal(p.phases.at(-1), "awaiting-transition");
  assert.equal(p.w.JobsFormPipeline.outcome(country).by, "binding");
});

for (const scenario of [
  {
    name: "missing number",
    profile: { contactData: { phoneCountryCode: "+86" } },
  },
  {
    name: "ambiguous calling code",
    profile: {
      contactData: { phoneCountryCode: "+1", phoneNumber: "2025550142" },
    },
  },
  { name: "country selection discarded", keepsValue: false },
  { name: "number cleared while claiming Next", changeAtClaim: true },
  { name: "server rejected the identify form", error: true },
]) {
  test(`iCIMS identify holds Next when ${scenario.name}`, async (t) => {
    const banner = scenario.error
      ? '<div id="iCIMS_ErrorMessage_login">Country Code and Phone Number are required.</div>'
      : "";
    const p = await identifyPage(t, {
      html: banner + form("Next", splitPhone),
      getProfile: () => scenario.profile || contactProfile,
    });
    attachCountryPicker(p, scenario);
    if (scenario.changeAtClaim) {
      p.w.chrome.runtime.sendMessage = async (message) => {
        const result = await p.send(message);
        p.doc.querySelector("#phoneNumber").value = "";
        return result;
      };
    }
    await p.run();
    assert.equal(p.clicks, 0);
    assert.equal(p.messages.length, scenario.changeAtClaim ? 1 : 0);
    assert.equal(
      p.phases.at(-1),
      scenario.error ? "form-error" : "complete-required",
    );
  });
}

for (const scenario of [
  { name: "email Next", html: form() },
  {
    name: "iframe email Next with optional residency",
    frame: true,
    html: form(
      "Next",
      '<label><input id="residency" type="checkbox">Regional resident</label>',
    ),
  },
  {
    name: "privacy acknowledgement with optional phone",
    html: form(
      "I Acknowledge the Privacy Notice",
      '<select id="phone-country"><option value="">Choose a country code</option></select><input id="phone">',
    ),
  },
]) {
  test(`iCIMS ${scenario.name} advances once after filling email`, async (t) => {
    const p = await identifyPage(t, scenario);
    await p.run();
    assert.equal(p.value("#email"), account.accountEmail);
    assert.equal(p.clicks, 1);
    assert.equal(p.doc.querySelector("#residency")?.checked ?? false, false);
    assert.equal(p.value("#phone") || "", "");
    assert.equal(p.requests.length, 0);
    assert.equal(p.phases.at(-1), "awaiting-transition");
    // A same-URL re-render or another invocation cannot repeat the attempt.
    p.doc.body.innerHTML = scenario.html;
    await p.run();
    assert.equal(p.clicks, 1);
    assert.equal(p.phases.at(-1), "ready-account");
  });
}

for (const [scenario, savedValue, autoNext, clicks] of [
  ["authorized consent", true, true, 1],
  ["unresolved consent", null, true, 0],
  ["unresolved consent with manual Next", null, false, 0],
  ["saved negative consent", false, true, 0],
  ["manual Next", true, false, 0],
]) {
  test(`iCIMS identify with a required privacy checkbox: ${scenario}`, async (t) => {
    const p = await identifyPage(t, {
      frame: true,
      html: form(
        "Next",
        '<label><input type="checkbox" id="accept_privacy" aria-required="true">I accept the Privacy Policy</label>',
      ),
    });
    const consent = p.doc.querySelector("#accept_privacy");
    const button = p.doc.querySelector("#enterEmailSubmitButton");
    button.disabled = true;
    consent.addEventListener("change", () => {
      button.disabled = !consent.checked;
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
      questions.push(field.question);
      const bound = { id: "fixture", lastSync: "v1" };
      const answer = {
        fieldId: field.fieldId,
        kind: savedValue === null ? "unknown" : "answer",
        value: savedValue,
        binding: { profileId: bound.id, profileVersion: bound.lastSync, field },
      };
      return { data: { answers: [bindAnswerEvidence(answer, field, bound)] } };
    };
    await p.run(autoNext);
    assert.deepEqual(questions, ["I accept the Privacy Policy"]);
    assert.equal(consent.checked, savedValue === true);
    assert.equal(p.messages.length, clicks);
    assert.equal(p.clicks, clicks);
    if (savedValue !== true) {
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
      assert.equal(questions.length, 1);
    }
  });
}

test("iCIMS identification respects auto-next, existing email, native validation and declared controls", async (t) => {
  for (const scenario of [
    {
      name: "auto-next off",
      autoNext: false,
      phase: "ready-identify",
      setup: () => {},
    },
    {
      name: "another email",
      phase: "sign-in-yours",
      setup: (p) => {
        p.doc.querySelector("#email").value = "person@example.test";
      },
    },
    {
      name: "required field missing",
      phase: "ready-account",
      setup: (p) => {
        p.doc
          .querySelector("form")
          .insertAdjacentHTML(
            "beforeend",
            '<input required aria-label="Verification">',
          );
      },
    },
    {
      name: "disabled button",
      phase: "ready-account",
      setup: (p) => {
        p.doc.querySelector("#enterEmailSubmitButton").disabled = true;
      },
    },
    {
      name: "undeclared submit",
      phase: "ready-account",
      setup: (p) => {
        p.doc.querySelector("#enterEmailSubmitButton").id = "different-submit";
      },
    },
  ]) {
    await t.test(scenario.name, async (t) => {
      const p = await identifyPage(t);
      scenario.setup(p);
      await p.run(scenario.autoNext ?? true);
      assert.equal(p.clicks, 0);
      assert.equal(p.messages.length, 0);
      assert.equal(p.phases.at(-1), scenario.phase);
    });
  }
});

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

async function waitForCaptchaPhase(p) {
  let entered;
  const waiting = new Promise((resolve) => {
    entered = resolve;
  });
  const work = p.run(true, (phase) => {
    if (phase === "identifying-account") entered(true);
  });
  assert.equal(await Promise.race([waiting, work.then(() => false)]), true);
  return { work };
}

test("iCIMS waits for its invisible hCaptcha to render before claiming and pressing Next", async (t) => {
  const p = await identifyPage(t, { html: form("Next", invisibleCaptcha) });
  p.doc.body.insertAdjacentHTML(
    "beforeend",
    '<form><textarea name="h-captcha-response" hidden></textarea></form>',
  );
  const { work } = await waitForCaptchaPhase(p);
  assert.equal(p.value("#email"), account.accountEmail);
  assert.equal(p.messages.length, 0);
  assert.equal(p.clicks, 0);

  p.doc
    .querySelector(".h-captcha")
    .insertAdjacentHTML(
      "beforeend",
      '<iframe hidden></iframe><textarea name="h-captcha-response" hidden></textarea>',
    );
  await work;
  assert.equal(p.messages.length, 1);
  assert.equal(p.clicks, 1);
  assert.equal(p.phases.at(-1), "awaiting-transition");
});

test("iCIMS cancels the hCaptcha wait when the account page stops", async (t) => {
  const p = await identifyPage(t, { html: form("Next", invisibleCaptcha) });
  const { work } = await waitForCaptchaPhase(p);
  p.controller.abort();
  await work;
  assert.equal(p.messages.length, 0);
  assert.equal(p.clicks, 0);
});

test("iCIMS frames share the same application identification attempt", async (t) => {
  const store = storage();
  const p = await identifyPage(t, { store });
  const frame = await identifyPage(t, { store, frame: true });
  await Promise.all([p.run(), frame.run()]);
  assert.equal(p.clicks + frame.clicks, 1);
});

test("iCIMS email entry survives a tracking-only URL change while the form settles", async (t) => {
  const p = await identifyPage(t, { frame: true });
  const current = p.w.location.href;
  p.w.history.replaceState(null, "", current + "&_sp=fixture&_jsqid=undefined");

  const work = p.run();
  await Promise.resolve();
  p.w.history.replaceState(null, "", current);
  await work;

  assert.equal(p.value("#email"), account.accountEmail);
  assert.equal(p.messages[0]?.documentUrl, current);
  assert.equal(p.clicks, 1);
});

for (const [label, changeUrl] of [
  ["another step", (url) => url.replace("/login?", "/candidate?")],
  ["another login mode", (url) => url + "&loginOnly=1"],
]) {
  test(`iCIMS email entry stops if the URL changes to ${label} while the form settles`, async (t) => {
    const p = await identifyPage(t, { frame: true });
    const work = p.run();
    await Promise.resolve();
    p.w.history.replaceState(null, "", changeUrl(p.w.location.href));
    await work;

    assert.equal(p.value("#email"), "");
    assert.equal(p.messages.length, 0);
    assert.equal(p.clicks, 0);
  });
}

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
