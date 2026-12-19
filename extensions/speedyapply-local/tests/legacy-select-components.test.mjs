import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { legacySelectFixture as fixture } from "./helpers/legacy-select-fixtures.mjs";
const plain = (value) => JSON.parse(JSON.stringify(value));
test("an exact highlighted suggestion is still a draft until the combobox commits it", async (t) => {
  const label = "Boston, Massachusetts, United States";
  const f = fixture("ashby", { options: [label], committed: false });
  t.after(() => f.close());
  f.input.addEventListener("input", () => {
    const option = f.doc.querySelector('[role="option"]');
    option.setAttribute("aria-selected", "true");
  });
  const result = await withFixtureClock(f.window, () =>
    chooseAnswer(f.input, label),
  );
  assert.equal(result === null, true, "the click did not close the list");
  assert.equal(f.reader.scan()[0].public.filled, false);
  f.doc.getElementById("location-options").remove();
  f.input.setAttribute("aria-expanded", "false");
  assert.equal(f.reader.scan()[0].public.filled, false);
});

test("a late exact match in a background tab is clicked even when already highlighted", async (t) => {
  const label = "Boston, Massachusetts, United States";
  const f = fixture("ashby", { options: [] });
  t.after(() => f.close());
  let clicks = 0;
  f.input.addEventListener("input", () => {
    f.window.setTimeout(() => {
      const list = f.doc.getElementById("location-options");
      const option = f.doc.createElement("div");
      option.textContent = label;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "true");
      option.onclick = () => {
        clicks++;
        f.input.setAttribute("aria-expanded", "false");
        list.remove();
      };
      list.append(option);
      assert.equal(f.reader.scan()[0].public.filled, false);
    }, 4200);
  });
  const result = await withFixtureClock(f.window, () =>
    chooseAnswer(f.input, label),
  );
  assert.equal(result === f.input, true);
  assert.equal(clicks, 1);
  assert.equal(f.controls.value(f.input), label);
});

test("a background search waits for actionable ARIA options past the initial loading row", async (t) => {
  const f = fixture("ashby", { options: [] });
  t.after(() => f.close());
  let clicks = 0;
  f.input.addEventListener("input", () => {
    const list = f.doc.getElementById("location-options");
    list.innerHTML = '<div role="option" aria-disabled="true">Loading</div>';
    f.window.setTimeout(() => {
      list.innerHTML = '<li role="option">California</li>';
      list.firstChild.onclick = () => {
        clicks++;
        f.input.value = "California";
        f.input.setAttribute("aria-expanded", "false");
        list.remove();
      };
    }, 4200);
  });
  const result = await withFixtureClock(f.window, () =>
    chooseAnswer(f.input, "California"),
  );
  assert.equal(result, f.input);
  assert.equal(clicks, 1);
  assert.equal(f.controls.value(f.input), "California");
});
// Every widget kind the legacy-select component reads.
const kinds = [
  "pinpoint",
  "rippling",
  "rippling-legacy",
  "greenhouse",
  "greenhouse-location",
  "rippling-location",
  "ashby",
  "lever",
  "seek",
];

test("Pinpoint commits and reads the same select on a branded application form", async () => {
  const f = fixture("pinpoint", {
    url: "https://careers.wolve.com/en/postings/abc123/applications/new",
  });
  try {
    assert(await chooseAnswer(f.canonical, "California", { timeout: 100 }));
    assert.equal(f.controls.value(f.canonical), "California");
  } finally {
    f.close();
  }
});

test("Lever reads the website's retained location without fabricated ARIA selection", () => {
  const f = fixture("lever", { initial: "Example City, CA, USA" });
  try {
    const backing = f.doc.querySelector('[name="selectedLocation"]');
    backing.value = JSON.stringify({ name: "Example City, CA, USA" });
    const row = f.reader.scan()[0];
    assert.equal(row.public.question, "Current location");
    assert.equal(row.public.filled, true);
    assert.equal(f.reader.state().ready, true);
    assert.equal(f.reader.response(row).response, "Example City, CA, USA");
    assert.deepEqual(f.events, []);

    // A new query cannot borrow the old selected location's ID.
    f.input.value = "Different City";
    f.input.dispatchEvent(new f.window.Event("input", { bubbles: true }));
    assert.equal(f.reader.scan()[0].public.filled, false);
    backing.value = JSON.stringify({ name: "Different City" });
    assert.equal(f.reader.scan()[0].public.filled, true);
    backing.value = "";
    assert.equal(f.reader.scan()[0].public.filled, false);
  } finally {
    f.close();
  }
});

