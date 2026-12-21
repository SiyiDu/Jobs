import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { ASHBY_FIELD_ERROR } from "../src/custom/ashby-page-state.js";
const dom = new JSDOM('<div id="root"></div>', {
  url: "https://jobs.ashbyhq.com/fixture/application",
  runScripts: "outside-only",
});
const w = dom.window;
Object.assign(globalThis, {
  window: w,
  document: w.document,
  HTMLElement: w.HTMLElement,
});
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { flushSync } = await import("react-dom");
const savedSource = await formSource([
  "ashby-saved-controls",
  "ashby-page-state",
]);
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(read) {
  for (let i = 0; i < 100; i++) {
    if (read()) return;
    await pause();
  }
  assert.fail("condition did not become true");
}
function fixture(types = ["text", "text"], labels = []) {
  let pending = [],
    server = {},
    calls = [],
    reject = false,
    dateReceipt = null;
  const definition = {
    definitions: [
      { kind: "OperationDefinition", name: { value: "ApiSetFormValue" } },
    ],
  };
  w.eval(savedSource);
  const root = createRoot(w.document.getElementById("root"));
  w.chrome = {
    runtime: {
      sendMessage: async (m) => ({
        data: await w.readAshbyCommit(m.path, m.phase, 180, ASHBY_FIELD_ERROR),
      }),
    },
  };
  function Field({ field, savedValue, kind }) {
    const [draft, setDraft] = React.useState(savedValue ?? "");
    const [, render] = React.useState(0);
    const timer = React.useRef();
    const ref = React.useRef({
      mutation:
        kind === "file"
          ? {
              definitions: [
                {
                  kind: "OperationDefinition",
                  name: { value: "ApiSetFormValueToFile" },
                },
              ],
            }
          : definition,
      result: { called: false, loading: false },
    });
    const invalid =
      kind === "url" && draft === "https://rejected.example.test/";
    const save = () => {
      if (invalid || draft === "" || draft === savedValue) return;
      ref.current.result = { called: true, loading: true };
      render((n) => n + 1);
      const dateParts =
        kind === "ashby-date" && draft.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      const stored = dateParts
        ? `${dateParts[3]}-${dateParts[1].padStart(2, "0")}-${dateParts[2].padStart(2, "0")}`
        : draft;
      const snapshot = { ...server, [field.path]: stored };
      calls.push(field.path);
      pending.push(() => {
        if (reject !== 429) server = snapshot;
        ref.current.result = {
          called: true,
          loading: false,
          ...(reject
            ? {
                error:
                  reject === 429
                    ? { networkError: { statusCode: 429 } }
                    : Error("fixture failure"),
              }
            : {
                data: {
                  [kind === "file" ? "setFormValueToFile" : "setFormValue"]: {
                    id: "fixture-form",
                    sections: [
                      {
                        fieldEntries: types.map((_, i) => ({
                          id: "entry-" + i,
                          fieldValue:
                            server["field-" + i] === undefined
                              ? null
                              : types[i] === "file"
                                ? { filename: server["field-" + i] }
                                : {
                                    value:
                                      types[i] === "ashby-date"
                                        ? (dateReceipt ?? server["field-" + i])
                                        : server["field-" + i],
                                  },
                        })),
                      },
                    ],
                  },
                },
              }),
        };
        render((n) => n + 1);
      });
    };
    React.useEffect(() => {
      if (kind === "yesno" || kind === "file" || kind === "ashby-date") {
        save();
        return;
      }
      timer.current = setTimeout(save, 500);
      return () => clearTimeout(timer.current);
    }, [draft]);
    if (kind === "file")
      return React.createElement("input", {
        id: field.path,
        type: "file",
        disabled: ref.current.result.loading,
        onChange: (e) => setDraft(e.target.files[0]?.name || ""),
      });
    if (kind === "yesno")
      return React.createElement(
        "div",
        { className: "ashby-application-form-input-yesno" },
        ...["Yes", "No"].map((label) =>
          React.createElement(
            "button",
            {
              type: "button",
              "data-option": label.toLowerCase(),
              "aria-pressed": draft === (label === "Yes"),
              onClick: () => setDraft(label === "Yes"),
            },
            label,
          ),
        ),
      );
    const input = React.createElement(
      kind === "textarea" ? "textarea" : "input",
      {
        id: field.path,
        "aria-label": "Fixture " + field.path,
        type:
          kind === "textarea"
            ? undefined
            : kind === "ashby-date"
              ? "text"
              : kind,
        className:
          kind === "ashby-date"
            ? "ashby-application-form-input-date"
            : undefined,
        ...(kind === "textarea" ? { children: draft } : { value: draft }),
        onChange: (e) => setDraft(e.target.value),
        onBlur: () => {
          if (kind === "ashby-date") return;
          clearTimeout(timer.current);
          save();
        },
      },
    );
    if (kind !== "url") return input;
    return React.createElement(
      React.Fragment,
      null,
      input,
      invalid &&
        React.createElement(
          "div",
          { className: "_validationError_fixture_140" },
          "Invalid URL",
        ),
    );
  }
  flushSync(() =>
    root.render(
      React.createElement(
        "form",
        null,
        ...types.map((kind, i) =>
          React.createElement(
            "div",
            {
              "data-field-path": "field-" + i,
              "data-field-entry-id": "entry-" + i,
              className: "ashby-application-form-field-entry",
            },
            React.createElement(
              "label",
              {
                className: "ashby-application-form-question-title",
                htmlFor: "field-" + i,
              },
              labels[i] || "Fixture " + i,
            ),
            React.createElement(Field, {
              field: { path: "field-" + i },
              savedValue: undefined,
              ...(kind === "file" ? { savedFile: undefined } : {}),
              kind,
            }),
          ),
        ),
      ),
    ),
  );
  const nodes = types.map((kind, i) =>
    kind === "yesno"
      ? w.document.querySelector(
          `[data-field-path="field-${i}"] .ashby-application-form-input-yesno`,
        )
      : w.document.getElementById("field-" + i),
  );
  return {
    nodes,
    calls,
    pending,
    get server() {
      return server;
    },
    set dateReceipt(v) {
      dateReceipt = v;
    },
    set reject(v) {
      reject = v;
    },
    close() {
      flushSync(() => root.unmount());
      delete w[Symbol.for("jobs.ashby.save-observations.v1")];
    },
  };
}
test("failed save keeps visible answer but cannot count as a committed field", async () => {
  const f = fixture(["text"]);
  try {
    f.reject = true;
    const done = chooseAnswer(f.nodes[0], "Synthetic retained draft");
    await until(() => f.pending.length === 1);
    f.pending.shift()();
    assert.equal(await done, null);
    assert.equal(f.nodes[0].value, "Synthetic retained draft");
    const row = w.JobsControlFields.create(w.document, () =>
      w.document.querySelector("form"),
    ).scan()[0];
    assert.equal(row.public.commitState, "unconfirmed");
  } finally {
    f.close();
  }
});
test("a later whole-form response losing an acknowledged field is rejected, including old receipt rereads", async () => {
  const f = fixture(["text", "text"]);
  try {
    const a = chooseAnswer(f.nodes[0], "First fixture");
    await until(() => f.pending.length === 1);
    const b = w.JobsControlFields.writeText(f.nodes[1], "Second fixture");
    await until(() => f.pending.length === 2);
    f.pending.shift()();
    assert.ok(await a);
    f.pending.shift()();
    await b;
    assert.equal(await w.JobsAshbySavedControls.verify(f.nodes[1]), false);
    assert.equal(await w.JobsAshbySavedControls.verify(f.nodes[0]), false);
  } finally {
    f.close();
  }
});

