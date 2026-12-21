import { typedAnswer } from "./helpers/typed-answer.mjs";

import { formSource } from "./helpers/fixture.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource();

const dom = new JSDOM('<div id="root"></div>', {
    url: "https://job-boards.greenhouse.io/embed/job_app?for=fixture",
    runScripts: "outside-only",
  }),
  w = dom.window;
Object.assign(globalThis, {
  window: w,
  document: w.document,
  HTMLElement: w.HTMLElement,
});
const React = await import("react"),
  { createRoot } = await import("react-dom/client"),
  { flushSync, createPortal } = await import("react-dom");
w.eval(pageSource);
w.J = (path) =>
  w.document.evaluate(
    path,
    w.document,
    null,
    w.XPathResult.FIRST_ORDERED_NODE_TYPE,
    null,
  ).singleNodeValue;

// The adapter writes a labelled Greenhouse select through a pipeline binding:
// this control's own options, the shared answer rule and a verified commit.
w.greenhouseSelect = async (labelXPath, answer) => {
  const label = w.J(labelXPath),
    input = w.J(
      labelXPath + '/following-sibling::div//input[@role="combobox"]',
    );
  const spec =
    answer && typeof answer === "object"
      ? answer
      : answer
        ? typedAnswer(w.JobsProfileAnswers, label?.textContent, {
            educationData: [{ school: answer }],
          })?.optionSpec ||
          w.JobsProfileAnswers.knownSpec(label?.textContent, answer)
        : null;
  return (
    await w.JobsFormPipeline.bind([
      { name: "fixture", find: () => input, answer: spec },
    ])
  )[0];
};
// The rules' one decision for a row, as the run passes it to the option reader.
const decided = (row, profile) => {
  const result = typedAnswer(
    w.JobsProfileAnswers,
    row.public.question,
    profile,
    row.public,
  );
  return {
    optionSpec: result?.optionSpec,
    answer: result?.optionSpec?.query ?? result?.answer,
  };
};
const until = w.JobsDOMWait.until;
w.JobsDOMWait.until = (read, options) =>
  until(read, { ...options, timeout: Math.min(options.timeout, 250) });
after(() => w.close());

