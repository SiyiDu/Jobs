import { JobsControlFields } from "./control-fields.js";
import { JobsDOMWait } from "./dom-wait.js";
import { JobsPageActions } from "./page-actions.js";

// A file input change starts an upload; only the site's acknowledgement ends
// it. Resume parsers can still overwrite other fields while the upload runs.
export async function awaitUpload(
  node,
  run,
  markers,
  { timeout = 30000 } = {},
) {
  const doc = node.ownerDocument,
    scope = node.closest("form") || doc,
    url = doc.location.href,
    reader = JobsControlFields.create(doc, () => scope);
  const live = () =>
    node.isConnected && doc.location.href === url && JobsPageActions.allowed();
  const shown = (selector) =>
    [...scope.querySelectorAll(selector)].some(reader.visible);
  if (!live()) return { hold: "Attachment upload interrupted" };
  const result = run();
  const outcome = await JobsDOMWait.until(
    () => {
      if (!live()) return { hold: "Attachment upload interrupted" };
      if (shown(markers.working)) return null;
      if (shown(markers.failure)) return { hold: "Attachment upload failed" };
      return shown(markers.success) ? { ready: true } : null;
    },
    { root: scope, timeout },
  );
  return outcome?.ready
    ? result
    : outcome || { hold: "Attachment upload not confirmed" };
}
