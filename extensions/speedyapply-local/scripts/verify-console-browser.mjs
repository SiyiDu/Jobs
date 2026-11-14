// Actual packaged HeroUI UI against synthetic extension messages. No real tabs,
// Profiles, network requests, form navigation or submission are used.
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
const output = path.resolve(root, "../../work/ui-answer-console");
await fs.mkdir(output, { recursive: true });
const candidate = process.argv[4] ? null : await buildPackage();
const stage = process.argv[4] || candidate.stage;
const browser = await chromium.launch({
  executablePath: process.argv[3],
  headless: true,
});
const errors = [];
// Digits and Enter wait until an item has been shown for a moment.
const ARMED = 750;
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(/^https?:/, (route) => route.abort());
  await page.addInitScript(() => {
    const listeners = new Set(),
      removedListeners = new Set(),
      closed = new Set();
    const event = { addListener() {}, removeListener() {} };
    const item = (id, question, editor) => ({
      id,
      fieldId: "field-" + id,
      question,
      originalQuestion: question,
      answer: "待补充",
      source: "待你确认",
      reason: "合成审核数据，用于检查界面。",
      reviewState: "pending",
      editor,
    });
    const editor = (kind, value, options) => ({
      kind,
      value,
      options,
      version: 1,
      schemaVersion: 1,
      valid: false,
      disabled: false,
    });
    const tab = (tabId, title, company, extra) => ({
      tabId,
      windowId: 3,
      index: tabId,
      title,
      jobTitle: title,
      company,
      url: "https://example.invalid/job/" + tabId,
      operator: "person",
      profileName: "Synthetic Intern",
      profileId: "synthetic-intern",
      reviewPending: false,
      review: null,
      ...extra,
    });
    const review = (id, action, items, extra = {}) => ({
      reviewPending: true,
      status: { id: "s" + id, phase: "ai-review", text: "等待审核" },
      review: {
        id: "r" + id,
        documentId: "d" + id,
        data: {
          id: "r" + id,
          title: "检查回答",
          status: "",
          action,
          canConfirm: true,
          items,
          ...extra,
        },
      },
    });
    const rows = [
      tab(
        1,
        "Software Engineer Intern",
        "Example One",
        review(
          1,
          "next",
          [
            item("0", "介绍你的项目", editor("textarea", "")),
            item(
              "1",
              "选择一个地区",
              editor(
                "select",
                "",
                Array.from({ length: 25 }, (_, i) => ({
                  value: String(i),
                  label: "Synthetic region " + i,
                })),
              ),
            ),
            {
              ...item("summary-0", "提交前核对项目说明", null),
              answer:
                "This is a synthetic draft for reading before confirmation.",
              source: "提交前核对的草稿",
            },
          ],
          {
            keyAnswers: [
              {
                fieldId: "field-9",
                question: "Will you require sponsorship?",
                answer: "否",
                source: "依据档案",
                onCard: false,
              },
            ],
          },
        ),
      ),
      tab(
        2,
        "Developer Tools Engineer",
        "Example Two",
        review(2, "submit", [
          item(
            "0",
            "选择希望参与的方向",
            editor(
              "multiple",
              [],
              [
                { value: "dev", label: "Developer tools" },
                { value: "infra", label: "Infrastructure" },
              ],
            ),
          ),
        ]),
      ),
      tab(3, "Completed application", "Example Three", {
        status: { id: "s3", phase: "confirmed", text: "投递成功" },
      }),
      // Stopped for missing answers on a started run: prepared once.
      tab(5, "Data Engineer Intern", "Example Five", {
        status: {
          id: "s5",
          phase: "complete-required",
          text: "有必填未答，请在网页补全",
          canFill: true,
          run: "started",
        },
      }),
      // Paused by the person: never prepared by the console.
      tab(6, "Paused application", "Example Six", {
        status: {
          id: "s6",
          phase: "complete-required",
          text: "有必填未答，请在网页补全",
          canFill: true,
          run: "paused",
        },
      }),
    ];
    const notify = (tabId) =>
      listeners.forEach((fn) =>
        fn({ type: "jobs:panel-changed", tabId }, { id: "fixture" }),
      );
    const fixture = {
      commands: [],
      reads: [],
      // Another page changes while the person answers here.
      grow() {
        rows[1].review.data.items.push(
          item("1", "另一页新出现的问题", editor("textarea", "")),
        );
        notify(2);
      },
      // The page changes the current question's options under the person.
      bump() {
        rows[0].review.data.items[1].editor.version++;
        notify(1);
      },
      // The page reloads: its records disappear for a moment.
      reload(id, ms) {
        closed.add(id);
        notify();
        setTimeout(() => {
          closed.delete(id);
          notify();
        }, ms);
      },
      close(id) {
        closed.add(id);
        removedListeners.forEach((fn) => fn(id));
      },
    };
    globalThis.fixture = fixture;
    const chrome = {
      tabs: {
        onRemoved: {
          addListener: (fn) => removedListeners.add(fn),
          removeListener: (fn) => removedListeners.delete(fn),
        },
        onUpdated: event,
      },
      runtime: {
        id: "fixture",
        onMessage: {
          addListener: (fn) => listeners.add(fn),
          removeListener: (fn) => listeners.delete(fn),
        },
        async sendMessage(message) {
          if (message.type === "jobs:console-read") {
            fixture.reads.push(message.tabIds || "all");
            return {
              data: {
                tabs: structuredClone(
                  rows.filter(
                    (row) =>
                      !closed.has(row.tabId) &&
                      (!message.tabIds || message.tabIds.includes(row.tabId)),
                  ),
                ),
              },
            };
          }
          fixture.commands.push(structuredClone(message));
          if (message.type === "jobs:console-focus")
            return { data: { ok: true, located: true } };
          const row = rows.find((entry) => entry.tabId === message.tabId);
          if (message.type === "jobs:panel-status-action") return { ok: true };
          if (message.type === "jobs:review-action") {
            const data = row.review.data;
            if (message.action === "answer") {
              const item = data.items.find(
                (entry) => entry.id === message.itemId,
              );
              if (message.payload.version !== item.editor.version)
                return { error: "页面选项已变化，请按更新后的选项重新选择。" };
              item.editor.value = message.payload.value;
              item.editor.version++;
              item.editor.valid = true;
              item.reviewState = "ready";
              item.answer = String(message.payload.value);
              item.source = "你的回答";
            } else if (message.action === "confirm") {
              row.review = null;
              row.reviewPending = false;
              row.status =
                data.action === "submit"
                  ? { id: "done", phase: "confirmed", text: "投递成功" }
                  : { id: "next", phase: "in-progress", text: "正在填写" };
            }
            notify(row.tabId);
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
  });
  await page.goto(pathToFileURL(path.join(stage, "console.html")).href);
  const card = page.locator(".console-card");
  const commands = (filter) =>
    page.evaluate(
      (filter) =>
        fixture.commands.filter(
          (cmd) => !filter || cmd.action === filter || cmd.type === filter,
        ),
      filter,
    );
  const text = page.getByRole("textbox", { name: "介绍你的项目" });
  await text.waitFor();
  await card.getByText("本页第 1/2 题").waitFor();
  // Automatic preparation: once for the started page, never for the paused.
  await page.waitForTimeout(400);
  const prepared = await commands("jobs:panel-status-action");
  assert.deepEqual(
    prepared.map((cmd) => cmd.tabId),
    [5],
  );

  // Refreshes and other pages never move the current item or the focus.
  await text.click();
  await text.fill("Synthetic draft written in the console.");
  await page.evaluate(() => fixture.grow());
  await page.evaluate(() => fixture.reload(1, 400));
  await card.getByText("页面正在加载…").waitFor();
  await card.getByText("页面正在加载…").waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "介绍你的项目",
    "focus stays in the answer being typed",
  );
  assert.equal(
    await text.inputValue(),
    "Synthetic draft written in the console.",
  );
  await page.waitForTimeout(ARMED);
  await text.press("ControlOrMeta+Enter");
  const search = page.getByRole("textbox", { name: "筛选选项" });
  await search.waitFor();
  await card.getByText("本页第 2/2 题").waitFor();

  // A change under the person is said, never skipped.
  await page.evaluate(() => fixture.bump());
  await card.getByText("这道题在网页上已变化").waitFor();
  await page.waitForTimeout(ARMED);
  await search.press("Enter");
  await card.getByText("这道题在网页上已变化").waitFor({ state: "detached" });
  await search.fill("region 24");
  const before = (await commands()).length;
  await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(
    (await commands()).length,
    before,
    "IME confirmation never fills",
  );
  await page.waitForTimeout(ARMED);
  await search.press("Enter");

  // The page's confirmation: key answers, drafts to read, Enter confirms.
  await page.locator('.console-card[data-kind="confirm"]').waitFor();
  await card.getByText("Will you require sponsorship?").waitFor();
  await page.waitForTimeout(ARMED);
  await page.keyboard.press("Enter");
  await page.getByText("请先读完草稿").first().waitFor();
  assert.equal((await commands("confirm")).length, 0);
  await page.getByRole("button", { name: "我已读完草稿" }).click();
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(ARMED);
  await page.keyboard.press("Enter");
  await page.getByText("已确认「Software Engineer Intern」").waitFor();
  assert.equal((await commands("confirm")).length, 1);

  // The next page submits: Enter never confirms it, only a pointer click.
  await card.getByText("选择希望参与的方向").waitFor();
  await page.waitForTimeout(ARMED);
  await page.keyboard.press("1");
  await page
    .getByRole("button", { name: "Developer tools（已选）", exact: true })
    .waitFor();
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Enter");
  // The question added while the person was elsewhere comes before the
  // confirmation.
  await card.getByText("另一页新出现的问题").waitFor();
  const added = page.getByRole("textbox", { name: "另一页新出现的问题" });
  await added.fill("A synthetic answer.");
  await page.waitForTimeout(ARMED);
  await added.press("ControlOrMeta+Enter");
  await page.locator('.console-card[data-kind="confirm"]').waitFor();
  const submit = page.getByRole("button", { name: "确认并提交" });
  await submit.waitFor();
  const facts = await page.locator('[aria-label="将要提交"]').textContent();
  assert.match(facts, /Example Two/);
  assert.match(facts, /Developer Tools Engineer/);
  assert.match(facts, /Synthetic Intern/);
  await page.waitForTimeout(ARMED);
  await page.keyboard.press("Enter");
  await page
    .locator(".console-notice", { hasText: "提交只能用鼠标点击" })
    .waitFor();
  await submit.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  assert.equal((await commands("confirm")).length, 1, "keys never submit");
  await page.screenshot({
    path: path.join(output, "desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    document.activeElement?.blur();
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(500);
  await page.screenshot({
    path: path.join(output, "narrow.png"),
    fullPage: true,
    animations: "disabled",
  });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "narrow viewport has no horizontal overflow",
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await submit.click();
  await page.getByText("已确认「Developer Tools Engineer」").waitFor();
  assert.equal((await commands("confirm")).length, 2);

  // ← shows a finished item read-only; Enter returns.
  await page.waitForTimeout(ARMED);
  await page.keyboard.press("ArrowLeft");
  await page.getByText("只能查看，不能修改。").waitFor();
  assert.equal(await page.locator(".console-editor").count(), 0);
  await page.waitForTimeout(ARMED);
  await page.keyboard.press("Enter");
  await page.getByText("只能查看，不能修改。").waitFor({ state: "detached" });

  // A page without a review is one thing to do on the website; a closed page
  // hands over to the next item with a notice.
  await page.locator('.console-card[data-kind="status"]').waitFor();
  assert.match(await card.textContent(), /Data Engineer Intern/);
  await card.getByRole("button", { name: "准备本页回答" }).waitFor();
  await page.evaluate(() => fixture.close(5));
  await page.getByText("这一页已关闭").waitFor();
  await card.getByText("Paused application").waitFor();
  // The progress list only shows progress.
  const list = page.locator('nav[aria-label="投递进度"]');
  assert.equal(await list.locator("button").count(), 0);
  await list.getByText("已提交").first().waitFor();
  assert(
    (await page.evaluate(() => fixture.reads)).some(
      (ids) => Array.isArray(ids) && ids.length === 1,
    ),
    "announcements refresh only the changed tab",
  );
  assert.equal(
    (await commands("jobs:panel-status-action")).length,
    1,
    "automatic preparation never repeats",
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      ok: true,
      screenshots: output,
      checks: [
        "auto-prepare-once",
        "pinned-item-and-focus",
        "reload-keeps-item",
        "change-notice",
        "IME",
        "long-options",
        "key-answers",
        "drafts-before-confirm",
        "conditional-question-before-confirm",
        "submit-pointer-only",
        "read-only-back",
        "progress-list",
        "targeted-refresh",
        "desktop",
        "narrow",
      ],
    }),
  );
} finally {
  await browser.close();
  if (candidate) await discardCandidate(root, candidate.stage);
}
