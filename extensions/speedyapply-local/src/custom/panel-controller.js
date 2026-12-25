import { createQuickSwitch } from "./quick-switch.js";

// A long-lived side panel follows only the active tab in its own window.
export function createPanelController(api, changed, open = undefined) {
  const quickSwitch = createQuickSwitch(api, open);
  let tab,
    windowId,
    disposed = false,
    revision = 0;
  function empty(text = "正在读取投递状态…") {
    changed({ tabId: tab?.id, text, review: null, status: null });
  }
  async function refresh() {
    const seq = ++revision,
      owner = tab;
    if (!owner?.id) {
      empty("打开招聘岗位后，这里会显示投递进度。");
      return;
    }
    try {
      const result = await api.runtime.sendMessage({
        type: "jobs:panel-read",
        tabId: owner.id,
      });
      if (disposed || seq !== revision || tab !== owner) return;
      if (result?.error) throw Error(result.error);
      changed({
        tabId: owner.id,
        title: owner.title || "",
        url: owner.url || "",
        job: result?.job,
        text:
          result?.observation?.text ||
          result?.status?.text ||
          (result?.review
            ? "等待你确认答案"
            : result?.loading
              ? "正在加载申请页面…"
              : "当前页面尚未识别为可处理的申请页"),
        observedPhase: result?.observation?.phase,
        status: result?.status,
        review: result?.review,
        operator: result?.operator,
        setOperator: async (mode) => {
          if (disposed || tab !== owner) return;
          const reply = await api.runtime.sendMessage({
            type: "jobs:operator-set",
            tabId: owner.id,
            mode,
          });
          if (reply?.error) throw Error(reply.error);
          if (!disposed && tab === owner) await refresh();
        },
        act: async (action, itemId, payload) => {
          if (disposed || tab !== owner || !result.review)
            return { error: "页面已切换，请检查当前岗位。" };
          return api.runtime.sendMessage({
            type: "jobs:review-action",
            tabId: owner.id,
            id: result.review.id,
            documentId: result.review.documentId,
            action,
            itemId,
            payload: quickSwitch.track(
              owner.id,
              result.review,
              action,
              payload,
            ),
          });
        },
        statusAction: async (action, fieldId) => {
          if (disposed || tab !== owner || !result.status)
            throw Error("页面已切换，请检查当前岗位。");
          const reply = await api.runtime.sendMessage({
            type: "jobs:panel-status-action",
            tabId: owner.id,
            id: result.status.id,
            action,
            ...(fieldId ? { fieldId } : {}),
          });
          if (tab !== owner || disposed) return;
          if (reply?.error) throw Error(reply.error);
          await refresh();
        },
        fillVerification: async (code) => {
          const status = result?.status;
          if (disposed || tab !== owner || !status?.verification)
            throw Error("页面已切换，请检查当前岗位。");
          const reply = await api.runtime.sendMessage({
            type: "jobs:panel-status-action",
            tabId: owner.id,
            id: status.id,
            action: "fill-verification",
            verificationId: status.verification.id,
            code,
          });
          if (!reply?.ok) throw Error(reply?.error || "请检查网页上的验证码。");
        },
      });
    } catch (error) {
      if (!disposed && seq === revision)
        empty(error.message || "无法读取投递状态，请重新打开侧边栏。");
    }
  }
  async function select(info) {
    if (
      windowId != null &&
      info?.windowId != null &&
      info.windowId !== windowId
    )
      return;
    const seq = ++revision;
    tab = null;
    empty();
    try {
      const tabs = await api.tabs.query(
        windowId == null
          ? { active: true, currentWindow: true }
          : { active: true, windowId },
      );
      if (disposed || seq !== revision) return;
      [tab] = tabs;
      windowId = tab?.windowId ?? windowId;
      // The other-page list can exclude this tab before its report arrives.
      if (tab?.id) empty();
      await refresh();
    } catch {
      if (!disposed && seq === revision) empty("无法读取当前页面");
    }
  }
  const message = (data, sender) => {
    if (
      sender.id === api.runtime.id &&
      !sender.tab &&
      data?.type === "jobs:panel-changed" &&
      data.tabId === tab?.id
    )
      void refresh();
  };
  const activated = (info) => {
    if (info.windowId === windowId) quickSwitch.cancel();
    void select(info);
  };
  const updated = (id, change) => {
    if (id === tab?.id && (change.url || change.status === "loading"))
      void select();
    else if (id === tab?.id && change.status === "complete") void refresh();
  };
  return {
    start() {
      const preference = quickSwitch.start();
      api.runtime.onMessage.addListener(message);
      api.tabs.onActivated.addListener(activated);
      api.tabs.onUpdated.addListener(updated);
      return Promise.all([preference, select(undefined)]);
    },
    dispose() {
      disposed = true;
      quickSwitch.dispose();
      ++revision;
      api.runtime.onMessage.removeListener(message);
      api.tabs.onActivated.removeListener(activated);
      api.tabs.onUpdated.removeListener(updated);
    },
  };
}
