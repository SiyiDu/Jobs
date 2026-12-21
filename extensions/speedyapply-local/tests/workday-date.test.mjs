import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource([], {
  start: ["initializeAiReview"],
  doubles: { "review-presenter": ["JobsReviewPresenter"] },
});

const question = "Please indicate your expected graduation date.";
function setup({
  label = question,
  answer,
  value = ["", "", ""],
  required = true,
  invalid = false,
  accept = true,
  normalize = false,
  partialBlur = false,
  url = "https://fixture.myworkdayjobs.com/en-US/apply",
} = {}) {
  const dom = new JSDOM(
    `<main><div data-automation-id="formField-graduation"><fieldset><legend><div data-automation-id="richText">${label}${required ? '<abbr title="required">*</abbr>' : ""}</div></legend><div role="group" data-automation-id="dateInputWrapper" id="date">${["Month", "Day", "Year"].map((part, i) => `<input role="spinbutton" aria-label="${part}" data-automation-id="dateSection${part}-input" value="${value[i]}" ${invalid ? 'aria-invalid="true"' : ""}>`).join("")}<div role="button" aria-label="Calendar">Calendar</div></div>${invalid ? '<p data-automation-id="inputAlert">Required date missing</p>' : ""}</fieldset></div><label>Existing answer<input id="keep" value="Keep"></label></main><button id="next">Save and Continue</button>`,
    {
      url: "https://fixture.myworkdayjobs.com/en-US/apply",
      runScripts: "outside-only",
    },
  );
  dom.reconfigure({ url });
  const w = dom.window,
    root = w.document.querySelector("main"),
    profile = { educationData: [{ endDate: "2027-05" }] },
    phases = [],
    requests = [];
  let view,
    act,
    clicks = 0,
    committed = "";
  w.JobsReviewPresenter = {
    show: (data, action) => {
      view = data;
      act = action;
    },
  };
  w.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        requests.push(message);
        return {
          data: {
            answers: message.fields.map((field) =>
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                ...(answer || {
                  state: "needs_input",
                  value: null,
                  source: "unknown",
                  reason: "The fixture only supplies a graduation month.",
                  needsConfirmation: true,
                }),
              }),
            ),
          },
        };
      },
    },
  };
  w.eval(pageSource);
  const parts = [...root.querySelectorAll('[role="spinbutton"]')],
    draft = [...value];
  parts.forEach((part, i) => {
    part.addEventListener("input", () => {
      const value = part.value;
      w.setTimeout(() => {
        draft[i] = normalize && value ? String(Number(value)) : value;
        part.value = draft[i];
      }, 0);
    });
    part.addEventListener("focusout", (event) => {
      if (partialBlur && parts.includes(event.relatedTarget)) return;
      const date = w.JobsControlFields.calendarDate(
        `${draft[0]}/${draft[1]}/${draft[2]}`,
      );
      if (date && accept) {
        committed = date.iso;
        parts.forEach((node) => node.removeAttribute("aria-invalid"));
        root.querySelector('[data-automation-id="inputAlert"]')?.remove();
      }
      // Sonos commits the whole date on leaving the group. Committing only
      // the month resets the controlled date to an incomplete year-only value.
      else if (partialBlur && draft[0] && !draft[1] && !draft[2]) {
        draft.splice(0, 3, "", "", String(2000 + Number(draft[0])));
        parts.forEach((node, index) => {
          node.value = draft[index];
        });
      }
    });
  });
  w.document.querySelector("#next").onclick = () => clicks++;
  const reader = w.JobsControlFields.create(w.document, () => root, {
    write: true,
  });
  return {
    w,
    root,
    profile,
    parts,
    reader,
    phases,
    requests,
    view: () => view,
    act: (...args) => act(...args),
    clicks: () => clicks,
    committed: () => committed,
    run: (resolveAnswers) =>
      w.JobsAutomatic.advance({
        root,
        profile,
        action: "next",
        selector: "#next",
        resolveAnswers,
        setMessage: (phase) => phases.push(phase),
      }),
    close: () => w.close(),
  };
}

test("complete dates read as ISO; partial, impossible and optional blank dates preserve their meaning", () => {
  for (const [value, required, filled, invalid, raw] of [
    [["05", "19", "2027"], true, true, false, "2027-05-19"],
    [["05", "", "2027"], true, true, true, "05/__/2027"],
    [["02", "29", "2027"], true, true, true, "02/29/2027"],
    [["", "", ""], false, false, false, ""],
  ]) {
    const h = setup({ value, required });
    try {
      const row = h.reader.scan()[0];
      assert.equal(row.raw, raw);
      assert.equal(row.public.filled, filled);
      assert.equal(row.public.invalid, invalid);
      if (invalid) assert.equal(h.reader.response(row), null);
      if (!required)
        assert.equal(h.w.JobsControlFields.needsAnswer(row.public), false);
      if (raw === "2027-05-19")
        assert.equal(h.reader.response(row).response, raw);
    } finally {
      h.close();
    }
  }
});

test("replacement during date entry cancels the remaining writes; persistent errors never count as acceptance", async () => {
  const h = setup();
  try {
    h.parts[0].addEventListener(
      "input",
      () => h.parts[1].replaceWith(h.parts[1].cloneNode(true)),
      { once: true },
    );
    await assert.rejects(
      h.reader.apply(h.reader.scan()[0], "2027-05-19"),
      /已变化/,
    );
    assert.equal(h.reader.scan()[0].group[1].value, "");
    assert.equal(h.parts[2].value, "");
  } finally {
    h.close();
  }
  const bad = setup({ invalid: true, accept: false });
  try {
    await assert.rejects(
      bad.reader.apply(bad.reader.scan()[0], "2027-05-19"),
      /尚未接受/,
    );
    assert.equal(bad.reader.state().ready, false);
  } finally {
    bad.close();
  }
});

test("month-only answer reaches AI; missing precision stays empty until a complete user answer", async () => {
  const h = setup({ invalid: true });
  try {
    assert.equal(
      await h.run(async () => [{ index: 0, answer: "May 2027" }]),
      false,
    );
    assert.equal(h.requests.length, 1);
    assert.equal(h.clicks(), 0);
    assert(h.parts.every((part) => part.value === ""));
    const view = h.view();
    assert.equal(view.items.length, 1);
    assert.equal(view.items[0].editor.inputType, "date");
    assert.equal(view.items[0].originalQuestion, question + "*");
    const result = await h.act("answer", view.items[0].id, {
      value: "2027-05-19",
      version: view.items[0].editor.version,
    });
    assert.equal(result.ok, true);
    assert.equal(h.committed(), "2027-05-19");
    assert.equal(h.clicks(), 0);
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.clicks(), 1);
    assert.equal(h.requests.length, 1);
  } finally {
    h.close();
  }
});
