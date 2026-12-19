import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
const { outputFiles } = await build({
  entryPoints: [
    new URL("../src/job-batch.ts", import.meta.url).pathname.replace(
      /^\/(\w:)/,
      "$1",
    ),
  ],
  write: false,
  bundle: true,
  format: "iife",
  globalName: "batch",
});
function setup() {
  const { window: w } = new JSDOM("", {
    url: "https://fixture.test/",
    runScripts: "outside-only",
  });
  w.batch = w.eval(outputFiles[0].text + "\nbatch");
  return w;
}

test("batch defaults to 10 and persists only a valid size", () => {
  const w = setup();
  try {
    assert.equal(w.batch.readCount(), 10);
    for (const n of [5, 10, 20, 37, 50, 1]) {
      w.batch.saveCount(n);
      assert.equal(w.batch.readCount(), n);
    }
    for (const n of [-1, 0, 1.5, 51, NaN]) w.batch.saveCount(n);
    assert.equal(w.batch.readCount(), 1);
  } finally {
    w.close();
  }
});

test("ordered batches cross pages with filters intact and retry only unconfirmed jobs", async () => {
  const w = setup();
  try {
    const query =
      "kind=internship&view=jobs&status=unsubmitted&page_size=3&page=2&text=dev&preferred_location=NY&exclude_companies=exclude";
    const job = (id) => ({ id, apply_url: "https://example.test/" + id });
    const pages = [
      [],
      [],
      [
        job("a"),
        { ...job("b"), status: "submitted" },
        { ...job("c"), apply_url: "javascript:test" },
      ],
      [
        { ...job("d"), active: false },
        job("e"),
        { id: "f", source_url: "https://example.test/f" },
      ],
      [job("g")],
    ];
    const read = async (path) => {
      const params = new URL(path, w.location).searchParams;
      const page = Number(params.get("page"));
      params.set("page", "2");
      assert.equal(String(params), query);
      return { jobs: pages[page], total: 10 };
    };
    const calls = [];
    const open = async (id, links) => {
      assert.equal(id, "click");
      assert.ok(links.every((link) => link.kind === "intern"));
      const ids = Array.from(links, (link) => link.jobId);
      calls.push(ids);
      return calls.length === 1
        ? { opened: ["a"], skipped: ["f"] }
        : { opened: ids, skipped: [] };
    };
    const run = () =>
      w.batch.openBatch(
        query,
        3,
        "click",
        new AbortController().signal,
        read,
        open,
      );
    assert.match(await run(), /1 个打开失败/);
    assert.match(await run(), /已打开 2/);
    assert.match(await run(), /没有新的/);
    assert.deepEqual(calls, [
      ["a", "e", "f"],
      ["e", "g"],
    ]);
    assert.ok(!JSON.stringify(w.sessionStorage).includes("example.test"));
  } finally {
    w.close();
  }
});

test("a changed query cancels a pending batch before launch", async () => {
  const w = setup();
  try {
    const controller = new AbortController();
    const read = async () => {
      controller.abort();
      return { jobs: [], total: 0 };
    };
    await assert.rejects(
      w.batch.openBatch(
        "page=1&page_size=50",
        5,
        "id",
        controller.signal,
        read,
        assert.fail,
      ),
      { name: "AbortError" },
    );
  } finally {
    w.close();
  }
});
