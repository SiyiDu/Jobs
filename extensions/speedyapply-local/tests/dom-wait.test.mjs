import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

const source = await fixtureSource([
  "source/content/shared/dom-controls.js",
  "dom-wait",
]);
function fixture(t) {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: "https://jobs.ashbyhq.com/test",
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  const w = dom.window,
    doc = w.document;
  assert.equal(doc.hidden, true);
  let rafCalls = 0,
    nextTimer = 0,
    activeObservers = 0;
  const timers = new Map();
  // Model a hidden tab where RAF never fires and every timer is delayed until
  // the test explicitly releases it. DOM mutation microtasks remain available.
  w.requestAnimationFrame = () => {
    rafCalls++;
    return 1;
  };
  w.setTimeout = (callback, delay) => {
    const id = ++nextTimer;
    timers.set(id, { callback, delay });
    return id;
  };
  w.clearTimeout = (id) => timers.delete(id);
  const Observer = w.MutationObserver;
  w.MutationObserver = class extends Observer {
    active = false;
    observe(...args) {
      super.observe(...args);
      if (!this.active) {
        this.active = true;
        activeObservers++;
      }
    }
    disconnect() {
      super.disconnect();
      if (this.active) {
        this.active = false;
        activeObservers--;
      }
    }
  };
  w.eval(source);
  return {
    w,
    doc,
    h: w,
    fire(delay) {
      const entry = [...timers].find(([, timer]) => timer.delay === delay);
      assert(entry, "expected scheduled timer: " + delay);
      timers.delete(entry[0]);
      entry[1].callback();
    },
    clean() {
      assert.equal(activeObservers, 0);
      assert.equal(timers.size, 0);
      assert.equal(rafCalls, 0);
    },
  };
}

test(
  "hidden-tab CSS and XPath waits react to DOM changes with every frame/timer paused",
  { timeout: 2000 },
  async (t) => {
    const f = fixture(t),
      { doc, h } = f;
    const css = h.jobsWaitForCssNodes("button.ready"),
      xpath = h.jobsWaitForXPathNodes('//button[text()="Ready"]');
    doc.body.innerHTML = "<button>Waiting</button>";
    await Promise.resolve();
    const button = doc.querySelector("button");
    button.className = "ready";
    button.firstChild.data = "Ready";
    assert.equal((await css)[0], button);
    assert.equal((await xpath)[0], button);
    f.clean();
  },
);

test(
  "aborted and invalid waits clean observers, timers and lifecycle handlers",
  { timeout: 2000 },
  async (t) => {
    const f = fixture(t),
      controller = new f.w.AbortController();
    let reads = 0;
    const pending = f.w.JobsDOMWait.until(
      () => {
        reads++;
        return false;
      },
      { signal: controller.signal },
    );
    controller.abort();
    assert.equal(await pending, null);
    f.clean();
    const before = reads;
    f.doc.dispatchEvent(new f.w.Event("resume"));
    f.w.dispatchEvent(new f.w.Event("pageshow"));
    f.doc.body.innerHTML = "<input>";
    await Promise.resolve();
    assert.equal(reads, before);
    await assert.rejects(f.h.jobsWaitForCssNodes("["));
    f.clean();
    assert.equal(
      await f.w.JobsDOMWait.until(
        () => {
          throw Error("must not read");
        },
        { signal: controller.signal },
      ),
      null,
    );
    f.clean();
  },
);
