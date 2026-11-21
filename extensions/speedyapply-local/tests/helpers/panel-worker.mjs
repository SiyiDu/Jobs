import { build } from "esbuild";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
const code = (
  await build({
    stdin: {
      contents:
        'import "./src/custom/panel-background.js"; import "./src/custom/review-background.js"; import {initializeJobMatchRules} from "./src/custom/job-match-rules.js"; import {initializeJobMatch} from "./src/custom/job-match.js"; import {initializeSync} from "./src/custom/sync.js"; import {initializeAvailabilityRules} from "./src/custom/availability-rules.js"; import {initializeConsoleBackground} from "./src/custom/console-background.js"; initializeJobMatchRules(); initializeJobMatch(); initializeAvailabilityRules(); initializeSync(); initializeConsoleBackground();',
      resolveDir: new URL("../../", import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
export const event = () => {
  const handlers = new Set();
  return {
    addListener: (fn) => handlers.add(fn),
    removeListener: (fn) => handlers.delete(fn),
    emit: (...args) => [...handlers].forEach((fn) => fn(...args)),
  };
};
export function dispatch(list, message, sender) {
  return new Promise((resolve) => {
    for (const fn of list) {
      let answered = false;
      const result = fn(message, sender, (value) => {
        answered = true;
        resolve(value);
      });
      if (answered || result === true) return;
    }
    resolve(undefined);
  });
}
export function panelWorker({
  send = async () => undefined,
  inject = async () => [],
  fetch = async () => {
    throw Error("Unexpected network request");
  },
} = {}) {
  let listeners = [];
  const local = {},
    storage = {},
    notifications = [],
    badges = [],
    opens = [],
    updates = [];
  const tabs = new Map([
    [1, { id: 1, windowId: 5, url: "https://example.test/job" }],
  ]);
  const chrome = {
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onStartup: event(),
      onInstalled: event(),
      sendMessage: async (message) => {
        notifications.push(message);
      },
    },
    sidePanel: {
      setPanelBehavior: async (value) => {
        opens.push(value);
      },
      open: async (value) => {
        opens.push(value);
      },
    },
    action: {
      setBadgeText: async (value) => {
        badges.push(value);
      },
    },
    scripting: { executeScript: inject },
    alarms: { create() {}, onAlarm: event() },
    storage: {
      local: {
        get: async (key) =>
          structuredClone(key === null ? local : { [key]: local[key] }),
        getKeys: async () => Object.keys(local),
        remove: async (keys) => {
          for (const key of [keys].flat()) delete local[key];
        },
        set: async (value) => Object.assign(local, structuredClone(value)),
      },
      session: {
        get: async (keys) =>
          Object.fromEntries(
            [keys].flat().map((key) => [key, structuredClone(storage[key])]),
          ),
        set: async (value) => {
          Object.assign(storage, structuredClone(value));
        },
        remove: async (keys) => {
          for (const key of [keys].flat()) delete storage[key];
        },
      },
    },
    tabs: {
      get: async (id) => {
        if (!tabs.has(id)) throw Error("Tab closed");
        return tabs.get(id);
      },
      query: async ({ url } = {}) =>
        [...tabs.values()].filter(
          (tab) => !url || tab.url.startsWith(url.replace(/\*$/, "")),
        ),
      sendMessage: send,
      update: async (id, change) => {
        updates.push([id, structuredClone(change)]);
        return Object.assign(tabs.get(id), change);
      },
      onUpdated: event(),
      onRemoved: event(),
    },
  };
  function restart() {
    listeners = [];
    vm.runInNewContext(code, {
      crypto: webcrypto,
      chrome,
      console,
      URL,
      AbortSignal,
      fetch,
    });
  }
  restart();
  const panel = { id: "jobs", url: chrome.runtime.getURL("popup.html") };
  const page = {
    id: "jobs",
    tab: tabs.get(1),
    frameId: 0,
    documentId: "top-doc",
  };
  return {
    chrome,
    storage,
    local,
    tabs,
    notifications,
    badges,
    opens,
    updates,
    restart,
    panel,
    page,
    call: (message, sender = panel) => dispatch(listeners, message, sender),
  };
}
