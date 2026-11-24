import { requirementParts } from "./field-description.js";
import { stableStringify } from "./stable-value.js";

// The service's Chinese for a choice question's options, by each option's own
// label.
export const validOptionsZh = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 60 &&
  value.every(
    (option) =>
      typeof option?.label === "string" &&
      option.label.length <= 2000 &&
      typeof option.zh === "string" &&
      option.zh.length > 0 &&
      option.zh.length <= 300,
  );
// Display context only. Website values remain the authority and are never
// replayed from this journal. Hashes bind explanations to the observed value.
const shape = (row) =>
  stableStringify([
    row.public.question,
    row.public.type,
    row.identityScope || "",
    row.public.required,
    row.public.conditional,
  ]);
export async function reviewDigest(value) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
const metadata = (item) =>
  Object.fromEntries(
    [
      "questionZh",
      "answerZh",
      "optionsZh",
      "reason",
      "source",
      "failure",
      "failureLabel",
      "omitted",
      "needsConfirmation",
      "reconfirm",
    ]
      .filter((key) => item[key] !== undefined)
      .map((key) => [key, item[key]]),
  );

export function createReviewRecovery(root, profileStamp) {
  const url = root.ownerDocument.location.href;
  const owner = crypto.randomUUID();
  let previous = "",
    closed = false,
    queue = Promise.resolve();
  const scope =
    profileStamp && globalThis.crypto?.subtle
      ? reviewDigest(stableStringify([url, profileStamp]))
      : Promise.resolve(null);
  const send = async (action, items = undefined) => {
    const key = await scope;
    if (!key) return null;
    const result = await chrome.runtime.sendMessage({
      type: "jobs:review-recovery",
      action,
      scope: key,
      owner,
      items,
    });
    if (result?.error) throw Error(result.error);
    return result?.items;
  };
  return {
    async read(reader) {
      try {
        const saved = await send("read");
        if (
          !Array.isArray(saved) ||
          !root.isConnected ||
          root.ownerDocument.location.href !== url
        )
          return new Map();
        const rows = reader.scan(),
          recovered = new Map();
        for (const row of rows) {
          const key = shape(row);
          if (rows.filter((other) => shape(other) === key).length !== 1)
            continue;
          const matches = saved.filter((item) => item.shape === key);
          if (matches.length !== 1) continue;
          const item = matches[0];
          // An available live directory supersedes the journal, including a
          // same-question control whose options changed during reconnection.
          if (item.optionsHash && row.public.options?.length) {
            if (
              (await reviewDigest(stableStringify(row.public.options))) !==
              item.optionsHash
            )
              continue;
          } else if (
            row.public.options?.length &&
            stableStringify(row.public.options) !==
              stableStringify(item.options)
          )
            continue;
          const raw = stableStringify(row.raw);
          const requirement = stableStringify(requirementParts(row));
          const sameRequirement =
            item.requirementHash === (await reviewDigest(requirement));
          const unchanged = item.valueHash === (await reviewDigest(raw));
          const current = reader
            .scan()
            .find((fresh) => fresh.node === row.node);
          if (
            !current ||
            shape(current) !== key ||
            stableStringify(requirementParts(current)) !== requirement ||
            stableStringify(current.raw) !== raw
          )
            continue;
          if (!sameRequirement) {
            recovered.set(row.node, {
              source: "unknown",
              reason: "题目要求已变化，请按当前说明重新确认",
              needsConfirmation: true,
            });
            continue;
          }
          recovered.set(row.node, {
            ...item.meta,
            ...(!unchanged
              ? {
                  answerZh: "",
                  source: "unknown",
                  reason: "网页答案已变化，请核对当前内容",
                  failure: false,
                  omitted: false,
                  needsConfirmation: true,
                }
              : {}),
            recoveryOptions: item.options,
            recoveryShape: key,
          });
        }
        return recovered;
      } catch {
        return new Map();
      }
    },
    save(rows, items) {
      if (closed || !profileStamp || !globalThis.crypto?.subtle) return;
      const snapshot = rows.flatMap((row) => {
        const item = items.get(row.node);
        if (!item || item.question !== row.public.question) return [];
        const unchanged = !item.responseChanged;
        return [
          {
            shape: shape(row),
            requirement: stableStringify(requirementParts(row)),
            raw: stableStringify(row.raw),
            options: row.public.options || [],
            meta: {
              ...metadata(item),
              ...(!unchanged
                ? {
                    answerZh: "",
                    source: "unknown",
                    reason: "网页答案已变化，请核对当前内容",
                    failure: false,
                    omitted: false,
                    needsConfirmation: true,
                  }
                : {}),
            },
          },
        ];
      });
      const key = stableStringify(snapshot);
      if (!snapshot.length || key === previous) return;
      previous = key;
      queue = queue
        .catch(() => {})
        .then(async () => {
          if (
            closed ||
            !root.isConnected ||
            root.ownerDocument.location.href !== url
          )
            return;
          const saved = await Promise.all(
            snapshot.map(async ({ raw, requirement, options, ...item }) => ({
              ...item,
              requirementHash: await reviewDigest(requirement),
              valueHash: await reviewDigest(raw),
              // A live directory is authoritative. Keep large lists out of the
              // recovery journal and verify their identity when available again.
              ...(options.length > 1000 ||
              JSON.stringify(options).length > 64000
                ? {
                    options: [],
                    optionsHash: await reviewDigest(stableStringify(options)),
                  }
                : { options }),
            })),
          );
          if (!closed) await send("put", saved);
        })
        .catch(() => {
          previous = "";
        });
    },
    clear() {
      closed = true;
      queue = queue
        .catch(() => {})
        .then(() => send("clear"))
        .catch(() => {});
    },
    flushed: () => queue,
  };
}

// Supply the old directory only to the review editor, never to the scanner or
// writer. An explicit edit still discovers and chooses a current site option.
export function reviewRows(rows, items) {
  return rows.map((row) => {
    const item = items.get(row.node);
    if (!item?.recoveryOptions?.length || shape(row) !== item.recoveryShape)
      return row;
    if (row.public.options?.length) {
      item.recoveryOptions = undefined;
      return row;
    }
    return { ...row, public: { ...row.public, options: item.recoveryOptions } };
  });
}
