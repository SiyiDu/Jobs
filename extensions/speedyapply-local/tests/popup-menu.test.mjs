import test from "node:test";
import assert from "node:assert/strict";
import { popupPage, until } from "./helpers/popup-page.mjs";
import { JobsBrand } from "../src/custom/brand.js";

const groups = (h) =>
  [...h.w.document.querySelectorAll('[role="menu"] [role="group"]')].map(
    (group) => [
      group.querySelector("header").textContent,
      [...group.querySelectorAll('[role="menuitem"]')].map(h.labelOf),
    ],
  );

test("the tools menu groups its entries by purpose and holds no setting of its own", async () => {
  const writes = [];
  const h = popupPage(async () => ({ error: "No job selected" }), {
    get: async () => ({
      settings: { autofillSettings: { autoCloseFinishedPages: false } },
    }),
    set: async (values) => writes.push(values),
  });
  try {
    await h.openMenu();
    assert.deepEqual(groups(h), [
      ["本页", ["切换为 AI 操作", "删除当前岗位"]],
      ["设置", ["页面流程", "登录账号"]],
      ["记录与诊断", ["投递管理", "填写诊断"]],
    ]);
    assert.equal(
      h.w.document.querySelector('[role="menu"] [role="switch"]'),
      null,
    );
    assert.doesNotMatch(
      h.w.document.querySelector('[role="menu"]').textContent,
      /自动关闭已结束页面/,
    );
    assert.deepEqual(writes, []);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

test("setting and record entries open the matching website page, never the home page", async () => {
  const writes = [];
  const h = popupPage(async () => ({ error: "No job selected" }), {
    get: async () => ({}),
    set: async (values) => writes.push(values),
  });
  try {
    await h.chooseTool("页面流程");
    await until(() => h.opened.length === 1);
    assert.deepEqual(h.opened[0], [
      JobsBrand.website + "/#/settings/flow",
      "_blank",
      "noreferrer",
    ]);
    await until(() => !h.w.document.querySelector('[role="menu"]'));
    await h.chooseTool("投递管理");
    await until(() => h.opened.length === 2);
    assert.deepEqual(h.opened[1], [
      JobsBrand.website + "/#/applications",
      "_blank",
      "noreferrer",
    ]);
    await until(() => !h.w.document.querySelector('[role="menu"]'));
    await h.chooseTool("填写诊断");
    await until(() => h.opened.length === 3);
    assert.deepEqual(h.opened[2], ["diagnostics.html", "_blank"]);
    // Opening a page neither shows a dialog nor changes a stored setting.
    assert.equal(h.w.document.querySelector('[role="dialog"]'), null);
    assert.deepEqual(writes, []);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

test("the sign-in account stays a local dialog reached from the settings group", async () => {
  const h = popupPage(async () => ({ error: "No job selected" }), {
    get: async () => ({}),
    set: async () => {},
  });
  try {
    await h.openMenu();
    const account = h.items().find((n) => h.labelOf(n) === "登录账号");
    assert.equal(
      account.querySelector('[data-slot="description"]').textContent,
      "默认邮箱和密码，只存在本机",
    );
    account.click();
    await until(() => h.w.document.querySelector('[role="dialog"]'));
    assert.match(
      h.w.document.querySelector('[role="dialog"]').textContent,
      /登录账号/,
    );
    assert(h.w.document.getElementById("jobs-account-toggle"));
    assert.deepEqual(h.opened, []);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});
