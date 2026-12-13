// One status vocabulary for the side panel, the page card and the answer
// console. Pages report a phase key; every surface groups it by whose turn it
// is and whether something went wrong: working (the plugin acts), ready (the
// page is filled; the person's settings leave the next click to them),
// attention (a normal step only the person can take), error (the site or the
// plugin failed), submitted, and a quiet idle line.
// The badge names the group; the text says in one short sentence what to do,
// naming the button. A filled page and a stopped page never share wording.
const phases = {
  idle: ["idle", "等待申请表单出现"],
  "autofill-off": ["idle", "自动填写已关闭"],
  "ready-to-start": ["idle", "已识别，点「开始」后自动投递"],
  // The person paused this application; nothing is written or clicked.
  paused: ["attention", "已暂停，点「继续」接着投"],
  "company-queued": ["idle", "等待同公司的前一份申请完成"],
  "application-handoff": ["idle", "已在新标签页继续申请"],
  "signing-in": ["working", "正在登录"],
  "device-enrollment": ["attention", "请在网页选择是否设置设备快捷登录"],
  "choose-sign-in": ["attention", "请在网页选择登录方式并完成登录"],
  "choose-google": ["attention", "这家上次用 Google，请在网页点 Google 登录"],
  "choose-linkedin": [
    "attention",
    "这家上次用 LinkedIn，请在网页点 LinkedIn 登录",
  ],
  "unknown-account": ["attention", "有账号点 Sign In，没有点 Create Account"],
  "manual-account": ["attention", "你已接手登录，请在网页继续"],
  "waiting-application-entry": ["working", "等待网页加载申请入口"],
  "opening-application": ["working", "正在打开申请表"],
  "choose-application-method": [
    "attention",
    "请在网页选择申请方式。有免账号入口时，可点「Apply without an Account」",
  ],
  "job-unavailable": ["attention", "岗位已失效，已停止申请"],
  "entry-opened": ["attention", "已点 Apply，请继续新打开的申请页面"],
  "entry-unavailable": [
    "attention",
    "未找到可用的 Apply 入口，请在网页打开申请",
  ],
  "identifying-account": ["working", "正在进入账号下一步"],
  "ready-identify": ["ready", "已填好邮箱，请点「Next」（未开自动下一页）"],
  "ready-account": ["ready", "已填好账号，请在网页继续"],
  "reset-account": ["attention", "已填好，请在网页确认密码重置"],
  "own-credentials": ["attention", "这家用你自己的账号，请在网页登录"],
  "account-verification": ["attention", "去邮箱验证账号，再登录"],
  "sign-in-denied": ["attention", "登录失败，检查邮箱、密码或账号是否被锁"],
  "sign-in-tried": ["ready", "已自动尝试登录一次，请看网页提示"],
  "sign-in-attempted": ["attention", "已自动尝试登录一次，请看网页提示"],
  "sign-in-rejected-with-registration": [
    "attention",
    "网站拒绝了这次登录。有账号请核对凭据，没有账号请点「注册」",
  ],
  "registration-attempted": [
    "attention",
    "已自动尝试注册一次，请看网页提示或完成验证",
  ],
  "ready-register": [
    "ready",
    "已填好注册信息，请点「Create Account」（未开自动下一页）",
  ],
  "ready-sign-in": ["ready", "已填好账号，请点「Sign In」（未开自动下一页）"],
  "sign-in-yours": ["attention", "请在网页登录，登录后会自动继续"],
  "sign-in-failed": ["attention", "自动登录没成功，请在网页自己登录"],
  "create-account": [
    "attention",
    "已填好注册信息，请检查后点「Create Account」",
  ],
  "review-icims-profile-update": [
    "attention",
    "请核对登录信息，再用网页底部按钮更新资料",
  ],
  "review-icims-profile-registration": [
    "attention",
    "请检查注册信息，再用网页底部按钮继续",
  ],
  "review-registration-terms": [
    "attention",
    "已填好注册信息，请阅读并确认条款，再在网页继续",
  ],
  preparing: ["working", "正在读取 Profile 和设置"],
  "in-progress": ["working", "正在填写"],
  "ai-thinking": ["working", "AI 正在生成回答"],
  "ai-filling": ["working", "正在填入 AI 回答"],
  checking: ["working", "正在检查本页"],
  "waiting-form": ["working", "等待表单就绪后自动继续"],
  "page-save-unconfirmed": ["attention", "请在网页检查尚未确认保存的内容"],
  "awaiting-transition": ["working", "已点下一步，等待新页面"],
  "uploading-resume": ["working", "正在上传简历"],
  "restoring-previous": ["working", "正在回上一页恢复已填内容"],
  // An attempt is not a receipt: it stays "working" until the site answers.
  submitting: ["working", "已点提交，等待网站确认"],
  "ready-submit": ["ready", "请检查后点「提交」（未开自动提交）"],
  "ready-next": ["ready", "请检查后点「下一步」（未开自动翻页）"],
  "page-complete": ["ready", "请检查后点下一步或提交"],
  "autofill-complete": ["ready", "请检查后点下一步或提交"],
  "ai-review": ["attention", "有答案待你确认"],
  "review-unconfirmed": ["attention", "答案复核未通过，请核对表单后手动继续"],
  "complete-required": ["attention", "有必填未答或校验未通过，请在网页补全"],
  "form-error": ["attention", "网页仍显示校验错误，请查看提示后在网页处理"],
  // The person or agent took over a field; Next/Submit is theirs as well.
  "complete-manually": ["attention", "你已接手本页，请继续填写"],
  "unsupported-fields": ["attention", "有插件填不了的题，请手动填写"],
  "human-verification": ["attention", "请在网页完成人机验证"],
  "email-verification": ["attention", "等待邮箱验证码"],
  "human-verification-submit": [
    "attention",
    "请在网页完成人机验证，验证通过后将自动提交",
  ],
  "profile-unavailable": ["attention", "Profile 不可用，请重新选择"],
  "submission-unconfirmed": ["attention", "上次提交未确认，请先在网页核实"],
  "restore-previous": ["attention", "请回上一页恢复已填内容"],
  "plugin-error": ["error", "插件没能完成本页，请手动完成"],
  "site-error": ["error", "网站报错，请看网页提示"],
  "submission-error": ["error", "网站拒绝了提交，请看网页提示"],
  "resume-save-unconfirmed": [
    "attention",
    "简历尚未确认保存，请检查网页上传状态",
  ],
  "resume-upload-failed": ["error", "简历上传失败，请在网页手动上传"],
  "resume-upload-timeout": ["error", "简历上传超时，请确认是否已上传"],
  confirmed: ["submitted", "投递成功"],
  "previously-confirmed": ["submitted", "此前已投递成功，请勿重复提交"],
  "receipt-unsaved": ["submitted", "网站确认提交成功，Jobs 记录尚未同步"],
  "already-applied": ["submitted", "网站显示已申请过"],
  "applied-record-closed": ["submitted", "网站显示已申请过"],
  "applied-unmatched": ["submitted", "网站显示已申请过"],
  "applied-synced": ["submitted", "网站显示已申请过"],
  "applied-recorded": ["submitted", "网站显示已申请过"],
  "applied-sync-failed": ["submitted", "网站显示已申请过，记录稍后同步"],
};
const stopReasons = {
  user_input: "检测到你在网页操作",
  profile_changed: "Profile 已更换",
  form_hidden: "表单已隐藏",
  detached: "表单已移除",
  root_changed: "表单已更换",
  url_changed: "页面已跳转",
  page_left: "已离开页面",
  owner_changed: "操作者已切换",
  caller_invalid: "操作已过期",
  expired: "操作已过期",
};

