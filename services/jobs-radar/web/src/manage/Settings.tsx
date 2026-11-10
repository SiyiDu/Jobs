import { useEffect, useState } from "react";
import { Button, Card } from "@heroui/react";
import { store, useManagement } from "./store";
import { act, Choice, Toggle, Dialog } from "./components";
import { defaultKindProfiles, type KindProfiles } from "./kind-profiles";
import { same } from "./model";
import {
  flowSwitches,
  platformSwitches,
  switchOn,
  type SettingSwitch,
} from "./settings-switches";

// #/settings/<group> opens the page at that group; the extension links here.
const groupOf = (route = "") => route.split("/")[2] || "";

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
    <div className="max-w-2xl space-y-6">
      <h1 className="text-base font-semibold">设置</h1>
      <ProfileBindings />
      <SwitchCard
        id="flow"
        title="页面流程"
        description="插件在投递页面上自己走到哪一步。在这里改动后，插件下次同步时生效（通常一分钟内）。"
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
          <p>网站已连接</p>
          <p>
            {connection
              ? connection.connected
                ? "扩展已连接"
                : "扩展尚未连接"
              : "正在检测扩展；请确认已安装并启用。"}
          </p>
          {connection?.queued > 0 && <p>待同步投递 {connection.queued} 条</p>}
          {connection?.error && (
            <p className="text-danger" role="alert">
              {connection.error}
            </p>
          )}
          <p className="text-sm text-muted">
            控件识别和填写记录在插件侧栏「更多 → 填写诊断」里查看。
          </p>
        </Card.Content>
        <Card.Footer>
          <Button variant="secondary" onPress={refresh}>
            重新检测
          </Button>
        </Card.Footer>
      </Card>
      <Card id="settings-account">
        <Card.Header>
          <Card.Title>账号</Card.Title>
        </Card.Header>
        <Card.Content className="gap-3">
          <p className="text-sm text-muted">
            投递网站的登录邮箱和默认密码只保存在装了插件的浏览器里，在插件侧栏「更多
            → 登录账号」里设置。
          </p>
        </Card.Content>
        <Card.Footer>
          <Button
            variant="secondary"
            onPress={async () => {
              await fetch("/api/session", {
                method: "DELETE",
                credentials: "same-origin",
              });
              location.reload();
            }}
          >
            退出登录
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

function ProfileBindings() {
  const { profiles, docs, pending, unsaved } = useManagement();
  const [editing, setEditing] = useState(false);
  const saved = docs.jobsKindProfiles?.value || {};
  const effective = defaultKindProfiles(profiles, saved);
  const [draft, setDraft] = useState<{
    value: KindProfiles;
    base: KindProfiles;
  }>();
  const value = draft?.value || effective;
  const options = Object.fromEntries(
    profiles.map((p) => [p.id, p.profileName]),
  );
  const valid = Object.values(value).every((id) => id && options[id]);
  return (
    <Card id="settings-profiles">
      <Card.Header>
        <Card.Title>投递资料对应</Card.Title>
        <Card.Description>
          顶部切换全职 / 实习时，查看和投递均使用对应资料。
        </Card.Description>
      </Card.Header>
      <Card.Content className="grid gap-3 sm:grid-cols-2">
        <p>全职 · {options[effective.newgrad || ""] || "未设置"}</p>
        <p>实习 · {options[effective.intern || ""] || "未设置"}</p>
      </Card.Content>
      <Card.Footer>
        <Button
          variant="secondary"
          isDisabled={pending > 0 || unsaved > 0}
          onPress={() => setEditing(true)}
        >
          设置对应
        </Button>
      </Card.Footer>
      {editing && (
        <Dialog
          title="投递资料对应"
          onClose={() => {
            setEditing(false);
            setDraft(undefined);
          }}
          onSave={async () => {
            if (!valid) throw Error("请选择全职与实习对应的资料");
            if (!same(value, saved))
              await store.write(
                { jobsKindProfiles: value },
                { jobsKindProfiles: draft?.base || saved },
              );
            setDraft(undefined);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {(
              [
                ["newgrad", "全职资料"],
                ["intern", "实习资料"],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="min-w-0 space-y-2">
                <Choice
                  label={label}
                  value={options[value[key] || ""] ? value[key] : undefined}
                  options={options}
                  disabled={pending > 0 || unsaved > 0}
                  onChange={(id) =>
                    setDraft({
                      value: { ...value, [key]: id },
                      base: draft?.base || structuredClone(saved),
                    })
                  }
                />
                {!options[value[key] || ""] && (
                  <p className="text-sm text-muted">请选择对应资料。</p>
                )}
              </div>
            ))}
          </div>
        </Dialog>
      )}
    </Card>
  );
}