function fixture({
  id = "school--0",
  labels = ["University of California - Berkeley"],
  commit = true,
  error = false,
  initial = "",
  portal = false,
  delay = 30,
  finite = false,
  filter = () => labels,
  multi = false,
  question,
  display = (label) => label,
  optionContent = (label) => label,
  placeholderDescription = false,
} = {}) {
  const root = createRoot(w.document.getElementById("root")),
    queries = [],
    clicks = [],
    keys = [];
  function Field() {
    const [query, setQuery] = React.useState(""),
      [selected, setSelected] = React.useState(
        multi ? (Array.isArray(initial) ? initial : []) : initial,
      ),
      [open, setOpen] = React.useState(false),
      [options, setOptions] = React.useState([]),
      [loading, setLoading] = React.useState(false);
    const hasValue = multi ? selected.length > 0 : !!selected;
    React.useEffect(() => {
      setOptions([]);
      setLoading(false);
      if (open && (query || finite)) {
        setLoading(true);
        const timer = w.setTimeout(() => {
          setOptions(filter(query));
          setLoading(false);
        }, delay);
        return () => w.clearTimeout(timer);
      }
    }, [query, open]);
    const choose = (label) => {
      clicks.push(label);
      if (commit) {
        setSelected(multi ? [...selected, label] : label);
        setQuery("");
        setOpen(false);
      }
    };
    const popup =
      open &&
      React.createElement(
        "div",
        { role: "listbox", id: id + "-list", "aria-multiselectable": multi },
        options
          .filter((label) => !multi || !selected.includes(label))
          .map((label, index) =>
            React.createElement(
              "div",
              { role: "option", key: index, onClick: () => choose(label) },
              optionContent(label),
            ),
          ),
      );
    return React.createElement(
      "div",
      { className: "select" },
      React.createElement(
        "label",
        { id: id + "-label", htmlFor: id },
        question ||
          (id === "candidate-location" ? "Location (City)" : "School"),
      ),
      React.createElement(
        "div",
        {
          className: multi
            ? "select__value-container select__value-container--is-multi"
            : "select__value-container",
        },
        multi
          ? selected.map((label) =>
              React.createElement(
                "div",
                { className: "select__multi-value", key: label },
                React.createElement(
                  "div",
                  { className: "select__multi-value__label" },
                  label,
                ),
                React.createElement(
                  "div",
                  {
                    className: "select__multi-value__remove",
                    role: "button",
                    onClick: () => {
                      if (commit) {
                        setSelected(selected.filter((item) => item !== label));
                        setOpen(false);
                      }
                    },
                  },
                  "Remove",
                ),
              ),
            )
          : selected &&
              React.createElement(
                "div",
                { className: "select__single-value" },
                display(selected),
              ),
        placeholderDescription &&
          !hasValue &&
          React.createElement(
            "div",
            { id: id + "-placeholder", className: "select__placeholder" },
            "Select...",
          ),
        React.createElement("input", {
          id,
          className: "select__input",
          role: "combobox",
          value: query,
          "aria-describedby":
            placeholderDescription && !hasValue
              ? id + "-placeholder"
              : undefined,
          "aria-labelledby": id + "-label",
          "aria-controls": open ? id + "-list" : undefined,
          "aria-expanded": open,
          "aria-required": true,
          "aria-invalid": !hasValue || error,
          "aria-errormessage": id + "-error",
          onChange: (e) => {
            queries.push(e.target.value);
            setQuery(e.target.value);
          },
          // Observed Greenhouse wrapper controls menuIsOpen via onKeyUp/code.
          // React Select's own keydown handler cannot override that prop.
          onKeyDown: (e) => {
            keys.push(e.key);
            if (e.key === "Enter" && open && options.length) choose(options[0]);
          },
          onKeyUp: (e) => {
            if (e.code === "Escape" || e.code === "Tab") setOpen(false);
            else if (e.code !== "Enter") setOpen(true);
          },
          onBlur: () => {
            if (!selected) setQuery("");
            setOpen(false);
          },
        }),
        portal ? createPortal(popup, w.document.body) : popup,
        // React Select's menu notices while an async search is pending or empty.
        open &&
          (query || finite) &&
          (loading || !options.length) &&
          React.createElement(
            "div",
            {
              className:
                "select__menu-notice select__menu-notice--" +
                (loading ? "loading" : "no-options"),
            },
            loading ? "Loading..." : "No options",
          ),
      ),
      (!hasValue || error) &&
        React.createElement(
          "p",
          { id: id + "-error", className: "helper-text--error" },
          "Required",
        ),
    );
  }
  flushSync(() => root.render(React.createElement(Field)));
  const input = w.document.getElementById(id);
  const choose = (answer, options) =>
    w.greenhouseSelect(
      `//label[@id='${id}-label']`,
      options?.address
        ? w.JobsProfileAnswers.locationSpec(options.address)
        : answer,
    );
  return {
    input,
    choose,
    queries,
    clicks,
    keys,
    reader: w.JobsControlFields.create(w.document),
    close: () => flushSync(() => root.unmount()),
  };
}

test("cached menu choices return to recognition before the AI answer fallback", async (t) => {
  const f = fixture({
    id: "question_notice",
    question:
      "By selecting yes to this question you confirm that you have read Example's Applicant Privacy Notice.",
    labels: ["Yes"],
    finite: true,
  });
  const profile = {
    profileName: "Fixture",
    applicationData: { defaultAnswers: ["terms"] },
  };
  const seenOptions = [];
  let fallbackCalls = 0;
  const previousChrome = w.chrome;
  const shortenedWait = w.JobsDOMWait.until;
  w.JobsDOMWait.until = until;
  t.after(() => {
    w.chrome = previousChrome;
    w.JobsDOMWait.until = shortenedWait;
    f.close();
  });
  w.chrome = {
    runtime: {
      async sendMessage(message) {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:question-types") {
          const [field] = message.fields;
          seenOptions.push(Array.from(field.options));
          const type = field.options.length
            ? { type: "application_terms", parameters: { affirm: "Yes" } }
            : { type: null, confidence: 0.59 };
          return { data: { types: { [field.fieldId]: type } } };
        }
        if (message.type === "jobs:auto-answers") fallbackCalls++;
        return {};
      },
    },
  };
  w.initializeReviewPresenter();
  w.initializeAiReview();
  await w.JobsAutomatic.advance({
    root: w.document.getElementById("root"),
    profile,
    action: "fill",
    resolveAnswers: w.JobsAnswerResolver.resolve,
  });
  assert.deepEqual(seenOptions, [[], ["Yes"]]);
  assert.deepEqual(f.clicks, ["Yes"]);
  assert.equal(fallbackCalls, 0);
});

