// Locate only a row from the current scanner; never select or write an answer.
export function locateField(row) {
  const target =
    row?.group?.find(
      (node) => node.checked || node.getAttribute("aria-checked") === "true",
    ) ||
    row?.group?.[0] ||
    row?.node;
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
