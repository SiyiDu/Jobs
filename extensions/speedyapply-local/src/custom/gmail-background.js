import {
  gmailAccount,
  gmailSettings,
  expireAccount,
  GmailAuthorizationError,
  recentMail,
  startWatch,
  stopWatch,
  mailChanges,
  waitForMail,
} from "./gmail-client.js";
import { accountRunKey } from "./account-run.js";
import { mailTarget, matchMail } from "./gmail-match.js";
import {
  effectiveAutofillSettings,
  navigationAction,
} from "./autofill-settings.js";
import {
  openWorkdayLink,
  isMailHelper,
  cleanupHelpers,
} from "./gmail-workday.js";
import { isPanel, panelKey } from "./panel-state.js";
import { JobsRequests } from "./sync-requests.js";

const alarm = "jobsGmailPoll";
const usedKey = "jobsGmailUsed";
const timeout = 120000;
const pending = (stage) =>
  !stage || stage.startsWith("mail-wait-") || stage === "mail-auth";

async function command(wait, action, data) {
  const { tab, status } = wait;
  let timer;
  const sent = chrome.tabs.sendMessage(
    tab.id,
    {
      type: "jobs:status-command",
      action,
      id: status.id,
      documentUrl: status.documentUrl,
      mailSince: status.mailSince,
      ...data,
    },
    { documentId: status.documentId },
  );
  return Promise.race([
    sent,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), 3000);
    }),
  ])
    .finally(() => clearTimeout(timer))
    .catch(() => null);
}

const progress = (wait, stage) => command(wait, "mail-progress", { stage });

// The page round identifies commands and starts the timeout. The mail query
// starts at the request, which can precede a redirect and a second sign-in.
async function searchStart(wait, run, selected, settings) {
  const { status, tab } = wait;
  const fallback = status.mailSince - 5000;
  const resent = Number.isSafeInteger(status.mailResentAt)
    ? status.mailResentAt
    : 0;
  if (wait.kind !== "workday") return Math.max(fallback, resent);
  const key = accountRunKey(run.id, status.documentUrl);
  const resendKey = panelKey(tab.id, "mailResend");
  const [local, session] = await Promise.all([
    chrome.storage.local.get(key),
    chrome.storage.session.get(resendKey),
  ]);
  const registration = /** @type {any} */ (local[key])?.registrationMail;
  const saved = /** @type {any} */ (session[resendKey]);
  const previous = saved?.key === key ? saved.at : 0;
  if (resent > previous)
    await chrome.storage.session.set({ [resendKey]: { key, at: resent } });
  const sent = Math.max(
    resent,
    previous,
    registration?.profileId === selected.id &&
      registration.version === (settings?.accountVersion || 0)
      ? registration.at
      : 0,
  );
  // Gmail can timestamp a message at the start of the click's second.
  return sent > 0 &&
    sent <= status.mailSince &&
    status.mailSince - sent <= 86400000
    ? Math.floor(sent / 1000) * 1000
    : fallback;
}

async function binding(wait, account) {
  const id = wait.tab.id;
  const profileKey = "profile_" + id;
  const runKey = "jobsApplicationRun:" + id;
  const [session, local] = await Promise.all([
    chrome.storage.session.get(profileKey),
    chrome.storage.local.get([runKey, "autofillAccount"]),
  ]);
  const selected = /** @type {any} */ (session[profileKey]);
  const run = /** @type {any} */ (local[runKey]);
  if (!run?.id || run.state !== "started") return { stage: "mail-binding" };
  if (!selected?.id) return { stage: "mail-wait-binding" };
  const settings = /** @type {any} */ (local.autofillAccount);
  const email =
    wait.kind === "workday" && !settings?.useProfileEmail
      ? settings?.accountEmail
      : selected.profile?.contactData?.email;
  const address = email?.trim().toLowerCase();
  if (!address) return { stage: "mail-binding" };
  if (address !== account.address) return { stage: "mail-account" };
  const since = await searchStart(wait, run, selected, settings);
  const owner = JSON.stringify([
    since,
    run.id,
    selected.id,
    selected.timestamp,
    settings?.accountVersion,
  ]);
  return { since, owner };
}

async function stillWaiting(wait, account) {
  const key = panelKey(wait.tab.id, "status");
  const [tab, records, connected, bound] = await Promise.all([
    chrome.tabs.get(wait.tab.id),
    chrome.storage.session.get(key),
    gmailAccount(),
    binding(wait, account),
  ]);
  const status = /** @type {any} */ (records[key]);
  return (
    connected?.id === account.id &&
    !connected.expired &&
    bound?.owner === wait.owner &&
    tab.url === wait.tab.url &&
    !tab.pendingUrl &&
    status?.id === wait.status.id &&
    status.documentId === wait.status.documentId &&
    status.documentUrl === wait.status.documentUrl &&
    status.mailSince === wait.status.mailSince &&
    status.verification?.id === wait.status.verification?.id &&
    status.run === "started" &&
    Date.now() - status.mailSince < timeout
  );
}

