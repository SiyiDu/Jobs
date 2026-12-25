// Packaged HeroUI surface, synthetic data, isolated browser; no owner's tabs.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { verifyBrowser } from "./verify-browser.mjs";

await verifyBrowser("ui-side-panel", { width: 380, height: 900 }, verifyPanel);

async function verifyPanel({ page, stage, output, errors }) {
  await page.addInitScript(() => {
    const listeners = new Set();
    const tabs = new Set();
    let current = 12,
      value = "",
      version = 1,
      review = true,
      kind = "intern";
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
          if (message.type === "jobs:gmail")
            return message.action === "connect"
              ? { address: "a***@example.test" }
              : {};
          if (message.type === "jobs:popup-profile") {
            if (message.action === "select") kind = message.kind;
            return {
              data: {
                available: true,
                bound: true,
                kind,
                profileName: kind,
                source: "manual",
                choices: { intern: true, newgrad: true },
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
  await page.goto(pathToFileURL(path.join(stage, "popup.html")).href);
  await page.getByRole("textbox", { name: "你希望参与哪类项目？" }).waitFor();
  assert.equal(await page.locator(".evidence").count(), 0);
  await page.getByRole("button", { name: "改为全职" }).click();
  await page.getByRole("button", { name: "改为实习" }).press("Space");
  await page.getByRole("button", { name: "改为全职" }).waitFor();
  const shortcut = page.getByRole("button", { name: "N/A", exact: true });
  assert.equal(await shortcut.count(), 1, "only the blank free-text editor");
  await page
    .getByRole("textbox", { name: "你希望参与哪类项目？" })
    .fill("I would like to work on developer tools.");
  assert.equal(await shortcut.count(), 0, "protect unsent drafts");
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
  await shortcut.click();
  await shortcut.waitFor({ state: "hidden" });
  const answers = await page.evaluate(() => fixture.commands);
  assert.equal(answers.length, 1);
  const [quick] = answers;
  assert.equal(quick.action, "answer");
  assert.equal(quick.itemId, "0");
  assert.deepEqual(quick.payload, { value: "N/A", version: 1 });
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
      "自动开始开 · 自动下一页关 · 开放题免审关 · 自动提交关 · 自动关闭开 · 答完切页关",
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
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "邮箱验证" }).click();
  const gmail = page.getByRole("dialog");
  await gmail.getByRole("button", { name: "连接 Gmail" }).click();
  await gmail.getByText("已连接 · a***@example.test").waitFor();
  await page.screenshot({ path: path.join(output, "gmail-320.png") });
  await gmail.getByRole("button", { name: "断开连接" }).click();
  await gmail.getByText("未连接 Gmail").waitFor();
  await gmail.getByRole("button", { name: "连接 Gmail" }).focus();
  await page.keyboard.press("Escape");
  await gmail.waitFor({ state: "detached" });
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
        widths: [320, 380, 520],
        style,
        checks: [
          "HeroUI packaged surface",
          "Profile switching by pointer and keyboard",
          "draft flushed before confirm",
          "N/A for blank text only, respecting unsent edits",
          "tab switch clears review",
          "responsive no horizontal overflow",
          "Gmail settings, masked connection and disconnect on the narrow panel",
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
}
