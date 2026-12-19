import { fixtureAnswers } from "./helpers/fixture-provider.mjs";
import { installReaders } from "./helpers/readers.mjs";
import { readModule } from "./helpers/module-source.mjs";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
import fs from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { menuFixture } from "./helpers/menu-fixtures.mjs";
import { legacySelectFixture } from "./helpers/legacy-select-fixtures.mjs";
import {
  fixture as choiceFixture,
  kinds as choiceKinds,
} from "./helpers/ats-choice-fixtures.mjs";
import { tagFixture } from "./helpers/tag-fixtures.mjs";
import { icimsFixture } from "./helpers/icims-fixture.mjs";
import { successfactorsFixture } from "./helpers/successfactors-fixture.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";

const shape = (reader) =>
  reader
    .scan()
    .map((row) => [
      row.node,
      row.public.question,
      row.public.type,
      row.public.component,
    ]);
function installedReader(window) {
  installReaders(window);
  return window.JobsControlFields.create(
    window.document,
    () => window.document.querySelector("form"),
    { write: true },
  );
}

// Change the caption without changing menu relations, site selectors or
// option values. The same widget must still be found and committed once.
function renameQuestion(node, caption) {
  const doc = node.ownerDocument;
  node.setAttribute("aria-label", caption);
  for (const element of doc.querySelectorAll(
    "label,.application-label,.body-question-label,h2",
  )) {
    if (element.children.length || element.htmlFor?.startsWith("choice-"))
      continue;
    if (element.htmlFor === "other-native" || element.htmlFor === "other")
      continue;
    element.textContent = caption;
  }
}

test("all component modules loaded together preserve each menu and search family identity and writer", async () => {
  const cases = [
    ...["adp", "bamboohr", "dayforce"].map((kind) => () => {
      const h = menuFixture(kind);
      return {
        ...h,
        window: h.w,
        reader: h.w.JobsControlFields.create(
          h.doc,
          () => h.doc.querySelector("form"),
          { write: true },
        ),
        canonical: h.node,
        answer: "Beta",
      };
    }),
    ...[
      "pinpoint",
      "rippling",
      "rippling-legacy",
      "greenhouse",
      "greenhouse-location",
      "rippling-location",
      "ashby",
      "lever",
      "seek",
    ].map((kind) => () => ({
      ...legacySelectFixture(kind),
      answer: "California",
    })),
    ...choiceKinds.map((kind) => async () => {
      const h = await choiceFixture(kind);
      return {
        ...h,
        window: h.w,
        canonical: h.control,
        answer: kind === "tiktok-month" ? "2027-05" : "Daytime",
      };
    }),
  ];
  for (const create of cases) {
    const h = await create();
    try {
      const before = shape(h.reader);
      const reader = installedReader(h.window);
      assert.deepEqual(
        shape(reader),
        before,
        "Unrelated modules must not claim or hide " + before[0]?.[3],
      );
      renameQuestion(h.canonical, "Alternate prompt");
      const row = reader.scan().find((row) => row.node === h.canonical);
      assert(row);
      assert.match(
        row.public.question,
        /Alternate prompt/,
        row.public.component + " : " + row.public.question,
      );
      await reader.apply(row, h.answer);
      assert.equal(
        reader.scan().find((row) => row.node === h.canonical).public.filled,
        true,
        row.public.component,
      );
    } finally {
      h.close();
    }
  }
});

test("all modules preserve iCIMS/SF canonical fields and suppress tag editor search duplicates", async () => {
  for (const kind of ["icims", "successfactors", "seek", "ultipro"]) {
    const h =
      kind === "icims"
        ? icimsFixture()
        : kind === "successfactors"
          ? successfactorsFixture()
          : tagFixture(kind);
    const window = h.window || h.w,
      doc = h.doc;
    try {
      if (["seek", "ultipro"].includes(kind)) h.open();
      const isolated = window.JobsControlFields.create(
        doc,
        () => doc.querySelector("form"),
        { write: true },
      );
      const before = shape(isolated);
      const reader = installedReader(window);
      assert.deepEqual(shape(reader), before, kind);
      const node =
        kind === "icims"
          ? h.trigger
          : kind === "successfactors"
            ? reader.scan()[0].node
            : h.editor;
      renameQuestion(node, "Alternate prompt");
      const row = reader.scan().find((row) => row.node === node);
      assert(row, kind);
      assert.match(
        row.public.question,
        /Alternate prompt/,
        kind + " : " + row.public.question,
      );
      await reader.apply(
        row,
        ["seek", "ultipro"].includes(kind)
          ? ["Physics", "Python"]
          : "California",
      );
      assert.equal(
        reader.scan().find((row) => row.node === node).public.filled,
        true,
        kind,
      );
    } finally {
      h.close();
    }
  }
});

test("a custom month picker commits a verified Profile month without a fabricated day", async () => {
  const h = await choiceFixture("tiktok-month");
  const profile = {
    profileName: "Fixture",
    educationData: [{ school: "Example University", endDate: "2027-05" }],
  };
  let calls = 0;
  h.doc.getElementById("month-end").remove();
  h.control.setAttribute(
    "aria-label",
    "What is your expected graduation month and year?*",
  );
  h.w.chrome = {
    runtime: {
      id: "fixture",
      sendMessage: withQuestionTypes(async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:auto-answers") {
          calls++;
          return {
            data: {
              answers: fixtureAnswers(
                h.w.JobsProfileAnswers,
                message.fields,
                profile,
              ),
            },
          };
        }
        return {};
      }),
    },
  };
  try {
    installReaders(h.w);
    for (const name of [
      "prepare-answers",
      "request-answers",
      "search-answer",
      "automatic-flow",
      "automatic-field-policy",
      "option-match",
      "profile-answers",
      "form-pipeline",
      "operator-state",
      "calendar-date",
      "review-view",
      "page-review",
      "review-presenter",
      "ai-review",
      "operation-context",
      "site-error-reload",
      "automatic-fill",
    ])
      h.w.eval(
        await readModule(
          new URL("../src/custom/" + name + ".js", import.meta.url),
          "utf8",
        ),
      );
    installAnswerResolver(h.w);
    assert.equal(
      await h.w.JobsAutomatic.advance({
        root: h.root,
        profile,
        action: "fill",
      }),
      true,
    );
    assert.equal(h.reader.scan()[0].raw, "2027-05");
    assert.equal(calls, 0, "known month fills without a provider request");
  } finally {
    h.close();
  }
});
