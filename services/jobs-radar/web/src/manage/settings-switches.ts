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
      "从 Jobs 打开的申请确认已投递、或岗位失效处理完成后，提示 5 秒再关闭该标签页；可点「保留此页」。",
    defaultOn: true,
  },
];

// Switches that change behaviour on one recruiting platform only, such as a
// choice between two Workday flows. The 平台 card appears with the first entry.
export const platformSwitches: SettingSwitch[] = [];

export const switchOn = (flags: Record<string, unknown>, item: SettingSwitch) =>
  item.defaultOn ? flags[item.key] !== false : flags[item.key] === true;
