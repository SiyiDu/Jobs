import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";
export var JobsRichTextControls;
let initialized = false;
export function initializeRichTextControls() {
  if (initialized) return;
  initialized = true;
  const selector = ".tox-edit-area iframe";
  const text = (value) =>
    String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  function editor(node) {
    if (!node?.matches?.(selector)) return null;
    const native = node.closest(".tox-tinymce")?.previousElementSibling;
    if (!native?.matches("textarea")) return null;
    try {
      const doc = node.contentDocument,
        body = doc?.body;
      return {
        native,
        doc,
        body: body?.getAttribute("contenteditable") === "true" ? body : null,
      };
    } catch {
      return { native, doc: null, body: null };
    }
  }
  const value = (body) =>
    text(
      body.innerText ||
        [...body.childNodes].map((child) => child.textContent).join("\n"),
    );
  function describe(node) {
    const parts = editor(node);
    if (!parts) return null;
    const { body, native } = parts;
    const question = [...native.labels]
      .map((label) => text(label.textContent))
      .join(" ");
    return {
      type: "textarea",
      component: "tinymce",
      question,
      value: body ? value(body) : "",
      readable: !!body,
      group: [node, native, body].filter(Boolean),
      required:
        native.required || native.getAttribute("aria-required") === "true",
      requiredKnown: true,
      supported: !!body && !!question && !native.disabled,
      disabled:
        native.disabled ||
        native.readOnly ||
        node.closest(".tox-tinymce")?.getAttribute("aria-disabled") === "true",
      invalid: native.getAttribute("aria-invalid") === "true",
    };
  }
  async function chooseFrom(
    node,
    pick,
    { canProceed = () => true, replace = false } = {},
  ) {
    canProceed = JobsPageActions.guard(canProceed);
    const parts = editor(node),
      answer = pick([]);
    if (!parts?.body || typeof answer !== "string" || !text(answer))
      return null;
    const { body, native } = parts,
      doc = body.ownerDocument,
      view = doc.defaultView;
    const previous = value(body);
    const current = () =>
      JobsPageActions.live(canProceed) &&
      node.isConnected &&
      editor(node)?.body === body &&
      !describe(node).disabled;
    if (!current() || (previous && !replace))
      return previous === text(answer) ? node : null;
    if (
      !JobsPageActions.dispatch(
        body,
        new view.InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: answer,
        }),
      )
    )
      return null;
    if (!current() || value(body) !== previous) return null;
    JobsPageActions.when(() => {
      body.focus();
      body.replaceChildren(
        ...answer.split(/\r?\n/).map((line) => {
          const p = doc.createElement("p");
          p.textContent = line;
          if (!line) p.append(doc.createElement("br"));
          return p;
        }),
      );
    });
    for (const type of ["input", "change"])
      JobsPageActions.dispatch(body, new view.Event(type, { bubbles: true }));
    JobsPageActions.when(() => body.blur());
    // TinyMCE syncs its textarea at form submission; the editable DOM is its
    // current value. Read that DOM, never report the stale backing value.
    const committed = await JobsDOMWait.until(
      () => !current() || value(body) === text(answer),
      { root: doc, timeout: 1000 },
    );
    return committed && current() && value(body) === text(answer) ? node : null;
  }
  JobsRichTextControls = Object.freeze({
    find: (scope) =>
      [...scope.querySelectorAll(selector)].filter((node) => editor(node)),
    isControl: (node) => !!editor(node),
    describe,
    chooseFrom,
    eventRoots: (scope) =>
      [...scope.querySelectorAll(selector)]
        .map((node) => editor(node)?.doc)
        .filter(Boolean),
  });
}
