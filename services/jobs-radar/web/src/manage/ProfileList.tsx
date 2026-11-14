import { useEffect, useState } from "react";
import { Alert, Button, Card, Chip } from "@heroui/react";
import { act, Choice, Dialog, Field, Menu } from "./components";
import { tagLabel } from "./profile-choice";
import { store, useManagement } from "./store";
import type { ProfileSummary } from "./model";

type TagMigration = {
  migratedAt: number | null;
  bothKinds: { id: string; profileName: string }[];
};
const MIGRATION_SEEN = "jobs-tag-migration-seen";
// The tag migration kept a Profile that served both kinds as 全职 only; say so
// once (per browser) while no Profile is tagged 实习.
function TagMigrationNotice() {
  const [migration, setMigration] = useState<TagMigration | null>(null),
    [seen, setSeen] = useState(() => {
      try {
        return localStorage.getItem(MIGRATION_SEEN) || "";
      } catch {
        return "";
      }
    });
  useEffect(() => {
    void store
      .profileAPI("/tag-migration")
      .then((value: TagMigration) =>
        setMigration(Array.isArray(value?.bothKinds) ? value : null),
      )
      .catch(() => {});
  }, []);
  const names = migration?.bothKinds.map((p) => `“${p.profileName}”`) || [];
  const mark = String(migration?.migratedAt ?? "");
  if (!names.length || seen === mark) return null;
  return (
    <Alert status="warning">
      <Alert.Content>
        <Alert.Description>
          实习岗位原来用的是{names.join("、")}，现在它只标为全职，实习岗位没有可用的资料。可以新建实习资料，或把它改标为实习。
        </Alert.Description>
      </Alert.Content>
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          try {
            localStorage.setItem(MIGRATION_SEEN, mark);
          } catch {
            /* Shown again next time. */
          }
          setSeen(mark);
        }}
      >
        知道了
      </Button>
    </Alert>
  );
}
// #/profile: every Profile with its tag, default mark and resume file.
export function ProfileList() {
  const { profiles, pending, unsaved } = useManagement();
  const [dialog, setDialog] = useState<{
    type: "rename" | "tag" | "delete";
    profile: ProfileSummary;
  } | null>(null);
  const [value, setValue] = useState("");
  const busy = pending > 0 || unsaved > 0;
  const open = (profile: ProfileSummary) => {
    location.hash = "/profile/" + encodeURIComponent(profile.id);
  };
  const close = () => setDialog(null);
  useEffect(() => {
    void store.refreshProfiles().catch(store.report);
  }, []);
  return (
    <div className="page-narrow space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-base font-semibold">资料</h1>
        <Button
          size="sm"
          isDisabled={busy}
          onPress={() => {
            location.hash = "/profile/new";
          }}
        >
          新建资料
        </Button>
      </div>
      <p className="text-sm text-muted">
        全职岗位用全职标签的默认资料，实习岗位用实习的默认资料。
      </p>
      <TagMigrationNotice />
      <Card className="p-0">
        <Card.Content>
          <ul aria-label="资料列表" className="divide-y divide-separator">
            {profiles.map((profile) => (
              <li
                key={profile.id}
                className="profile-row flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3"
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-w-0 max-w-full justify-start px-0 font-medium"
                  onPress={() => open(profile)}
                  aria-label={`打开资料：${profile.profileName}`}
                >
                  <span className="truncate">{profile.profileName}</span>
                </Button>
                <Chip
                  size="sm"
                  variant="soft"
                  color={profile.tag ? "default" : "warning"}
                >
                  <Chip.Label>{tagLabel(profile.tag)}</Chip.Label>
                </Chip>
                {profile.isDefault && (
                  <Chip size="sm" variant="soft" color="accent">
                    <Chip.Label>默认</Chip.Label>
                  </Chip>
                )}
                <span
                  className="profile-row__resume min-w-0 flex-1 truncate text-sm text-muted"
                  title={profile.resumeFileName || ""}
                >
                  {profile.resumeFileName || "未上传简历"}
                </span>
                <Menu
                  ariaLabel={`${profile.profileName}的操作`}
                  items={[
                    { id: "open", label: "打开", action: () => open(profile) },
                    {
                      id: "rename",
                      label: "重命名",
                      disabled: busy,
                      action: () => {
                        setValue(profile.profileName);
                        setDialog({ type: "rename", profile });
                      },
                    },
                    {
                      id: "tag",
                      label: "改标签",
                      disabled: busy,
                      action: () => {
                        setValue(profile.tag || "none");
                        setDialog({ type: "tag", profile });
                      },
                    },
                    {
                      id: "default",
                      label: "设为默认",
                      disabled: busy || !profile.tag || profile.isDefault,
                      action: () =>
                        act(store.setProfileMeta(profile.id, { default: true })),
                    },
                    {
                      id: "delete",
                      label: "删除",
                      danger: true,
                      disabled: busy || profiles.length < 2,
                      action: () => setDialog({ type: "delete", profile }),
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Card.Content>
      </Card>
      {dialog?.type === "rename" && (
        <Dialog
          title="重命名资料"
          onClose={close}
          onSave={async () => {
            if (!value.trim()) throw Error("请填写资料名称");
            await store.renameProfile(dialog.profile.id, value.trim());
          }}
        >
          <Field label="资料名称" value={value} onChange={setValue} required />
          <p className="text-sm text-muted">已有投递记录保留原来的名称。</p>
        </Dialog>
      )}
      {dialog?.type === "tag" && (
        <Dialog
          title="改标签"
          onClose={close}
          onSave={async () => {
            const tag = value === "newgrad" || value === "internship" ? value : null;
            if (tag !== dialog.profile.tag)
              await store.setProfileMeta(dialog.profile.id, { tag });
          }}
        >
          <Choice
            label={`“${dialog.profile.profileName}”用于`}
            value={value}
            onChange={setValue}
            options={{ newgrad: "全职", internship: "实习", none: "未设标签" }}
          />
          <p className="text-sm text-muted">
            未设标签的资料不会被自动选用，可以在插件侧栏手动选择。
            {dialog.profile.isDefault &&
              "它现在是默认资料；改标签后，原标签里最早的一份资料成为默认。"}
          </p>
        </Dialog>
      )}
      {dialog?.type === "delete" && (
        <Dialog
          title="删除资料"
          danger
          saveLabel="删除资料"
          onClose={close}
          onSave={() => store.deleteProfile(dialog.profile.id)}
        >
          <p>
            删除“{dialog.profile.profileName}
            ”后，同标签的下一份资料成为默认。已有投递记录会保留。
          </p>
        </Dialog>
      )}
    </div>
  );
}
