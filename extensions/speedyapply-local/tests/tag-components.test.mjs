import { fixtureSource } from "./helpers/fixture.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { tagFixture as fixture } from "./helpers/tag-fixtures.mjs";
const plain = (value) => JSON.parse(JSON.stringify(value));
const ultipro = await fixtureSource(["source/content/adapters/ultipro.js"], {
  doubles: {
    "control-fields": ["JobsControlFields"],
    "form-pipeline": ["JobsFormPipeline"],
  },
});

test("a tag matching only by containment is a different skill", async () => {
  const f = fixture("seek", { initial: ["JavaScript"] });
  try {
    f.open();
    assert.equal(
      await chooseAnswer(f.editor, ["JavaScript", "Java"], { replace: true }),
      f.editor,
    );
    assert.deepEqual(plain(f.controls.value(f.editor)), ["JavaScript", "Java"]);
  } finally {
    f.close();
  }
});

test("tag queries without a list entry stay unconfirmed; failed add never reports success", async () => {
  for (const kind of ["seek", "ultipro"]) {
    const f = fixture(kind, { accept: false });
    try {
      f.open();
      f.input.value = "Human draft";
      const row = f.reader.scan()[0];
      assert.equal(row.public.commitState, "unconfirmed");
      assert.equal(row.public.filled, false);
      assert.equal(await chooseAnswer(f.editor, ["Python"]), null);
      assert.equal(
        await chooseAnswer(f.editor, ["Python"], {
          replace: true,
          timeout: 20,
        }),
        null,
      );
      assert.deepEqual(plain(f.controls.value(f.editor)), []);
    } finally {
      f.close();
    }
  }
});

test("UltiPro reads saved skills in a Chinese section and leaves them alone on a second pass", async () => {
  const f = fixture("ultipro");
  try {
    f.doc.querySelector("h2").textContent = "技能";
    f.doc.querySelector("button").setAttribute("aria-label", "编辑技能");
    f.window.eval(ultipro);
    await f.window.ultiproFillSkills(["Python"]);
    await f.window.ultiproFillSkills(["Java"]);
    assert.deepEqual(plain(f.controls.value(f.controls.find(f.doc)[0])), [
      "Python",
    ]);
  } finally {
    f.close();
  }
});
