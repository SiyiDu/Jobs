import { stableStringify } from "./stable-value.js";
import { evidenceField } from "./answer-proof.js";
async function request(action, data = {}) {
  const result = await chrome.runtime.sendMessage({
    type: "jobs:drafts",
    action,
    ...data,
  });
  if (result?.error || !result?.data)
    throw Error(result?.error || "草稿清单未保存，请重试");
  return result.data;
}
export function createDraftChecklist(root, reader, send = request) {
  const tracked = new Map();
  const doc = root.ownerDocument || root;
  const step = stableStringify([
    doc.location?.pathname || "",
    doc.location?.hash || "",
    root.getAttribute?.("data-automation-id") || root.id || "",
    doc.querySelector('[aria-current="step"]')?.textContent?.trim() || "",
  ]);
  let pending = Promise.resolve();
  const capture = () => {
    const rows = reader.scan();
    const items = [];
    for (const [key, item] of tracked) {
      const field = JSON.parse(key);
      if (field.step !== step) continue;
      const row =
        rows.find((row) => row.node === item.node) ||
        rows.find(
          (row) =>
            row.public.id === field.fieldId &&
            row.public.question === field.question &&
            row.public.type === field.type,
        );
      if (row) item.node = row.node;
      // The scanner intentionally never returns file content. Only display
      // the draft while the generated selection or site receipt is current.
      if (field.type === "file" && !item.file && !item.attachmentCurrent)
        continue;
      const current =
        field.type === "file"
          ? {
              response: (
                item.attachmentCurrent
                  ? item.attachmentCurrent()
                  : row?.node.files?.[0] === item.file
              )
                ? item.answer
                : row?.public.filled || row?.node.files?.length
                  ? "附件已更换，请核对网页上的文件。"
                  : "",
            }
          : row && reader.response(row);
      if (row)
        items.push({
          key,
          question: item.question,
          answer: current?.response || "",
          ...(item.openDraft && current?.response === item.answer
            ? { openDraft: true }
            : {}),
          ...(item.sourceUrls?.length && current?.response === item.answer
            ? { sourceUrls: item.sourceUrls }
            : {}),
          ...(item.questionZh ? { questionZh: item.questionZh } : {}),
          ...(item.translation && current?.response === item.answer
            ? { translation: item.translation }
            : {}),
          ...(item.answerZh || item.reasonZh
            ? current?.response === item.answer
              ? { answerZh: item.answerZh || "", reasonZh: item.reasonZh || "" }
              : { answerZh: "", reasonZh: "已手动修改，请核对当前文字" }
            : {}),
        });
    }
    if (items.length)
      pending = pending.catch(() => {}).then(() => send("put", { items }));
    return pending;
  };
  const changed = (event) => {
    if (
      [...tracked.values()].some(
        (item) =>
          item.node === event.target || item.node?.contains(event.target),
      )
    )
      void capture().catch(() => {});
  };
  root.addEventListener("input", changed, true);
  root.addEventListener("change", changed, true);
  return {
    async add(field, row, answer = {}, attachmentCurrent = null) {
      const key = stableStringify({ ...evidenceField(field), step });
      const written =
        field.type === "file" ? null : reader.response(row)?.response;
      tracked.set(key, {
        node: row.node,
        question: field.question,
        // The answer kind identifies open-ended prose. Check the actual
        // control too, since a generated PDF also starts as a prose draft.
        openDraft:
          answer.kind === "draft" &&
          ["text", "textarea"].includes(field.type) &&
          ["text", "textarea"].includes(row.public.type) &&
          !field.options?.length &&
          !row.public.options?.length &&
          answer.needsConfirmation !== true &&
          typeof answer.value === "string" &&
          !!written &&
          answer.value.trim() === written,
        ...(field.type === "file"
          ? {
              file: row.node.files?.[0],
              attachmentCurrent,
              answer: answer.value,
            }
          : { answer: written }),
        sourceUrls:
          field.type === "file" || answer.value?.trim() === written
            ? answer.sourceUrls
            : undefined,
        questionZh: answer.questionZh,
        answerZh: answer.answerZh,
        reasonZh: answer.reasonZh || answer.reason,
        translation:
          answer.translationJob &&
          answer.fieldId === field.fieldId &&
          (field.type === "file" || answer.value?.trim() === written)
            ? { requestId: answer.translationJob, fieldId: field.fieldId }
            : undefined,
      });
      await capture();
    },
    async read() {
      const state = await send("read");
      for (const item of state.items) {
        if (!tracked.has(item.key))
          tracked.set(item.key, { ...item, node: null });
      }
      await capture();
      return send("read");
    },
    async approve(revision) {
      await capture();
      return send("approve", { revision });
    },
    dispose() {
      root.removeEventListener("input", changed, true);
      root.removeEventListener("change", changed, true);
    },
  };
}
