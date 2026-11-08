// Small isolated notice, like the page review mark. No form actions or focus theft.
export function createAutoCloseView(reason, keep) {
  const host = document.createElement("div");
  host.dataset.jobsOwner = "auto-close";
  host.dataset.jobsUi = "auto-close";
  host.style.cssText =
    "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:calc(100vw - 32px)";
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `:host{all:initial}section{font:14px/1.5 system-ui,sans-serif;color:#18181b;background:#fff;border-radius:16px;box-shadow:0 4px 24px #0003;padding:12px 16px;display:flex;align-items:center;gap:16px}p{margin:0}small{display:block;color:#52525b}button{font:inherit;white-space:nowrap;border:1px solid #d4d4d8;border-radius:12px;padding:8px 12px;cursor:pointer;background:#fff;color:inherit}button:focus-visible{outline:2px solid #0485f7;outline-offset:2px}`;
  const section = document.createElement("section");
  section.setAttribute("aria-label", "自动关闭页面");
  const text = document.createElement("p");
  text.setAttribute("role", "status");
  text.textContent =
    reason === "submitted" ? "投递成功，记录已保存" : "岗位已失效，记录已保存";
  const countdown = document.createElement("small");
  countdown.setAttribute("aria-live", "off");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "保留此页";
  button.addEventListener("click", keep);
  const copy = document.createElement("div");
  copy.append(text, countdown);
  section.append(copy, button);
  root.append(style, section);
  document.documentElement.append(host);
  return {
    connected: () => host.isConnected,
    update: (seconds) => {
      countdown.textContent =
        seconds > 0 ? `${seconds} 秒后关闭` : "正在确认并关闭…";
    },
    remove: () => host.remove(),
  };
}
