import { useEffect, useState } from "react";
import { Button, Card, Tabs } from "@heroui/react";
import { PageSpinner } from "../ListState";
import { tagLabel } from "./profile-choice";
import { store, useManagement } from "./store";
import { same, type Profile as ProfileData } from "./model";
import { Dialog, Field, Menu, download } from "./components";
import { ProfileFacts } from "./ProfileFacts";
import {
  ProfileAnswerChoices,
  ProfileConditions,
  ProfileDefaultAnswers,
  ProfileDisclosure,
} from "./ProfilePreferences";
import { ProfileNotes } from "./ProfileNotes";
import { ProfileAnswers } from "./ProfileAnswers";
export { NewProfile } from "./NewProfile";
export { SaveField } from "./ProfileWidgets";
const missingPaths = [
  "nameData.firstName",
  "nameData.lastName",
  "contactData.email",
  "contactData.phoneNumber",
  "addressData.country",
  "addressData.city",
  "employmentData.citizenships",
  "applicationData.visaStatus",
  "applicationData.sponsorshipNow",
  "applicationData.sponsorshipFuture",
  "applicationData.earliestStartDate",
];
export function missingProfileFields(p: ProfileData) {
  return missingPaths.filter((path) => {
    const [group, key] = path.split(".");
    const value = (p as any)[group]?.[key];
    return (
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && !value.length)
    );
  }).length;
}
export function Profile({ id }: { id: string }) {
  const { current, docs, profiles, pending, unsaved, draftDirty } =
    useManagement();
  const summary = profiles.find((p) => p.id === id);
  useEffect(() => {
    if (summary && current?.id !== id && !pending && !unsaved && !draftDirty)
      void store.selectProfile(id).catch(store.report);
  }, [id, summary, current?.id, pending, unsaved, draftDirty]);
  if (!summary)
    return (
      <div className="space-y-4">
        <p>这份资料不存在或已删除。</p>
        <Button
          onPress={() => {
            location.hash = "/profile";
          }}
        >
          返回资料列表
        </Button>
      </div>
    );
  if (current?.id !== id)
    return (
      <PageSpinner label="正在读取资料" />
    );
  return (
    <ProfileForm
      key={current.id}
      record={current}
      tag={summary.tag}
      responses={docs["jobsResponses:" + current.id]?.value || []}
      responsesRevision={docs["jobsResponses:" + current.id]?.revision}
      busy={pending > 0}
    />
  );
}

type ProfileRecord = NonNullable<ReturnType<typeof useManagement>["current"]>;

function useProfileDraft(record: ProfileRecord) {
  const [p, setP] = useState<ProfileData>(() =>
    structuredClone(record.profile),
  );
  const [base, setBase] = useState(record.profile);
  const dirty = !same(p, base);
  useEffect(() => {
    if (!dirty) {
      setP(structuredClone(record.profile));
      setBase(record.profile);
    }
  }, [record.last_sync]);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [dirty]);
  useEffect(() => {
    store.setDraftDirty(dirty);
    return () => store.setDraftDirty(false);
  }, [dirty]);
  const part = (key: keyof ProfileData, value: any) =>
    setP((old) => ({ ...old, [key]: value }));
  const save = async () => {
    try {
      await store.saveProfile(p, { ...record, profile: base });
      const saved = store.state.current!.profile;
      setBase(saved);
      setP(structuredClone(saved));
    } catch (e) {
      store.report(e);
    }
  };
  return { p, setP, base, dirty, part, save };
}

