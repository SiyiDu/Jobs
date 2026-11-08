import { applicationStorage } from "../src/custom/application-storage.js";
import { signInScope } from "../src/custom/sign-in-scope.js";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { JobsTabProfiles } from "../src/custom/tab-profiles.js";
import {
  applicationRun,
  signInAttempt,
} from "../src/custom/application-run.js";
import { readOperator } from "../src/custom/operator-background.js";
import { canReadAccount } from "./account-access.js";

let memory;
const pressActions = [
  "submitted",
  "provider",
  "switch",
  "edit",
  "registration-submitted",
];
export function signInMemory() {
  return (memory ||= createSignInMemory({
    local: chrome.storage.local,
    session: applicationStorage,
    context: async (sender) => {
      const bound = await JobsTabProfiles.selected(sender.tab.id);
      const { autofillAccount: account = {} } =
        /** @type {{autofillAccount?: {accountEmail?:string,useProfileEmail?:boolean,accountVersion?:number}}} */ (
          await chrome.storage.local.get("autofillAccount")
        );
      const run = await applicationRun(sender.tab.id, sender.url, "read");
      return {
        profileId: bound?.id,
        version: account.accountVersion || 0,
        actor: await readOperator(sender.tab.id),
        email: account.useProfileEmail
          ? bound?.profile?.contactData?.email || ""
          : account.accountEmail || "",
        active: run.state === "started",
        applicationId: run.id,
      };
    },
  }));
}
async function accountDocument(message, sender) {
  if (!canReadAccount(sender)) throw Error("Account page required");
  const url = message.documentUrl || sender.url;
  const current = { ...sender, url };
  if (!canReadAccount(current)) throw Error("Account origin changed");
  let live;
  try {
    live = await chrome.tabs.sendMessage(
      sender.tab.id,
      { type: "jobs:document-check" },
      { documentId: sender.documentId },
    );
  } catch (error) {
    // A person or claimed automatic press can remove its document immediately. Its original
    // sender URL is still evidence of where the press happened, never a new scope.
    if (
      !pressActions.includes(message.action) ||
      !sender.documentId ||
      url !== sender.url
    )
      throw error;
    return current;
  }
  if (live?.active !== true) throw Error("Account document inactive");
  if (
    live.url !== url &&
    !(
      pressActions.includes(message.action) &&
      signInScope(url) &&
      signInScope(url) === signInScope(live.url)
    )
  )
    throw Error("Account document changed");
  return current;
}
export async function handleSignInMemory(message, sender) {
  return signInMemory().act(
    await accountDocument(message, sender),
    message.action,
    message,
  );
}
export async function handleSignInAttempt(message, sender) {
  if (!["check", "begin"].includes(message.action))
    throw Error("Unknown sign-in action");
  const current = await accountDocument(message, sender);
  const run = await applicationRun(sender.tab.id, current.url, "read");
  if (run.state !== "started" || !run.id) return { ok: false, attempted: true };
  if (
    message.action === "begin" &&
    (await signInMemory().act(current, "read")).ownCredentials
  )
    return { ok: false };
  return signInAttempt(
    current.url,
    message.action,
    message.kind === "identify" ? "identify" : "sign-in",
    applicationStorage,
    run.id,
  );
}
export function initializeSignInMemory() {
  void signInMemory()
    .migrate()
    .catch(() => {});
}
