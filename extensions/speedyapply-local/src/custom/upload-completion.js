import { JobsControlFields } from "./control-fields.js";
import { JobsDOMWait } from "./dom-wait.js";
import { JobsPageActions } from "./page-actions.js";

// A file input change starts an upload; only the site's acknowledgement ends
// it. Resume parsers can still overwrite other fields while the upload runs.
export async function awaitUpload(
  node,
  run,
  markers,
  {
    timeout = 30000,
    canProceed = /** @type {() => boolean} */ (() => true),
  } = {},
) {
  const doc = node.ownerDocument,
    scope = node.closest("form") || doc,
    url = doc.location.href,
    reader = JobsControlFields.create(doc, () => scope);
  const live = () =>
    scope.isConnected &&
    doc.location.href === url &&
    canProceed() &&
    JobsPageActions.allowed();
  const shown = (selector) =>
    selector && [...scope.querySelectorAll(selector)].some(reader.visible);
  if (!live()) return { hold: "Attachment upload interrupted" };
  const receipt = () =>
    typeof markers.success === "function"
      ? markers.success(scope)
      : shown(markers.success);
  const before = receipt();
  let started = false;
  const result = await run();
  if (result?.hold) return result;
  const outcome = await JobsDOMWait.until(
    () => {
      if (!live()) return { hold: "Attachment upload interrupted" };
      if (shown(markers.working)) {
        started = true;
        return null;
      }
      if (shown(markers.failure)) return { hold: "Attachment upload failed" };
      const after = receipt();
      if (!after) started = true;
      return after && (started || after !== before) ? { ready: true } : null;
    },
    { root: scope, timeout },
  );
  return outcome?.ready
    ? result
    : outcome || { hold: "Attachment upload not confirmed" };
}
