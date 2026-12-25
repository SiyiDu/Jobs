import { CLIENT_PROTOCOL_HEADERS } from "../../../../services/jobs-radar/contracts/client-headers.js";
import { JobsBrand } from "./brand.js";
import { accountOperation } from "./account-settings.js";
import {
  bookKey,
  defaultValue,
  editRow,
  emptyBook,
  siteKey,
} from "./account-book.js";

const active = (state) =>
  !state?.disabled && !!state?.token && !!state.profileToken;
const legacyPrefix = "jobsSignInMemory:";
function captureDefault(book, account) {
  if (!account) return;
  const value = defaultValue(account);
  const last = book.rows.default?.value;
  if (!last && !value.email && !value.password && !value.useProfileEmail)
    return;
  if (
    last &&
    last.email === value.email &&
    last.password === value.password &&
    last.useProfileEmail === value.useProfileEmail
  )
    return;
  if (last?.password && !value.password)
    for (const [key, row] of Object.entries(book.rows))
      if (
        key !== "default" &&
        row.value?.mode === "default" &&
        row.value.password === last.password
      )
        editRow(book, key, { ...row.value, mode: "own", password: "" });
  editRow(book, "default", value);
}
async function prepare(storage) {
  const { autofillAccount: account, [bookKey]: book = emptyBook() } =
    await storage.get(["autofillAccount", bookKey]);
  captureDefault(book, account);
  if (!book.imported) {
    const keys = (
      storage.getKeys
        ? await storage.getKeys()
        : Object.keys(await storage.get(null))
    ).filter((key) => key.startsWith(legacyPrefix));
    const legacy = await storage.get(keys);
    for (const key of keys) {
      const entry = legacy[key];
      // Older provider-only rows did not always record the account email.
      const email =
        entry?.email || (!account?.useProfileEmail && account?.accountEmail);
      if (!email || !entry) continue;
      let scope;
      try {
        [, scope] = JSON.parse(key.slice(legacyPrefix.length));
      } catch {
        continue;
      }
      const id = siteKey(scope, email);
      if (!id || book.rows[id]) continue;
      const known =
        entry.mode === "default" &&
        entry.version === (account?.accountVersion || 0) &&
        account?.accountPassword;
      editRow(book, id, {
        scope,
        email,
        provider: entry.provider || "",
        mode: known ? "default" : entry.mode === "unknown" ? "unknown" : "own",
        password: known || "",
      });
    }
    book.imported = true;
  }
  await storage.set({ [bookKey]: book });
  return book;
}
export function mergeExchange(book, snapshot, changes, reply) {
  const sent = new Set(changes.map((row) => row.key));
  for (const [key, remote] of Object.entries(reply.rows)) {
    const current = book.rows[key];
    if (
      current?.pending &&
      (!sent.has(key) || current.pending !== snapshot.rows[key].pending)
    ) {
      if (sent.has(key) && !reply.conflicts.includes(key))
        current.version = remote.version;
      continue;
    }
    const conflict = reply.conflicts.includes(key);
    book.rows[key] = { ...remote };
    if (conflict && remote.value !== null)
      book.rows[key].alternative = current.value;
    else if (current?.alternative !== undefined && remote.value !== null)
      book.rows[key].alternative = current.alternative;
    if (sent.has(key) && !conflict) book.rows[key].ack = current.pending;
  }
  book.since = reply.revision;
}
export function mirrorAccount(book, account = {}) {
  const value = book.rows.default?.value;
  if (!value) return {};
  if (
    value.email === (account.accountEmail || "") &&
    value.password === (account.accountPassword || "") &&
    value.useProfileEmail === !!account.useProfileEmail
  )
    return {};
  return {
    autofillAccount: {
      ...account,
      accountEmail: value.email,
      useProfileEmail: value.useProfileEmail,
      accountPassword: value.password,
      accountVersion: (account.accountVersion || 0) + 1,
    },
  };
}
export async function exchange(storage, send) {
  const state = (await storage.get("jobsSyncV1")).jobsSyncV1;
  const snapshot = await accountOperation(storage, () => prepare(storage));
  if (!active(state) || !state.accountToken) return;
  const changes = Object.entries(snapshot.rows)
    .filter(([, row]) => row.pending)
    .slice(0, 100)
    .map(([key, row]) => ({ key, version: row.version, value: row.value }));
  if (changes.length) await storage.set({ jobsAccountStatus: "syncing" });
  const reply = await send(state.accountToken, {
    since: snapshot.since,
    changes,
  });
  return accountOperation(storage, async () => {
    const {
      jobsSyncV1: now,
      autofillAccount: account,
      [bookKey]: book,
    } = await storage.get(["jobsSyncV1", "autofillAccount", bookKey]);
    if (!active(now) || now.accountToken !== state.accountToken) return;
    captureDefault(book, account);
    mergeExchange(book, snapshot, changes, reply);
    const rows = Object.values(book.rows);
    const pending = rows.some((row) => row.pending);
    const conflict = rows.some((row) => row.alternative !== undefined);
    await storage.set({
      [bookKey]: book,
      ...mirrorAccount(book, account),
      jobsAccountStatus: pending ? "syncing" : conflict ? "conflict" : "ok",
    });
    return (
      pending &&
      changes.length === 100 &&
      changes.every(({ key }) => Object.hasOwn(reply.rows, key))
    );
  });
}
export function initializeAccountSync(syncState) {
  const storage = chrome.storage.local;
  let running = false,
    again = false;
  async function send(token, body) {
    const response = await fetch(JobsBrand.origin + "/api/extension/accounts", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: {
        ...CLIENT_PROTOCOL_HEADERS,
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401)
      await syncState.serial(async () => {
        const state = await syncState.read();
        if (state.accountToken === token) {
          delete state.accountToken;
          await syncState.write(state);
        }
      });
    if (!response.ok) throw Error("Account sync unavailable");
    return response.json();
  }
  async function run() {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      if (await exchange(storage, send)) again = true;
    } catch {
      await storage.set({ jobsAccountStatus: "retry" });
    } finally {
      running = false;
      if (again) {
        again = false;
        void run();
      }
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const pair =
      /** @type {{oldValue?:import("./sync-types").SyncState,newValue?:import("./sync-types").SyncState}} */ (
        changes.jobsSyncV1
      );
    const book =
      /** @type {{oldValue?:{rows:Record<string,any>},newValue?:{rows:Record<string,any>}}} */ (
        changes[bookKey]
      );
    if (
      changes.autofillAccount ||
      (pair && pair.oldValue?.accountToken !== pair.newValue?.accountToken) ||
      (book &&
        Object.entries(book.newValue?.rows || {}).some(
          ([key, row]) =>
            row.pending && row.pending !== book.oldValue?.rows[key]?.pending,
        ))
    )
      void run();
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "jobs-sync") void run();
  });
  void run();
}
