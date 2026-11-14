import test from "node:test";
import assert from "node:assert/strict";
import { popupPage, until } from "./helpers/popup-page.mjs";

const options = [
  { id: "ng", profileName: "Main", tag: "newgrad", isDefault: true },
  { id: "ng2", profileName: "Backend", tag: "newgrad", isDefault: false },
  { id: "intern", profileName: "Summer", tag: "internship", isDefault: true },
];
const text = (h) => h.w.document.body.textContent;
const profileButton = (h) =>
  [...h.w.document.querySelectorAll("#jobs-profile-switch button")].find(
    (button) => /资料$/.test(button.textContent),
  );
const profileItems = (h) => [
  ...h.w.document.querySelectorAll(
    '[aria-label="本页资料"] [role^="menuitem"]',
  ),
];
async function chooseProfile(h, name) {
  await until(() => profileButton(h)?.disabled === false);
  profileButton(h).click();
  await until(() => profileItems(h).some((n) => h.labelOf(n) === name));
  profileItems(h)
    .find((n) => h.labelOf(n) === name)
    .click();
}

test("unbound pages show the job kind and the Profile filling would use without claiming a binding", async () => {
  const h = popupPage(async (msg) =>
    msg.type === "jobs:popup-profile"
      ? {
          data: {
            available: true,
            page: true,
            bound: false,
            jobKind: "intern",
            profileId: "intern",
            profileName: "Summer",
            source: "resolved",
            options,
          },
        }
      : { error: "当前页面无法识别岗位" },
  );
  try {
    await until(() => text(h).includes("岗位：实习 · 资料：Summer"));
    assert(!text(h).includes("改为"));
    assert(
      h.w.document
        .getElementById("jobs-profile-hint")
        .textContent.includes("此页面尚未绑定资料"),
    );
  } finally {
    h.close();
  }
});

test("a page with no Profile to use asks for one, and the list shows every Profile with its tag and default", async () => {
  let current = {
    available: true,
    page: true,
    bound: false,
    jobKind: null,
    profileId: null,
    profileName: "",
    needsChoice: true,
    url: "https://ats.example/apply",
    options,
  };
  const actions = [];
  const h = popupPage(async (msg) => {
    actions.push(msg);
    if (msg.type !== "jobs:popup-profile")
      return { error: "当前页面无法识别岗位" };
    if (msg.action === "select")
      current = {
        ...current,
        bound: true,
        needsChoice: false,
        profileId: msg.profileId,
        profileName: options.find((o) => o.id === msg.profileId).profileName,
        source: "manual",
      };
    return { data: structuredClone(current) };
  });
  try {
    await until(() => text(h).includes("岗位：未识别 · 资料：待选择"));
    assert.equal(profileButton(h).textContent, "选择资料");
    assert.match(
      h.w.document.getElementById("jobs-profile-hint").textContent,
      /请先选择本页使用的资料/,
    );
    profileButton(h).click();
    await until(() => profileItems(h).length === 4);
    assert.deepEqual(
      profileItems(h).map((n) => n.textContent),
      ["Main全职 · 默认", "Backend全职", "Summer实习 · 默认", "新建资料…"],
    );
    profileItems(h)
      .find((n) => h.labelOf(n) === "Summer")
      .click();
    await until(() => text(h).includes("岗位：未识别 · 资料：Summer"));
    const select = actions.find((a) => a.action === "select");
    assert.equal(select.profileId, "intern");
    assert.equal(select.stop, false);
    assert.equal(select.url, "https://ats.example/apply");
    assert.equal(profileButton(h).textContent, "更换资料");
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

test("a page waiting for the choice takes the Profile already shown when the person picks it", async () => {
  let current = {
    available: true,
    page: true,
    bound: true,
    jobKind: "intern",
    profileId: "intern",
    profileName: "Summer",
    source: "resolved",
    needsChoice: true,
    url: "https://ats.example/apply",
    options,
  };
  const actions = [];
  const h = popupPage(async (msg) => {
    actions.push(msg);
    if (msg.type !== "jobs:popup-profile")
      return { error: "当前页面无法识别岗位" };
    if (msg.action === "select")
      current = { ...current, needsChoice: false, source: "manual" };
    return { data: structuredClone(current) };
  });
  try {
    await until(() => text(h).includes("岗位：实习 · 资料：Summer"));
    assert.equal(profileButton(h).textContent, "选择资料");
    assert.match(
      h.w.document.getElementById("jobs-profile-hint").textContent,
      /本页在等你选择资料/,
    );
    await chooseProfile(h, "Summer");
    await until(() => actions.some((a) => a.action === "select"));
    assert.equal(
      actions.find((a) => a.action === "select").profileId,
      "intern",
    );
    await until(() => profileButton(h).textContent === "更换资料");
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

test("switching during a started run asks first, then stops it; the job keeps its kind", async () => {
  let current = {
    available: true,
    page: true,
    bound: true,
    running: true,
    jobKind: "newgrad",
    profileId: "ng",
    profileName: "Main",
    source: "resolved",
    url: "https://ats.example/apply",
    options,
  };
  const actions = [];
  const h = popupPage(async (msg) => {
    actions.push(msg);
    if (msg.type !== "jobs:popup-profile")
      return { error: "当前页面无法识别岗位" };
    if (msg.action === "select")
      current = {
        ...current,
        running: false,
        profileId: msg.profileId,
        profileName: options.find((o) => o.id === msg.profileId).profileName,
        source: "manual",
      };
    return { data: structuredClone(current) };
  });
  const selects = () => actions.filter((a) => a.action === "select");
  const dialogButton = (label) =>
    [...h.w.document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent === label,
    );
  try {
    await until(() => text(h).includes("岗位：全职 · 资料：Main"));
    await chooseProfile(h, "Summer");
    await until(() => dialogButton("停止并更换"));
    assert.match(
      h.w.document.querySelector('[role="dialog"]').textContent,
      /停止本次填写，已填的内容保留/,
    );
    dialogButton("取消").click();
    await until(() => !h.w.document.querySelector('[role="dialog"]'));
    assert.equal(selects().length, 0);
    await chooseProfile(h, "Summer");
    await until(() => dialogButton("停止并更换"));
    dialogButton("停止并更换").click();
    await until(() => text(h).includes("岗位：全职 · 资料：Summer"));
    assert.deepEqual(
      selects().map((a) => [a.profileId, a.stop]),
      [["intern", true]],
    );
    // A later storage change refreshes the panel.
    current = { ...current, profileId: "ng2", profileName: "Backend" };
    h.changed.emit({ jobsProfileChoices: {} }, "local");
    await until(() => text(h).includes("资料：Backend"));
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

test("the popup names the four page flow switches the page runs with", async () => {
  const h = popupPage(async (msg) =>
    msg.type === "jobs:popup-profile"
      ? {
          data: {
            available: true,
            bound: true,
            page: true,
            jobKind: "intern",
            profileId: "intern",
            profileName: "Summer",
            options,
            settings: {
              enabled: true,
              autofillSettings: {
                autoStart: false,
                autoClickNextPage: true,
                autoSubmit: false,
              },
            },
          },
        }
      : { error: "当前页面无法识别岗位" },
  );
  try {
    await h.openMenu();
    const flow = () => h.items().find((n) => h.labelOf(n) === "页面流程");
    await until(
      () =>
        flow()?.querySelector('[data-slot="description"]')?.textContent ===
        "自动开始关 · 自动下一页开 · 自动提交关 · 自动关闭开",
    );
    assert.notEqual(flow().getAttribute("aria-disabled"), "true");
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});
