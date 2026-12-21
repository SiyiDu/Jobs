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

test("ordered batches cross pages with filters intact and skip failed links this round", async () => {
  const w = setup();
  try {
    const query =
      "kind=internship&view=jobs&status=unsubmitted&page_size=3&page=2&text=dev&preferred_location=NY&exclude_companies=exclude";
    const job = (id) => ({ id, apply_url: "https://example.test/" + id });
    const pages = [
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
      return { jobs: pages[page], total: 7 };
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
    assert.match(await run(), /已打开 1/);
    assert.match(await run(), /本轮已全部/);
    assert.deepEqual(calls, [["a", "e", "f"], ["g"]]);
    assert.ok(!JSON.stringify(w.localStorage).includes("example.test"));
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

test("round survives reopening, picks up new jobs and resets only one kind", async () => {
  let w = setup();
  try {
    let ids = Array.from({ length: 40 }, (_, i) => String(i));
    const full = "kind=newgrad&page=4&page_size=50";
    const intern = "kind=internship&page=1&page_size=50";
    const run = async (query, fail = false) => {
      let picked = [];
      await w.batch.openBatch(
        query,
        20,
        "ticket",
        new AbortController().signal,
        async () => ({
          jobs: ids.map((id) => ({
            id,
            apply_url: "https://example.test/" + id,
          })),
          total: ids.length,
        }),
        async (_, links) => {
          if (fail) throw Error("no reply");
          picked = Array.from(links, (link) => link.jobId);
          return { opened: picked, skipped: [] };
        },
      );
      return picked;
    };
    await assert.rejects(run(full, true), /no reply/);
    assert.deepEqual(await run(full), ids.slice(0, 20));
    const saved = { ...w.localStorage };
    w.close();
    w = setup();
    Object.assign(w.localStorage, saved);
    assert.deepEqual(await run(full + "&text=dev"), ids.slice(20));
    assert.deepEqual(await run(full), []);
    ids.unshift("new");
    assert.deepEqual(await run(full), ["new"]);
    assert.deepEqual(await run(intern), ids.slice(0, 20));
    await w.batch.restartRound(full);
    assert.deepEqual(await run(full), ids.slice(0, 20));
    assert.deepEqual(await run(intern), ids.slice(20, 40));
  } finally {
    w.close();
  }
});

test("Workday launches use en-US before batch deduplication", async () => {
  const w = setup();
  try {
    const host = "https://example.wd103.myworkdayjobs.com";
    const path = "/External/job/City/Intern_R1?source=a%2Bb#apply";
    const shared = "https://wd5.myworkdaysite.com";
    const route = "/recruiting/example/Careers/job/Intern_R2/apply";
    const other = host + ".example.org" + path;
    const jobs = [host + path, host + "/zh-CN" + path, shared + "/en-US" + route, other]
      .map((apply_url, id) => ({ id: String(id), apply_url }));
    let urls;
    await w.batch.openBatch(
      "kind=internship&page_size=10", 10, "click", new AbortController().signal,
      async () => ({ jobs, total: jobs.length }),
      async (_, links) => {
        urls = Array.from(links, (link) => link.url);
        return { opened: links.map((link) => link.jobId), skipped: [] };
      },
    );
    assert.deepEqual(urls, [host + "/en-US" + path, shared + "/en-US" + route, other]);
  } finally {
    w.close();
  }
});

test("returning a checked job during refill keeps unneeded candidates eligible", async () => {
  const w = setup();
  try {
    const jobs = ["a", "b", "c"].map(id=>({id,apply_url:"https://example.test/"+id}));
    const picked = [];
    const run = () => w.batch.takeBatch(
      "kind=newgrad&page_size=50", 2, "revision", new AbortController().signal,
      async () => ({jobs,total:jobs.length}),
      async (_,links) => {
        const ids=Array.from(links,link=>link.jobId);
        picked.push(ids);
        return {opened:ids.slice(0,1),skipped:[],untried:ids.slice(1)};
      },
    );
    assert.equal((await run()).failed,0);
    await run();
    assert.deepEqual(picked,[["a","b"],["b","c"]]);
  } finally { w.close(); }
});
