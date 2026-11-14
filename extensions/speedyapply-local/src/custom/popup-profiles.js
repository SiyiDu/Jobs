// Only the worker owns Profile selection. This controller holds popup view state.
export function createPopupProfiles(api, changed) {
  let windowId,
    tabId,
    state,
    busy = false,
    revision = 0,
    disposed = false;
  function render(message = "", error = false) {
    if (!disposed)
      changed({
        ...state,
        busy,
        error,
        sourceLabel: state?.profileName
          ? state.bound === false
            ? "待绑定"
            : ["automatic", "resolved", "website"].includes(state.source)
              ? "自动切换"
              : "当前选择"
          : "",
        message:
          message ||
          (state?.available
            ? state.needsChoice
              ? state.profileName
                ? "本页在等你选择资料；选好后才会开始填写。"
                : "这个岗位没有可自动选用的资料，请先选择本页使用的资料。"
              : state.bound === false
                ? "此页面尚未绑定资料；开始填写时使用上面的资料。"
                : "此资料已绑定当前标签页；其他岗位独立选择。"
            : "正在读取当前资料…"),
      });
  }
  async function request(action, choice = {}) {
    const reply = await api.runtime.sendMessage({
      type: "jobs:popup-profile",
      action,
      tabId,
      ...choice,
      url: state?.url,
    });
    if (reply?.error || !reply?.data)
      throw Error(reply?.error || "插件未响应，请重试");
    return reply.data;
  }
  async function refresh() {
    const seq = ++revision;
    try {
      const next = await request("read");
      if (seq !== revision || busy || disposed) return;
      state = next;
      render();
    } catch (error) {
      if (seq === revision && !busy) render(error.message, true);
    }
  }
  // Choosing for a page that is filling stops that run first (stop: true);
  // the caller asks the person before passing it.
  async function choose(profileId, stop = false) {
    if (
      busy ||
      !state?.available ||
      !state.page ||
      // The Profile already shown still wakes a page waiting for the choice.
      (profileId === state.profileId && state.bound && !state.needsChoice) ||
      !state.options?.some((option) => option.id === profileId)
    )
      return;
    busy = true;
    const seq = ++revision;
    render("正在切换…");
    try {
      const next = await request("select", { profileId, stop });
      if (seq !== revision || disposed) return;
      state = next;
      busy = false;
      render();
    } catch (error) {
      if (seq !== revision || disposed) return;
      busy = false;
      render(error.message, true);
    }
  }
  function storageChanged(changes, area) {
    if (
      !busy &&
      ((area === "session" &&
        (changes.jobsProfilesList || changes["profile_" + tabId])) ||
        (area === "local" &&
          (changes.jobsKindProfiles ||
            changes.jobsProfileChoices ||
            changes.settings ||
            changes.autofillEnabled)))
    )
      void refresh();
  }
  function activated(info) {
    if (windowId != null && info.windowId != null && info.windowId !== windowId)
      return;
    tabId = info.tabId;
    state = null;
    busy = false;
    render();
    void refresh();
  }
  function updated(id, change) {
    if (id === tabId && change.url) activated({ tabId: id });
  }
  async function start() {
    api.storage.onChanged.addListener(storageChanged);
    api.tabs.onActivated.addListener(activated);
    api.tabs.onUpdated.addListener(updated);
    const seq = revision;
    try {
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      if (!disposed && seq === revision) {
        windowId = tabs[0]?.windowId;
        activated({ tabId: tabs[0]?.id });
      }
    } catch (error) {
      render(error.message, true);
    }
  }
  function dispose() {
    disposed = true;
    ++revision;
    api.storage.onChanged.removeListener(storageChanged);
    api.tabs.onActivated.removeListener(activated);
    api.tabs.onUpdated.removeListener(updated);
  }
  return { start, choose, dispose };
}
