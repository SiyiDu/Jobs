import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  humanVerification,
  watchHumanVerification,
} from "../src/custom/human-verification.js";
import { pageGroup } from "../src/custom/console-model.js";

const recaptcha = (response = "") =>
  `<div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe><textarea name="g-recaptcha-response" hidden>${response}</textarea></div>`;
function fixture(t, html) {
  const w = new JSDOM(`<form>${html}</form>`, {
    url: "https://fixture.applytojob.com/apply/role",
  }).window;
  t.after(() => w.close());
  const root = w.document.querySelector("form");
  return { w, root, state: () => humanVerification(root) };
}
test("a visible unchecked reCAPTCHA needs a person; response presence clears that hold", (t) => {
  const h = fixture(t, recaptcha());
  assert.deepEqual(h.state(), { present: true, pending: true });
  h.root.querySelector("textarea").value = "synthetic-response";
  assert.deepEqual(h.state(), { present: true, pending: false });
  assert.equal(
    pageGroup({ status: { phase: "human-verification" } }),
    "attention",
  );
});
test("a solved widget cannot satisfy another widget or borrow another form's response", (t) => {
  const h = fixture(t, recaptcha("synthetic-response") + recaptcha());
  assert.equal(h.state().pending, true);
  h.root.firstElementChild.remove();
  h.w.document.body.insertAdjacentHTML(
    "beforeend",
    `<form>${recaptcha("unrelated-response")}</form>`,
  );
  assert.equal(h.state().pending, true);
});
test("explicit renderers may put their response beside the anchor iframe", (t) => {
  const h = fixture(
    t,
    '<iframe src="https://www.recaptcha.net/recaptcha/enterprise/anchor?size=normal"></iframe><textarea name="g-recaptcha-response" hidden>synthetic-response</textarea>',
  );
  assert.deepEqual(h.state(), { present: true, pending: false });
});
test("hidden widgets and invisible background checks do not request human action", (t) => {
  const h = fixture(
    t,
    `<section hidden>${recaptcha()}</section><div class="g-recaptcha" data-size="invisible"></div><iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe><div style="display:none"><iframe title="recaptcha challenge"></iframe></div>`,
  );
  assert.deepEqual(h.state(), { present: false, pending: false });
});
test("an open challenge outside the form overrides an earlier response", (t) => {
  const h = fixture(t, recaptcha("synthetic-response"));
  h.w.document.body.insertAdjacentHTML(
    "beforeend",
    '<iframe title="recaptcha challenge" src="https://www.google.com/recaptcha/api2/bframe"></iframe>',
  );
  assert.equal(h.state().pending, true);
});
test("hCaptcha reads only its own response presence", (t) => {
  const h = fixture(
    t,
    '<div class="h-captcha"><iframe title="Widget containing checkbox for hCaptcha security challenge" src="https://newassets.hcaptcha.com/captcha/v1/widget.html"></iframe><textarea name="h-captcha-response" hidden></textarea></div>',
  );
  assert.equal(h.state().pending, true);
  h.root.querySelector("textarea").value = "synthetic-response";
  assert.equal(h.state().pending, false);
});
test("provider containers without a visible verification frame do not request human action", (t) => {
  const h = fixture(
    t,
    '<div class="g-recaptcha"></div><div class="h-captcha"></div>',
  );
  assert.deepEqual(h.state(), { present: false, pending: false });
  h.root.querySelector(".g-recaptcha").innerHTML =
    '<iframe style="display:none" src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe>';
  h.root.querySelector(".h-captcha").innerHTML =
    '<iframe title="Widget containing checkbox for hCaptcha security challenge" src="https://newassets.hcaptcha.com/captcha/v1/synthetic/static/hcaptcha-enclave.html" style="position:fixed;inset:0;visibility:hidden"></iframe>'.repeat(
      2,
    );
  assert.deepEqual(h.state(), { present: false, pending: false });
});
test("a visible fixed verification frame still requires a person inside a zero-height container", (t) => {
  const h = fixture(
    t,
    '<div class="h-captcha" style="height:0"><iframe title="Widget containing checkbox for hCaptcha security challenge" src="https://newassets.hcaptcha.com/captcha/v1/synthetic/static/hcaptcha-enclave.html" style="position:fixed;inset:0;visibility:visible"></iframe><textarea hidden name="h-captcha-response"></textarea></div>',
  );
  assert.deepEqual(h.state(), { present: true, pending: true });
  h.root.querySelector("textarea").value = "synthetic-response";
  assert.deepEqual(h.state(), { present: true, pending: false });
});
test("an invisible background frame cannot hide a visible checkbox in the same container", (t) => {
  const h = fixture(
    t,
    '<div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe></div>',
  );
  assert.deepEqual(h.state(), { present: true, pending: true });
});
test("programmatic response updates and expiration are observed without events or page writes", async (t) => {
  const h = fixture(t, recaptcha());
  let changed = 0;
  const stop = watchHumanVerification(h.root, () => changed++);
  t.after(stop);
  const until = async (n) => {
    for (let i = 0; i < 120 && changed < n; i++)
      await new Promise((r) => setTimeout(r, 10));
    assert.equal(changed, n);
  };
  h.root.querySelector("textarea").value = "synthetic-response";
  await until(1);
  h.root.querySelector("textarea").value = "";
  await until(2);
  stop();
  h.root.querySelector("textarea").value = "another-synthetic-response";
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(changed, 2);
});

test("unrelated page animation does not probe verification; inserting a widget is observed", async (t) => {
  const h = fixture(t, '<div id="animation"></div>');
  let changes = 0,
    probes = 0;
  const stop = watchHumanVerification(h.root, () => changes++);
  t.after(stop);
  const query = h.w.document.querySelectorAll.bind(h.w.document);
  h.w.document.querySelectorAll = (...args) => {
    probes++;
    return query(...args);
  };
  const noise = h.root.querySelector("div");
  for (let i = 0; i < 40; i++) {
    noise.className = `state-${i}`;
    noise.textContent = String(i);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(probes, 0);
  assert.equal(changes, 0);
  h.root.insertAdjacentHTML("beforeend", recaptcha());
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(changes, 1);
  assert.equal(h.state().pending, true);
});
