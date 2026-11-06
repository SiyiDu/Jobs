import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const adapter = await readWithDependencies(
  new URL("../source/content/adapters/workday.js", import.meta.url),
  "utf8",
);
const dependencies = await Promise.all(
  [
    "src/custom/control-fields.js",
    "src/custom/form-pipeline.js",
    "source/content/shared/dom-controls.js",
    "source/content/shared/profile-format.js",
  ].map((path) =>
    readWithDependencies(new URL("../" + path, import.meta.url), "utf8"),
  ),
);
const links = {
  linkedin: "https://network.example.test/person",
  github: "https://code.example.test/person",
};

function fixture(
  t,
  values,
  { legacy = false, start = 1, redraw = false } = {},
) {
  const w = new JSDOM(
    `<main data-automation-id="myExperiencePage"><div aria-labelledby="Websites-section"><button type="button" data-automation-id="add-button" aria-label="Add Another Website">Add Another</button></div></main>`,
    {
      url: "https://fixture.wd1.myworkdayjobs.com/en-US/careers/job/Role_R1/apply",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  w.chrome = { runtime: { sendMessage: async () => ({}) } };
  w.JobsDiagnostics = {
    note() {},
    trace() {},
    perform: (_operation, _target, run) => run(),
  };
  dependencies.forEach((code) => w.eval(code));
  w.eval(adapter);
  const section = w.document.querySelector(
    '[aria-labelledby="Websites-section"]',
  );
  const button = section.querySelector("button");
  const writes = [],
    duplicates = [];
  let adds = 0,
    serial = start;
  const inputs = () => [...section.querySelectorAll("input")];
  const attach = (input) => {
    input.addEventListener("change", () => {
      writes.push(input.value);
      if (
        inputs().some((other) => other !== input && other.value === input.value)
      )
        duplicates.push(input.value);
    });
    if (redraw)
      input.addEventListener(
        "blur",
        () => {
          const old = inputs();
          for (const node of old) {
            const replacement = node.cloneNode();
            replacement.value = node.value;
            node.replaceWith(replacement);
            attach(replacement);
          }
        },
        { once: true },
      );
  };
  const add = (value = "") => {
    const panel = w.document.createElement("div");
    if (legacy)
      panel.setAttribute("aria-labelledby", `Websites-${serial}-panel`);
    else panel.dataset.automationId = `websitePanelSet-${serial}`;
    serial++;
    panel.innerHTML =
      '<label>URL<input name="url" data-automation-id="website" required></label>';
    const input = panel.querySelector("input");
    input.value = value;
    attach(input);
    section.insertBefore(panel, button);
  };
  values.forEach(add);
  button.onclick = () => {
    adds++;
    add();
  };
  return {
    w,
    inputs,
    writes,
    duplicates,
    adds: () => adds,
    fill: (websites = links) => w.workdayFillWebsites(websites),
  };
}

test("resumed Workday websites keep existing URLs in either order without any writes", async (t) => {
  const f = fixture(t, [links.github, links.linkedin]);
  await f.fill();
  assert.deepEqual(
    f.inputs().map((node) => node.value),
    [links.github, links.linkedin],
  );
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.duplicates, []);
  assert.equal(f.adds(), 0);
});

test("resumed websites reuse an empty row and preserve unrelated links with sparse legacy IDs", async (t) => {
  const other = "https://portfolio.example.test/retained";
  const f = fixture(t, [other, links.github, ""], { legacy: true, start: 7 });
  await f.fill();
  assert.deepEqual(
    f.inputs().map((node) => node.value),
    [other, links.github, links.linkedin],
  );
  assert.equal(f.adds(), 0);
  assert.deepEqual(f.duplicates, []);
});

test("fresh websites add missing URLs only once across a second run and deduplicate Profile entries", async (t) => {
  const f = fixture(t, [], { redraw: true });
  const websites = { ...links, websites: [links.linkedin, links.github] };
  await f.fill(websites);
  await f.fill(websites);
  assert.deepEqual(
    f.inputs().map((node) => node.value),
    [links.linkedin, links.github],
  );
  assert.equal(f.adds(), 2);
  assert.deepEqual(f.duplicates, []);
});

test("a partially restored list appends the missing URL without rewriting the restored entry", async (t) => {
  const f = fixture(t, [links.github]);
  await f.fill();
  assert.deepEqual(
    f.inputs().map((node) => node.value),
    [links.github, links.linkedin],
  );
  assert.equal(f.adds(), 1);
  assert(!f.writes.includes(links.github));
});
