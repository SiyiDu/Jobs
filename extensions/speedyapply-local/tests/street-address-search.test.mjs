import { JSDOM } from "jsdom";
import { JobsControlFields } from "../src/custom/control-fields.js";
import { JobsProfileAnswers } from "../src/custom/profile-answers.js";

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
  return { w, doc, input };
}
const address = {
  line1: "1600 Amphitheatre Pkwy",
  city: "Mountain View",
  state: "California",
  postalCode: "94043",
  country: "United States",
};

test("a street search with no suggestion for the Profile's city chooses nothing", async () => {
  const h = page(["1600 Amphitheatre Pkwy, Palo Alto, CA 94301"]);
  try {
    const spec = JobsProfileAnswers.streetAddressSpec(address);
    assert.equal(await JobsControlFields.chooseSpec(h.input, spec), null);
    assert.equal(h.doc.getElementById("city").value, "");
  } finally {
    h.w.close();
  }
});
