// One cancellable subscription per mounted counter. A late result must not
// replace the next kind or a newer refresh of the same kind.
export function watchApplications(load: (signal: AbortSignal) => void) {
  let controller: AbortController | undefined;
  const refresh = () => {
    if (document.hidden) return;
    controller?.abort();
    const request = (controller = new AbortController());
    load(request.signal);
  };
  refresh();
  const timer = setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("jobs:applications-changed", refresh);
  return () => {
    controller?.abort();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("jobs:applications-changed", refresh);
  };
}
