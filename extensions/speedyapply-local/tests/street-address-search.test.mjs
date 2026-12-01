import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const sources = await Promise.all(
  [
    "dom-wait",
    "control-fields",
    "aria-controls",
    "option-match",
    "profile-answers",
    "form-pipeline",
  ].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);
import test from "node:test";
import assert from "node:assert/strict";

// Paylocity's street search: the label wraps a live result count and the
// suggestion list; choosing a suggestion fills the derived address parts.
function page(suggestions, nativeStreet = false) {
  const id = nativeStreet ? "public-site-address-address-1" : "a1";
  const listId = id + "-autocomplete-list";
  const dom = new JSDOM(
    `<!doctype html><form><label for="${id}"><span>Address Line 1</span><div><div role="status" aria-live="polite" id="status"></div><input id="${id}" data-automation-id="${id}" role="combobox" aria-autocomplete="list" aria-controls="${listId}" aria-expanded="false" required type="text"></div></label><input id="city"></form>`,
    {
      url: "https://recruiting.paylocity.com/Recruiting/Jobs/Apply/1",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document,
    input = doc.getElementById(id);
  input.addEventListener("input", () =>
    w.setTimeout(() => {
      doc.getElementById(listId)?.remove();
      if (!input.value) return;
      const list = doc.createElement("ul");
      list.id = listId;
      list.setAttribute("role", "listbox");
      for (const label of suggestions) {
        const option = doc.createElement("li");
        option.setAttribute("role", "option");
        option.textContent = label;
        option.addEventListener("click", () => {
          const [street, city] = label.split(",").map((part) => part.trim());
          input.value = street;
          doc.getElementById("city").value = city;
          input.setAttribute("aria-expanded", "false");
          list.remove();
        });
        list.append(option);
      }
      input.after(list);
      input.setAttribute("aria-expanded", "true");
      doc.getElementById("status").textContent =
        `${suggestions.length} result are available.`;
    }, 20),
  );
  for (const source of sources) w.eval(source);
  return { w, doc, input };
}
const address = {
  line1: "1600 Amphitheatre Pkwy",
  city: "Mountain View",
  state: "California",
  postalCode: "94043",
  country: "United States",
};

test("a street search commits the Profile's own suggestion and keeps a clean question", async () => {
  const h = page([
    "1600 Amphitheatre Pkwy, Palo Alto, CA 94301",
    "1600 Amphitheatre Pkwy, Mountain View, CA 94043",
  ]);
  try {
    const spec = h.w.JobsProfileAnswers.streetAddressSpec(address);
    assert.equal(
      await h.w.JobsControlFields.chooseSpec(h.input, spec),
      h.input,
    );
    assert.equal(h.input.value, "1600 Amphitheatre Pkwy");
    assert.equal(h.doc.getElementById("city").value, "Mountain View");
    const reader = h.w.JobsControlFields.create(h.doc, () =>
      h.doc.querySelector("form"),
    );
    const row = reader.scan().find((row) => row.node === h.input);
    assert.equal(row.public.question, "Address Line 1");
  } finally {
    h.w.close();
  }
});

test("a street search with no suggestion for the Profile's city chooses nothing", async () => {
  const h = page(["1600 Amphitheatre Pkwy, Palo Alto, CA 94301"]);
  try {
    const spec = h.w.JobsProfileAnswers.streetAddressSpec(address);
    assert.equal(await h.w.JobsControlFields.chooseSpec(h.input, spec), null);
    assert.equal(h.doc.getElementById("city").value, "");
  } finally {
    h.w.close();
  }
});

test("Paylocity retains a typed street when its optional suggestions do not match", async () => {
  const h = page(["1600 Amphitheatre Pkwy, Palo Alto, CA 94301"], true);
  try {
    h.input.addEventListener("blur", () => {
      h.doc.querySelector('[role="listbox"]')?.remove();
      h.input.setAttribute("aria-expanded", "false");
    });
    const spec = h.w.JobsProfileAnswers.streetAddressSpec(address);
    assert.equal(
      await h.w.JobsControlFields.chooseSpec(h.input, spec),
      h.input,
    );
    assert.equal(h.input.value, address.line1);
    assert.equal(h.doc.getElementById("city").value, "");
  } finally {
    h.w.close();
  }
});
