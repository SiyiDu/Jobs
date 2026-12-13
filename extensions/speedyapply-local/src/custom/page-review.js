import { loadReviewView } from "./deferred-review-view.js";
import { statusGroup, statusLabels } from "./status-catalog.js";

// Self-contained so person mode never loads the full stylesheet: a quiet
// corner mark, or a compact card while an AI operates the page.
const styles = `:host{all:initial}
section{--fg:oklch(.2103 .0059 285.89);--muted:oklch(.5517 .0138 285.94);--default:oklch(94% .001 286.375);--default-hover:color-mix(in oklab,var(--default) 96%,var(--fg) 4%);--accent:oklch(.6204 .195 253.83);--warning:oklch(.7819 .1585 72.33);--danger:oklch(.6532 .2328 25.74);--success:oklch(.7329 .1935 150.81);box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:12px;font:400 13px/20px ui-sans-serif,system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;font-style:normal;letter-spacing:normal;word-spacing:normal;text-transform:none;text-align:start;text-indent:0;white-space:normal;color:var(--fg);background:#fff;border-radius:20px;box-shadow:0 0 1px 0 rgba(0,0,0,.12),0 2px 8px 0 rgba(0,0,0,.06),0 -6px 12px 0 rgba(0,0,0,.03),0 14px 28px 0 rgba(0,0,0,.08)}
header{display:flex;align-items:center;justify-content:space-between;gap:8px}
.line{display:flex;align-items:flex-start;gap:8px;min-width:0}
button{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 12px;border:0;border-radius:999px;font:inherit;font-weight:500;white-space:nowrap;background:var(--default);color:var(--fg);cursor:pointer;transition:background-color .15s,color .15s}
button:hover{background:var(--default-hover)}
section>button{align-self:flex-start;background:var(--default);color:color-mix(in oklab,var(--accent) 70%,var(--fg) 30%)}
section>button:hover{background:var(--default-hover)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{opacity:.5;cursor:default}
.chip{flex:none;display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap;background:var(--default);color:var(--fg)}
.chip[data-tone="ai"],.chip[data-tone="ready"]{background:color-mix(in oklab,var(--accent) 15%,transparent);color:color-mix(in oklab,var(--accent) 70%,var(--fg) 30%)}
.chip[data-tone="attention"]{background:color-mix(in oklab,var(--warning) 15%,transparent);color:color-mix(in oklab,var(--warning) 80%,var(--fg) 70%)}
.chip[data-tone="error"]{background:color-mix(in oklab,var(--danger) 15%,transparent);color:color-mix(in oklab,var(--danger) 70%,var(--fg) 40%)}
.chip[data-tone="submitted"]{background:color-mix(in oklab,var(--success) 15%,transparent);color:color-mix(in oklab,var(--success) 80%,var(--fg) 60%)}
p{flex:1 1 auto;min-width:0;margin:0;color:var(--muted);overflow-wrap:anywhere}
.review{max-height:60vh;overflow:auto;scrollbar-width:thin}
.review:empty,[hidden]{display:none!important}
section[data-mode="person"]{padding:0;gap:0;border-radius:999px;opacity:.85;box-shadow:0 0 1px 0 rgba(0,0,0,.16),0 2px 4px 0 rgba(0,0,0,.06),0 6px 16px 0 rgba(0,0,0,.1)}
section[data-mode="person"]:hover,section[data-mode="person"]:focus-within{opacity:1}
section[data-mode="person"] .toggle{min-width:32px;height:32px;padding:0 11px;background:#fff;font-weight:600}
section[data-mode="person"] .toggle:hover{color:var(--accent)}
section[data-mode="person"] .label{display:none;margin-inline-start:6px;font-weight:500}
section[data-mode="person"] .toggle:hover .label,section[data-mode="person"] .toggle:focus-visible .label{display:inline}`;

