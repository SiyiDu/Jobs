import { CLIENT_PROTOCOL_HEADERS } from "../../../../services/jobs-radar/contracts/client-headers.js";
import { JobsBrand } from "./brand.js";
// Isolated content-script world: credentials never go through window messages.
function installSiteBridge() {
  const ORIGIN = JobsBrand.origin;
  if (location.origin !== ORIGIN || window !== window.top) return;
  if (globalThis.jobsSiteBridgeInstalled) return;
  globalThis.jobsSiteBridgeInstalled = true;
  let connecting,
    disconnecting,
    stale = false,
    linksTimer,
    accountRetry;
  const refreshMessage =
    "插件连接已断开，重新加载插件后将自动连接。岗位链接仍可直接打开。";
  const live = () => {
    try {
      return !!chrome.runtime.id;
    } catch {
      return false;
    }
  };
  function detach() {
    if (stale) return;
    stale = true;
    observer.disconnect();
    clearTimeout(linksTimer);
    clearTimeout(accountRetry);
    document.removeEventListener("click", clicked, true);
    document.removeEventListener("auxclick", clicked, true);
    // A new isolated world may already be connected. This retired one
    // must never replace the live bridge's status with a stale warning.
  }
  const send = async (value) => {
    if (!live()) {
      detach();
      throw Error(refreshMessage);
    }
    try {
      return await chrome.runtime.sendMessage(value);
    } catch (error) {
      if (!live() || /Extension context invalidated/i.test(error.message))
        detach();
      throw error;
    }
  };
  // A single batch consumes its ticket once. Keeping a group full needs
  // a separate trusted press. A reloaded document can only reclaim a
  // previously authorized session in the original tab, verified by the worker.
  let batch, keep;
  let generation = 0;
  function stopKeeping() {
    if (!keep) return;
    void send({
      type: "jobs:keep",
      session: keep.session,
      action: "stop",
    }).catch(() => {});
    keep = undefined;
  }
  window.addEventListener("pagehide", () => {
    generation++;
    // Do not equate a reload with pressing Stop. Revoke in-flight work only.
    if (keep?.started && live())
      void send({
        type: "jobs:keep",
        session: keep.session,
        action: "cancel",
      }).catch(() => {});
  });
  const clicked = (event) => {
    if (!event.isTrusted || event.button > 1) return;
    const button = event.target.closest?.("button[data-jobs-batch]");
    if (button && event.button === 0 && !button.disabled && live()) {
      const limit = Number(button.dataset.jobsBatch);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) return;
      if (button.dataset.jobsKeep === "start") {
        generation++;
        stopKeeping();
        keep = {
          session: crypto.randomUUID(),
          limit,
          started: false,
          until: Date.now() + 30000,
        };
        button.dataset.jobsKeepTicket = keep.session;
        return;
      }
      batch = { id: crypto.randomUUID(), limit, until: Date.now() + 30000 };
      button.dataset.jobsTicket = batch.id;
      return;
    }
    const anchor = event.target.closest?.("a[data-jobs-id]");
    // Observe only. Browser-native left/middle/Ctrl clicks and context-menu
    // opening never depend on a running worker, network, or Profile sync.
    if (anchor?.dataset.jobsKind)
      void send({
        type: "jobs:site-links",
        links: [
          {
            jobId: anchor.dataset.jobsId,
            kind: anchor.dataset.jobsKind,
            url: anchor.href,
          },
        ],
      }).catch(() => {});
  };
  document.addEventListener("click", clicked, true);
  document.addEventListener("auxclick", clicked, true);
  const publish = (status) => {
    if (stale) return;
    const needsGrant =
      status.connected &&
      !status.disabled &&
      status.accountSync === "disconnected" &&
      !["/login", "/consent"].includes(location.pathname);
    if (needsGrant && !accountRetry) {
      accountRetry = setTimeout(() => {
        accountRetry = undefined;
        if (live()) void connect();
      }, 60000);
    } else if (!needsGrant) {
      clearTimeout(accountRetry);
      accountRetry = undefined;
    }
    window.postMessage(
      {
        type: "jobs:extension-status",
        installed: true,
        connected: !!status.connected,
        accountSync: status.accountSync,
        disabled: !!status.disabled,
        queued: status.queued || 0,
        error: status.error || "",
        lastSynced: status.lastSynced || null,
      },
      ORIGIN,
    );
  };
  chrome.storage?.onChanged?.addListener((changes, area) => {
    const pair =
      /** @type {{oldValue?:import("./sync-types").SyncState,newValue?:import("./sync-types").SyncState}} */ (
        changes.jobsSyncV1
      );
    if (
      area === "local" &&
      (changes.jobsAccountStatus ||
        pair?.oldValue?.accountToken !== pair?.newValue?.accountToken)
    ) {
      void send({ type: "jobs:sync-status" })
        .then(publish)
        .catch(() => {});
    }
  });
  // Publish job metadata BEFORE a click; the destination can select its
  // Profile independently of how the browser opened the ordinary link.
  let lastLinks = "";
  function publishLinks() {
    if (stale) return;
    const links = [
      .../** @type {NodeListOf<HTMLAnchorElement>} */ (
        document.querySelectorAll("a[data-jobs-id][data-jobs-kind]")
      ),
    ]
      .slice(0, 2000)
      .map((a) => ({
        jobId: a.dataset.jobsId,
        kind: a.dataset.jobsKind,
        url: a.href,
      }));
    const signature = JSON.stringify(links);
    if (signature === lastLinks) return;
    lastLinks = signature;
    void send({ type: "jobs:site-links", links })
      .then((result) => {
        if (result?.error) lastLinks = "";
      })
      .catch(() => {
        lastLinks = "";
      });
  }
  const observer = new MutationObserver(() => {
    clearTimeout(linksTimer);
    linksTimer = setTimeout(publishLinks, 0);
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["href", "data-jobs-id", "data-jobs-kind"],
  });
  async function connect(force = false) {
    if (["/login", "/consent"].includes(location.pathname)) return;
    if (disconnecting) return disconnecting;
    if (connecting) return connecting;
    const pair = async () => {
      const info = await send({ type: "jobs:sync-pair-info" });
      if (info.error) throw Error(info.error);
      if (
        (!info.connected || !info.profilesConnected) &&
        (!info.disabled || force)
      ) {
        const response = await fetch(ORIGIN + "/api/extension/connect", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            ...CLIENT_PROTOCOL_HEADERS,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            device_id: info.deviceId,
            extension_id: info.extensionId,
            profiles: true,
          }),
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw Error("请先登录网站，再连接插件");
        const data = await response.json();
        const result = await send({
          type: "jobs:sync-connect",
          token: data.token,
          profileToken: data.profile_token,
        });
        if (!result.ok) throw Error(result.error || "插件连接失败");
        // Replacing the profile connection invalidates the previous account grant.
        if (info.accountsConnected !== undefined)
          info.accountsConnected = false;
      }
      if (info.accountsConnected === false && (!info.disabled || force)) {
        // An old server or a logged-out browser must not break Profile sync.
        try {
          const grant = await fetch(ORIGIN + "/api/extension/accounts/grant", {
            method: "POST",
            credentials: "same-origin",
            redirect: "error",
            headers: {
              ...CLIENT_PROTOCOL_HEADERS,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              device_id: info.deviceId,
              extension_id: info.extensionId,
            }),
            signal: AbortSignal.timeout(15000),
          });
          if (!grant.ok) throw Error("Grant unavailable");
          const saved = await send({
            type: "jobs:sync-accounts",
            deviceId: info.deviceId,
            token: (await grant.json()).account_token,
          });
          if (!saved?.ok) throw Error("Grant rejected");
        } catch {
          // Keep Profile/receipt sync usable. The status below schedules a retry.
        }
      }
      publish(await send({ type: "jobs:sync-status" }));
    };
    // Two signed-in tabs must not rotate each other's device grants.
    connecting = (
      navigator.locks
        ? navigator.locks.request("jobs-extension-connect", pair)
        : pair()
    )
      .catch((error) => publish({ error: error.message }))
      .finally(() => {
        connecting = undefined;
      });
    return connecting;
  }
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== ORIGIN) return;
    if (stale || !live()) return;
    if (event.data?.type === "jobs:keep") {
      const { id, session, action, count, links, revision } = event.data;
      const finish = (result) =>
        window.postMessage({ type: "jobs:keep-result", id, ...result }, ORIGIN);
      if (
        !keep &&
        action === "sync" &&
        typeof session === "string" &&
        session &&
        revision
      ) {
        const attempt = ++generation;
        void send({
          type: "jobs:keep",
          session,
          action: "resume",
          count,
          revision,
        })
          .then((result) => {
            if (attempt === generation && result?.data && !result.data.stopped)
              keep = { session, started: true };
            finish(result);
          })
          .catch(() => finish({ error: refreshMessage }));
        return;
      }
      // Stop may arrive while reconnecting. The worker still verifies the
      // same tab and session, and a late resume reply must not revive it.
      if (
        !keep &&
        action === "stop" &&
        typeof session === "string" &&
        session
      ) {
        generation++;
        void send({ type: "jobs:keep", session, action })
          .then(finish)
          .catch(() => finish({ error: refreshMessage }));
        return;
      }
      if (!keep || keep.session !== session)
        return finish({ data: { stopped: true } });
      if (action === "start") {
        if (keep.started || Date.now() > keep.until || count !== keep.limit)
          return finish({ data: { stopped: true } });
        keep.started = true;
      } else if (
        !keep.started ||
        !["sync", "fill", "cancel", "stop"].includes(action)
      )
        return;
      if (action === "stop") keep = undefined;
      if (action === "fill" && (!Array.isArray(links) || links.length > 50))
        return;
      void send({ type: "jobs:keep", session, action, count, revision, links })
        .then(finish)
        .catch(() => finish({ error: refreshMessage }));
      return;
    }
    if (event.data?.type === "jobs:open-batch") {
      const { id, links } = event.data;
      if (!batch || batch.id !== id) return;
      const { limit, until } = batch;
      batch = undefined;
      const finish = (result) =>
        window.postMessage({ type: "jobs:batch-result", id, result }, ORIGIN);
      if (Date.now() > until || !Array.isArray(links) || links.length > limit)
        return finish(null);
      void send({ type: "jobs:open-batch", links })
        .then((reply) => finish(reply?.data || null))
        .catch(() => finish(null));
      return;
    }
    if (event.data?.type === "jobs:website-ready") {
      publishLinks();
      void connect();
    }
    if (event.data?.type === "jobs:extension-connect") void connect(true);
    // The website saved a document this extension mirrors (settings, Profile
    // correspondence): fetch it now rather than at the next periodic sync.
    if (event.data?.type === "jobs:website-saved")
      void send({ type: "jobs:management-sync", after: true }).catch(() => {});
    // Open (or bring forward) the extension's answer console.
    if (event.data?.type === "jobs:open-console")
      void send({ type: "jobs:console-open" }).catch(() => {});
    if (event.data?.type !== "jobs:extension-disconnect" || disconnecting)
      return;
    stopKeeping();
    disconnecting = (async () => {
      // Finish any already-started connect first, then revoke it. Otherwise a
      // late connect reply can silently re-enable sync after Disconnect.
      if (connecting) await connecting;
      const info = await send({ type: "jobs:sync-pair-info" });
      // Confirm pending personal answers before revoking the grant they need.
      const stopped = await send({ type: "jobs:sync-disconnect" });
      if (!stopped.ok) throw Error(stopped.error || "插件未能停止，请重试");
      const status = await send({ type: "jobs:sync-status" });
      publish(status);
      try {
        const response = await fetch(ORIGIN + "/api/extension/disconnect", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            ...CLIENT_PROTOCOL_HEADERS,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ device_id: info.deviceId }),
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw Error("Grant revocation failed");
      } catch {
        publish({
          ...status,
          error: "插件已停止；服务器连接尚未撤销，请重试断开",
        });
      }
    })()
      .catch(async (error) =>
        publish({
          ...(await send({ type: "jobs:sync-status" }).catch(() => ({}))),
          error: error.message,
        }),
      )
      .finally(() => {
        disconnecting = undefined;
      });
  });
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === "jobs:site-ping" && sender?.id === chrome.runtime.id)
      reply({ ready: live() });
    if (message?.type === "jobs:keep-owner" && sender?.id === chrome.runtime.id)
      reply({ session: keep?.session });
    if (message?.type === "jobs:sync-status") publish(message);
    if (
      message?.type === "jobs:keep-changed" &&
      keep?.session === message.session
    ) {
      if (message.stopped) keep = undefined;
      window.postMessage(message, ORIGIN);
    }
  });
  window.postMessage({ type: "jobs:keep-ready" }, ORIGIN);
  send({ type: "jobs:sync-status" })
    .then(publish)
    .catch(() => {});
  publishLinks();
  // Connect even if an older/cached website bundle never sends website-ready.
  void connect();
}

installSiteBridge();