async function deliver(wait, mail, account) {
  const current = () => stillWaiting(wait, account);
  if (!(await current())) return;
  const started = await progress(
    wait,
    mail.link ? "mail-opening" : "mail-filling",
  );
  if (!started?.ok) return;
  if (!(await current())) return progress(wait, "mail-error");
  const success = mail.link
    ? await openWorkdayLink(wait, mail.link, current)
    : (
        await command(wait, "fill-verification", {
          verificationId: wait.status.verification.id,
          code: mail.code,
        })
      )?.ok;
  if (!success) return progress(wait, "mail-error");
  const { enabled, autofillSettings } = effectiveAutofillSettings(
    await chrome.storage.local.get(["settings", "autofillEnabled"]),
  );
  const step = wait.kind === "greenhouse" ? "submit" : "next";
  await command(wait, "mail-progress", {
    stage: mail.link ? "mail-opened" : "mail-filled",
    advance:
      enabled &&
      (wait.kind === "oracle" ||
        navigationAction(autofillSettings, step) === step) &&
      (await current()),
  });
}

// The live panel records are the wait list. Google holds undelivered events.
// One reader owns claims; delivery to slow tabs continues independently.
export function gmailMonitor(resolve = JobsRequests.resolveJob) {
  const companies = new Map();
  const delivering = new Set();
  let running, stream;
  const read = async (account, waits, used) => {
    const rounds = new Set(
      waits.map((w) =>
        JSON.stringify([
          w.status.id,
          w.status.mailSince,
          w.since,
          w.status.verification?.id,
        ]),
      ),
    );
    if (stream?.account !== account.id) {
      stream = null;
      const cursor = await startWatch(account).catch((error) => {
        if (error instanceof GmailAuthorizationError) throw error;
        return null;
      });
      if (cursor)
        stream = {
          account: account.id,
          cursor,
          searchedAt: 0,
          rounds: new Set(),
        };
    }
    // A new application needs its own bounded lookback even when another
    // application has already advanced the mailbox cursor.
    // A message can predate the watch cursor but not be indexed at first
    // search. Periodically reconcile the same bounded interval while waiting.
    if (
      !stream ||
      Date.now() - stream.searchedAt >= 30000 ||
      [...rounds].some((key) => !stream.rounds.has(key))
    ) {
      const batch = await recentMail(account, waits, used);
      if (stream) {
        stream.rounds = rounds;
        stream.searchedAt = Date.now();
      }
      return batch;
    }
    const changes = await mailChanges(account, stream.cursor, waits, used);
    if (!changes) {
      stream = null;
      return recentMail(account, waits, used);
    }
    stream.cursor = changes.cursor;
    stream.rounds = rounds;
    return changes.messages;
  };
  const round = async () => {
    const account = await gmailAccount();
    const tabs = await chrome.tabs.query({});
    const stored = await chrome.storage.session.get([
      usedKey,
      ...tabs.map((tab) => panelKey(tab.id, "status")),
    ]);
    const used = /** @type {string[]} */ (stored[usedKey] || []);
    const waits = [];
    let waitingForProfile = false;
    await Promise.all(
      tabs.map(async (tab) => {
        const status = /** @type {any} */ (stored[panelKey(tab.id, "status")]);
        if (
          !status?.mailSince ||
          status.run !== "started" ||
          status.url !== tab.url ||
          tab.pendingUrl
        )
          return;
        const target = mailTarget(status);
        if (!target) return;
        const wait = {
          ...target,
          tab,
          status,
          since: 0,
          owner: "",
          company: "",
        };
        const stage = status.mailStage;
        if (delivering.has(status.id)) return;
        if (stage === "mail-opening" || stage === "mail-filling") {
          await progress(wait, "mail-error");
          return;
        }
        if (!pending(stage)) return;
        if (!account || account.expired) {
          const next = account ? "mail-auth" : "";
          if (stage !== next) await progress(wait, next);
          return;
        }
        if (Date.now() - status.mailSince >= timeout) {
          await progress(
            wait,
            stage === "mail-wait-binding"
              ? "mail-binding"
              : stage === "mail-wait-retry"
                ? "mail-query-error"
                : "mail-timeout",
          );
          return;
        }
        const bound = await binding(wait, account);
        if (bound.stage) {
          if (bound.stage === "mail-wait-binding") waitingForProfile = true;
          if (stage !== bound.stage) await progress(wait, bound.stage);
          return;
        }
        Object.assign(wait, bound);
        const next =
          wait.kind === "workday" ? "mail-wait-link" : "mail-wait-code";
        if (
          stage !== "mail-wait-retry" &&
          stage !== next &&
          !(await progress(wait, next))?.ok
        )
          return;
        if (wait.posting) {
          const key = JSON.stringify([wait.owner, wait.posting]);
          if (!companies.has(key)) {
            // Only a posting URL goes to the existing Jobs resolver.
            const job = await resolve(wait.posting, undefined).catch(
              () => null,
            );
            if (job?.state !== "matched" || !job.company) {
              if (wait.kind !== "oracle" || !wait.tenant) {
                await progress(wait, "mail-manual");
                return;
              }
              // The exact workflow mailbox is still attributable to this
              // tenant. Never match a branded email without a known employer.
              companies.set(key, "");
            } else companies.set(key, job.company);
          }
          wait.company = companies.get(key);
        }
        waits.push(wait);
      }),
    );
    if (!waits.length) {
      companies.clear();
      stream = null;
      if (account && !account.expired) await stopWatch(account);
      return waitingForProfile;
    }
    const connected = await gmailAccount();
    if (connected?.id !== account.id || connected.expired) return false;
    let messages;
    try {
      messages = await read(account, waits, used);
    } catch (error) {
      if (!(error instanceof GmailAuthorizationError)) {
        stream = null;
        await Promise.all(
          waits.map((wait) => progress(wait, "mail-wait-retry")),
        );
        return true;
      }
      await expireAccount(account);
      await Promise.all(waits.map((wait) => progress(wait, "mail-auth")));
      return false;
    }
    const matches = matchMail(waits, messages, account.address);
    for (const wait of waits) {
      if (wait.status.mailStage === "mail-wait-retry" && !matches.has(wait))
        await progress(
          wait,
          wait.kind === "workday" ? "mail-wait-link" : "mail-wait-code",
        );
    }
    const claimed = [...matches.values()]
      .filter(Boolean)
      .map((mail) => mail.id);
    if (claimed.length)
      await chrome.storage.session.set({
        [usedKey]: [...used, ...claimed].slice(-256),
      });
    for (const [wait, mail] of matches) {
      if (!mail) {
        void progress(wait, "mail-manual");
        continue;
      }
      delivering.add(wait.status.id);
      void deliver(wait, mail, account)
        .catch(() => progress(wait, "mail-error"))
        .finally(() => delivering.delete(wait.status.id));
    }
    return true;
  };
  const poll = () =>
    (running ||= round().finally(() => {
      running = null;
    }));
  poll.watching = () => !!stream;
  return poll;
}

