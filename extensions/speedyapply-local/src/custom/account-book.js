import { accountOperation } from "./account-settings.js";

export const bookKey = "jobsAccountBook";
export const promptKey = (tabId) => "jobsAccountPrompt:" + tabId;
export const siteKey = (scope, email) =>
  scope && email?.trim()
    ? JSON.stringify([scope, email.trim().toLowerCase()])
    : "";
export const emptyBook = () => ({ since: 0, rows: {} });
export function editRow(book, key, value) {
  const old = book.rows[key];
  if (JSON.stringify(old?.value) === JSON.stringify(value)) return;
  book.rows[key] = {
    version: old?.version || 0,
    value,
    pending: crypto.randomUUID(),
  };
}
export function defaultValue(account) {
  return {
    scope: "",
    email: account.accountEmail || "",
    useProfileEmail: !!account.useProfileEmail,
    provider: "",
    mode: "unknown",
    password: account.accountPassword || "",
  };
}
export async function readLocalAccount(storage, key) {
  const account = (await storage.get("autofillAccount")).autofillAccount || {};
  if (!key) return account;
  const entry = (await storage.get(bookKey))[bookKey]?.rows[key]?.value;
  return entry?.password && ["default", "saved"].includes(entry.mode)
    ? { ...account, accountPassword: entry.password }
    : account;
}
export async function rememberChoice(storage, key, choice, action) {
  if (!key) return;
  await accountOperation(storage, async () => {
    const book = (await storage.get(bookKey))[bookKey] || emptyBook();
    const previous = book.rows[key]?.value;
    const [scope, email] = JSON.parse(key);
    const value = previous || {
      scope,
      email,
      provider: "",
      mode: "unknown",
      password: "",
    };
    if (action === "provider") {
      editRow(book, key, { ...value, provider: choice.provider });
    } else if (choice.mode === "default") {
      const account =
        (await storage.get("autofillAccount")).autofillAccount || {};
      if ((account.accountVersion || 0) !== choice.version) return;
      if (action !== "reset" && previous?.password) return;
      editRow(book, key, {
        ...value,
        provider: "email",
        mode: "default",
        password: account.accountPassword || "",
      });
    } else if (!previous?.password) {
      // Never discard a saved credential on a failed manual attempt.
      editRow(book, key, { ...value, mode: "own" });
    }
    await storage.set({ [bookKey]: book });
  });
}
export async function clearBook(storage) {
  await accountOperation(storage, async () => {
    const book = (await storage.get(bookKey))[bookKey] || emptyBook();
    for (const key of Object.keys(book.rows))
      if (key !== "default") editRow(book, key, null);
    await storage.set({ [bookKey]: book });
  });
}
export async function saveSite(storage, prompt, password) {
  if (
    !password ||
    password.length > 1024 ||
    Date.now() >= prompt.expires ||
    !prompt.ready
  )
    throw Error("Expired");
  const book = (await storage.get(bookKey))[bookKey] || emptyBook();
  const current = book.rows[prompt.key];
  if (
    (current?.pending || current?.version || 0) !== prompt.revision &&
    current?.ack !== prompt.revision
  )
    throw Error("Account changed");
  const [scope, email] = JSON.parse(prompt.key);
  editRow(book, prompt.key, {
    scope,
    email,
    mode: "saved",
    provider: "email",
    password,
  });
  await storage.set({ [bookKey]: book });
}
