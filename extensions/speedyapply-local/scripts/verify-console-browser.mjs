// Actual packaged HeroUI UI against synthetic extension messages. No real tabs,
// Profiles, network requests, form navigation or submission are used.
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { verifyBrowser } from "./verify-browser.mjs";

await verifyBrowser(
  "ui-answer-console",
  { width: 1440, height: 1000 },
  verifyConsole,
  { stage: process.argv[4] },
);

async function verifyConsole({ page, stage, output, errors }) {
  await page.addInitScript(() => {
    const listeners = new Set(),
      removedListeners = new Set(),
      closed = new Set(),
      // Tabs whose records a reload clears for a moment.
      loading = new Set();
    const event = { addListener() {}, removeListener() {} };
    const item = (id, question, editor) => ({
      id,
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
    const rows = [
      {
        tabId: 1,
        windowId: 3,
        index: 1,
        title: "Example · Software Engineer Intern",
        url: "https://example.invalid/job/1",
        operator: "person",
        profileName: "Synthetic Intern",
        status: { phase: "ai-review", text: "等待审核" },
        reviewPending: true,
        review: {
          id: "r1",
          documentId: "d1",
          data: {
            id: "r1",
            canConfirm: true,
            items: [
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
          },
        },
      },
      {
        tabId: 2,
        windowId: 4,
        index: 2,
        title: "Example · Developer Tools Engineer",
        url: "https://example.invalid/job/2",
        operator: "agent",
        profileName: "Synthetic Newgrad",
        status: { phase: "ai-review", text: "等待审核" },
        reviewPending: true,
        review: {
          id: "r2",
          documentId: "d2",
          data: {
            id: "r2",
            canConfirm: true,
            items: [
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
            ],
          },
        },
      },
      {
        tabId: 3,
        windowId: 3,
        index: 3,
        title: "Example · Completed application",
        url: "https://example.invalid/job/3",
        status: { phase: "confirmed", text: "投递成功" },
        review: null,
      },
    ];
    const notify = (tabId) =>
      listeners.forEach((fn) =>
        fn({ type: "jobs:panel-changed", tabId }, { id: "fixture" }),
      );
    const changes = new Set();
    const fixture = {
      commands: [],
      reads: [],
      enableSwitch() {
        const newValue = { autofillSettings: { autoSwitchQuickPage: true } };
        changes.forEach((fn) => fn({ settings: { newValue } }, "local"));
      },
      emptyChoices() {
        rows[1].review.data.items = [
          item("empty", "需要加载的选项", editor("options", "")),
        ];
        notify(2);
      },
      bump() {
        rows[0].review.data.items[0].editor.version++;
        notify(1);
      },
      close(id) {
        closed.add(id);
        removedListeners.forEach((fn) => fn(id, { isWindowClosing: false }));
      },
      // A reload clears the tab's records; it comes back under a new review.
      unload(id) {
        loading.add(id);
        notify(id);
      },
      reload(id) {
        loading.delete(id);
        const row = rows.find((entry) => entry.tabId === id);
        if (row.review) {
          row.review.id += "-reloaded";
          row.review.data.id = row.review.id;
        }
        notify(id);
      },
      // Another page gains a question.
      grow(id) {
        const row = rows.find((entry) => entry.tabId === id);
        row.review.data.items.push(
          item("grown", "合成的新问题", editor("text", "")),
        );
        notify(id);
      },
      // The next step of this page submits the application.
      addSubmit() {
        rows.push({
          tabId: 5,
          windowId: 5,
          index: 5,
          title: "Example · Submit role",
          url: "https://example.invalid/job/5",
          company: "Example Corp",
          jobTitle: "Synthetic Submit Role",
          operator: "person",
          profileName: "Synthetic Newgrad",
          status: { phase: "ai-review", text: "等待审核" },
          reviewPending: true,
          review: {
            id: "r5",
            documentId: "d5",
            data: {
              id: "r5",
              canConfirm: true,
              action: "submit",
              items: [
                item(
                  "0",
                  "是否同意合成条款",
                  editor("buttons", null, [
                    { value: "Yes", label: "Yes" },
                    { value: "No", label: "No" },
                  ]),
                ),
              ],
              keyAnswers: [
                {
                  fieldId: "sponsor",
                  question: "Will you require sponsorship? (synthetic)",
                  answer: "否",
                  source: "依据档案",
                  onCard: false,
                },
                {
                  fieldId: "authorized",
                  question: "Are you authorized to work? (synthetic)",
                  answer: "是",
                  source: "AI 填写",
                  onCard: false,
                },
              ],
            },
          },
        });
        notify(5);
      },
      add() {
        rows.push({
          ...structuredClone(rows[1]),
          tabId: 4,
          index: 4,
          title: "Example · New questions",
          review: {
            ...structuredClone(rows[1].review),
            id: "r4",
            documentId: "d4",
          },
        });
        notify(4);
      },
    };
    globalThis.fixture = fixture;
    const chrome = {
      storage: {
        local: { get: async () => ({}) },
        onChanged: {
          addListener: (fn) => changes.add(fn),
          removeListener: (fn) => changes.delete(fn),
        },
      },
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
                      !loading.has(row.tabId) &&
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
          if (message.type === "jobs:review-action") {
            if (message.action === "options") {
              const item = row.review.data.items.find(
                (entry) => entry.id === message.itemId,
              );
              if (message.payload.version !== item.editor.version)
                return { error: "题目已变化" };
              if (message.payload.query !== "Example")
                return { error: "暂未找到选项，可输入更具体的关键词再加载。" };
              item.editor = {
                ...item.editor,
                kind: "buttons",
                version: item.editor.version + 1,
                options: [
                  { value: "north", label: "Example North" },
                  { value: "south", label: "Example South" },
                ],
              };
            } else if (message.action === "answer") {
              const item = row.review.data.items.find(
                (entry) => entry.id === message.itemId,
              );
              if (message.payload.version !== item.editor.version)
                return { error: "页面选项已变化，请按更新后的选项重新选择。" };
              item.editor.value = message.payload.value;
              item.editor.version++;
              item.editor.valid = true;
              item.reviewState = "ready";
              item.answer = String(message.payload.value);
              item.source = row.operator === "person" ? "你的回答" : "AI 补答";
            } else if (message.action === "confirm") {
              // The page refuses a step that changed and any key-sent submit.
              if (
                message.payload?.action !==
                  (row.review.data.action || "fill") ||
                (message.payload?.keyboard &&
                  message.payload.action === "submit")
              )
                return { error: "下一步已变化，请核对后再确认。" };
              row.review = null;
              row.reviewPending = false;
              row.status = {
                phase: "page-complete",
                text: "请检查后点下一步或提交",
              };
              if (message.payload.switchId)
                listeners.forEach((fn) =>
                  fn(
                    {
                      type: "jobs:review-advanced",
                      id: message.id,
                      switchId: message.payload.switchId,
                    },
                    {
                      id: "fixture",
                      tab: { id: row.tabId },
                      documentId: message.documentId,
                    },
                  ),
                );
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
  const text = page.getByRole("textbox", { name: "介绍你的项目" });
  await text.waitFor();
  await text.fill("Synthetic draft retained between pages.");
  // The active question carries the 以后所有公司都这样答 choice, off by default.
  const scope = page.getByRole("checkbox", { name: "以后所有公司都这样答" });
  await scope.waitFor({ state: "attached" });
  assert.equal(await scope.isChecked(), false);
  await page.screenshot({
    path: path.join(output, "question.png"),
    animations: "disabled",
  });
  const selectPage = (title) =>
    page.locator(".console-list-item").filter({ hasText: title }).click();
  const cardTitle = (title) =>
    page.locator(".console-card-title").filter({ hasText: title });
  const noOverflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  await page.getByRole("button", { name: /AI 接管中/ }).click();
  await selectPage("Developer Tools Engineer");
  await page
    .getByRole("button", { name: "Developer tools", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Developer tools（已选）", exact: true })
    .waitFor();
  await selectPage("Software Engineer Intern");
  assert.equal(
    await text.inputValue(),
    "Synthetic draft retained between pages.",
  );
  await selectPage("Developer Tools Engineer");
  await page
    .getByRole("button", { name: "Developer tools（已选）", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Developer tools（已选）", exact: true })
      .count(),
    1,
    "multi-choice drafts survive changing pages",
  );
  await selectPage("Software Engineer Intern");
  await page.evaluate(() => fixture.bump());
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: /^填入/ }).click();
  await page.getByRole("alert").filter({ hasText: "页面选项已变化" }).waitFor();
  await page.getByRole("button", { name: /^填入/ }).click();
  assert.equal(
    await page.evaluate(
      () =>
        fixture.commands.filter((cmd) => cmd.action === "answer").at(-1).payload
          .version,
    ),
    1,
    "a rejected draft is never silently rebased",
  );
  await text.fill("Reviewed against the new page version.");
  await page.getByRole("button", { name: /^填入/ }).click();
  const search = page.getByRole("textbox", { name: "筛选选项" });
  await search.waitFor();
  await search.fill("region 24");
  const before = await page.evaluate(() => fixture.commands.length);
  await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(
    await page.evaluate(() => fixture.commands.length),
    before,
    "IME confirmation never submits",
  );
  await search.press("Enter");
  await page
    .locator('.console-question[data-active="true"]')
    .filter({ hasText: "提交前核对项目说明" })
    .waitFor();
  await page.getByText("在这里回答 · 1 项", { exact: true }).waitFor();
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
  await page.getByRole("button", { name: "确认这些答案", exact: true }).click();
  await page.locator(".console-notice").filter({ hasText: "已确认" }).waitFor();
  await cardTitle("Software Engineer Intern").waitFor();
  await selectPage("Developer Tools Engineer");
  await page
    .locator(".console-card-title")
    .filter({ hasText: "Developer Tools Engineer" })
    .waitFor();
  await page.getByRole("button", { name: /填入所选/ }).click();
  await page.locator(".console-settled summary").click();
  await page.getByText("AI 补答", { exact: true }).waitFor();
  await page.evaluate(() => fixture.add());
  await page
    .locator(".console-list-item")
    .filter({ hasText: "New questions" })
    .waitFor();
  // Closing the selected tab hands the console to another page.
  await selectPage("New questions");
  await cardTitle("New questions").waitFor();
  await page.evaluate(() => fixture.close(4));
  await page
    .locator(".console-list-item")
    .filter({ hasText: "New questions" })
    .waitFor({ state: "detached" });
  await cardTitle("New questions").waitFor({ state: "detached" });
  await page.locator(".console-card-title").waitFor();
  assert(
    (await page.evaluate(() => fixture.reads)).some(
      (ids) => Array.isArray(ids) && ids.length === 1,
    ),
    "announcements refresh only the changed tab",
  );
  await page.evaluate(() => fixture.emptyChoices());
  await selectPage("Developer Tools Engineer");
  const optionsInput = page.getByRole("textbox", {
    name: "需要加载的选项 搜索选项",
  });
  await optionsInput.waitFor();
  const priorCommands = await page.evaluate(() => fixture.commands.length);
  await page.getByRole("button", { name: "加载选项", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "暂未找到选项" }).waitFor();
  await optionsInput.fill("Example");
  await optionsInput.press("Enter");
  await page
    .getByRole("button", { name: "Example North", exact: true })
    .waitFor();
  assert.deepEqual(
    await page.evaluate(
      (start) => fixture.commands.slice(start).map((x) => x.action),
      priorCommands,
    ),
    ["options", "options"],
  );
  await page
    .getByRole("button", { name: "Example North", exact: true })
    .click();
  assert.equal(
    await page.evaluate(() => fixture.commands.at(-1).action),
    "answer",
  );
  // Another page's change, a new page and a reload keep the selected page and
  // the focus.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await cardTitle("Developer Tools Engineer").waitFor();
  const jump = page.getByRole("button", { name: /跳到网页/ });
  await jump.focus();
  const kept = async (step) => {
    assert.equal(
      await page.locator(".console-card-title").count(),
      1,
      step + ": one page is shown",
    );
    assert.match(
      await page.locator(".console-card-title").textContent(),
      /Developer Tools Engineer/,
      step + ": the selected page stays",
    );
    assert(
      await page.evaluate(() =>
        document.activeElement?.textContent?.includes("跳到网页"),
      ),
      step + ": the focus stays",
    );
  };
  await page.evaluate(() => fixture.addSubmit());
  await page
    .locator(".console-list-item")
    .filter({ hasText: "Synthetic Submit Role" })
    .waitFor();
  await kept("new page");
  await page.evaluate(() => fixture.grow(5));
  await page
    .locator(".console-list-item")
    .filter({ hasText: "Synthetic Submit Role" })
    .filter({ hasText: "2 题" })
    .waitFor();
  await kept("another page's change");
  await page.evaluate(() => fixture.unload(2));
  await page
    .locator(".console-status")
    .filter({ hasText: "页面正在加载…" })
    .waitFor();
  await kept("reload in progress");
  await page.evaluate(() => fixture.reload(2));
  await page
    .locator(".console-status")
    .filter({ hasText: "页面正在加载…" })
    .waitFor({ state: "detached" });
  await kept("reloaded");
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.waitForTimeout(300);
  assert.match(
    await page.locator(".console-card-title").textContent(),
    /Developer Tools Engineer/,
    "a refresh keeps the selected page",
  );

  // A confirmation that submits answers only a pointer click.
  await selectPage("Synthetic Submit Role");
  await cardTitle("Synthetic Submit Role").waitFor();
  const confirms = () =>
    page.evaluate(() =>
      fixture.commands.filter((entry) => entry.action === "confirm"),
    );
  const confirmed = (await confirms()).length;
  await page.keyboard.press("1");
  await page.getByText("已填 · 1 项", { exact: true }).waitFor();
  await page.getByRole("textbox", { name: "合成的新问题" }).click();
  await page.keyboard.type("Synthetic text");
  await page.keyboard.press("Enter");
  await page.getByText("已填 · 2 项", { exact: true }).waitFor();
  assert(
    await page.evaluate(
      () => !document.activeElement?.closest(".console-card-footer"),
    ),
    "the last answer never focuses the confirm button",
  );
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Enter");
  await page
    .locator(".console-notice")
    .filter({ hasText: "手动提交请点击「确认并提交」" })
    .waitFor();
  const submit = page.getByRole("button", { name: "确认并提交", exact: true });
  await submit.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  assert.equal((await confirms()).length, confirmed, "keys never submit");
  const facts = await page.locator('[aria-label="将要提交"]').textContent();
  assert.match(facts, /Example Corp/);
  assert.match(facts, /Synthetic Submit Role/);
  assert.match(facts, /Synthetic Newgrad/);
  const keyAnswers = await page
    .locator('[aria-label="关键答案"]')
    .textContent();
  assert.match(
    keyAnswers,
    /Will you require sponsorship\? \(synthetic\)\s*→\s*否\s*· 依据档案/,
  );
  assert.match(keyAnswers, /Are you authorized to work\? \(synthetic\)/);
  assert.doesNotMatch(
    await page.locator(".console-card-footer").textContent(),
    /按 Enter 确认/,
  );
  await page.evaluate(() => {
    document.activeElement?.blur();
    window.scrollTo(0, 0);
  });
  await page.screenshot({
    path: path.join(output, "submit-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
  assert(await noOverflow(), "desktop viewport has no horizontal overflow");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await page.screenshot({
    path: path.join(output, "submit-narrow.png"),
    fullPage: true,
    animations: "disabled",
  });
  assert(await noOverflow(), "narrow submit page has no horizontal overflow");
  await page.evaluate(() => fixture.enableSwitch());
  await submit.click();
  await page
    .locator(".console-notice")
    .filter({ hasText: "已确认「Synthetic Submit Role」" })
    .waitFor();
  const sent = await confirms();
  assert.equal(sent.length, confirmed + 1);
  const { switchId, ...step } = sent.at(-1).payload;
  assert.deepEqual(step, { action: "submit", keyboard: false });
  assert.ok(switchId);
  await cardTitle("Software Engineer Intern").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      ok: true,
      screenshots: output,
      checks: [
        "empty-options-retry-without-answer-or-confirm",
        "drafts",
        "stale-version",
        "IME",
        "long-options",
        "read-only-drafts",
        "next-page",
        "live-tabs",
        "targeted-refresh",
        "desktop",
        "narrow",
        "scope-choice",
        "closed-selected-tab",
        "selection-and-focus-kept",
        "submit-pointer-only",
        "submit-facts",
        "key-answers",
        "submit-desktop",
        "submit-narrow",
      ],
    }),
  );
}