test("custom school searches do not pick a profile education when several are present", async () => {
  const f = fixture({
    id: "question_college",
    question: "Which college did you attend?",
  });
  try {
    const writer = w.JobsControlFields.create(w.document, () => w.document, {
      write: true,
    });
    const options = await writer.readOptions(
      writer.scan()[0],
      () => true,
      decided(writer.scan()[0], {
        educationData: [{ school: "First" }, { school: "Second" }],
      }),
    );
    assert.equal(options.length, 0);
    assert.deepEqual(f.queries, []);
    assert.deepEqual(f.clicks, []);
  } finally {
    f.close();
  }
});

test("missing and ambiguous school matches stay empty and never select a similar school", async () => {
  for (const [labels, answer] of [
    [["Berkeley College"], "University of California, Berkeley"],
    // One name under two different state suffixes is two schools.
    [["Columbia College (MO)", "Columbia College (SC)"], "Columbia College"],
  ]) {
    const f = fixture({ labels });
    try {
      assert.equal(await f.choose(answer), null);
      assert.deepEqual(f.clicks, []);
      assert.equal(f.input.value, "");
      assert.equal(f.reader.state().ready, false);
      assert(!f.keys.includes("Enter"));
    } finally {
      f.close();
    }
  }
});

test("IXL reads and commits education choices from roleless React Select menus", async (t) => {
  const page = new JSDOM(
    `<div id="job-application-mount-point"><form class="job-application-form">
      <input name="first_name"><input name="email">
      <div class="efg__field"><label for="educations.1.school_name_id">School</label>
        <div class="sf__select-field"><input id="educations.1.school_name_id" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-required="true"></div>
      </div>
      <div class="efg__field"><label for="educations.1.discipline_id">Field of study</label>
        <div class="df__select-field"><input id="educations.1.discipline_id" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-required="true"></div>
      </div>
      <button class="jaf__submit" type="submit">Submit</button>
    </form></div>`,
    {
      url: "https://www.ixl.com/company/careers/apply?gh_jid=123",
      runScripts: "outside-only",
    },
  );
  t.after(() => page.window.close());
  const host = page.window;
  host.eval(pageSource);
  const wait = host.JobsDOMWait.until;
  host.JobsDOMWait.until = (read, options) =>
    wait(read, { ...options, timeout: Math.min(options.timeout, 250) });
  const doc = host.document;
  const writer = host.JobsControlFields.create(
    doc,
    () => doc.querySelector("form"),
    {
      write: true,
    },
  );

  for (const [index, [prefix, label]] of [
    ["sf", "Stanford University"],
    ["df", "Physics"],
  ].entries()) {
    const input = doc.querySelector(`.${prefix}__select-field input`);
    const menuId = `react-select-${index + 2}-listbox`;
    const close = () => {
      doc.getElementById(menuId)?.remove();
      input.removeAttribute("aria-controls");
      input.setAttribute("aria-expanded", "false");
    };
    const renderMenu = () => {
      close();
      input.setAttribute("aria-controls", menuId);
      input.setAttribute("aria-expanded", "true");
      const menu = doc.createElement("div");
      menu.id = menuId;
      menu.className = `${prefix}__menu`;
      if (input.value) {
        const option = doc.createElement("div");
        option.className = `${prefix}__option`;
        option.id = `react-select-${index + 2}-option-0`;
        option.textContent = label;
        option.addEventListener("click", () => {
          const selected = doc.createElement("div");
          selected.className = `${prefix}__single-value`;
          selected.textContent = label;
          input.before(selected);
          input.value = "";
          close();
        });
        menu.append(option);
      } else {
        menu.innerHTML = `<div class="${prefix}__menu-notice--no-options">Start typing</div>`;
      }
      input.after(menu);
    };
    input.addEventListener("input", renderMenu);
    input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") renderMenu();
      if (event.key === "Escape") close();
    });
    const row = () => writer.scan().find((field) => field.node === input);
    const answer = host.JobsProfileAnswers.knownSpec(
      row().public.question,
      label,
    );
    const options = await writer.readOptions(row(), () => true, {
      answer: label,
      optionSpec: answer,
    });
    assert.deepEqual(
      Array.from(options, (option) => option.label),
      [label],
    );
    assert.equal(row().public.filled, false);
    await host.JobsFormPipeline.bind([
      { name: prefix, find: () => input, answer },
    ]);
    assert.equal(row().raw, label);
    assert.equal(row().public.filled, true);
  }
});

