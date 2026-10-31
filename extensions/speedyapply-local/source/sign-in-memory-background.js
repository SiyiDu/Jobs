import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { JobsTabProfiles } from "../src/custom/tab-profiles.js";
import { applicationRun } from "../src/custom/application-run.js";
import { canReadAccount } from "./account-access.js";

let memory;
export function signInMemory() {
  return (memory ||= createSignInMemory({
    local: chrome.storage.local,
    session: chrome.storage.session,
    context: async (sender) => {
      const bound = await JobsTabProfiles.selected(sender.tab.id);
      const { autofillAccount: account = {} } =
        /** @type {{autofillAccount?: {accountEmail?:string,useProfileEmail?:boolean}}} */ (
          await chrome.storage.local.get("autofillAccount")
        );
      const run = await applicationRun(sender.tab.id, sender.url, "read");
      return {
        profileId: bound?.id,
        email: account.useProfileEmail
          ? bound?.profile?.contactData?.email || ""
          : account.accountEmail || "",
        active: run.state === "started",
      };
    },
  }));
}
export async function handleSignInMemory(message, sender) {
  if (!canReadAccount(sender)) throw Error("Account page required");
  const url = message.documentUrl || sender.url;
  const current = { ...sender, url };
  if (!canReadAccount(current)) throw Error("Account origin changed");
  // sender.url stays at the document's first URL across pushState. Resolve
  // tenant scope from its live location. A trusted manual press may already
  // be navigating away by the time the worker receives its observation.
  if (!["manual", "abandon"].includes(message.action)) {
    const live = await chrome.tabs.sendMessage(
      sender.tab.id,
      { type: "jobs:document-check" },
      { documentId: sender.documentId },
    );
    if (live?.url !== url) throw Error("Account document changed");
    if (message.action === "credit" && !live.active) return { ok: false };
  }
  return signInMemory().act(current, message.action, {
    email: message.email,
    pageId:
      typeof message.pageId === "string" ? message.pageId.slice(0, 80) : "",
  });
}
export function initializeSignInMemory() {
  chrome.tabs.onRemoved.addListener(
    (id) =>
      void signInMemory()
        .forget(id)
        .catch(() => {}),
  );
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (change.url)
      void signInMemory()
        .navigate(id, change.url)
        .catch(() => {});
  });
}