test("Lever keeps a selected location readable after its result nodes are replaced", async () => {
  const f = fixture("lever", { options: ["California"] });
  try {
    assert(await chooseAnswer(f.canonical, "California", { timeout: 50 }));
    assert.equal(f.input.hasAttribute("aria-expanded"), false);
    assert.equal(f.doc.querySelector('[aria-selected="true"]'), null);
    f.doc.querySelector(".dropdown-results").replaceChildren();
    assert.equal(f.reader.scan()[0].public.filled, true);
    f.doc.querySelector('[name="selectedLocation"]').value = "";
    assert.equal(f.reader.scan()[0].public.filled, false);
  } finally {
    f.close();
  }
});

test("a preexisting collapsed flag is not commit evidence and a failed click is not refilled blindly", async () => {
  const f = fixture("rippling", { options: ["California"], committed: false });
  try {
    f.canonical.setAttribute("aria-expanded", "false");
    assert.equal(
      await chooseAnswer(f.canonical, "California", { timeout: 35 }),
      null,
    );
    const row = f.reader.scan().find((row) => row.node === f.canonical);
    assert.equal(row.public.filled, false);
    assert.equal(row.public.completion, "unconfirmed");
    assert.equal(f.window.JobsControlFields.needsAnswer(row.public), false);
    assert.equal(f.reader.response(row), null);
    await assert.rejects(
      f.reader.apply(row, "California"),
      /no longer an editable empty control/,
    );
  } finally {
    f.close();
  }
});

test("strict search cannot select a hidden stale candidate", async () => {
  const f = fixture("rippling", { options: ["California"] });
  try {
    f.doc.addEventListener("input", () =>
      f.doc.querySelectorAll("li").forEach((option) => {
        option.hidden = true;
      }),
    );
    assert.equal(
      await chooseAnswer(f.canonical, "California", { timeout: 35 }),
      null,
    );
    assert.equal(f.controls.value(f.canonical), "");
    assert.equal(
      f.events.some((event) => event.startsWith("option:")),
      false,
    );
  } finally {
    f.close();
  }
});

test("migrated Select2 does not press Enter for a missing or partial school result", async () => {
  for (const options of [["No matches found"], ["California College"]]) {
    const f = fixture("greenhouse", { options });
    try {
      assert.equal(
        await f.controls.chooseFrom(
          f.canonical,
          (labels) =>
            f.window.JobsOptionMatch.pick(
              labels,
              f.window.JobsProfileAnswers.schoolSpec("California"),
            )?.label,
          { query: "California", timeout: 20 },
        ),
        null,
      );
      assert.equal(
        f.events.some((event) => event.endsWith(":Enter")),
        false,
      );
    } finally {
      f.close();
    }
  }
});

for (const kind of ["greenhouse", "greenhouse-location", "ashby"])
  test(
    kind + " declaration searches once and commits the shared exact identity",
    async () => {
      const label =
        kind === "greenhouse"
          ? "University of California - Berkeley"
          : "Boston, Massachusetts, United States";
      const f = fixture(kind, { options: ["Wrong result", label] });
      try {
        const api = f.window.JobsProfileAnswers,
          spec =
            kind === "greenhouse"
              ? api.schoolSpec("University of California, Berkeley")
              : api.locationSpec({
                  city: "Boston",
                  state: "Massachusetts",
                  country: "United States",
                });
        assert(
          await f.window.JobsFormPipeline.bind([
            { name: kind, find: () => f.canonical, answer: spec },
          ]),
        );
        assert.equal(f.controls.value(f.canonical), label);
        assert.equal(
          f.events.filter(
            (event) =>
              event ===
              (kind === "greenhouse" ? "search:input" : "input:input"),
          ).length,
          1,
        );
      } finally {
        f.close();
      }
    },
  );

test("common reader sees every family once and strict writer selects exact unique candidates", async () => {
  for (const kind of kinds) {
    const f = fixture(kind);
    try {
      let rows = f.reader.scan();
      assert.equal(rows.length, 1, kind);
      assert.equal(rows[0].public.type, "combobox", kind);
      assert.equal(rows[0].public.required, true, kind);
      const options = await f.reader.readOptions(rows[0], () => true, {
        answer: "California",
      });
      assert.deepEqual(
        plain(options).map((option) => option.label),
        ["California North", "California"],
        kind,
      );
      rows = f.reader.scan();
      assert.equal(rows.length, 1, kind + " after search");
      assert.equal(
        rows[0].public.filled,
        false,
        kind + " query is not selection",
      );
      const searches = f.events.filter((event) =>
        event.endsWith(":input"),
      ).length;
      await f.reader.apply(rows[0], "California");
      assert.equal(
        f.events.filter((event) => event.endsWith(":input")).length,
        searches,
        kind + " selects the observed candidate without searching again",
      );
      assert.equal(f.input.value, "California", kind);
      assert.equal(f.reader.scan()[0].public.filled, true, kind);
      assert.equal(f.reader.state().ready, true, kind);
    } finally {
      f.close();
    }
  }
});

