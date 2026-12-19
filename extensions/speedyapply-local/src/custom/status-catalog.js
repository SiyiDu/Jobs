// One status vocabulary for the side panel, the page card and the answer
// console. Pages report a phase key; every surface groups it by whose turn it
// is and whether something went wrong: working (the plugin acts), ready (the
// page is filled; the person's settings leave the next click to them),
// attention (a normal step only the person can take), error (the site or the
// plugin failed), submitted, and a quiet idle line.
// The badge names the group. The text says what is the case now and what the
// person does, naming the button; it repeats neither the badge, nor the
// person's own settings, nor what the plugin will do next. Statuses the person
// handles the same way share one sentence.
const phases = {
  idle: ["idle", "等待申请表出现"],
  "autofill-off": ["idle", "自动填写已关闭"],
  "ready-to-start": ["idle", "点「开始」"],
  // The person paused this application; nothing is written or clicked.
  paused: ["attention", "已暂停，点「继续」"],
  "company-queued": ["idle", "等同公司的上一份投完"],
  "application-handoff": ["idle", "已转到新标签页"],
  "signing-in": ["working", "正在登录"],
  registering: ["working", "正在注册"],
  "opening-email-login": ["working", "正在打开邮箱登录"],
  "device-enrollment": ["attention", "在网页选是否设快捷登录"],
  "choose-sign-in": ["attention", "在网页选登录方式"],
  "choose-google": ["attention", "上次用 Google，在网页点 Google 登录"],
  "choose-linkedin": ["attention", "上次用 LinkedIn，在网页点 LinkedIn 登录"],
  "unknown-account": ["attention", "不确定有没有账号，在网页登录或注册"],
  "manual-account": ["attention", "你已接手登录"],
  "waiting-application-entry": ["working", "等待申请入口出现"],
  "opening-application": ["working", "正在打开申请表"],
  "choose-application-method": ["attention", "在网页选申请方式"],
  "application-email": ["attention", "在网页确认申请邮箱，点「Start」继续"],
  "job-unavailable": ["attention", "岗位已失效"],
  // The click was made and no application page followed within the entry
  // wait: the page did not react, or it opened one the plugin does not follow.
  "entry-claimed": ["attention", "已记录过申请入口，本次未再点击"],
  "entry-opened": ["attention", "点了 Apply 没等到申请页，在网页打开"],
  "entry-unavailable": ["attention", "没找到 Apply 入口，在网页打开申请"],
  "identifying-account": ["working", "正在提交邮箱"],
  "ready-identify": ["ready", "点「Next」"],
  "ready-account": ["ready", "在网页点继续"],
  "reset-account": ["attention", "在网页确认重置密码"],
  "own-credentials": ["attention", "这家用你自己的账号，在网页登录"],
  "account-verification": ["attention", "去邮箱验证账号，再登录"],
  "sign-in-denied": ["attention", "登录失败，检查邮箱、密码或账号是否被锁"],
  // Pressed, and the page gave no answer within the account wait.
  "sign-in-attempted": ["attention", "点了登录没反应，看网页"],
  "opening-registration": ["working", "正在打开注册页"],
  "sign-in-rejected-with-registration": [
    "attention",
    "账号密码被拒，在网页登录或注册",
  ],
  "registration-attempted": ["attention", "点了注册没反应，看网页"],
  "ready-register": ["ready", "点「Create Account」"],
  "ready-sign-in": ["ready", "点「Sign In」"],
  "sign-in-yours": ["attention", "在网页登录"],
  "sign-in-failed": ["attention", "账号密码被拒，在网页登录"],
  // The registration is filled and the press is the person's: this site is
  // not set to register automatically, or they changed the form.
  "create-account": ["ready", "点「Create Account」"],
  "registration-incomplete": [
    "attention",
    "注册信息没填全，补全后点「Create Account」",
  ],
  "review-registration-terms": ["attention", "确认条款后在网页继续"],
  "review-icims-profile-update": [
    "attention",
    "核对登录信息，点网页底部按钮更新",
  ],
  "review-icims-profile-registration": [
    "attention",
    "检查注册信息，点网页底部按钮继续",
  ],
  preparing: ["working", "正在识别岗位、读取 Profile"],
  "in-progress": ["working", "正在填写"],
  recognizing: ["working", "正在识别剩余题目"],
  "ai-thinking": ["working", "AI 正在生成回答"],
  "ai-filling": ["working", "正在填入 AI 回答"],
  checking: ["working", "正在检查本页"],
  "waiting-form": ["working", "等待表单就绪"],
  "page-save-unconfirmed": ["attention", "有内容没确认保存，在网页检查"],
  "awaiting-transition": ["working", "已点下一步，等待新页面"],
  "uploading-resume": ["working", "正在上传简历"],
  "restoring-previous": ["working", "正在回上一页恢复内容"],
  // An attempt is not a receipt: it stays "working" until the site answers.
  submitting: ["working", "已点提交，等待网站确认"],
  "ready-submit": ["ready", "点「提交」"],
  "ready-next": ["ready", "点「下一步」"],
  "page-complete": ["ready", "点下一步或提交"],
  "autofill-complete": ["ready", "点下一步或提交"],
  "ai-review": ["attention", "有答案待你确认"],
  "review-unconfirmed": ["attention", "有题没写进网页，手动填"],
  "complete-required": ["attention", "还有题要你补"],
  "form-error": ["attention", "网页有校验错误，看提示"],
  "application-dialog": ["attention", "先处理网页上的弹窗"],
  // The person or agent took over a field; Next/Submit is theirs as well.
  "complete-manually": ["attention", "你已接手本页"],
  "unsupported-fields": ["attention", "有题插件填不了，手动填"],
  "human-verification": ["attention", "在网页完成人机验证"],
  "email-verification": ["attention", "填入邮箱验证码"],
  "human-verification-submit": ["attention", "在网页完成人机验证"],
  "profile-unavailable": ["attention", "Profile 不可用，重新选一个"],
  "submission-unconfirmed": ["attention", "上次提交没确认，先在网页核实"],
  "restore-previous": ["attention", "回上一页恢复已填内容"],
  "plugin-error": ["error", "插件没能完成本页，手动完成"],
  "site-error": ["error", "网站报错，看网页提示"],
  "submission-error": ["error", "网站拒绝了提交，看网页提示"],
  // The file was sent and the page has not shown it as attached.
  "resume-save-unconfirmed": ["attention", "网页还没显示简历，看是否已上传"],
  "resume-upload-timeout": ["attention", "网页还没显示简历，看是否已上传"],
  "resume-upload-failed": ["error", "简历上传失败，在网页手动上传"],
  confirmed: ["submitted", "投递成功"],
  "previously-confirmed": ["submitted", "之前已投递成功"],
  "receipt-unsaved": ["submitted", "投递成功，记录稍后同步"],
  "already-applied": ["submitted", "网站显示已申请过"],
  "applied-record-closed": ["submitted", "网站显示已申请过"],
  "applied-unmatched": ["submitted", "网站显示已申请过"],
  "applied-synced": ["submitted", "网站显示已申请过"],
  "applied-recorded": ["submitted", "网站显示已申请过"],
  "applied-sync-failed": ["submitted", "网站显示已申请过，记录稍后同步"],
};
// Why a page stopped, where the reporter knows it: a closed list per phase.
// The sentence replaces the phase's general one; an unlisted reason keeps it.
const aiUnavailable = { ai_unavailable: "AI 服务没回应，点「准备本页回答」" };
// A platform step that stopped itself names one of these.
const stepStops = {
  history_review: "有已填的经历条目，核对后继续",
  history_pending: "经历条目还没保存，在网页检查",
  section_stopped: "经历条目没填完，在网页补全",
  resume_review: "核对网页上的简历附件",
};
const reasonTexts = {
  "plugin-error": {
    ...aiUnavailable,
    ...stepStops,
    no_form: "没找到申请表，刷新网页",
    not_ready: "页面没准备好，看网页提示",
    next_unanswered: "点了下一步没反应，在网页点下一步",
  },
  "complete-required": aiUnavailable,
  "form-error": aiUnavailable,
  "unsupported-fields": aiUnavailable,
  "complete-manually": {
    ...stepStops,
    review_incomplete: "有题没写进网页，手动填",
  },
  "resume-save-unconfirmed": {
    upload_failed: "简历上传失败，在网页手动上传",
  },
  "profile-unavailable": {
    lookup: "未能核对岗位，点「准备本页回答」重试",
    unreachable: "读不到 Profile，点「准备本页回答」",
    deleted: "Profile 已删除，重新选一个",
    unmatched: "没找到这个岗位的 Profile，选一个",
    changed: "Profile 已更新，点「准备本页回答」",
    disconnected: "资料连接断了，到 Jobs 网站恢复",
  },
  "ready-account": {
    no_button: "没找到下一步按钮，在网页点继续",
    invalid: "登录表单校验没过，看网页提示",
    verification: "人机验证没准备好，在网页完成验证",
  },
  "registration-incomplete": {
    invalid: "注册表单校验没过，看网页提示",
    no_button: "没找到注册按钮，在网页继续",
  },
  "sign-in-yours": {
    defaults_changed: "默认账号改过，在网页登录",
    not_entered: "默认账号没填进去，在网页登录",
    invalid: "登录表单校验没过，看网页提示",
  },
  "manual-account": {
    cancelled: "自动点击被取消，在网页继续",
    unconfirmed: "未确认是否点击，先看网页",
  },
  "registration-attempted": {
    pressed: "已点过注册，看网页提示",
  },
};
const stopReasons = {
  user_input: "你在网页操作了",
  profile_changed: "Profile 已更换",
  form_hidden: "网页上的表单变了",
  detached: "网页上的表单变了",
  root_changed: "网页上的表单变了",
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

// reason: a code from the phase's list above. detail: the reporter's own
// sentence for a failure outside that list, shown as it is.
export function statusText(phase, reason = "", detail = "") {
  return (
    stoppedMessage(phase) ||
    reasonTexts[phase]?.[reason] ||
    (phase === "plugin-error" && detail) ||
    phases[phase]?.[1] ||
    ""
  );
}
export const knownReason = (phase, reason) =>
  typeof reason === "string" && Object.hasOwn(reasonTexts[phase] || {}, reason);

/** @returns {"error"|"attention"|"ready"|"working"|"submitted"|"idle"} */
export function statusGroup(phase) {
  if (!phase) return "idle";
  if (phase.startsWith("stopped-")) return "attention";
  // A free-text report ("message") names something the person should read.
  return /** @type {any} */ (phases[phase]?.[0] || "attention");
}

export const savedUnavailable = (state) =>
  [
    "pending",
    "removed",
    "already_removed",
    "protected",
    "unmatched",
    "reported",
  ].includes(state);

export function availabilityView() {
  return { message: phases["job-unavailable"][1], canRestore: false };
}

export function autoCloseReason(phase, availabilityState) {
  if (phase === "job-unavailable")
    return savedUnavailable(availabilityState) ? "unavailable" : "";
  return statusGroup(phase) === "submitted" &&
    !["receipt-unsaved", "applied-sync-failed"].includes(phase)
    ? "submitted"
    : "";
}