// Browser operators use the same editor and versioned actions as the side panel.
// The host page can interact with this surface, so it can only claim AI ownership.
export function createPageReview({
  operator,
  claim,
  loadView = loadReviewView,
}) {
  // Embedded documents relay review/status through the background to the top
  // presenter. They still own their form actions, but never another visible UI.
  if (
    !globalThis.chrome?.runtime?.getURL ||
    document.defaultView !== document.defaultView?.top
  )
    return { show() {}, status() {}, expand() {}, dispose() {} };
  let host,
    section,
    mode,
    group,
    container,
    status,
    toggle,
    prepare,
    progress,
    statusAction,
    last,
    act,
    view,
    loading,
    loadError = "",
    collapsed = false,
    disposed = false;
  const enabled = () => ["agent", "page-tool"].includes(operator.read().mode);
  function loadEditor() {
    if (view || loading || loadError || disposed || !last || !enabled()) return;
    loading = Promise.resolve()
      .then(loadView)
      .then((createReviewView) => {
        // A module response is only code, never permission to revive an old
        // review, reclaim ownership, or mount a removed page surface.
        if (disposed || !last || !enabled()) return;
        view = createReviewView({
          stylesheetHref: chrome.runtime.getURL("custom/popup.css"),
          showReasons: true,
          theme: "light",
        });
        view.attach(host, container, () => {});
      })
      .catch(() => {
        if (!disposed && last && enabled())
          loadError = "补答界面加载失败，请点击重试。";
      })
      .finally(() => {
        loading = null;
        if (!disposed) refresh();
      });
  }
  function mount() {
    if (disposed || typeof document === "undefined" || !document.body) return;
    if (host) {
      if (!host.isConnected) document.body.append(host);
      return;
    }
    // Reloading the extension replaces its content script, but its old DOM
    // can survive in an in-progress form.
    for (const previous of document.querySelectorAll(
      'aside[data-jobs-operator="true"]',
    )) {
      previous.dispatchEvent(new Event("jobs:retire-page-review"));
      if (!previous.isConnected || !(previous instanceof HTMLElement)) continue;
      // Legacy instances cannot receive retirement and may reattach if removed.
      previous.dataset.jobsOperator = "retired";
      previous.inert = true;
      previous.setAttribute("aria-hidden", "true");
      previous.style.setProperty("display", "none", "important");
    }
    host = document.createElement("aside");
    host.dataset.jobsOperator = "true";
    host.addEventListener("jobs:retire-page-review", dispose, { once: true });
    host.style.cssText =
      "all:initial;position:fixed;right:16px;bottom:16px;width:360px;max-width:calc(100vw - 32px);z-index:2147483646;color-scheme:light";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = styles;
    section = document.createElement("section");
    const header = document.createElement("header"),
      line = document.createElement("div");
    mode = Object.assign(document.createElement("span"), {
      className: "chip",
      textContent: "AI 正在操作",
      title: "AI 写的答案不会记为你的回答；交还请到侧边栏。",
    });
    mode.dataset.tone = "ai";
    toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "toggle";
    group = Object.assign(document.createElement("span"), {
      className: "chip",
    });
    status = document.createElement("p");
    status.setAttribute("role", "status");
    line.className = "line";
    line.append(group, status);
    container = document.createElement("div");
    container.className = "review";
    prepare = document.createElement("button");
    prepare.type = "button";
    prepare.textContent = "准备本页回答";
    prepare.onclick = async (event) => {
      if (
        !event.isTrusted ||
        disposed ||
        !["agent", "page-tool"].includes(operator.read().mode)
      )
        return;
      const id = progress?.id,
        action = statusAction;
      prepare.disabled = true;
      try {
        await claim("page-tool");
        if (
          disposed ||
          id !== progress?.id ||
          statusAction !== action ||
          !["agent", "page-tool"].includes(operator.read().mode)
        )
          throw Error("页面已变化，请重新检查。");
        const result = await action?.("draft");
        if (result?.error) throw Error(result.error);
      } catch (error) {
        status.textContent = error.message;
      } finally {
        prepare.disabled = false;
      }
    };
    header.append(mode, toggle);
    section.append(header, line, prepare, container);
    shadow.append(style, section);
    document.body.append(host);
    toggle.onclick = async (event) => {
      if (!event.isTrusted || disposed) return;
      if (loadError && enabled()) {
        loadError = "";
        refresh();
        return;
      }
      if (
        operator.read().mode !== "person" &&
        operator.read().mode !== "unknown"
      ) {
        collapsed = !collapsed;
        refresh();
        return;
      }
      toggle.disabled = true;
      try {
        await claim("page-tool");
        refresh();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        toggle.disabled = false;
      }
    };
  }
  function refresh() {
    if (disposed) return;
    mount();
    if (!host) return;
    const active = enabled(),
      open = active && !collapsed;
    loadEditor();
    section.dataset.mode = active ? "agent" : "person";
    if (active)
      toggle.textContent = loadError ? "重试补答" : collapsed ? "展开" : "收起";
    else {
      // The accessible name stays "AI 接手" for browser-tool operators.
      toggle.replaceChildren(
        Object.assign(document.createElement("span"), { textContent: "j" }),
        Object.assign(document.createElement("span"), {
          className: "label",
          textContent: "AI 接手",
        }),
      );
    }
    toggle.setAttribute("aria-label", active ? toggle.textContent : "AI 接手");
    toggle.title = active ? "" : "Jobs：AI 接手本页";
    host.style.width = open ? "360px" : "auto";
    mode.hidden = !active;
    const tone = last ? "attention" : statusGroup(progress?.phase || "");
    group.dataset.tone = tone;
    group.textContent = statusLabels[tone];
    group.hidden = !progress && !last;
    status.parentElement.hidden = !open;
    prepare.hidden = !open || !progress?.canFill || !!last;
    status.textContent =
      loadError ||
      (loading ? "正在加载补答…" : progress?.text || "等待本页状态");
    container.hidden = !open;
    const shownId = last?.id,
      action = act;
    view?.show(active ? last : null, async (...args) => {
      // Recheck at dispatch and after claiming: neither a delayed import nor an
      // old editor callback can redirect an action to another review/document.
      if (disposed || !enabled())
        return { error: "操作模式已改变，请重新接手。" };
      if (last?.id !== shownId || act !== action)
        return { error: "这份补答已变化，请重新检查。" };
      if (args[0] === "translate") return action?.(...args);
      await claim("page-tool");
      if (disposed || last?.id !== shownId || act !== action || !enabled())
        return { error: "这份补答已变化，请重新检查。" };
      return action?.(...args);
    });
  }
  const unsubscribe = operator.subscribe(refresh);
  // SPA body replacement must preserve the same editor, drafts and callbacks.
  // Reattaching this host does not reopen a dismissed review or claim control.
  const attachmentObserver = new MutationObserver(() => {
    if (!disposed && (!host || !host.isConnected)) mount();
  });
  attachmentObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  function dispose() {
    disposed = true;
    attachmentObserver.disconnect();
    unsubscribe();
    view?.show(null);
    last = progress = act = statusAction = null;
    host?.remove();
  }
  refresh();
  return {
    status(data, action) {
      if (disposed) return;
      progress = data;
      statusAction = action;
      refresh();
    },
    show(data, action) {
      if (disposed) return;
      if (last?.id !== data?.id) loadError = "";
      last = data;
      act = action;
      refresh();
    },
    expand() {
      if (disposed) return;
      refresh();
      if (container) container.hidden = false;
      view?.expand();
    },
    dispose,
  };
}
