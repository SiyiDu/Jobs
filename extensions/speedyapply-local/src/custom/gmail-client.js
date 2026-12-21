// Chrome owns OAuth. Keep account identity local, never persist a token, message,
// verification link or code. Only the explicit panel action may open consent.
const key = "jobsGmailConnection";
const subscription =
  "https://pubsub.googleapis.com/v1/projects/jobs-mail-518223/subscriptions/jobs-gmail-events-sub";
export class GmailAuthorizationError extends Error {}

// A pull waits at Google until an event arrives. Only request acknowledgement
// IDs, not the notification payload. All data is read through Gmail itself.
export async function waitForMail(signal) {
  const { token } = await chrome.identity.getAuthToken({ interactive: false });
  if (!token || signal.aborted) throw new GmailAuthorizationError();
  const options = {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    credentials: /** @type {const} */ ("omit"),
    cache: /** @type {const} */ ("no-store"),
    redirect: /** @type {const} */ ("error"),
    referrerPolicy: /** @type {const} */ ("no-referrer"),
  };
  const response = await fetch(
    subscription + ":pull?fields=receivedMessages(ackId)",
    {
      ...options,
      body: JSON.stringify({ maxMessages: 100 }),
      signal,
    },
  );
  if (!response.ok) throw Error("暂时收不到通知");
  const batch = await response.json();
  const ackIds = batch.receivedMessages
    ?.map((item) => item.ackId)
    .filter(Boolean);
  if (!ackIds?.length) return false;
  // Acknowledgement is independent of processing. Re-delivery is harmless.
  void fetch(subscription + ":acknowledge", {
    ...options,
    body: JSON.stringify({ ackIds }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
  return true;
}

export async function gmailAccount() {
  return /** @type {{address:string,id:string,expired?:boolean}|undefined} */ (
    (await chrome.storage.local.get(key))[key]
  );
}

async function request(path, interactive = false, options = {}, retry = true) {
  const authorization = await chrome.identity
    .getAuthToken({ interactive })
    .catch(() => null);
  if (!authorization?.token) throw new GmailAuthorizationError();
  const response = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/" + path,
    {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      ...options,
      headers: {
        Authorization: "Bearer " + authorization.token,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      signal: AbortSignal.timeout(8000),
    },
  );
  if (response.status === 401 && retry) {
    await chrome.identity.removeCachedAuthToken({ token: authorization.token });
    return request(path, false, options, false);
  }
  if (
    response.status === 401 ||
    (response.status === 403 && !path.endsWith("/watch"))
  )
    throw new GmailAuthorizationError();
  if (
    response.status === 404 &&
    (path.includes("/history?") || path.includes("/messages/"))
  )
    return null;
  if (!response.ok) throw Error("Gmail 暂时不可用");
  if (path.endsWith("/stop")) return;
  return response.json();
}

let changing = false;
export async function gmailSettings(action) {
  if (action !== "read") {
    if (changing) throw Error("请等待上一次操作完成");
    changing = true;
    try {
      if (action === "connect") {
        const profile = await request("me/profile?fields=emailAddress", true);
        const address = profile.emailAddress?.trim().toLowerCase();
        if (!address?.includes("@")) throw new GmailAuthorizationError();
        await chrome.storage.local.set({
          [key]: { address, id: crypto.randomUUID() },
        });
      } else if (action === "disconnect") {
        const account = await gmailAccount();
        await chrome.storage.local.remove(key);
        if (account) await stopWatch(account);
        await chrome.identity.clearAllCachedAuthTokens();
      }
    } finally {
      changing = false;
    }
  }
  const account = await gmailAccount();
  return account
    ? {
        address: account.address.replace(/^(.).*@/, "$1***@"),
        expired: !!account.expired,
      }
    : {};
}

export async function expireAccount(account) {
  if (!changing && (await gmailAccount())?.id === account.id)
    await chrome.storage.local.set({ [key]: { ...account, expired: true } });
}

const subjects = {
  workday: ["Verify your candidate account"],
  greenhouse: ["Security code for your application to"],
  oracle: [
    "confirm your identity",
    "your Oracle identity verification",
    "action needed regarding your",
  ],
};

export async function stopWatch(account) {
  const marker = (await chrome.storage.session.get("jobsGmailWatch"))
    .jobsGmailWatch;
  if (marker !== account.id) return;
  try {
    await request(encodeURIComponent(account.address) + "/stop", false, {
      method: "POST",
    });
    await chrome.storage.session.remove("jobsGmailWatch");
  } catch {
    // Google expires undeliverable watches. No user prompt during cleanup.
  }
}

export async function startWatch(account) {
  const started = await request(
    encodeURIComponent(account.address) + "/watch",
    false,
    {
      method: "POST",
      body: JSON.stringify({
        topicName: "projects/jobs-mail-518223/topics/jobs-gmail-events",
        labelIds: ["INBOX"],
        labelFilterBehavior: "INCLUDE",
      }),
    },
  );
  if (!started?.historyId) throw Error("Gmail 通知不可用");
  await chrome.storage.session.set({ jobsGmailWatch: account.id });
  return started.historyId;
}

// Even when the inbox is busy, keep one shared, bounded set of Gmail reads.
async function readBatch(ids, read) {
  const results = [];
  for (let i = 0; i < ids.length; i += 6)
    results.push(...(await Promise.all(ids.slice(i, i + 6).map(read))));
  return results.filter(Boolean);
}

// A notification says only that the inbox changed. Advance from our last
// completed read, not from the notification's (possibly newer) historyId.
export async function mailChanges(account, cursor, waits, used) {
  const root = encodeURIComponent(account.address);
  const params = new URLSearchParams({
    startHistoryId: cursor,
    historyTypes: "messageAdded",
    maxResults: "100",
    fields: "historyId,nextPageToken,history(messagesAdded(message(id)))",
  });
  const result = await request(root + "/history?" + params);
  if (!result || result.nextPageToken) return null;
  const changed = new Set(
    (result.history || []).flatMap((event) =>
      (event.messagesAdded || []).map(({ message }) => message.id),
    ),
  );
  const unread = [...changed].filter((id) => !used.includes(id));
  if (unread.length > 25)
    return {
      cursor: result.historyId,
      messages: await recentMail(account, waits, used),
    };
  const terms = [...new Set(waits.flatMap((wait) => subjects[wait.kind]))];
  const messages = await readBatch(unread, async (id) => {
    const path = root + "/messages/" + encodeURIComponent(String(id));
    const item = await request(
      path + "?format=metadata&metadataHeaders=Subject&fields=payload(headers)",
    );
    const title =
      item?.payload?.headers?.find((h) => h.name.toLowerCase() === "subject")
        ?.value || "";
    if (!terms.some((term) => title.toLowerCase().includes(term.toLowerCase())))
      return null;
    return request(path + "?format=full");
  });
  return { cursor: result.historyId, messages };
}

export async function recentMail(account, waits, used) {
  const types = [...new Set(waits.map((wait) => wait.kind))];
  const terms = types
    .flatMap((kind) => subjects[kind])
    .map((term) => 'subject:"' + term + '"');
  const after =
    Math.floor(Math.min(...waits.map((wait) => wait.since)) / 1000) - 1;
  const params = new URLSearchParams({
    q: "after:" + after + " {" + terms.join(" ") + "}",
    maxResults: "100",
    fields: "messages(id),nextPageToken",
  });
  // Address rather than "me" prevents silently switching to a different mailbox.
  const path = encodeURIComponent(account.address) + "/messages";
  const list = await request(path + "?" + params);
  if (list.nextPageToken) throw Error("匹配范围过大");
  const ids = [...new Set((list.messages || []).map((item) => item.id))].filter(
    (id) => !used.includes(id),
  );
  return readBatch(ids, (id) =>
    request(path + "/" + encodeURIComponent(String(id)) + "?format=full"),
  );
}
