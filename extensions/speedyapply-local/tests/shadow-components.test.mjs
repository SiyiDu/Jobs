import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(["option-match", "shadow-controls"]);

function setup(type, { required = false, commit = true } = {}) {
  const dom = new JSDOM("<form></form>", {
    url: "https://careers.smartrecruiters.com/fixture",
    runScripts: "outside-only",
  });
  const w = dom.window,
    doc = w.document,
    form = doc.querySelector("form"),
    events = [];
  const host = doc.createElement(
    type === "ui5-date"
      ? "ui5-date-picker-xweb-calendar-widget"
      : type === "date"
        ? "spl-date-field"
        : type === "auto"
          ? "spl-autocomplete"
          : type === "phone"
            ? "spl-phone-field"
            : type === "check"
              ? "spl-checkbox"
              : "spl-input",
  );
  host.id = "fixture";
  host.setAttribute("label", "Fixture question" + (required ? "*" : ""));
  form.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  let inner, input;
  if (["date", "ui5-date", "auto", "phone"].includes(type)) {
    shadow.innerHTML =
      type === "ui5-date"
        ? "<ui5-input-xweb-calendar-widget></ui5-input-xweb-calendar-widget>"
        : type === "phone"
          ? "<spl-input></spl-input>"
          : `<spl-internal-form-field><${type === "date" ? "spl-date-picker" : "spl-input"}></${type === "date" ? "spl-date-picker" : "spl-input"}></spl-internal-form-field>`;
    inner = shadow.querySelector(
      type === "ui5-date"
        ? "ui5-input-xweb-calendar-widget"
        : type === "date"
          ? "spl-date-picker"
          : "spl-input",
    );
    inner.attachShadow({ mode: "open" }).innerHTML = "<input>";
    input = inner.shadowRoot.querySelector("input");
  } else {
    shadow.innerHTML = `<input type="${type === "check" ? "checkbox" : "text"}">`;
    input = shadow.querySelector("input");
  }
  input.required = required;
  for (const event of ["input", "change", "focusout", "keydown", "keyup"])
    input.addEventListener(event, (e) =>
      events.push([
        event,
        e.bubbles,
        e.composed,
        e.key || "",
        e.keyCode || 0,
        e.inputType || "",
        e.data ?? null,
      ]),
    );
  host.addEventListener("change", (e) => {
    if (e.target === host) events.push(["host-change", e.composed]);
  });
  if (type === "auto") {
    const menu = doc.createElement("div");
    menu.setAttribute("slot", "menu");
    shadow.append(menu);
    for (const label of ["Example City", "Other City"]) {
      const option = doc.createElement("spl-select-option");
      option.setAttribute("label", label);
      option.innerHTML =
        "<spl-typography-body>" + label + "</spl-typography-body>";
      menu.append(option);
      option.onclick = () => {
        events.push(["option", label]);
        if (commit) {
          for (const other of menu.children) other.removeAttribute("selected");
          option.setAttribute("selected", "");
          input.value = "";
        }
      };
    }
  }
  w.eval(pageSource);
  const reader = w.JobsControlFields.create(doc, () => form, { write: true });
  return {
    w,
    doc,
    form,
    host,
    shadow,
    inner,
    input,
    events,
    reader,
    api: w.JobsShadowControls,
    close: () => w.close(),
  };
}

test("closed shadow roots and hidden host ancestors do not masquerade as completed inputs", () => {
  const h = setup("text");
  try {
    h.host.hidden = true;
    assert.equal(h.reader.scan().length, 0);
    assert.equal(h.reader.visible(h.input), false);
    const closed = h.doc.createElement("spl-input");
    closed.setAttribute("label", "Closed field");
    closed.attachShadow({ mode: "closed" }).innerHTML =
      '<input value="not readable">';
    h.form.append(closed);
    assert.equal(h.reader.scan().length, 1);
    assert.equal(h.reader.scan()[0].public.supported, false);
    assert.equal(h.reader.state().ready, false);
  } finally {
    h.close();
  }
});

test("strict shadow write stops on replacement/cancellation and refuses partial dates", async () => {
  const h = setup("date");
  try {
    assert.equal(await chooseAnswer(h.host, "May 2027"), null);
    assert.equal(h.input.value, "");
    assert.equal(
      await chooseAnswer(h.host, "2027-05-18", { canProceed: () => false }),
      null,
    );
    assert.equal(h.input.value, "");
    const row = h.reader.scan()[0];
    h.host.remove();
    await assert.rejects(h.reader.apply(row, "2027-05-18"), /Field changed/);
  } finally {
    h.close();
  }
});

test("SPL month fields commit while focused and reject a provisional value cleared on exit", async () => {
  const h = setup("date");
  try {
    h.host.setAttribute("type", "month-year");
    let focused = false;
    h.input.onkeydown = (event) => {
      if (event.key === "Enter")
        focused = h.input.getRootNode().activeElement === h.input;
    };
    h.input.onblur = () =>
      h.w.queueMicrotask(() => {
        h.input.value = "";
      });
    assert.equal(await chooseAnswer(h.host, "2027-05-18"), null);
    assert.equal(focused, true);
    assert.equal(h.input.value, "");
    h.input.onblur = () => {
      h.input.value = "";
      h.w.setTimeout(() => {
        h.input.value = "05/2027";
      }, 30);
    };
    assert.equal(await chooseAnswer(h.host, "2027-05-18"), h.host);
    assert.equal(h.api.value(h.host), "2027-05");
    assert.equal(h.events.filter(([type]) => type === "keyup").length, 2);
  } finally {
    h.close();
  }
});

test("SPL custom values need a host commit and DOM readback, not just search text", async () => {
  for (const commit of [true, false]) {
    const h = setup("auto");
    try {
      h.host.setAttribute("allowcustomvalues", "");
      const option = h.shadow.querySelector("spl-select-option");
      option.setAttribute("value", "#spl-custom-option");
      option.onclick = () => {
        // The real custom option never receives a selected marker.
        if (commit) {
          h.host.dispatchEvent(
            new h.w.CustomEvent("spl-change", {
              bubbles: true,
              detail: { value: "Example City" },
            }),
          );
          const clear = h.doc.createElement("span");
          clear.className = "c-spl-autocomplete-close";
          h.shadow.append(clear);
        }
      };
      assert.equal(
        await chooseAnswer(h.host, "Example City"),
        commit ? h.host : null,
      );
      assert.equal(h.reader.scan()[0].public.filled, commit);
    } finally {
      h.close();
    }
  }
});

test("employment place rules expand region names but reject another city, state or country", () => {
  const h = setup("auto");
  try {
    const pick = h.w.JobsOptionMatch.pick;
    const spec = h.w.JobsProfileAnswers.locationSpec("Example City, CA");
    assert.equal(
      pick(["Example City, California, United States"], spec)?.label,
      "Example City, California, United States",
    );
    assert.equal(
      pick(
        [
          "Other City, California, United States",
          "Example City, Texas, United States",
        ],
        spec,
      ),
      null,
    );
    assert.equal(
      pick(
        [
          "Example City, California, United States",
          "Example City, CA, Another Country",
        ],
        spec,
      ),
      null,
    );
    const full = h.w.JobsProfileAnswers.locationSpec(
      "Example City, CA, United States",
    );
    assert.equal(pick(["Example City, CA, Another Country"], full), null);
  } finally {
    h.close();
  }
});
