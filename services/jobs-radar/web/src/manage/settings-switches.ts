// Every on/off value in settings.autofillSettings that the person can change.
// That document syncs between this website and the extension, so an entry
// here is the whole interface of a switch: the extension has no second copy.
export type SettingSwitch = {
  key: string;
  label: string;
  description: string;
  // What an unset value means, matching the extension's effective settings.
  defaultOn: boolean;
};

// How far the extension carries an application page on its own.
export const flowSwitches: SettingSwitch[] = [
  {
    key: "autoStart",
    label: "自动开始",
    description:
      "从 Jobs 打开的岗位一识别就开始投递；关掉后在插件侧栏点「开始」。",
    defaultOn: true,
  },
  {
    key: "autoClickNextPage",
    label: "自动下一页",
    description: "本页全部完成后自动进入下一页；关掉后停在本页等你点。",
    defaultOn: false,
  },
  {
    key: "autoApproveLongDrafts",
    label: "AI 开放题免审",
    description:
      "单行和多行开放题的 AI 草稿均可免审。内容有改动或明确需要确认时仍会提示。选择题和附件不受影响。",
    defaultOn: false,
  },
  {
    key: "autoSubmit",
    label: "自动提交",
    description: "所有必填项和待确认项处理完后自动提交。",
    defaultOn: false,
  },
  {
    key: "autoCloseFinishedPages",
    label: "自动关闭已结束页面",
    description:
      "从 Jobs 打开的页面，确认投递成功、已投过或岗位失效后立即关闭。新记录先保存在本机，再由后台同步。",
    defaultOn: true,
  },
  {
    key: "autoSwitchQuickPage",
    label: "答完自动切换申请",
    description:
      "本页通过校验后，按「快速处理」的顺序切到下一份申请。侧栏会切换浏览器标签，答题台只切换当前申请。",
    defaultOn: false,
  },
];

// Switches that change behaviour on one recruiting platform only, such as a
// choice between two Workday flows. The 平台 card appears with the first entry.
export const platformSwitches: SettingSwitch[] = [];

export const switchOn = (flags: Record<string, unknown>, item: SettingSwitch) =>
  item.defaultOn ? flags[item.key] !== false : flags[item.key] === true;
