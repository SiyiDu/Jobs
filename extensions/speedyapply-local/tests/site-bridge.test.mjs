import { packagedScript } from "./helpers/native-package.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const install = await packagedScript("src/custom/site-bridge.js", {
  esm: true,
});
const origin = "https://jobs.siyidu.com";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("disconnect wins over an earlier connection response and bridge initialization is idempotent", async () => {
  const dom = new JSDOM("<body/>", { url: origin, runScripts: "outside-only" }),
    w = dom.window;
  let release,
    connected = false,
    disabled = false;
  const gate = new Promise((r) => {
      release = r;
    }),
    requests = [],
    messages = [],
    posts = [];
  w.AbortSignal = AbortSignal;
  w.postMessage = (data) => posts.push(data);
  w.chrome = {
    runtime: {
      id: "fixture",
      sendMessage: async (message) => {
        messages.push(message.type);
        if (message.type === "jobs:sync-connect") {
          connected = true;
          disabled = false;
          return { ok: true };
        }
        if (message.type === "jobs:sync-disconnect") {
          connected = false;
          disabled = true;
          return { ok: true };
        }
        return {
          connected,
          profilesConnected: connected,
          disabled,
          deviceId: "fixture",
          extensionId: "fixture",
        };
      },
      onMessage: { addListener() {} },
    },
  };
  w.fetch = async (url) => {
    requests.push(url);
    if (url.endsWith("/connect")) await gate;
    return {
      ok: true,
      json: async () => ({
        token: "PRIVATE_TOKEN",
        profile_token: "PRIVATE_PROFILE_TOKEN",
      }),
    };
  };
  try {
    install(dom);
    install(dom);
    await tick();
    assert.equal(requests.filter((u) => u.endsWith("/connect")).length, 1);
    w.dispatchEvent(
      new w.MessageEvent("message", {
        source: w,
        origin,
        data: { type: "jobs:extension-disconnect" },
      }),
    );
    await tick();
    release();
    for (let i = 0; i < 20 && !disabled; i++) await tick();
    assert(disabled);
    assert(!connected);
    assert(
      messages.indexOf("jobs:sync-connect") <
        messages.indexOf("jobs:sync-disconnect"),
    );
    assert.equal(requests.filter((u) => u.endsWith("/disconnect")).length, 1);
    assert(posts.some((m) => m.type === "jobs:extension-status" && m.disabled));
    assert(!JSON.stringify(posts).includes("PRIVATE_"));
  } finally {
    release();
    await tick();
    w.close();
  }
});

test("only a real batch click grants a single bounded request", async () => {
  const dom = new JSDOM('<button data-jobs-batch="1"></button>', {
    url: origin,
    runScripts: "outside-only",
  });
  const { window: w } = dom;
  const button = w.document.querySelector("button"),
    calls = [],
    posts = [];
  let click;
  const add = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, callback, ...rest) => {
    if (type === "click") click = callback;
    add(type, callback, ...rest);
  };
  w.chrome = {
    runtime: {
      id: "fixture",
      onMessage: { addListener() {} },
      sendMessage: async (m) => {
        if (m.type === "jobs:open-batch") {
          calls.push(m);
          return { data: { opened: ["one"], skipped: [] } };
        }
        return { connected: true, profilesConnected: true };
      },
    },
  };
  w.postMessage = (m) => posts.push(m);
  try {
    install(dom);
    const send = (links = [{}]) =>
      w.dispatchEvent(
        new w.MessageEvent("message", {
          source: w,
          origin,
          data: {
            type: "jobs:open-batch",
            id: button.dataset.jobsTicket,
            links,
          },
        }),
      );
    button.click();
    send();
    assert.equal(calls.length, 0);
    const press = () => click({ button: 0, isTrusted: true, target: button });
    press();
    send([{}, {}]);
    send();
    assert.equal(calls.length, 0);
    press();
    send();
    send();
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(
      posts.findLast((m) => m.type === "jobs:batch-result").result.opened[0],
      "one",
    );
  } finally {
    w.close();
  }
});

test("reconnect renews the account grant, retries separately and waits for a real exchange", async () => {
  const dom = new JSDOM("<body/>", { url: origin, runScripts: "outside-only" });
  const w = dom.window,
    posts = [],
    requests = [];
  let retry,
    listener,
    attempts = 0;
  const status = {
    connected: true,
    profilesConnected: false,
    accountsConnected: true,
    accountSync: "ok",
    deviceId: "fixture",
    extensionId: "fixture",
  };
  const timer = w.setTimeout.bind(w);
  w.setTimeout = (fn, delay) => {
    if (delay === 60000) {
      retry = fn;
      return 12345;
    }
    return timer(fn, delay);
  };
  w.AbortSignal = AbortSignal;
  w.postMessage = (m) => {
    if (m.type === "jobs:extension-status") posts.push(m);
  };
  w.chrome = {
    runtime: {
      id: "fixture",
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      sendMessage: async (msg) => {
        if (msg.type === "jobs:sync-connect") {
          Object.assign(status, {
            profilesConnected: true,
            accountsConnected: false,
            accountSync: "disconnected",
          });
          return { ok: true };
        }
        if (msg.type === "jobs:sync-accounts") {
          assert.equal(msg.token, "PRIVATE_GRANT");
          Object.assign(status, {
            accountsConnected: true,
            accountSync: "syncing",
          });
          return { ok: true };
        }
        return { ...status };
      },
    },
  };
  w.fetch = async (url) => {
    requests.push(url);
    if (url.endsWith("/grant") && ++attempts === 1) return { ok: false };
    return {
      ok: true,
      json: async () => ({
        account_token: "PRIVATE_GRANT",
        token: "PRIVATE_DEVICE",
        profile_token: "PRIVATE_PROFILE",
      }),
    };
  };
  try {
    install(dom);
    await tick();
    assert.equal(attempts, 1);
    assert.equal(posts.at(-1).accountSync, "disconnected");
    assert(posts.at(-1).connected);
    retry();
    await tick();
    assert.equal(attempts, 2);
    assert.equal(requests.filter((url) => url.endsWith("/connect")).length, 1);
    assert.equal(posts.at(-1).accountSync, "syncing");
    listener({ type: "jobs:sync-status", ...status, accountSync: "ok" });
    assert.equal(posts.at(-1).accountSync, "ok");
    assert(!JSON.stringify(posts).includes("PRIVATE_"));
  } finally {
    w.close();
  }
});