function ProfileForm({
  record,
  responses,
  responsesRevision,
  busy,
  tag,
}: {
  record: ProfileRecord;
  responses: any[];
  responsesRevision?: number;
  busy: boolean;
  tag: Parameters<typeof tagLabel>[0];
}) {
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const [name, setName] = useState("");
  const { profiles, unsaved } = useManagement();
  const { p, setP, base, dirty, part, save } = useProfileDraft(record);
  return (
    <div className="page-form space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-base font-semibold break-words">
            <a href="#/profile" className="text-muted font-normal">
              资料
            </a>
            {" / "}
            {p.profileName}（{tagLabel(tag)}）
          </h1>
          <p className="text-sm text-muted mt-1">
            常用资料还有 {missingProfileFields(p)} 项未填写
          </p>
        </div>
        <Menu
          label="更多"
          items={[
            {
              id: "new",
              label: "新建资料",
              disabled: dirty || busy || unsaved > 0,
              action: () => {
                location.hash = "/profile/new";
              },
            },
            {
              id: "rename",
              label: "重命名",
              disabled: dirty || busy || unsaved > 0,
              action: () => {
                setName(p.profileName);
                setDialog("rename");
              },
            },
            {
              id: "delete",
              label: "删除资料",
              danger: true,
              disabled: dirty || busy || unsaved > 0 || profiles.length < 2,
              action: () => setDialog("delete"),
            },
            {
              id: "export",
              label: "导出资料",
              action: () =>
                download(
                  "profile.json",
                  JSON.stringify(p, null, 2),
                  "application/json",
                ),
            },
            {
              id: "responses",
              label: "导出答过的题",
              action: () =>
                download(
                  "saved-responses.json",
                  JSON.stringify(responses, null, 2),
                  "application/json",
                ),
            },
          ]}
        />
      </div>
      <Tabs defaultSelectedKey="facts">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 bg-background py-3">
          <Tabs.ListContainer className="w-fit max-w-full">
            <Tabs.List aria-label="资料分区">
              {[
                ["facts", "事实"],
                ["conditions", "求职条件"],
                ["answering", "答法"],
                ["notes", "备注"],
                ["answers", "答过的题"],
              ].map(([id, label]) => (
                <Tabs.Tab key={id} id={id} className="whitespace-nowrap">
                  {label}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
          {dirty && (
            <Button
              size="sm"
              className="ml-auto"
              isPending={busy}
              onPress={save}
            >
              保存更改
            </Button>
          )}
        </div>
        {/* 事实 are what is true of the person; 求职条件 what they want; 答法
            how they choose to answer. Only the grouping changed, not a field. */}
        <Tabs.Panel
          id="facts"
          shouldForceMount
          className="data-[inert=true]:hidden"
        >
          <div className="space-y-6">
            <ProfileFacts p={p} setP={setP} part={part} base={base} savedProfile={record.profile} />
            <Card id="disclosure">
              <Card.Header>
                <Card.Title>自愿披露</Card.Title>
              </Card.Header>
              <Card.Content className="gap-5">
                <ProfileDisclosure p={p} onChange={setP} />
              </Card.Content>
            </Card>
          </div>
        </Tabs.Panel>
        <Tabs.Panel
          id="conditions"
          shouldForceMount
          className="data-[inert=true]:hidden"
        >
          <Card id="conditions">
            <Card.Content>
              <ProfileConditions p={p} onChange={setP} />
            </Card.Content>
          </Card>
        </Tabs.Panel>
        <Tabs.Panel
          id="answering"
          shouldForceMount
          className="data-[inert=true]:hidden"
        >
          <Card id="answering">
            <Card.Content className="gap-5">
              <ProfileAnswerChoices p={p} onChange={setP} />
              <ProfileDefaultAnswers p={p} onChange={setP} />
            </Card.Content>
          </Card>
        </Tabs.Panel>
        <Tabs.Panel
          id="notes"
          shouldForceMount
          className="data-[inert=true]:hidden"
        >
          <Card id="notes">
            <Card.Content>
              <ProfileNotes p={p} onChange={setP} />
            </Card.Content>
          </Card>
        </Tabs.Panel>
        {/* Read from the service only when opened. */}
        <Tabs.Panel id="answers">
          <Card id="answers">
            <Card.Content>
              <ProfileAnswers
                profileId={record.id}
                revision={responsesRevision}
              />
            </Card.Content>
          </Card>
        </Tabs.Panel>
      </Tabs>
      {dialog === "rename" && (
        <Dialog
          title="重命名资料"
          onClose={() => setDialog(null)}
          onSave={async () => {
            if (!name.trim()) throw Error("请填写资料名称");
            await store.saveProfile({ ...p, profileName: name.trim() }, record);
          }}
        >
          <Field label="资料名称" value={name} onChange={setName} required />
        </Dialog>
      )}
      {dialog === "delete" && (
        <Dialog
          title="删除资料"
          danger
          saveLabel="删除资料"
          onClose={() => setDialog(null)}
          onSave={async () => {
            await store.deleteProfile(record.id);
            location.hash = "/profile";
          }}
        >
          <p>
            删除“{p.profileName}
            ”后，同标签的下一份资料成为默认。已有投递记录会保留。
          </p>
        </Dialog>
      )}
      {dirty && (
        <div className="flex justify-end gap-3">
          <Button
            variant="secondary"
            isDisabled={busy}
            onPress={() => {
              setP(structuredClone(base));
            }}
          >
            撤销未保存更改
          </Button>
          <Button isPending={busy} onPress={save}>
            保存更改
          </Button>
        </div>
      )}
    </div>
  );
}
