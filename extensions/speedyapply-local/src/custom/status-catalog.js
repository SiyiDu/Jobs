// One status vocabulary for the side panel, the page card and the answer
// console. Pages report a phase key; every surface shows the same three
// states (working, needs you, submitted) plus a quiet idle line.
const phases = {
  idle: ["idle", "已识别页面，等待申请表单"],
  "autofill-off": ["idle", "自动填写已关闭"],
  preparing: ["working", "正在准备本页（读取设置和档案）…"],
  "in-progress": ["working", "正在填写"],
  "ai-thinking": ["working", "正在准备回答"],
  "ai-filling": ["working", "正在填写回答"],
  checking: ["working", "正在检查答案"],
  "awaiting-transition": ["working", "等待下一页"],
  "uploading-resume": ["working", "正在上传简历"],
  "restoring-previous": ["working", "正在返回上一页恢复申请资料"],
  // An attempt is not a receipt: it stays "working" until the site answers.
  submitting: ["working", "已尝试提交，等待网站确认"],
  "ai-review": ["attention", "请确认答案"],
  "complete-required": ["attention", "请检查必填或校验提示"],
  "complete-manually": ["attention", "请在网页继续"],
  "human-verification": ["attention", "等待你完成人机验证，请在网页操作"],
  "profile-unavailable": ["attention", "请选择或检查本页 Profile"],
  "page-complete": ["attention", "本页已填好，请在网页继续"],
  "autofill-complete": ["attention", "本页已填好，请在网页继续"],
  "ready-submit": ["attention", "已填好，请检查后提交"],
  "submission-error": ["attention", "网站未接受提交，请检查校验提示"],
  "submission-unconfirmed": [
    "attention",
    "此前提交结果待核实，不会自动重复提交",
  ],
  "site-error": ["attention", "网站返回错误"],
  "resume-upload-failed": ["attention", "简历上传失败，请在网页手动上传"],
  "resume-upload-timeout": ["attention", "简历上传超时，请在网页检查"],
  "restore-previous": ["attention", "请返回上一页恢复申请资料，再继续填写"],
  confirmed: ["submitted", "网站已确认，投递完成"],
  "already-applied": ["submitted", "网站显示已申请，无需再次提交"],
  "applied-record-closed": ["submitted", "网站显示已申请；投递记录已关闭"],
  "applied-unmatched": ["submitted", "网站显示已申请；未匹配到岗位记录"],
  "applied-synced": ["submitted", "网站显示已申请，后台已同步"],
  "applied-recorded": ["submitted", "网站显示已申请，已记录并等待同步"],
  "applied-sync-failed": [
    "submitted",
    "网站显示已申请；回填尚未确认，联网或返回页面时重试",
  ],
};
const stopReasons = {
  user_input: "检测到手动操作",
  profile_changed: "本页资料已改变",
  form_hidden: "原表单已隐藏或移除",
  detached: "原表单已移除",
  root_changed: "表单已更换",
  url_changed: "页面地址已改变",
  page_left: "已离开页面",
  owner_changed: "页面操作权已改变",
  caller_invalid: "本次操作已失效",
  expired: "本次操作已过期",
};

export const statusLabels = Object.freeze({
  attention: "需要你处理",
  working: "处理中",
  submitted: "已提交",
  idle: "未开始",
});
export const statusColors = Object.freeze({
  attention: "warning",
  working: "default",
  submitted: "success",
  idle: "default",
});

export const isPhase = (phase) =>
  Object.hasOwn(phases, phase) || /^stopped-/.test(phase || "");

export function stoppedMessage(phase) {
  if (!phase?.startsWith("stopped-")) return "";
  return "填写已停止：" + (stopReasons[phase.slice(8)] || "本次操作已取消");
}

export function statusText(phase) {
  return stoppedMessage(phase) || phases[phase]?.[1] || "";
}

/** @returns {"attention"|"working"|"submitted"|"idle"} */
export function statusGroup(phase) {
  if (!phase) return "idle";
  if (phase.startsWith("stopped-")) return "attention";
  // A free-text report ("message") names something the person should read.
  return /** @type {any} */ (phases[phase]?.[0] || "attention");
}
