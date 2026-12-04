import { JobsControlFields } from "./control-fields.js";
import { ASHBY_FIELD_ERROR } from "./ashby-page-state.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { calendarDate } from "./calendar-date.js";
export var JobsAshbySavedControls;
let initialized = false;
export function initializeAshbySavedControls() {
  if (initialized) return;
  initialized = true;
  const states = new WeakMap();
  const queues = new WeakMap(),
    blocked = new WeakMap();
  async function transaction(
    node,
    run,
    canProceed = () => true,
    onFailure = (pending) => {},
  ) {
    const doc = node.ownerDocument;
    const previous = queues.get(doc);
    let release;
    queues.set(
      doc,
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    await previous;
    try {
      const pending = blocked.get(doc);
      if (
        pending &&
        !(await verify(pending, { canProceed })) &&
        states.get(pending)?.status !== "invalid"
      ) {
        onFailure(pending);
        return false;
      }
      blocked.delete(doc);
      const ok = await run();
      // An inline rejection with no save in flight belongs to this field.
      // Uncertain saves still serialize because Ashby saves whole-form snapshots.
      if (!ok && value(node) && states.get(node)?.status !== "invalid") {
        blocked.set(doc, node);
        onFailure(node);
      }
      return ok;
    } finally {
      release();
    }
  }
  const isControl = (node) =>
    node?.ownerDocument.location.hostname === "jobs.ashbyhq.com" &&
    !!node.closest("[data-field-path]") &&
    !node.closest(".ashby-application-form-input-education-entry") &&
    node.matches(
      'input:not([role="combobox"]):is([type="text"],[type="email"],[type="url"],[type="tel"],:not([type])),textarea,.ashby-application-form-input-yesno',
    );
  const buttons = (node) => [...node.querySelectorAll("button[data-option]")];
  const isChoice = (node) =>
    node.matches(".ashby-application-form-input-yesno");
  const value = (node) =>
    node.matches('input[type="file"]')
      ? node.files?.[0]?.name || ""
      : isChoice(node)
        ? buttons(node)
            .find((button) => button.getAttribute("aria-pressed") === "true")
            ?.textContent.trim() || ""
        : node.value;
  async function verify(
    node,
    {
      canProceed = /** @type {() => boolean} */ (() => true),
      phase = "saved",
    } = {},
  ) {
    if (phase !== "upload-start" && !value(node)) return true;
    const before = value(node),
      file = node.files?.[0],
      url = node.ownerDocument.location.href;
    canProceed = JobsPageActions.guard(canProceed);
    const current = () =>
      node.isConnected &&
      node.ownerDocument.location.href === url &&
      value(node) === before &&
      node.files?.[0] === file &&
      JobsPageActions.live(canProceed);
    let result;
    try {
      const path = node
        .closest("[data-field-path]")
        .getAttribute("data-field-path");
      while (current()) {
        result = (
          await chrome.runtime.sendMessage({
            type: "jobs:ashby-commit",
            path,
            phase,
          })
        )?.data;
        if (result?.state !== "saving") break;
      }
    } catch {
      result = { state: "unavailable" };
    }
    const ok = result?.state === "confirmed" && current();
    if (phase === "saved" || !ok)
      states.set(node, { value: before, ok, status: result?.state });
    JobsDiagnostics?.note(
      "auto_saved_value_check",
      node,
      JSON.stringify({
        phase,
        state: result?.state || "unavailable",
        confirmed: ok,
      }),
    );
    return ok;
  }
  JobsAshbySavedControls = {
    isControl,
    value,
    readOptions(node, canProceed = () => true) {
      if (
        !isChoice(node) ||
        !node.isConnected ||
        !JobsPageActions.live(canProceed)
      )
        return [];
      return buttons(node).map((button) => ({
        label: button.textContent.trim(),
        value: button.textContent.trim(),
      }));
    },
    facts(node, ctx) {
      const held = value(node),
        state = states.get(node);
      const error = node
        .closest("[data-field-path]")
        ?.querySelector(":scope > " + ASHBY_FIELD_ERROR);
      return {
        type: isChoice(node) ? "yesno" : node.type || "text",
        value: held,
        supported: true,
        readable: true,
        invalid: !!error?.textContent.trim() && ctx.visible(error),
        ...(isChoice(node)
          ? {
              options: buttons(node).map((button) => ({
                label: button.textContent.trim(),
                value: button.textContent.trim(),
              })),
            }
          : {}),
        ...(state && (!state.ok || state.value !== held)
          ? { commitState: "unconfirmed" }
          : {}),
      };
    },
    verify,
    async upload(node, run) {
      const hold = {
        hold: "Attachment save not confirmed",
        phase: "resume-save-unconfirmed",
        waitForAttachment: true,
      };
      if (!node.closest("[data-field-path]")) return hold;
      if (
        await transaction(node, async () => {
          if (!(await verify(node, { phase: "upload-start" }))) return false;
          if (!JobsPageActions.allowed()) return false;
          run();
          return verify(node);
        })
      )
        return;
      return hold;
    },
    async chooseFrom(node, pick, { canProceed = () => true } = {}) {
      canProceed = JobsPageActions.guard(canProceed);
      return transaction(
        node,
        () => choose(node, pick, canProceed),
        canProceed,
        (pending) => {
          if (states.get(pending)?.status !== "rate-limited") return;
          throw Error(
            pending === node
              ? "Ashby 保存限流。请稍后在网页上重新填写这一题。"
              : "Ashby 保存限流，尚未尝试写入本题。请稍后在网页上重填前面未保存的题，再重试本题。",
          );
        },
      );
    },
  };
  async function choose(node, pick, canProceed) {
    if (!JobsPageActions.live(canProceed)) return false;
    let written;
    if (isChoice(node)) {
      const options = buttons(node),
        selected = pick(options.map((button) => button.textContent.trim()));
      const matches = options.filter(
        (button) => button.textContent.trim() === selected,
      );
      if (matches.length !== 1) return false;
      written = await JobsControlFields.writeChoice(matches[0], {
        canProceed,
        attribute: "aria-pressed",
      });
    } else {
      let answer = pick([]);
      if (node.matches(".ashby-application-form-input-date")) {
        const date = calendarDate(answer);
        if (!date) return false;
        // A date-only ISO string can be parsed as UTC midnight by the page.
        // Write its local display format and still verify the ISO save receipt.
        if (answer === date.iso) {
          const [year, month, day] = date.iso.split("-");
          answer = `${month}/${day}/${year}`;
        }
      }
      written = await JobsControlFields.writeText(node, answer, {
        canProceed,
        beforeBlur: () => verify(node, { canProceed, phase: "draft" }),
      });
    }
    return !!written && (await verify(node, { canProceed }));
  }
}
