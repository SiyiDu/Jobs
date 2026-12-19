import { fieldDecision } from "./field-ledger.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsPlatformConfig } from "./platform-config.js";

function diagnosticScope(doc, ats, visible) {
  const matches = JobsPlatformConfig.roots(doc, ats);
  if (matches.length === 1) return { nodes: matches, kind: "adapter_form" };
  const forms = [...doc.querySelectorAll("form")].filter(visible);
  return forms.length
    ? { nodes: forms, kind: "visible_forms" }
    : {
        nodes: [doc.body || doc.documentElement],
        kind: "document_fallback",
      };
}

const diagnosticReader = (doc, root) =>
  root
    ? JobsControlFields.create(doc, () => root)
    : JobsControlFields.create(doc);

// Own the scan, node identities and group membership together. No writer,
// application session or mutable ledger is exposed to report generation.
export function diagnosticInventory(doc, getAts) {
  let reader, fallbackReader, owners, rowByNode, scanRoots, lastRows;
  function reset(clearReader = false) {
    if (clearReader) reader = fallbackReader = null;
    owners = new WeakMap();
    rowByNode = new WeakMap();
    scanRoots = [];
    lastRows = [];
  }
  reset();
  function visible(node) {
    fallbackReader ||= diagnosticReader(doc);
    return !!node && fallbackReader.visible(node);
  }
  function fieldId(node) {
    return (
      rowByNode.get(node)?.row.public.id ||
      (reader || (fallbackReader ||= diagnosticReader(doc))).identify(node)
    );
  }
  function canonical(node) {
    if (!node?.matches) return null;
    const known = () => {
      for (
        let current = node;
        current;
        current = current.parentElement || current.getRootNode()?.host
      ) {
        if (owners.has(current)) return owners.get(current);
      }
      return null;
    };
    const found = known();
    if (found || !scanRoots.some((root) => root.contains(node))) return found;
    // A newly mounted field can emit input before the DOM observer fires.
    // Existing fields use their cached ownership; only a new node refreshes it.
    readRows();
    return known();
  }
  function readRows() {
    const selected = diagnosticScope(doc, getAts(), visible);
    scanRoots = selected.nodes;
    const readers = reader
      ? [reader]
      : selected.nodes.map((root) => diagnosticReader(doc, root));
    const rows = readers.flatMap((item) =>
      item.scan().map((row) => {
        rowByNode.set(row.node, { row, reader: item });
        owners.set(row.node, row.node);
        for (const child of row.group || []) owners.set(child, row.node);
        return row;
      }),
    );
    const unique = [...new Map(rows.map((row) => [row.node, row])).values()];
    lastRows = unique;
    return { selected, readers, unique };
  }
  function changed(records, ats) {
    const roots = scanRoots;
    const intersects = (node) =>
      roots.some(
        (root) => root === node || root.contains(node) || node.contains(root),
      );
    return records.some(
      (record) =>
        roots.some(
          (root) => root === record.target || root.contains(record.target),
        ) ||
        (record.type === "attributes" && intersects(record.target)) ||
        [...record.addedNodes, ...record.removedNodes].some(
          (node) =>
            intersects(node) || JobsPlatformConfig.containsRoot(node, ats),
        ),
    );
  }
  return {
    useReader(value) {
      reader = value;
    },
    reset,
    changed,
    visible,
    fieldId,
    canonical,
    row: (node) => rowByNode.get(node)?.row,
    response: (row) => rowByNode.get(row.node).reader.response(row)?.response,
    completion: (item) => JobsControlFields.completion(item),
    outcome: fieldDecision,
    nodes: () => lastRows.map((row) => row.node),
    scan() {
      const { selected, readers, unique } = readRows();
      return {
        selected,
        unique,
        unrecognized: () =>
          readers.flatMap((item) => {
            try {
              return item.unrecognized?.(unique) || [];
            } catch {
              return [];
            }
          }),
      };
    },
  };
}
