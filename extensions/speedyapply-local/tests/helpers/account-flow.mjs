import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { functionBlock, readModule } from "./module-source.mjs";
import { adapterPage } from "./adapter-run.mjs";
import { initializeJobMatchRules } from "../../src/custom/job-match-rules.js";
import { initializeJobMatch } from "../../src/custom/job-match.js";
initializeJobMatchRules();
initializeJobMatch();
import { createSignInMemory } from "../../src/custom/sign-in-memory.js";
const step = functionBlock(
  await readModule(
    new URL("../../source/content/adapters/workday.js", import.meta.url),
    "utf8",
  ),
  "workdayAccountStep",
);
export const account = {
  accountEmail: "account@example.test",
  accountPassword: "synthetic-default-only",
  accountVersion: 0,
};
export const url =
  "https://fixture.wd5.myworkdayjobs.com/en-US/careers/job/City/Role_R1/apply/applyManually";
export const chooser =
  '<button data-automation-id="GoogleSignInButton">Google</button><button data-automation-id="LinkedInSignInButton">LinkedIn</button><button data-automation-id="SignInWithEmailButton">Email</button>';
export const login =
  '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><div data-automation-id="click_filter" role="button">Sign In</div><button type="button" data-automation-id="signInSubmitButton" aria-hidden="true">Sign In</button><button data-automation-id="createAccountLink">Create Account</button><button id="unrelated">Other</button></form>';
export const registration = login
  .replace(
    'data-automation-id="password">',
    'data-automation-id="password"><input type="password" data-automation-id="verifyPassword">',
  )
  .replaceAll("signInSubmitButton", "createAccountSubmitButton")
  .replaceAll("createAccountLink", "signInLink");
export const storage = () => {
  const values = {};
  return {
    values,
    get: async (key) =>
      structuredClone(key === null ? values : { [key]: values[key] }),
    set: async (value) => Object.assign(values, structuredClone(value)),
    remove: async (keys) => {
      for (const key of [keys].flat()) delete values[key];
    },
    getKeys: async () => Object.keys(values),
  };
};
export function memoryFixture() {
  const local = storage(),
    session = storage();
  const current = {
    profileId: "profile",
    email: account.accountEmail,
    version: 0,
    active: true,
    applicationId: "application",
    actor: { mode: "person", epoch: "person-1" },
  };
  const context = async (sender) => ({ ...current, ...sender.fixtureContext });
  const api = createSignInMemory({ local, session, context });
  const sender = { url, documentId: "doc", tab: { id: 1 } };
  const act = (action, extra = {}, from = sender) =>
    api.act(from, action, { actorEpoch: current.actor.epoch, ...extra });
  const read = () => act("read");
  const claim = async (automatic, snapshot) => {
    const s = snapshot || (await read());
    return act("claim", {
      automatic,
      revision: s.revision,
      flowRevision: s.flow.revision,
    });
  };
  return { local, session, current, context, api, sender, act, read, claim };
}
export async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(15);
  }
  assert(check(), "account transition did not settle");
}
export async function accountPage(
  t,
  {
    html = login,
    backend = memoryFixture(),
    applicationId = backend.current.applicationId,
    autoNext = true,
    ...options
  } = {},
) {
  const p = await adapterPage(t, {
    site: "workday",
    url,
    html: '<main id="account">' + html + "</main>",
  });
  p.w.eval(step);
  const controller = new p.w.AbortController();
  p.w.jobsBindLifecycle(controller.signal);
  p.w.JobsOperator.update({ mode: "person", epoch: "person-1" });
  p.w.addEventListener("pagehide", () => controller.abort());
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
  };
  const listeners = new Map();
  const add = p.doc.addEventListener.bind(p.doc),
    remove = p.doc.removeEventListener.bind(p.doc);
  p.doc.addEventListener = (type, handler, ...rest) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    if (rest[0] === true || rest[0]?.capture) listeners.get(type).add(handler);
    return add(type, handler, ...rest);
  };
  p.doc.removeEventListener = (type, handler, ...rest) => {
    listeners.get(type)?.delete(handler);
    return remove(type, handler, ...rest);
  };
  const fire = (type, target, extra = {}) => {
    for (const handler of [...(listeners.get(type) || [])])
      handler({ target, isTrusted: true, preventDefault() {}, ...extra });
  };
  const messages = [];
  const send = async (message) => {
    messages.push(message);
    assert(
      !JSON.stringify(message).includes(account.accountPassword),
      "no password messages",
    );
    if (message.type === "jobs:sign-in-memory")
      return {
        data: await backend.api.act(
          {
            ...backend.sender,
            url: message.documentUrl,
            fixtureContext: { applicationId, active: !ctx.isInvalid },
          },
          message.action,
          message,
        ),
      };
    return {};
  };
  p.w.chrome.runtime.sendMessage = send;
  const read = () =>
    backend.api.act(
      { ...backend.sender, fixtureContext: { applicationId } },
      "read",
    );
  const show = (html) => {
    p.doc.querySelector("#account").innerHTML = html;
  };
  const select = (id) => p.doc.querySelector(`[data-automation-id="${id}"]`);
  const humanClick = (id) => {
    const node = select(id) || p.doc.querySelector(id);
    fire("click", node);
    node.click();
  };
  const start = () =>
    p.w.workdayRunApplication({
      ctx,
      accountSettings: options.account || account,
      autofillSettings: { autoClickNextPage: autoNext },
      setMessage: (phase) => p.phases.push(phase),
      getProfile:
        options.getProfile || (() => assert.fail("no Profile on login")),
    });
  const run = (kind) =>
    p.w.workdayAccountStep(
      kind,
      "unused",
      options.account || account,
      { autoClickNextPage: autoNext },
      (phase) => p.phases.push(phase),
      ctx,
    );
  return {
    ...p,
    backend,
    controller,
    ctx,
    fire,
    messages,
    send,
    read,
    show,
    select,
    humanClick,
    start,
    run,
  };
}
