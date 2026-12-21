import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { humanVerification } from "../src/custom/human-verification.js";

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
test("an open challenge outside the form overrides an earlier response", (t) => {
  const h = fixture(t, recaptcha("synthetic-response"));
  h.w.document.body.insertAdjacentHTML(
    "beforeend",
    '<iframe title="recaptcha challenge" src="https://www.google.com/recaptcha/api2/bframe"></iframe>',
  );
  assert.equal(h.state().pending, true);
});
