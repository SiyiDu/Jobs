import test from "node:test";
import assert from "node:assert/strict";
import { captureCorpus } from "../src/custom/corpus-case.js";
import { recordCorpusOptions } from "../src/custom/corpus-observations.js";
import { readerWindow } from "../scripts/corpus-runner.mjs";
import { replayCorpusFlow } from "../scripts/corpus-flow.mjs";
import { withGeneratedTypes } from "./helpers/question-types.mjs";

const profile = {
  profileName: "Synthetic",
  nameData: { firstName: "Example" },
  contactData: { email: "example@example.test" },
  employmentData: { gender: "Female" },
};
const bound = { id: "synthetic", lastSync: "2026-01-01T00:00:00Z" };
function capture(
  html,
  url = "https://fixture.invalid/apply",
  record = () => {},
) {
  const dom = readerWindow(html, url);
  try {
    const reader = dom.window.JobsControlFields.create(dom.window.document);
    record(reader.scan());
    return captureCorpus({
      root: dom.window.document.querySelector("form"),
      rows: reader.scan(),
      platform: url.includes("myworkdayjobs") ? "workday" : "other",
    });
  } finally {
    dom.window.close();
  }
}
function answer(request, value = "Fixture answer") {
  return {
    answers: request.fields.map((field) => ({
      fieldId: field.fieldId,
      kind: "answer",
      value,
      questionZh: "测试问题",
      answerZh: "测试回答",
      reasonZh: "虚构资料",
      source: "ai",
      binding: { profileId: bound.id, profileVersion: bound.lastSync, field },
    })),
  };
}

function searchPage(recording) {
  return capture(
    '<form><div data-automation-id="formField-school"><label for="s">School</label><div data-automation-id="multiSelectContainer"><input id="s" data-uxi-widget-type="selectinput" aria-required="true"><ul data-automation-id="selectedItemList"></ul></div></div></form>',
    "https://example.myworkdayjobs.com/apply",
    (rows) => {
      if (recording)
        recordCorpusOptions(
          rows[0].node,
          ["Example University"],
          "Example University",
        );
    },
  );
}
test("unrecorded search is a gap even when the provider supplies a plausible label", async () => {
  const result = await replayCorpusFlow({
    page: searchPage(false),
    profile,
    bound,
    generate: withGeneratedTypes(async (request) =>
      answer(request, "Example University"),
    ),
  });
  assert.equal(result.fields[0].written, false);
  assert.equal(result.fields[0].readback, null);
  assert(result.gaps.some((gap) => gap.reason === "unrecorded_search"));
});
test("damaged labels and changed snapshot semantics are excluded before any model request", async () => {
  for (const damage of ["redacted", "semantics"]) {
    const page = capture(
      "<form><label>First name<input required></label></form>",
    );
    if (damage === "redacted") page.fields[0].question = "[private]";
    else
      page.trees[0].children[0].children[1].attrs["aria-label"] += " Required";
    const result = await replayCorpusFlow({
      page,
      profile,
      bound,
      generate: withGeneratedTypes(async () => {
        throw Error("Damaged snapshots cannot be scored");
      }),
    });
    assert.equal(result.excluded, true);
    assert.equal(result.requests.length, 0);
  }
});
