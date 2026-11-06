import { stableStringify } from "./stable-value.js";

// Server-rendered rejection banners can survive every client-side correction.
// Track only platform-declared surfaces, for one live attempt, without changing
// the site's DOM or retaining any field values outside this document.
const attempts = new WeakMap();
const shape = (row) => stableStringify([row.public.question, row.public.type]);
const value = (row) => stableStringify([row.raw, row.public.completion]);

export function trackRetainedErrors(root, reader, signal, selector) {
  if (!selector || signal.aborted) return reader;
  attempts.get(root)?.dispose();
  const retained = new Set(
    [...root.querySelectorAll(selector)].filter(
      (node) => reader.visible(node) && node.textContent.trim(),
    ),
  );
  if (!retained.size) return reader;
  const baseline = new Map(
    reader.scan().map((row) => [row.node, [shape(row), value(row)]]),
  );
  const doc = root.ownerDocument || root,
    win = doc.defaultView,
    url = doc.location.href;
  function changed(records) {
    for (const node of retained)
      if (
        records.some(
          (record) =>
            node.contains(record.target) ||
            (record.type === "attributes" && record.target.contains(node)) ||
            [...record.removedNodes].some((removed) => removed.contains(node)),
        )
      )
        retained.delete(node);
  }
  const observer = new win.MutationObserver(changed);
  const attempt = {
    filter(errors, rows) {
      changed(observer.takeRecords());
      if (!root.isConnected || doc.location.href !== url || signal.aborted) {
        attempt.dispose();
        return errors;
      }
      const corrected = rows.some((row) => {
        const before = baseline.get(row.node);
        return (
          before &&
          before[0] === shape(row) &&
          before[1] !== value(row) &&
          row.public.completion === "filled"
        );
      });
      return corrected ? errors.filter((node) => !retained.has(node)) : errors;
    },
    dispose() {
      observer.disconnect();
      retained.clear();
      baseline.clear();
      signal.removeEventListener("abort", attempt.dispose);
      win.removeEventListener("pagehide", attempt.dispose);
      if (attempts.get(root) === attempt) attempts.delete(root);
    },
  };
  attempts.set(root, attempt);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "class",
      "style",
      "hidden",
      "aria-hidden",
      "role",
      "aria-live",
    ],
  });
  signal.addEventListener("abort", attempt.dispose, { once: true });
  win.addEventListener("pagehide", attempt.dispose, { once: true });
  return reader;
}

export function readFormErrors(scope, platform, visible, summary, rows) {
  const selector = [".error-message", platform.errorSelector]
    .filter(Boolean)
    .join(",");
  const errors = [
    ...new Set([...(scope?.querySelectorAll(selector) || []), ...summary]),
  ].filter((node) => visible(node) && node.textContent.trim());
  return attempts.get(scope)?.filter(errors, rows) || errors;
}