test("bare queries are not committed; selected labels are read without clicking", () => {
  for (const kind of kinds) {
    const f = fixture(kind, { initial: "California" });
    try {
      assert.equal(f.controls.value(f.canonical), "", kind);
      assert.equal(f.reader.scan()[0].public.filled, false, kind);
      assert.deepEqual(f.events, []);
    } finally {
      f.close();
    }
  }
  for (const kind of ["pinpoint", "rippling-legacy", "greenhouse"]) {
    const f = fixture(kind, { preselected: "California" });
    try {
      assert.equal(f.controls.value(f.canonical), "California");
      assert.equal(f.reader.scan()[0].public.filled, true);
      assert.deepEqual(f.events, []);
    } finally {
      f.close();
    }
  }
});

test("AI and remote require exact unique options and actual committed state", async () => {
  for (const kind of kinds) {
    for (const config of [
      { options: ["California North"], answer: "California" },
      { options: ["California", "California"], answer: "California" },
      { options: ["California"], answer: "California", committed: false },
    ]) {
      const f = fixture(kind, config);
      try {
        assert.equal(
          await chooseAnswer(f.canonical, config.answer, { timeout: 25 }),
          null,
          kind,
        );
        assert.equal(f.reader.scan()[0].public.filled, false, kind);
      } finally {
        f.close();
      }
    }
  }
});

test("ordinary optional versus unknown requiredness stay separate for new family descriptors", () => {
  for (const required of [false, undefined]) {
    const f = fixture("rippling");
    try {
      required === undefined
        ? f.input.removeAttribute("aria-required")
        : f.input.setAttribute("aria-required", "false");
      const row = f.reader.scan()[0];
      assert.equal(row.public.requiredKnown, required !== undefined);
      assert.equal(f.reader.state().ready, required === false);
    } finally {
      f.close();
    }
  }
});

test("later candidate arrival cannot write after cancellation, replacement or human edits", async () => {
  for (const change of ["cancel", "replace", "edit"]) {
    const f = fixture("ashby", { delay: 25 });
    let allowed = true;
    try {
      const pending = chooseAnswer(f.canonical, "California", {
        timeout: 60,
        canProceed: () => allowed,
      });
      await new Promise((resolve) => f.window.setTimeout(resolve, 5));
      if (change === "cancel") allowed = false;
      if (change === "replace") f.input.replaceWith(f.input.cloneNode());
      if (change === "edit") {
        f.input.value = "User edit";
        f.input.dispatchEvent(new f.window.Event("input", { bubbles: true }));
      }
      assert.equal(await pending, null);
      assert.equal(
        f.events.some((event) => /^option:.*:click$/.test(event)),
        false,
      );
    } finally {
      f.close();
    }
  }
});

for (const kind of ["ashby", "lever"]) {
  test(
    kind + " binds a renamed autocomplete to its own popup and committed state",
    async (t) => {
      const f = fixture(kind, { options: ["Spring", "Spring break"] });
      t.after(() => f.close());
      const label = f.doc.querySelector("label,.application-label");
      label.textContent = "Which session?";
      f.input.name = f.input.id = "custom__term";
      if (kind === "ashby") {
        label.htmlFor = f.input.id;
        const unrelated = f.doc.createElement("input");
        unrelated.setAttribute("aria-label", "Reference code");
        f.input.after(unrelated);
        assert(f.reader.scan().some((row) => row.node === unrelated));
        assert.equal(f.window.JobsAshbyControls.isControl(f.input), false);
      }
      assert(f.controls.isControl(f.input));
      const field = f.controls.describe(f.input);
      assert.equal(field.question, "Which session?");
      assert(!field.component.endsWith("-location"));
      assert.equal(
        await chooseAnswer(f.input, "Spring", { timeout: 180 }),
        f.input,
      );
      assert.equal(f.controls.value(f.input), "Spring");
      assert.equal(
        f.reader.scan().find((row) => row.node === f.input).raw,
        "Spring",
      );
    },
  );
}