export function initializeGmail() {
  const poll = gmailMonitor();
  let timer,
    settled,
    subscription,
    busy = false,
    changed = false;
  // Keep at most one subscription request. Chrome can terminate a service
  // worker on a long fetch; a bounded catch-up also covers dropped events.
  const listen = () => {
    const controller = new AbortController();
    subscription = controller;
    timer = setTimeout(wake, 18000);
    const resume = (next, delay) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      subscription = null;
      if (!delay) void next();
      else timer = setTimeout(next, delay);
    };
    void waitForMail(controller.signal).then(
      (received) => (received ? resume(wake, 0) : resume(listen, 350)),
      () => resume(wake, 3000),
    );
  };
  const wake = async () => {
    if (busy) {
      changed = true;
      return;
    }
    busy = true;
    subscription?.abort();
    subscription = null;
    clearTimeout(timer);
    try {
      const again = await poll();
      if (again) {
        if (!(await chrome.alarms.get(alarm)))
          await chrome.alarms.create(alarm, { periodInMinutes: 0.5 });
        if (!changed && poll.watching()) listen();
        else timer = setTimeout(wake, 3000);
      } else await chrome.alarms.clear(alarm);
    } catch {
      timer = setTimeout(wake, 5000);
    } finally {
      busy = false;
      if (changed) {
        changed = false;
        void wake();
      }
    }
  };
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (
      message?.type === "jobs:gmail-helper" &&
      sender.id === chrome.runtime.id &&
      sender.tab?.id
    ) {
      isMailHelper(sender.tab.id).then(
        (helper) => reply({ helper }),
        () => reply({ helper: true }),
      );
      return true;
    }
    if (message?.type !== "jobs:gmail" || sender.tab || !isPanel(sender))
      return;
    gmailSettings(message.action).then(
      (status) => {
        reply(status);
        if (message.action !== "read") void wake();
      },
      () =>
        reply({ error: "Gmail 操作未完成，请确认 Google 账号和授权后重试。" }),
    );
    return true;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "session") return;
    for (const [key, change] of Object.entries(changes)) {
      if (!/^jobsPanel:\d+:status$/.test(key)) continue;
      const { oldValue, newValue } = /** @type {any} */ (change);
      if (!newValue?.mailSince && !oldValue?.mailSince) continue;
      if (
        newValue?.mailSince &&
        (newValue.mailSince !== oldValue?.mailSince ||
          newValue.id !== oldValue?.id ||
          newValue.verification?.id !== oldValue?.verification?.id)
      ) {
        clearTimeout(settled);
        void wake();
        break;
      }
      // A single batch can finish many pages. Coalesce housekeeping only.
      // New waits, resends and incoming notifications still wake immediately.
      if (
        !newValue?.mailSince ||
        (pending(oldValue?.mailStage) && !pending(newValue.mailStage))
      ) {
        clearTimeout(settled);
        settled = setTimeout(wake, 100);
      }
    }
  });
  chrome.alarms.onAlarm.addListener((event) => {
    if (event.name === alarm) void wake();
  });
  void cleanupHelpers()
    .catch(() => {})
    .then(wake);
}
