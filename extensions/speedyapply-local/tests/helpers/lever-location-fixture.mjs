import { JSDOM } from "jsdom";
import { installLegacyFixtureLibraries } from "./legacy-select-fixtures.mjs";

// Synthetic structure and event ordering observed in Lever's public
// retrieveLocations.js: keydown searches, input opens, mousedown commits,
// and blur clears an open search. No application HTML or personal values.
export function leverLocationFixture({
  onSearch,
  delay = 5,
  commit = true,
} = {}) {
  const dom = new JSDOM(
    `<form><li class="application-question"><label>
      <div class="application-label">Current location *</div>
      <div class="application-field">
        <input name="location" required>
        <input type="hidden" name="selectedLocation" value='{"name":""}'>
        <div class="dropdown-container" style="display:none">
          <div class="dropdown-results"></div>
          <div hidden>No location found. Try entering a different location</div>
          <div hidden>Loading</div>
        </div>
      </div>
    </label></li></form>`,
    { url: "https://jobs.lever.co/example/apply", runScripts: "outside-only" },
  );
  const { window } = dom,
    doc = window.document,
    input = doc.querySelector('[name="location"]'),
    backing = doc.querySelector('[name="selectedLocation"]'),
    popup = doc.querySelector(".dropdown-container"),
    results = doc.querySelector(".dropdown-results"),
    heading = doc.querySelector(".application-label"),
    requests = [],
    selections = [];
  let timer,
    responseTimer,
    locations = [];
  function show(items) {
    locations = items;
    results.replaceChildren(
      ...items.map((item, index) => {
        const option = doc.createElement("div");
        option.className = "dropdown-location";
        option.dataset.index = String(index);
        option.textContent = item.name;
        return option;
      }),
    );
  }
  input.addEventListener("keydown", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      show([]);
      const query = input.value;
      if (!query) return;
      requests.push(query);
      const items = onSearch?.(query) || [
        { name: "Example City, Example Region", id: "fresh" },
      ];
      responseTimer = window.setTimeout(() => show(items), delay);
    }, delay);
  });
  input.addEventListener("input", () => {
    popup.style.display = "flex";
  });
  input.addEventListener("blur", () => {
    if (popup.style.display === "none") return;
    popup.style.display = "none";
    show([]);
    input.value = "";
    backing.value = "";
  });
  doc.addEventListener("mousedown", (event) => {
    const option = event.target.closest(".dropdown-location");
    if (!option) return;
    const selected = locations[Number(option.dataset.index)];
    selections.push(selected);
    popup.style.display = "none";
    input.value = option.textContent;
    if (commit) backing.value = JSON.stringify(selected);
    show([]);
  });
  installLegacyFixtureLibraries(window);
  return {
    window,
    doc,
    input,
    backing,
    heading,
    requests,
    selections,
    show,
    reader: window.JobsControlFields.create(
      doc,
      () => doc.querySelector("form"),
      {
        write: true,
      },
    ),
    close() {
      window.clearTimeout(timer);
      window.clearTimeout(responseTimer);
      window.close();
    },
  };
}
