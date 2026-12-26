import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adapterPage } from "./adapter-run.mjs";
import { account, url, memoryFixture } from "./account-memory.mjs";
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
  let opened;
  const start = () =>
    p.w.workdayRunApplication({
      ctx,
      accountSettings: options.account || account,
      autofillSettings: { autoClickNextPage: autoNext },
      setMessage: (phase, meta) => {
        p.phases.push(phase);
        options.onChoice?.(meta?.signInChoice);
      },
      onMailOpened: (handler) => {
        opened = handler;
      },
      getProfile:
        options.getProfile || (() => assert.fail("no Profile on login")),
    });
  const run = (kind) =>
    p.w.workdayAccountStep(
      {
        accountSettings: options.account || account,
        autofillSettings: { autoClickNextPage: autoNext },
        setMessage: (phase) => p.phases.push(phase),
        ctx,
      },
      { kind, button: "unused" },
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
    mailOpened: () => opened?.(),
    start,
    run,
  };
}
