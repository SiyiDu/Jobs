import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
const load = (n) =>
  readWithDependencies(
    new URL("../src/custom/" + n + ".js", import.meta.url),
    "utf8",
  );
const srcs = await Promise.all(
  [
    "dom-wait",
    "control-fields",
    "ats-choice-controls",
    "option-match",
    "profile-answers",
    "form-pipeline",
  ].map(load),
);
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
test("Paylocity react-widgets dropdowns open lazily, read their data-for name and commit the chosen option", async () => {
  const dom = new JSDOM(
    `<!doctype html><form><div class="education"><div class="form-group"><label>School Type</label><div data-for="School Type" id="educationHistory.type.0" role="combobox" aria-owns="educationHistory.type.0__listbox" aria-expanded="false" aria-haspopup="true" tabindex="0" class="rw-dropdownlist rw-widget"><span class="rw-dropdownlist-picker rw-select rw-btn"><span aria-hidden="true" class="rw-i"></span></span><div class="rw-input">--</div></div></div><div style="max-width:100px"><div data-for="Did you Graduate?" id="educationHistory.didYouGraduate.0" role="combobox" aria-owns="educationHistory.didYouGraduate.0__listbox" aria-expanded="false" aria-haspopup="true" tabindex="0" class="rw-dropdownlist rw-widget"><span class="rw-dropdownlist-picker rw-select rw-btn"></span><div class="rw-input">--</div></div></div></div></form>`,
    {
      url: "https://recruiting.paylocity.com/Recruiting/Jobs/Apply/1",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document;
  const lists = {
    "educationHistory.type.0": [
      "--",
      "Unspecified",
      "High School",
      "College / University",
      "Graduate School",
    ],
    "educationHistory.didYouGraduate.0": ["--", "Yes", "No"],
  };
  for (const [id, labels] of Object.entries(lists)) {
    const n = doc.getElementById(id);
    n.addEventListener("click", () => {
      if (n.getAttribute("aria-expanded") === "true") return;
      let ul = doc.getElementById(id + "__listbox");
      if (!ul) {
        const pop = doc.createElement("div");
        pop.className = "rw-popup rw-widget";
        ul = doc.createElement("ul");
        ul.id = id + "__listbox";
        ul.setAttribute("role", "listbox");
        ul.className = "rw-list";
        labels.forEach((l, i) => {
          const li = doc.createElement("li");
          li.setAttribute("role", "option");
          li.id = `${id}__listbox__option__${i}`;
          li.className = "rw-list-option";
          li.textContent = l;
          li.setAttribute("aria-selected", String(i === 0));
          li.addEventListener("click", (e) => {
            e.stopPropagation();
            n.querySelector(".rw-input").textContent = l;
            n.setAttribute("aria-expanded", "false");
            ul.querySelectorAll("li").forEach((o) =>
              o.setAttribute("aria-selected", String(o === li)),
            );
          });
          ul.append(li);
        });
        pop.append(ul);
        n.append(pop);
      }
      n.setAttribute("aria-expanded", "true");
    });
  }
  for (const c of srcs) w.eval(c);
  const F = w.JobsControlFields;
  const reader = F.create(doc, () => doc.querySelector("form"), {
    write: true,
  });
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        reader.scan().map((r) => [r.public.question, r.public.filled]),
      ),
    ),
    [
      ["School Type", false],
      ["Did you Graduate?", false],
    ],
  );
  for (const [id, ans] of [
    ["educationHistory.type.0", "College / University"],
    ["educationHistory.didYouGraduate.0", "Yes"],
  ]) {
    const n = doc.getElementById(id);
    assert.equal(await chooseAnswer(n, ans), n);
    assert.equal(n.querySelector(".rw-input").textContent, ans);
  }
  assert.deepEqual(
    JSON.parse(JSON.stringify(reader.scan().map((r) => r.public.filled))),
    [true, true],
  );
  w.close();
});
