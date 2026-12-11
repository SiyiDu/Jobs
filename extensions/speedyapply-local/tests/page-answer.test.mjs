import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";

// After the plugin's own press the status stays "working" until the page
// answers. Only a page that shows nothing for the whole wait is unanswered.
test("the wait ends when the page answers, and a page already leaving gets a fresh wait", async (t) => {
  const p = await adapterPage(t, {
    url: "https://example.test/jobs/1",
    html: "<main></main>",
  });
  const listeners = [];
  p.w.navigation = {
    addEventListener: (type, listener) =>
      type === "navigate" && listeners.push(listener),
  };
  const navigate = (event) => listeners.forEach((listener) => listener(event));
  const unanswered = async (during) => {
    let waited;
    await withFixtureClock(p.w, async () => {
      const since = p.w.Date.now();
      if (during) p.w.setTimeout(during, 6000);
      assert.equal(
        await p.w.untilAnswered(() => false, { since, wait: 10000 }),
        false,
      );
      waited = p.w.Date.now() - since;
    });
    return waited;
  };
  assert.equal(await unanswered(), 10000);
  // A move inside the same document and a download do not replace the page.
  assert.equal(
    await unanswered(() => navigate({ destination: { sameDocument: true } })),
    10000,
  );
  assert.equal(
    await unanswered(() =>
      navigate({
        destination: { sameDocument: false },
        downloadRequest: "resume.pdf",
      }),
    ),
    10000,
  );

  let answered = false;
  await withFixtureClock(p.w, async () => {
    const since = p.w.Date.now();
    p.w.setTimeout(() => {
      answered = true;
      p.doc.querySelector("main").append("Signed in");
    }, 3000);
    assert.equal(
      await p.w.untilAnswered(() => answered, { since, wait: 10000 }),
      true,
    );
    assert(p.w.Date.now() - since < 4000);
  });

  // Another document started loading six seconds in: the old page has
  // answered, and the new one has the whole wait to arrive.
  assert.equal(
    await unanswered(() => navigate({ destination: { sameDocument: false } })),
    16000,
  );
});