export const statusLabels = Object.freeze({
  error: "出错了",
  attention: "需要你处理",
  ready: "已填好",
  working: "处理中",
  submitted: "已提交",
  idle: "未开始",
});
export const statusColors = Object.freeze({
  error: "danger",
  attention: "warning",
  ready: "accent",
  working: "default",
  submitted: "success",
  idle: "default",
});
// Groups in which the page waits for the person.
export const waitingGroups = Object.freeze(["error", "attention", "ready"]);

export const isPhase = (phase) =>
  Object.hasOwn(phases, phase) || /^stopped-/.test(phase || "");

export function stoppedMessage(phase) {
  if (!phase?.startsWith("stopped-")) return "";
  return "已停下：" + (stopReasons[phase.slice(8)] || "操作已取消");
}

export function statusText(phase) {
  return stoppedMessage(phase) || phases[phase]?.[1] || "";
}

/** @returns {"error"|"attention"|"ready"|"working"|"submitted"|"idle"} */
export function statusGroup(phase) {
  if (!phase) return "idle";
  if (phase.startsWith("stopped-")) return "attention";
  // A free-text report ("message") names something the person should read.
  return /** @type {any} */ (phases[phase]?.[0] || "attention");
}

export const savedUnavailable = (state) =>
  ["removed", "already_removed", "protected"].includes(state);

const availabilityLabels = {
  pending: "岗位已失效，待同步移除…",
  removed: "岗位已失效，已从列表移除",
  already_removed: "该岗位已在网站「已删除」中",
  protected: "岗位已失效，已保留现有记录",
  unmatched: "岗位已失效，未匹配到列表记录",
  expired: "失效记录已过期，未移除岗位",
  restoring: "正在恢复岗位…",
  restored: "岗位已恢复，不会再次自动移除",
  restore_expired: "撤销期限已过，可到网站「已删除」恢复",
  restore_conflict: "岗位状态已变化，请到网站「已删除」查看",
};

export function availabilityView(receipt, quote) {
  return {
    message: [
      availabilityLabels[receipt.state] || "岗位状态同步失败，未确认移除",
      receipt.error ||
        [receipt.company, receipt.title, receipt.removal_reason]
          .filter(Boolean)
          .join(" · "),
      quote,
    ]
      .filter(Boolean)
      .join("\n"),
    canRestore:
      receipt.state === "removed" && receipt.expires_at * 1000 > Date.now(),
  };
}

export function autoCloseReason(phase, availabilityState) {
  if (phase === "job-unavailable")
    return savedUnavailable(availabilityState) ? "unavailable" : "";
  return statusGroup(phase) === "submitted" &&
    !["receipt-unsaved", "applied-sync-failed"].includes(phase)
    ? "submitted"
    : "";
}
