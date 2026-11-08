import test from "node:test";
import assert from "node:assert/strict";
import { popupPage, until } from "./helpers/popup-page.mjs";

test("the popup exposes the enabled default and saves the switch without replacing other preferences", async () => {
  let settings = {
    autofillSettings: { autoSubmit: false, autoStart: true },
    other: "retained",
  };
  const h = popupPage(async () => ({ error: "No job selected" }), {
    get: async () => ({ settings: structuredClone(settings) }),
    set: async (values) => {
      settings = structuredClone(values.settings);
    },
  });
  try {
    await h.openTool("自动关闭已结束页面");
    const control = () => h.w.document.querySelector('input[role="switch"]');
    await until(() => control() && !control().disabled);
    assert.equal(control().checked, true);
    control().click();
    await until(
      () => settings.autofillSettings.autoCloseFinishedPages === false,
    );
    assert.equal(settings.autofillSettings.autoStart, true);
    assert.equal(settings.autofillSettings.autoSubmit, false);
    assert.equal(settings.other, "retained");
    assert.match(h.w.document.body.textContent, /保留此页/);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});
