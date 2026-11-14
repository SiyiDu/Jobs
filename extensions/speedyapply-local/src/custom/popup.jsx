import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Alert,
  Button,
  Description,
  Dropdown,
  Header,
  Label,
  Modal,
  TextArea,
  TextField,
} from "@heroui/react";
import { JobsBrand } from "./brand.js";
import { JobsBuildInfo } from "./build-info.js";
import { createPopupProfiles } from "./popup-profiles.js";
import { createPopupJob } from "./popup-job.js";
import { PanelProgress } from "./panel-progress.jsx";
import { OtherPages } from "./panel-pages.jsx";
import { PopupAccount } from "./popup-account.jsx";

// The website owns every setting that syncs; an entry here opens its page.
const openSite = (route) =>
  window.open(JobsBrand.website + "/#" + route, "_blank", "noreferrer");

const onOff = (value) => (value ? "开" : "关");
const kindLabel = (kind) =>
  kind === "intern" ? "实习" : kind === "newgrad" ? "全职" : "未识别";
const tagLabel = (tag) =>
  tag === "internship" ? "实习" : tag === "newgrad" ? "全职" : "未设标签";
// The switches this page runs with, named as the website's 页面流程 group.
function flowSummary(settings) {
  if (!settings) return "在网站设置页修改";
  const flags = settings.autofillSettings;
  return [
    "自动开始" + onOff(settings.enabled && flags.autoStart !== false),
    "自动下一页" + onOff(flags.autoClickNextPage),
    "自动提交" + onOff(flags.autoSubmit),
    "自动关闭" +
      onOff(settings.enabled && flags.autoCloseFinishedPages !== false),
  ].join(" · ");
}

function useController(create, initial) {
  const [state, setState] = useState(initial);
  const controller = useRef(null);
  useEffect(() => {
    const current = create(chrome, setState);
    controller.current = current;
    void current.start();
    return () => current.dispose();
  }, [create]);
  return [state, controller];
}

// Open application pages across all tabs (status only, no answers).
function useOpenPages() {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let active = true,
      timer;
    const read = () =>
      chrome.runtime
        .sendMessage({ type: "jobs:console-read" })
        .then((result) => {
          if (active && !result?.error) setRows(result?.data?.tabs || []);
        })
        .catch(() => {});
    const changed = (message, sender) => {
      if (
        sender.id !== chrome.runtime.id ||
        message?.type !== "jobs:panel-changed"
      )
        return;
      clearTimeout(timer);
      timer = setTimeout(read, 200);
    };
    chrome.runtime.onMessage.addListener(changed);
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
      chrome.runtime.onMessage.removeListener(changed);
    };
  }, []);
  return rows;
}

