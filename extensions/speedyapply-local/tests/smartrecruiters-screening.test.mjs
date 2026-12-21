import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
const pageSource = await formSource(["shadow-controls"]);

function setup(t) {
  const w = new JSDOM(
    '<oc-screening-questions><sr-screening-questions-form></sr-screening-questions-form><oc-consent></oc-consent><oc-nav-screening-questions><spl-button type="secondary">Back</spl-button><spl-button type="primary">Submit</spl-button></oc-nav-screening-questions></oc-screening-questions>',
    {
      url: "https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/1234567",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  const doc = w.document,
    root = doc.querySelector("oc-screening-questions"),
    host = doc.querySelector("sr-screening-questions-form");
  const questions = host.attachShadow({ mode: "open" });
  w.eval(pageSource);
  const reader = w.JobsControlFields.create(doc, () =>
    w.JobsPlatformConfig.root(doc, "smartrecruiters"),
  );
  function field(tag, label, required = true, scope = questions) {
    const node = doc.createElement(tag);
    if (required) node.setAttribute("required", "");
    node.innerHTML = `<span slot="label-content">${label}</span>`;
    scope.append(node);
    const shadow = node.attachShadow({ mode: "open" });
    shadow.innerHTML = "<spl-internal-form-field></spl-internal-form-field>";
    return { node, shadow, form: shadow.firstElementChild };
  }
  function input(label, scope = questions, tag = "spl-input") {
    const f = field(tag, label, true, scope);
    f.form.innerHTML = `<input type="${tag === "spl-checkbox" ? "checkbox" : "text"}" aria-required="true">`;
    return { ...f, input: f.shadow.querySelector("input") };
  }
  function choice(label, { multiple = false, commit = true } = {}) {
    const f = field(
      multiple ? "spl-multiselect-autocomplete" : "spl-autocomplete",
      label,
    );
    f.form.innerHTML = '<spl-dropdown></spl-dropdown><div slot="menu"></div>';
    let input;
    if (multiple) {
      const tags = doc.createElement("spl-tags-list");
      tags.attachShadow({ mode: "open" });
      tags.innerHTML = '<input role="combobox" aria-expanded="false">';
      f.form.append(tags);
      input = tags.querySelector("input");
    } else {
      const inner = doc.createElement("spl-input");
      f.form.append(inner);
      inner.attachShadow({ mode: "open" }).innerHTML =
        '<input role="combobox" aria-expanded="false">';
      input = inner.shadowRoot.querySelector("input");
    }
    input.onclick = () => input.setAttribute("aria-expanded", "true");
    const menu = f.shadow.querySelector('[slot="menu"]');
    let clicks = 0;
    for (const label of ["Alpha", "Beta"]) {
      const option = doc.createElement("spl-select-option");
      option.setAttribute("value", label);
      option.innerHTML = `<div class="c-spl-autocomplete-default-option"><spl-typography-body>${label}</spl-typography-body></div>`;
      // Actual SPL selected state lives another two shadow roots down.
      const item = doc.createElement("spl-dropdown-item");
      option.attachShadow({ mode: "open" }).append(item);
      item.attachShadow({ mode: "open" }).innerHTML =
        '<div aria-selected="false"></div>';
      option.onclick = () => {
        clicks++;
        if (!commit) return;
        if (!multiple)
          for (const o of menu.children)
            o.shadowRoot.firstElementChild.shadowRoot.firstElementChild.setAttribute(
              "aria-selected",
              "false",
            );
        item.shadowRoot.firstElementChild.setAttribute("aria-selected", "true");
        input.value = "";
        f.form.removeAttribute("errorstate");
      };
      menu.append(option);
    }
    return { ...f, input, menu, clicks: () => clicks };
  }
  function radio(label) {
    const f = field("spl-radio-group", label);
    for (const label of ["Yes", "No"]) {
      const option = doc.createElement("spl-radio");
      option.setAttribute("label", label);
      option.setAttribute("role", "radio");
      option.setAttribute("aria-checked", "false");
      f.node.append(option);
      option.onclick = () => {
        for (const o of f.node.querySelectorAll("spl-radio"))
          o.setAttribute("aria-checked", String(o === option));
      };
    }
    return f;
  }
  return { w, doc, root, questions, reader, input, choice, radio };
}

test("screening multi-choice appends verified choices without toggling prior selection", async (t) => {
  const h = setup(t),
    multi = h.choice("Languages", { multiple: true });
  assert.equal(h.reader.scan()[0].public.type, "select-multiple");
  assert.equal(await chooseAnswer(multi.node, ["Alpha"]), multi.node);
  assert.equal(
    await h.w.JobsControlFields.chooseSpec(multi.node, {
      ...h.w.JobsControlFields.literalSpec(multi.node, ["Beta"]),
      append: true,
    }),
    multi.node,
  );
  assert.equal(await chooseAnswer(multi.node, ["Alpha", "Beta"]), multi.node);
  assert.equal(await chooseAnswer(multi.node, ["Alpha"]), null);
  assert.deepEqual(Array.from(h.w.JobsShadowControls.value(multi.node)), [
    "Alpha",
    "Beta",
  ]);
  assert.equal(multi.clicks(), 2);
});

test("screening reports an unsupported required control inside the shadow form", (t) => {
  const h = setup(t);
  h.questions.innerHTML =
    '<div><label>Unrecognized question *</label><div role="slider" aria-label="Unrecognized question" aria-required="true" tabindex="0"></div></div>';
  const state = h.reader.state();
  assert.equal(state.ready, false);
  assert.ok(
    h.reader
      .unrecognized()
      .some((field) => field.question.includes("Unrecognized question")),
  );
});
