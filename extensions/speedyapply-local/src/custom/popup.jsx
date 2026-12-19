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
  Tooltip,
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
// The switches this page runs with, named as the website's 页面流程 group.
function flowSummary(settings) {
  if (!settings) return "在网站设置页修改";
  const flags = settings.autofillSettings;
  return [
    "自动开始" + onOff(settings.enabled && flags.autoStart !== false),
    "自动下一页" + onOff(flags.autoClickNextPage),
    "开放题免审" + onOff(flags.autoApproveLongDrafts === true),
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
          <Tooltip delay={400}>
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
                      variant={job.undo ? undefined : "danger"}
                    >
                      <Label>
                        {job.undo ? "恢复当前岗位" : "删除当前岗位"}
                      </Label>
                    </Dropdown.Item>
                  </Dropdown.Section>
                  <Dropdown.Section>
                    <Header>设置</Header>
                    <Dropdown.Item id="flow" textValue="页面流程">
                      <div className="popup-menu-text">
                        <Label>页面流程</Label>
                        <Description>
                          {flowSummary(profile.settings)}
                        </Description>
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
            <Tooltip.Content>更多操作</Tooltip.Content>
          </Tooltip>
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
                本页：
                {profile.kind === "intern"
                  ? "实习"
                  : profile.kind === "newgrad"
                    ? "全职"
                    : "待识别"}
                {profile.profileName ? `（${profile.profileName}）` : ""}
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
            <Button
              size="sm"
              variant="tertiary"
              isDisabled={
                profile.busy ||
                !profile.available ||
                !profile.choices?.[
                  profile.kind === "intern" ? "newgrad" : "intern"
                ]
              }
              onPress={() =>
                void profiles.current.choose(
                  profile.kind === "intern" ? "newgrad" : "intern",
                )
              }
            >
              改为{profile.kind === "intern" ? "全职" : "实习"}
            </Button>
          </div>
          {/* Routine binding notes stay quiet; only an unbound or failed read needs words. */}
          {(profile.error || !profile.available || profile.bound === false) && (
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
                {dialog === "account" ? "登录账号" : "当前岗位"}
              </Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              {dialog === "account" ? (
                <PopupAccount />
              ) : (
                <section
                  id="jobs-current-job"
                  className="popup-section"
                  aria-label="当前岗位"
                >
                  {job.actionable || job.deleting ? (
                    <>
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