export function Popup() {
  const pages = useOpenPages();
  const waiting = pages.filter((tab) => tab.reviewPending).length;
  const [versionNotice, setVersionNotice] = useState("");
  const [dialog, setDialog] = useState(null);
  // The Profile to switch to once the person confirms stopping this run.
  const [switchTo, setSwitchTo] = useState(null);
  const [panel, setPanel] = useState(null);
  const agent = !!panel?.operator && panel.operator.mode !== "person";
  useEffect(() => {
    chrome.runtime
      .sendMessage({ type: "jobs:runtime-version", build: JobsBuildInfo.id })
      .then((version) => {
        if (!version?.running || version.reloadRequired)
          setVersionNotice(
            "插件已更新。请先保存正在填写的内容，再到扩展管理页重新加载插件；无需刷新投递页面。",
          );
      })
      .catch(() =>
        setVersionNotice("暂时无法核对插件版本，请检查扩展是否已重新加载。"),
      );
  }, []);
  const [profile, profiles] = useController(createPopupProfiles, {
    message: "正在读取本页资料…",
  });
  const [job, jobs] = useController(createPopupJob, {
    loading: true,
    message: "正在读取当前页面…",
  });
  return (
    <main className="popup">
      <header className="popup-header">
        <strong className="popup-brand">jobs</strong>
        <div className="panel-actions popup-header-actions">
          <Button
            id="jobs-open-console"
            size="sm"
            variant={waiting ? "primary" : "secondary"}
            onPress={() =>
              void chrome.runtime
                .sendMessage({ type: "jobs:console-open" })
                .catch(() => {})
            }
          >
            答题台{waiting ? ` · ${waiting}` : ""}
          </Button>
          <Dropdown>
            <Button
              size="sm"
              variant="secondary"
              isIconOnly
              aria-label="更多操作"
            >
              ⋯
            </Button>
            <Dropdown.Popover className="popup-menu">
              <Dropdown.Menu
                aria-label="扩展工具"
                onAction={(key) => {
                  if (key === "manage") openSite("/applications");
                  else if (key === "flow") openSite("/settings/flow");
                  else if (key === "operator")
                    void panel
                      ?.setOperator?.(agent ? "person" : "agent")
                      .catch(() => {});
                  else if (key === "diagnostics")
                    window.open("diagnostics.html", "_blank");
                  else setDialog(String(key));
                }}
              >
                {/* Grouped by purpose: act on this page, change a setting,
                    look something up. Settings that sync live on the website;
                    only the sign-in account stays in this browser. */}
                <Dropdown.Section>
                  <Header>本页</Header>
                  <Dropdown.Item
                    id="operator"
                    isDisabled={!panel?.operator}
                    textValue={agent ? "交还给我操作" : "切换为 AI 操作"}
                  >
                    <Label>{agent ? "交还给我操作" : "切换为 AI 操作"}</Label>
                  </Dropdown.Item>
                  <Dropdown.Item
                    id="delete"
                    isDisabled={!job.actionable && !job.deleting}
                    textValue="删除当前岗位"
                  >
                    <Label>{job.undo ? "恢复当前岗位" : "删除当前岗位"}</Label>
                  </Dropdown.Item>
                </Dropdown.Section>
                <Dropdown.Section>
                  <Header>设置</Header>
                  <Dropdown.Item id="flow" textValue="页面流程">
                    <div className="popup-menu-text">
                      <Label>页面流程</Label>
                      <Description>{flowSummary(profile.settings)}</Description>
                    </div>
                  </Dropdown.Item>
                  <Dropdown.Item id="account" textValue="登录账号">
                    <div className="popup-menu-text">
                      <Label>登录账号</Label>
                      <Description>默认邮箱和密码，只存在本机</Description>
                    </div>
                  </Dropdown.Item>
                </Dropdown.Section>
                <Dropdown.Section>
                  <Header>记录与诊断</Header>
                  <Dropdown.Item id="manage" textValue="投递管理">
                    <Label>投递管理</Label>
                  </Dropdown.Item>
                  <Dropdown.Item id="diagnostics" textValue="填写诊断">
                    <Label>填写诊断</Label>
                  </Dropdown.Item>
                </Dropdown.Section>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        </div>
      </header>
      {versionNotice && (
        <Alert status="warning" role="status">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{versionNotice}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      <PanelProgress
        onState={setPanel}
        settings={
          profile.settings?.enabled
            ? profile.settings.autofillSettings
            : undefined
        }
      >
        <section
          id="jobs-profile-switch"
          className="popup-profile"
          aria-label="本页资料"
        >
          <div className="popup-section-heading">
            <div className="popup-profile-text">
              <p className="popup-profile-line">
                岗位：{kindLabel(profile.jobKind)} · 资料：
                {profile.profileName || (profile.needsChoice ? "待选择" : "—")}
              </p>
              {profile.bound && (
                <p
                  className="popup-hint popup-profile-resume"
                  title={profile.resume?.fileName || ""}
                >
                  简历：{profile.resume?.fileName || "未绑定文件"}
                </p>
              )}
            </div>
            {/* Any live Profile can serve this page; the job keeps its kind. */}
            <Dropdown>
              <Button
                size="sm"
                variant={profile.needsChoice ? "primary" : "tertiary"}
                isDisabled={
                  profile.busy ||
                  !profile.available ||
                  !profile.page ||
                  !profile.options?.length
                }
              >
                {profile.needsChoice ? "选择资料" : "更换资料"}
              </Button>
              <Dropdown.Popover className="popup-menu">
                <Dropdown.Menu
                  aria-label="本页资料"
                  selectionMode="single"
                  selectedKeys={profile.profileId ? [profile.profileId] : []}
                  onAction={(key) => {
                    const id = String(key);
                    if (id === "jobs:new-profile")
                      openSite(
                        "/profile/new" +
                          (profile.jobKind
                            ? "?tag=" +
                              (profile.jobKind === "intern"
                                ? "internship"
                                : "newgrad")
                            : ""),
                      );
                    else if (profile.running || profile.paused) {
                      setSwitchTo(
                        profile.options.find((option) => option.id === id),
                      );
                      setDialog("profile");
                    } else void profiles.current.choose(id);
                  }}
                >
                  {(profile.options || []).map((option) => (
                    <Dropdown.Item
                      key={option.id}
                      id={option.id}
                      textValue={option.profileName}
                    >
                      <div className="popup-menu-text">
                        <Label>{option.profileName}</Label>
                        <Description>
                          {tagLabel(option.tag)}
                          {option.isDefault ? " · 默认" : ""}
                        </Description>
                      </div>
                    </Dropdown.Item>
                  ))}
                  <Dropdown.Item id="jobs:new-profile" textValue="新建资料">
                    <Label>新建资料…</Label>
                  </Dropdown.Item>
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          </div>
          {/* Routine binding notes stay quiet; only an unbound, waiting or failed read needs words. */}
          {(profile.error ||
            !profile.available ||
            profile.bound === false ||
            profile.needsChoice) && (
            <p
              id="jobs-profile-hint"
              className="popup-hint"
              role="status"
              data-error={profile.error || false}
            >
              {profile.message}
            </p>
          )}
        </section>
      </PanelProgress>
      <OtherPages rows={pages} current={panel?.tabId} />
      <Modal.Backdrop
        isOpen={!!dialog}
        onOpenChange={(open) => {
          if (!open && !job.busy) setDialog(null);
        }}
      >
        <Modal.Container>
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>
                {dialog === "account"
                  ? "登录账号"
                  : dialog === "profile"
                    ? "更换资料"
                    : "当前岗位"}
              </Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              {dialog === "account" ? (
                <PopupAccount />
              ) : dialog === "profile" ? (
                <section className="popup-section" aria-label="更换资料">
                  {profile.running ? (
                    <p>
                      本页正在填写。改用“{switchTo?.profileName}
                      ”会停止本次填写，已填的内容保留；之后点「继续」用新资料接着填。
                    </p>
                  ) : (
                    <p>
                      本页已用“{profile.profileName}
                      ”填了一部分，这些内容不会自动改回。改用“
                      {switchTo?.profileName}
                      ”后，点「继续」只用新资料填其余的题；请核对已填的答案。
                    </p>
                  )}
                  <div className="panel-actions">
                    <Button
                      variant="secondary"
                      onPress={() => {
                        setDialog(null);
                        setSwitchTo(null);
                      }}
                    >
                      取消
                    </Button>
                    <Button
                      variant="primary"
                      onPress={() => {
                        const id = switchTo?.id;
                        setDialog(null);
                        setSwitchTo(null);
                        if (id) void profiles.current.choose(id, true);
                      }}
                    >
                      {profile.running ? "停止并更换" : "更换"}
                    </Button>
                  </div>
                </section>
              ) : (
                <section
                  id="jobs-current-job"
                  className="popup-section"
                  aria-label="当前岗位"
                >
                  {job.actionable || job.deleting ? (
                    <>
                      <h2>当前岗位</h2>
                      <p
                        id="jobs-current-job-title"
                        className="popup-job-title"
                      >
                        {job.title}
                      </p>
                      {!job.deleting && (
                        <TextField
                          id="jobs-delete-reason-field"
                          isRequired
                          isDisabled={job.busy}
                          value={job.reason}
                          onChange={(value) => jobs.current.setReason(value)}
                        >
                          <Label>删除原因</Label>
                          <TextArea
                            id="jobs-delete-reason"
                            variant="secondary"
                            rows={2}
                            maxLength={500}
                            fullWidth
                            placeholder="例如：岗位已下线、方向不匹配"
                          />
                        </TextField>
                      )}
                      {job.deleting && (
                        <p
                          id="jobs-removal-detail"
                          className="popup-hint popup-detail"
                        >
                          删除原因：{job.detail}
                        </p>
                      )}
                      <Button
                        id="jobs-delete-job"
                        variant={job.undo ? "secondary" : "danger-soft"}
                        fullWidth
                        isDisabled={job.disabled}
                        isPending={job.busy}
                        onPress={() => void jobs.current.act()}
                      >
                        {job.label}
                      </Button>
                      <p
                        id="jobs-delete-status"
                        className="popup-hint"
                        role="status"
                      >
                        {job.message}
                      </p>
                    </>
                  ) : (
                    <p className="popup-hint">{job.message}</p>
                  )}
                </section>
              )}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<Popup />);
