import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { JobsPlatformConfig } from "../src/custom/platform-config.js";
function setup(html) {
  const dom = new JSDOM(html, {
    url: "https://jobs.example.com/apply",
  });
  return {
    dom,
    doc: dom.window.document,
    config: JobsPlatformConfig,
  };
}
test("dynamic, disabled, ambiguous and unrelated navigation buttons fail closed", () => {
  const { dom, doc, config } = setup(
    '<form id="application-form"><button id="btn-submit" disabled>Submit</button></form><form><button>Other form</button></form>',
  );
  const button = doc.querySelector("#btn-submit");
  assert.equal(config.navigation(doc, "lever", "submit"), null);
  button.disabled = false;
  assert.equal(config.navigation(doc, "lever", "submit"), button);
  button.setAttribute("aria-disabled", "true");
  assert.equal(config.navigation(doc, "lever", "submit"), null);
  button.removeAttribute("aria-disabled");
  button.replaceWith(button.cloneNode(true));
  const current = doc.querySelector("#btn-submit");
  assert.equal(config.navigation(doc, "lever", "submit"), current);
  current.parentElement.append(current.cloneNode(true));
  assert.equal(config.navigation(doc, "lever", "submit"), null);
  doc.querySelector("#application-form").replaceChildren();
  doc.querySelectorAll("form")[1].append(current);
  assert.equal(config.navigation(doc, "lever", "submit"), null);
  dom.window.close();
});
test("nested Greenhouse roots select the form; two forms are never first-match", () => {
  const { dom, doc, config } = setup(
    '<div id="application"><form id="application_form"><button id="submit_app">Submit</button></form></div>',
  );
  assert.equal(config.root(doc, "greenhouse").id, "application_form");
  assert.equal(config.navigation(doc, "greenhouse", "submit").id, "submit_app");
  doc.body.innerHTML = "<form></form><form></form>";
  assert.equal(config.root(doc, "unknown"), null);
  doc.body.innerHTML = '<form id="newsletter"></form>';
  assert.equal(config.root(doc, "greenhouse"), null);
  dom.window.close();
});
