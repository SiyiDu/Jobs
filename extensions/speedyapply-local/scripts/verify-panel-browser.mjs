// Packaged HeroUI surface, synthetic data, isolated browser; no owner's tabs.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { buildPackage } from "./build.mjs";
import { discardCandidate } from "./package-state.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require(process.argv[2] || "playwright-core");
const root = path.resolve(import.meta.dirname, "..");
const output = path.resolve(root, "../../work/ui-side-panel");
await fs.mkdir(output, { recursive: true });
const stage = await buildPackage();
const browser = await chromium.launch({
  executablePath: process.argv[3],
  headless: true,
});
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 380, height: 900 } });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(/^https?:/, (route) => route.abort());
  await page.addInitScript(() => {
    const listeners = new Set();
    const tabs = new Set();
    let current = 12,
      value = "",
      version = 1,
      review = true,
      profileId = "intern";
    const options = [
      {
        id: "newgrad",
        profileName: "Synthetic NG",
        tag: "newgrad",
        isDefault: true,
      },
      {
        id: "intern",
        profileName: "Synthetic Intern",
        tag: "internship",
        isDefault: true,
      },
    ];
    const event = { addListener() {}, removeListener() {} };
    const notify = () =>
      listeners.forEach((fn) =>
        fn({ type: "jobs:panel-changed", tabId: current }, { id: "fixture" }),
      );
    globalThis.fixture = {
      commands: [],
      opened: [],
      switchTab() {
        current = 13;
        tabs.forEach((fn) => fn({ tabId: current, windowId: 5 }));
      },
    };
    const chrome = {
      tabs: {
        query: async () => [
          {
            id: current,
            windowId: 5,
            title:
              "Job Application for Summer Intern 2027 - Software Engineering Intern at Example University Recruiting",
            url: "https://fixture.invalid/job/" + current,
          },
        ],
        onActivated: {
          addListener: (fn) => tabs.add(fn),
          removeListener: (fn) => tabs.delete(fn),
        },
        onUpdated: event,
      },
      storage: { onChanged: event },
      runtime: {
        id: "fixture",
        onMessage: {
          addListener: (fn) => listeners.add(fn),
          removeListener: (fn) => listeners.delete(fn),
        },
        async sendMessage(message) {
          if (message.type === "jobs:popup-profile") {
            if (message.action === "select") profileId = message.profileId;
            return {
              data: {
                available: true,
                page: true,
                bound: true,
                jobKind: "intern",
                profileId,
                profileName: options.find((o) => o.id === profileId)
                  .profileName,
                source: "manual",
                options,
                settings: {
                  enabled: true,
                  autofillSettings: {
                    autoStart: true,
                    autoClickNextPage: false,
                    autoSubmit: false,
                    autoCloseFinishedPages: true,
                  },
                },
              },
            };
          }
          if (message.type === "jobs:job-action") return { state: "ready" };
          if (message.type === "jobs:console-read")
            return {
              data: {
                tabs: [
                  ["Data Engineer Intern", "Acme", "ai-review", true],
                  ["Platform Intern", "Globex", "ai-filling", false],
                  ["Backend Intern", "Initech", "confirmed", false],
                ].map(([jobTitle, company, phase, reviewPending], index) => ({
                  tabId: 30 + index,
                  windowId: 5,
                  index,
                  url: "https://fixture.invalid/other/" + index,
                  jobTitle,
                  company,
                  reviewPending,
                  status: {
                    phase,
                    text: {
                      "ai-review": "有答案待你确认",
                      "ai-filling": "正在填入 AI 回答",
                      confirmed: "投递成功",
                    }[phase],
                  },
                })),
              },
            };
          if (message.type === "jobs:panel-read")
            return current === 12
              ? {
                  status: review
                    ? { text: "有答案待你确认", phase: "ai-review" }
                    : {
                        text: "请检查后点下一步或提交",
                        phase: "page-complete",
                      },
                  review: review
                    ? {
                        id: "review",
                        documentId: "doc",
                        data: {
                          id: "review",
                          title: "需要你补充 · 1 项",
                          status: "",
                          action: "next",
                          canConfirm: true,
                          blockers: [
                            {
                              fieldId: "unlabelled",
                              question: "Unlabelled control",
                              reason: "unknown-requiredness",
                            },
                          ],
                          items: [
                            {
                              id: "0",
                              question: "你希望参与哪类项目？",
                              answer: value || "待补充",
                              empty: !value,
                              reason: "档案里没有这一项，请补充你的偏好。",
                              evidence: [
                                { profilePath: "synthetic.profile.path" },
                              ],
                              source: value ? "你的回答" : "待核对",
                              editor: {
                                kind: "textarea",
                                value,
                                version,
                                schemaVersion: 1,
                                valid: !!value,
                              },
                            },
                            {
                              id: "1",
                              question:
                                "你就读于哪所院校？若列表中没有，请选择“其他”。",
                              answer: "填写失败",
                              empty: true,
                              source: "待核对",
                              reviewState: "pending",
                              editor: {
                                kind: "options",
                                version: 1,
                                schemaVersion: 1,
                                valid: false,
                              },
                            },
                          ],
                        },
                      }
                    : null,
                }
              : { status: { text: "就绪" } };
          if (message.type === "jobs:review-action") {
            fixture.commands.push(message);
            if (message.action === "answer") {
              value = message.payload.value;
              version++;
            }
            if (message.action === "confirm") review = false;
            notify();
            return { ok: true };
          }
          return { ok: true };
        },
      },
    };
    Object.defineProperty(globalThis, "chrome", {
      value: chrome,
      configurable: true,
    });
    // Menu entries that open a tab are recorded; nothing leaves this page.
    globalThis.open = (...args) => {
      fixture.opened.push(args);
      return null;
    };
  });
  await page.goto(pathToFileURL(path.join(stage.stage, "popup.html")).href);
  await page.getByRole("textbox", { name: "你希望参与哪类项目？" }).waitFor();
  assert.equal(await page.locator(".evidence").count(), 0);
  await page.getByRole("button", { name: "更换资料" }).click();
  await page.getByRole("menuitemradio", { name: /Synthetic NG/ }).click();
  await page.getByText("岗位：实习 · 资料：Synthetic NG").waitFor();
  await page
    .getByRole("textbox", { name: "你希望参与哪类项目？" })
    .fill("I would like to work on developer tools.");
  await page.getByRole("button", { name: "确认并进入下一页" }).click();
  await page.getByText("请检查后点下一步或提交", { exact: true }).waitFor();
  const commands = await page.evaluate(() => fixture.commands);
  assert.deepEqual(
    commands.map((item) => item.action),
    ["answer", "confirm"],
  );
  assert.equal(
    commands[0].payload.value,
    "I would like to work on developer tools.",
  );
  await page.reload();
  await page.getByRole("textbox", { name: "你希望参与哪类项目？" }).waitFor();
  for (const width of [320, 380, 520]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.screenshot({
      path: path.join(output, `panel-${width}.png`),
      fullPage: true,
    });
  }
  // The tools menu keeps its three groups inside the narrow panel.
  for (const width of [320, 380]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: "更多操作" }).click();
    // Its accessible name comes from the trigger, not its own aria-label.
    const menu = page.getByRole("menu");
    await menu.waitFor();
    assert.deepEqual(await menu.locator("header").allTextContents(), [
      "本页",
      "设置",
      "记录与诊断",
    ]);
    assert.equal(
      await menu
        .getByRole("menuitem", { name: "页面流程" })
        .locator('[data-slot="description"]')
        .textContent(),
      "自动开始开 · 自动下一页关 · 自动提交关 · 自动关闭开",
    );
    await page.waitForFunction(
      () => !document.querySelector(".popup-menu[data-entering]"),
    );
    const box = await menu.boundingBox();
    assert(box.x >= 0 && box.x + box.width <= width);
    assert(box.width >= 240, "the menu keeps a readable width");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.screenshot({
      path: path.join(output, `panel-menu-${width}.png`),
    });
    if (width === 380) {
      await menu.getByRole("menuitem", { name: "页面流程" }).click();
      await menu.waitFor({ state: "detached" });
    } else {
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
    }
  }
  const opened = await page.evaluate(() => fixture.opened);
  assert.equal(opened.length, 1);
  assert.match(opened[0][0], /^https:\/\/[^/]+\/#\/settings\/flow$/);
  const style = await page.locator("#jobs-ai-review").evaluate((host) => {
    const button = host.shadowRoot.querySelector("#confirm");
    return {
      position: getComputedStyle(host).position,
      background: getComputedStyle(button).backgroundColor,
    };
  });
  assert.equal(style.position, "static");
  assert.notEqual(style.background, "rgba(0, 0, 0, 0)");
  await page.evaluate(() => fixture.switchTab());
  await page.waitForFunction(() => !document.querySelector("#jobs-ai-review"));
  assert.deepEqual(errors, []);
  await fs.writeFile(
    path.join(output, "verification.json"),
    JSON.stringify(
      {
        buildId: stage.buildId,
        widths: [320, 380, 520],
        style,
        checks: [
          "HeroUI packaged surface",
          "draft flushed before confirm",
          "tab switch clears review",
          "responsive no horizontal overflow",
          "tools menu groups fit the panel and the flow entry opens website settings",
        ],
        nativeSidePanelChromeUI: "not exercised",
        errors,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ output, style, errors }));
} finally {
  await browser.close();
  await discardCandidate(root, stage.stage);
}
