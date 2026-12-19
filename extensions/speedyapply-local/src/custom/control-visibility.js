export function controlVisibility(doc) {
  const visible = (node) =>
    rendered(node, '[hidden],[inert],[aria-hidden="true"]');
  function rendered(node, excluded = "[hidden],[inert]") {
    if (!node.isConnected || node.closest(excluded)) return false;
    for (
      let current = node;
      current?.nodeType === 1;
      current = current.parentElement || current.getRootNode?.().host
    ) {
      if (current.matches(excluded)) return false;
      // Native visibility checks handle CSS ancestors in one operation;
      // still inspect attributes across shadow hosts. display:contents
      // groups intentionally have no box and use the compatible fallback.
      if (
        node.checkVisibility &&
        doc.defaultView.getComputedStyle(node).display !== "contents"
      ) {
        if (!node.checkVisibility({ visibilityProperty: true })) return false;
        for (
          let host = current.getRootNode?.().host;
          host;
          host = host.getRootNode?.().host
        )
          if (host.closest(excluded)) return false;
        return true;
      }
      const style = doc.defaultView.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden")
        return false;
    }
    return true;
  }
  return { visible, rendered };
}
