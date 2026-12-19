import { useEffect, useRef } from "react";

export function ExtensionSync({ onSynced }: { onSynced: () => Promise<void> }) {
  const reload = useRef(onSynced);
  const last = useRef<number | null>(null);
  reload.current = onSynced;
  useEffect(() => {
    const refresh = () => window.postMessage({ type: "jobs:website-ready" }, location.origin);
    const receive = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin || event.data?.type !== "jobs:extension-status") return;
      const { lastSynced } = event.data;
      if (lastSynced && lastSynced !== last.current) {
        last.current = lastSynced;
        void reload.current();
      }
    };
    window.addEventListener("message", receive);
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("message", receive);
    };
  }, []);
  return null;
}
