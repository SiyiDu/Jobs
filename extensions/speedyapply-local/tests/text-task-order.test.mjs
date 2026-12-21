import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";
import { JSDOM } from "jsdom";
import { JobsControlFields } from "../src/custom/control-fields.js";

function fixture(t) {
  const dom = new JSDOM('<input id="phone" type="tel"><input id="next">', {});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.scheduler = {
    postTask: (callback, options) => {
      assert.equal(options.priority, "background");
      return new Promise((resolve) => pageTask(() => resolve(callback())));
    },
  };
  assert.equal(w.document.hidden, true);
  // Hidden-page timers and animation frames never run in this fixture.
  w.setTimeout = () => 1;
  w.requestAnimationFrame = () => 1;
  return { w, phone: w.document.getElementById("phone") };
}
function pageTask(callback) {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    channel.port2.close();
    callback();
  };
  channel.port2.postMessage(null);
}

test(
  "page rejection after blur is observed before the writer returns",
  { timeout: 2000 },
  async (t) => {
    const { w, phone } = fixture(t);
    phone.addEventListener("focusout", () =>
      pageTask(() => {
        phone.value = "";
      }),
    );
    assert.equal(await JobsControlFields.writeText(phone, "5550100"), null);
  },
);