test("user edit during acknowledgement is retained and the superseded write fails", async () => {
  const f = fixture(["text"]);
  try {
    const done = chooseAnswer(f.nodes[0], "Original fixture");
    await until(() => f.pending.length === 1);
    w.JobsControlFields.writeValue(f.nodes[0], "User correction");
    f.pending.shift()();
    assert.equal(await done, null);
    assert.equal(f.nodes[0].value, "User correction");
  } finally {
    f.close();
  }
});

test("upload cannot reuse a prior receipt merely because the filename is the same", async () => {
  const f = fixture(["file"]);
  try {
    const first = w.JobsAshbySavedControls.upload(f.nodes[0], () => {
      Object.defineProperty(f.nodes[0], "files", {
        value: [new w.File(["synthetic"], "fixture.pdf")],
      });
      f.nodes[0].dispatchEvent(new w.Event("change", { bubbles: true }));
    });
    await until(() => f.pending.length === 1);
    f.pending.shift()();
    assert.equal(await first, undefined);
    // The page has accepted an earlier file, but this attempt gets no new save.
    assert.ok(
      (await w.JobsAshbySavedControls.upload(f.nodes[0], () => {})).hold,
    );
    assert.equal(f.calls.length, 1);
  } finally {
    f.close();
  }
});

test("a different saved calendar day remains unconfirmed and blocks later writes", async () => {
  const f = fixture(["ashby-date", "text"]);
  try {
    f.dateReceipt = "2032-09-03";
    const done = chooseAnswer(f.nodes[0], "09/02/2032");
    await until(() => f.pending.length === 1);
    f.pending.shift()();
    assert.equal(await done, null);
    assert.equal(await chooseAnswer(f.nodes[1], "Must not start"), null);
    assert.equal(f.nodes[1].value, "");
  } finally {
    f.close();
  }
});
