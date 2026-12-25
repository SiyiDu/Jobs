import { useEffect, useState } from "react";
import { Button, Card, Chip } from "@heroui/react";
import { store, useManagement } from "./store";
import { act, Toggle } from "./components";
import {
  flowSwitches,
  platformSwitches,
  switchOn,
  type SettingSwitch,
} from "./settings-switches";

// #/settings/<group> opens the page at that group; the extension links here.
// The page is opened from the site menu, which also holds 退出登录.
const groupOf = (route = "") => route.split("/")[2] || "";

function accountStatus(connection: {connected: boolean; accountSync?: string} | null) {
  if (!connection) return "正在检测";
  if (!connection.connected) return "仅本机可用";
  switch (connection.accountSync) {
    case "ok": return "已同步";
    case "syncing": return "正在同步…";
    case "conflict": return "请在扩展里选择要保留的账号修改";
    case "retry": return "同步失败，将自动重试";
    case "disconnected": return "尚未授权，将自动重试。也可点「重新检测」。";
    default: return "请更新并重新加载 Jobs 扩展";
  }
}

export function Settings({ route }: { route?: string }) {
  const { docs } = useManagement();
  const settings = docs.settings?.value || {};
  const flags = settings.autofillSettings || {};
  const [connection, setConnection] = useState<any>(null);
  const group = groupOf(route);
  useEffect(() => {
    if (group)
      document
        .getElementById("settings-" + group)
        ?.scrollIntoView({ block: "start" });
  }, [group]);
  const request = (type: string) => window.postMessage({ type }, location.origin);
  const refresh = () =>
    window.postMessage({ type: "jobs:website-ready" }, location.origin);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (
        event.source === window &&
        event.origin === location.origin &&
        event.data?.type === "jobs:extension-status"
      )
        setConnection(event.data);
    };
    window.addEventListener("message", receive);
    refresh();
    return () => window.removeEventListener("message", receive);
  }, []);
  const update = (key: string, value: boolean) =>
    act(
      store.write({
        settings: {
          ...settings,
          autofillSettings: {
            ...flags,
            saveApplications: true,
            saveResponses: true,
            [key]: value,
          },
        },
      }),
    );
  return (
    <div className="page-narrow space-y-6">
      <h1 className="text-base font-semibold">设置</h1>
      <SwitchCard
        id="flow"
        title="页面流程"
        description="插件在投递页面上自己走到哪一步。改动保存后，这个浏览器里的插件随即同步。"
        switches={flowSwitches}
        flags={flags}
        onChange={update}
      />
      {platformSwitches.length > 0 && (
        <SwitchCard
          id="platforms"
          title="平台"
          description="只影响某一个招聘平台的开关。"
          switches={platformSwitches}
          flags={flags}
          onChange={update}
        />
      )}
      <Card id="settings-connection">
        <Card.Header>
          <Card.Title>连接与诊断</Card.Title>
        </Card.Header>
        <Card.Content className="gap-3">
          <dl className="connection-list">
            <dt>网站</dt>
            <dd>
              <Chip size="sm" variant="soft" color="success">
                <Chip.Label>已连接</Chip.Label>
              </Chip>
            </dd>
            <dt>扩展</dt>
            <dd>
              <Chip
                size="sm"
                variant="soft"
                color={
                  connection
                    ? connection.connected
                      ? "success"
                      : "warning"
                    : "default"
                }
              >
                <Chip.Label>
                  {connection
                    ? connection.connected
                      ? "已连接"
                      : "尚未连接"
                    : "正在检测"}
                </Chip.Label>
              </Chip>
              {!connection?.connected && (
                <span className="text-muted">请确认已安装并启用。</span>
              )}
            </dd>
            <dt>账号同步</dt>
            <dd>{accountStatus(connection)}</dd>
            {connection?.queued > 0 && (
              <>
                <dt>待同步投递</dt>
                <dd className="tabular-nums">{connection.queued} 条</dd>
              </>
            )}
          </dl>
          {connection?.error && (
            <p className="text-danger" role="alert">
              {connection.error}
            </p>
          )}
          <p className="text-sm text-muted">
            控件识别和填写记录在插件侧栏「更多 → 填写诊断」里查看。
          </p>
        </Card.Content>
        <Card.Footer className="flex-wrap gap-2">
          {connection?.installed && (
            <>
              <Button variant="secondary" onPress={() => request("jobs:open-console")}>打开答题台</Button>
              {connection.connected ? (
                <Button variant="tertiary" isDisabled={connection.queued > 0} onPress={() => {
                  if (window.confirm("断开此浏览器的插件同步？重新连接前将停止同步账号、资料和投递记录。"))
                    request("jobs:extension-disconnect");
                }}>断开同步</Button>
              ) : (
                <Button variant="secondary" onPress={() => request("jobs:extension-connect")}>重新连接</Button>
              )}
            </>
          )}
          <Button variant="secondary" onPress={refresh}>
            重新检测
          </Button>
        </Card.Footer>
      </Card>
    </div>
  );
}

function SwitchCard({
  id,
  title,
  description,
  switches,
  flags,
  onChange,
}: {
  id: string;
  title: string;
  description: string;
  switches: SettingSwitch[];
  flags: Record<string, unknown>;
  onChange: (key: string, value: boolean) => void;
}) {
  return (
    <Card id={"settings-" + id}>
      <Card.Header>
        <Card.Title>{title}</Card.Title>
        <Card.Description>{description}</Card.Description>
      </Card.Header>
      <Card.Content className="gap-5">
        {switches.map((item) => (
          <Toggle
            row
            key={item.key}
            label={item.label}
            description={item.description}
            value={switchOn(flags, item)}
            onChange={(value) => onChange(item.key, value)}
          />
        ))}
      </Card.Content>
    </Card>
  );
}
