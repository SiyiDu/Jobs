import { signInScope } from "./sign-in-scope.js";
import { saveSite } from "./account-book.js";

const lifetime = 300000;
const authenticated =
  '[data-automation-id="signOutButton"],[data-automation-id="signOut"],a[href*="/jobs/logout"],a[href^="logout?"],a[href*="/logout"],a[href*="/signout"],button[name="logout"]';
const workday =
  '[data-automation-id="myInformationPage"],[data-automation-id="applyFlowMyInfoPage"],[data-automation-id="myExperiencePage"],[data-automation-id="applyFlowMyExpPage"]';
export function accountSucceeded(doc, scope) {
  const visible = (node) =>
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== "hidden";
  if (!scope || [...doc.querySelectorAll("input[type=password]")].some(visible))
    return false;
  return [
    ...doc.querySelectorAll(
      scope.startsWith("workday:")
        ? authenticated + "," + workday
        : authenticated,
    ),
  ].some(visible);
}
let stopWatching;
export function watchAccountSuccess(signal) {
  stopWatching?.();
  if (window.top !== window || !chrome.runtime?.id) return;
  // A page change, timeout, or a disappearing password field is not proof.
  const timer = setInterval(async () => {
    const scope = signInScope(location.href);
    if (!accountSucceeded(document, scope)) return;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:sign-in-memory",
        action: "authenticated",
        documentUrl: location.href,
      });
      if ((reply?.data ?? reply)?.ok) stop();
    } catch {
      stop();
    }
  }, 1500);
  const expiry = setTimeout(stop, lifetime);
  function stop() {
    clearInterval(timer);
    clearTimeout(expiry);
    signal?.removeEventListener("abort", stop);
  }
  signal?.addEventListener("abort", stop, { once: true });
  stopWatching = stop;
}

// Keep an explicit submission only in this isolated document. After navigation the
// user can re-enter it in the panel. No password is put in a runtime message.
let forget;
export function manualCandidate(fields, edited, email, password, signal) {
  forget?.();
  const inputs = fields.filter((node) => node.type === "password");
  const field = inputs.find((node) => edited.has(node));
  const scope = signInScope(location.href);
  if (
    !scope ||
    window.top !== window ||
    !email ||
    !field?.value ||
    field.value === password ||
    !inputs.every((node) => node.value === field.value) ||
    fields.some(
      (node) =>
        node.type !== "password" &&
        node.value.trim().toLowerCase() !== email.trim().toLowerCase(),
    ) ||
    !chrome.runtime?.id ||
    !chrome.runtime.onMessage
  )
    return;
  const id = crypto.randomUUID();
  const expires = Date.now() + lifetime;
  // A SPA can empty or reuse the control after the press.
  let submitted = field.value;
  const listener = (msg, sender, reply) => {
    if (
      !["jobs:save-current-account", "jobs:forget-current-account"].includes(
        msg.type,
      ) ||
      msg.prompt?.id !== id ||
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("popup.html")
    )
      return;
    if (msg.type === "jobs:forget-current-account") {
      clear();
      reply({ ok: true });
      return;
    }
    if (
      Date.now() >= expires ||
      !submitted ||
      signInScope(location.href) !== scope ||
      !accountSucceeded(document, scope)
    )
      return;
    // The panel owns the Web Lock and verifies the active prompt before this write.
    void saveSite(chrome.storage.local, msg.prompt, submitted).then(
      () => {
        clear();
        reply({ ok: true });
      },
      () => reply({ ok: false }),
    );
    return true;
  };
  const expiry = setTimeout(clear, lifetime);
  function clear() {
    submitted = "";
    clearTimeout(expiry);
    chrome.runtime.onMessage.removeListener(listener);
    if (forget === clear) forget = undefined;
  }
  forget = clear;
  chrome.runtime.onMessage.addListener(listener);
  watchAccountSuccess(signal);
  return id;
}