test("candidate location needs country context and rejects same city in a different country", async () => {
  const f = fixture({
    id: "candidate-location",
    labels: ["San Leandro, California, Mexico"],
  });
  try {
    assert.equal(await f.choose("San Leandro, California"), null);
    assert.equal(
      await f.choose("San Leandro, California, United States"),
      null,
    );
    assert.equal(
      await f.choose("", {
        address: {
          city: "San Leandro",
          state: "California",
          country: "United States",
        },
      }),
      null,
    );
    assert.deepEqual(f.clicks, []);
  } finally {
    f.close();
  }
});

test("Greenhouse multiple choices read committed pills, add exact options and replace only when requested", async () => {
  const f = fixture({
    id: "12345",
    multi: true,
    finite: true,
    labels: ["A", "B", "C"],
    question: "Choose skills",
  });
  try {
    const writer = w.JobsControlFields.create(w.document, () => w.document, {
      write: true,
    });
    assert.equal(writer.scan()[0].public.type, "select-multiple");
    assert.equal(writer.scan()[0].public.filled, false);
    const options = await writer.readOptions(writer.scan()[0]);
    assert.deepEqual(
      Array.from(options, (o) => o.value),
      ["A", "B", "C"],
    );
    await writer.apply(writer.scan()[0], ["A", "C"]);
    assert.deepEqual(Array.from(writer.scan()[0].raw), ["A", "C"]);
    assert.equal(writer.response(writer.scan()[0]).response, "A; C");
    await assert.rejects(
      writer.apply(writer.scan()[0], ["B"]),
      /editable empty/,
    );
    await writer.apply(writer.scan()[0], ["B", "C"], () => true, {
      replace: true,
    });
    assert.deepEqual(Array.from(writer.scan()[0].raw).sort(), ["B", "C"]);
    assert.equal(writer.state().ready, true);
    await assert.rejects(
      writer.apply(writer.scan()[0], ["Unknown"], () => true, {
        replace: true,
      }),
      /not committed/,
    );
    assert.deepEqual(
      Array.from(writer.scan()[0].raw).sort(),
      ["B", "C"],
      "unknown answer cannot erase existing selections",
    );
  } finally {
    f.close();
  }
});

function phoneCountryFixture({ initial = "", commit = true } = {}) {
  const labels = ["United States +1", "Canada +1", "Brazil +55"];
  const render = (label, text) =>
    React.createElement(
      React.Fragment,
      null,
      React.createElement("div", {
        className:
          "iti__flag iti__" + ["us", "ca", "br"][labels.indexOf(label)],
      }),
      text,
    );
  return fixture({
    id: "country",
    question: "Country*",
    labels,
    initial,
    commit,
    finite: true,
    display: (label) => render(label, label.split(" ").at(-1)),
    optionContent: (label) => render(label, label),
  });
}

test("an unchanged country flag cannot confirm a refused same-code replacement", async () => {
  const f = phoneCountryFixture({ initial: "United States +1", commit: false });
  try {
    const result = await w.JobsControlFields.chooseSpec(
      f.input,
      w.JobsProfileAnswers.countrySpec("Canada"),
      { replace: true },
    );
    assert.equal(result, null);
    assert.equal(f.reader.scan()[0].raw, "+1");
  } finally {
    f.close();
  }
});
