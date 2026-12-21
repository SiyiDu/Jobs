function fieldTarget(row) {
  return (
    row?.group?.find(
      (node) => node.checked || node.getAttribute("aria-checked") === "true",
    ) ||
    row?.group?.[0] ||
    row?.node
  );
}

export function rowContains(row, target) {
  return (
    row.node === target ||
    row.node.contains(target) ||
    row.group?.some((member) => member === target || member.contains(target))
  );
}

// Text and multi-select values can be valid long before editing is finished.
// Only a discrete choice or leaving an edited control commits the answer.
export function watchFieldCommits(root, committed, accepts) {
  const dirty = new WeakMap();
  const listen = (event) => {
    if (!event.isTrusted || event.isComposing) return;
    const node = event.composedPath()[0];
    if (!node?.matches || node.matches('input[type="hidden"]')) return;
    if (event.type === "focusout") {
      if (!dirty.has(node)) return;
    } else {
      if (!dirty.has(node)) {
        const row = accepts(node);
        if (!row) return;
        dirty.set(node, row);
      }
      if (
        event.type !== "change" ||
        dirty.get(node).public.type === "select-multiple" ||
        !node.matches(
          'select:not([multiple]), input:is([type="radio"],[type="checkbox"],[type="file"])',
        )
      )
        return;
    }
    const row = dirty.get(node);
    dirty.delete(node);
    if (event.relatedTarget && rowContains(row, event.relatedTarget)) {
      dirty.set(event.relatedTarget, row);
      return;
    }
    committed(node, row);
  };
  const events = ["input", "change", "focusout"];
  for (const type of events) root.addEventListener(type, listen, true);
  const stop = () => {
    for (const type of events) root.removeEventListener(type, listen, true);
  };
  return {
    stop,
    editing: () => dirty.has((root.ownerDocument || root).activeElement),
  };
}

export function editingAnotherField(root, edited, next) {
  const focused = (root.ownerDocument || root).activeElement;
  return (
    focused &&
    focused !== edited &&
    root.contains(focused) &&
    focused.matches(
      'input:not([type="checkbox"],[type="radio"],[type="file"]),textarea,[contenteditable="true"]',
    ) &&
    !(next && rowContains(next, focused))
  );
}

// Automatic handoff must leave keyboard focus and the site's blur handlers alone.
export function revealField(row) {
  const target = fieldTarget(row);
  if (!target?.isConnected) return;
  const visible = target.getClientRects().length
    ? target
    : [...(target.labels || [])].find((label) => label.getClientRects().length);
  visible?.scrollIntoView?.({
    block: "center",
    inline: "nearest",
    behavior: "instant",
  });
}

// Locate only a row from the current scanner; never select or write an answer.
export function locateField(row) {
  const target = fieldTarget(row);
  if (!target?.isConnected)
    return { error: "未找到这个字段，页面可能已变化，请检查当前页面。" };
  try {
    const reduced = target.ownerDocument.defaultView.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    target.scrollIntoView?.({
      block: "center",
      behavior: reduced ? "instant" : "smooth",
    });
    target.focus?.({ preventScroll: true });
    // A transient outline also identifies controls that cannot receive focus.
    const highlight = { outline: "3px solid #0485f7", outlineOffset: "3px" };
    target.animate?.([highlight, reduced ? highlight : {}], { duration: 1600 });
    return { ok: true };
  } catch {
    return { error: "无法定位这个字段，请检查当前页面。" };
  }
}
