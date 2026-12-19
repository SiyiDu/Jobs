import { useEffect, useState } from "react";
import { Button, Card, Tabs } from "@heroui/react";
import { PageSpinner } from "../ListState";
import { tagLabel } from "./profile-choice";
import { store, useManagement } from "./store";
import {
  blankEducation,
  blankJob,
  same,
  type Profile as ProfileData,
} from "./model";
import { Choice, Dialog, Field, Menu, Upload, Toggle, download } from "./components";
import { Tags } from "./ProfileWidgets";
import { HistoryFields, readPdf } from "./ProfileEditors";
import {
  ProfileAnswerChoices,
  ProfileConditions,
  ProfileDefaultAnswers,
  ProfileDisclosure,
  ProfileEligibility,
  ProfileQualifications,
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
function ProfileForm({
  record,
  responses,
  responsesRevision,
  busy,
  tag,
}: {
  record: NonNullable<ReturnType<typeof useManagement>["current"]>;
  responses: any[];
  responsesRevision?: number;
  busy: boolean;
  tag: Parameters<typeof tagLabel>[0];
}) {
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const [name, setName] = useState("");
  const { profiles, unsaved } = useManagement();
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
  const textGroup = (
    group: "nameData" | "contactData" | "addressData" | "websiteData",
    fields: Record<string, string>,
  ) => (
    <div className="grid gap-4 sm:grid-cols-2">
      {Object.entries(fields).map(([key, label]) => (
        <Field
          key={key}
          label={label}
          value={(p[group] as any)[key]}
          onChange={(v) => part(group, { ...p[group], [key]: v })}
        />
      ))}
    </div>
  );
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
            <Card id="personal">
              <Card.Header>
                <Card.Title>姓名与联系方式</Card.Title>
              </Card.Header>
              <Card.Content className="gap-5">
                {textGroup("nameData", {
                  firstName: "名",
                  middleName: "中间名",
                  lastName: "姓",
                  prefix: "称谓",
                  suffix: "姓名后缀",
                  preferredFirstName: "常用名",
                  preferredMiddleName: "常用中间名",
                  preferredLastName: "常用姓",
                  nativeName: "母语姓名（如中文名）",
                })}
                <Toggle
                  label="使用常用名"
                  value={!!p.nameData.preferredName}
                  onChange={(v) =>
                    part("nameData", { ...p.nameData, preferredName: v })
                  }
                />
                {textGroup("contactData", {
                  email: "邮箱",
                  phoneCountryCode: "电话国家代码",
                  phoneNumber: "电话",
                })}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Choice
                    label="电话类型"
                    value={p.contactData.phoneDeviceType}
                    options={{ "": "未填写", Mobile: "手机", Home: "家庭电话", Work: "工作电话" }}
                    onChange={(v) =>
                      part("contactData", { ...p.contactData, phoneDeviceType: v })
                    }
                  />
                </div>
                {textGroup("addressData", {
                  line1: "街道地址",
                  line2: "公寓或门牌补充",
                  city: "城市",
                  state: "州或省",
                  postalCode: "邮编",
                  country: "国家",
                })}
              </Card.Content>
            </Card>
            <Card id="eligibility">
              <Card.Header>
                <Card.Title>身份与工作许可</Card.Title>
              </Card.Header>
              <Card.Content className="gap-5">
                <ProfileEligibility p={p} onChange={setP} />
              </Card.Content>
            </Card>
            <Card id="experience">
              <Card.Header>
                <Card.Title>经历</Card.Title>
              </Card.Header>
              <Card.Content className="gap-6">
                {(["jobData", "educationData"] as const).map((kind) => (
                  <section key={kind} className="space-y-4">
                    <div className="flex justify-between">
                      <h3 className="font-medium">
                        {kind === "jobData" ? "工作经历" : "教育经历"}
                      </h3>
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() =>
                          part(kind, [
                            ...p[kind],
                            structuredClone(
                              kind === "jobData" ? blankJob : blankEducation,
                            ),
                          ])
                        }
                      >
                        添加
                      </Button>
                    </div>
                    {p[kind].map((item, i) => (
                      <div
                        key={i}
                        className="border-b border-separator pb-4 space-y-2"
                      >
                        <HistoryFields
                          kind={kind}
                          item={item}
                          onChange={(v) =>
                            part(
                              kind,
                              p[kind].map((old, n) => (n === i ? v : old)),
                            )
                          }
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          onPress={() =>
                            part(
                              kind,
                              p[kind].filter((_, n) => n !== i),
                            )
                          }
                        >
                          移除这条经历
                        </Button>
                      </div>
                    ))}
                  </section>
                ))}
                <ProfileQualifications p={p} onChange={setP} />
                <section className="space-y-4">
                  <div className="flex justify-between">
                    <h3 className="font-medium">项目经历</h3>
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() =>
                        part("projectData", [
                          ...(p.projectData || []),
                          {
                            name: "",
                            link: "",
                            startDate: "",
                            endDate: "",
                            description: "",
                          },
                        ])
                      }
                    >
                      添加项目
                    </Button>
                  </div>
                  {(p.projectData || []).map((project, i) => (
                    <div
                      key={i}
                      className="grid gap-4 sm:grid-cols-2 border-b border-separator pb-4"
                    >
                      {Object.entries({
                        name: "名称",
                        link: "链接",
                        startDate: "开始月份",
                        endDate: "结束月份",
                        description: "描述",
                      }).map(([key, label]) => (
                        <div
                          key={key}
                          className={
                            key === "description" ? "sm:col-span-2" : "min-w-0"
                          }
                        >
                          <Field
                            label={label}
                            type={key.endsWith("Date") ? "month" : "text"}
                            multiline={key === "description"}
                            value={(project as any)[key]}
                            onChange={(v) =>
                              part(
                                "projectData",
                                p.projectData!.map((old, n) =>
                                  n === i ? { ...old, [key]: v } : old,
                                ),
                              )
                            }
                          />
                        </div>
                      ))}
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() =>
                          part(
                            "projectData",
                            p.projectData!.filter((_, n) => n !== i),
                          )
                        }
                      >
                        移除项目
                      </Button>
                    </div>
                  ))}
                </section>
                <Tags
                  label="技能"
                  value={p.skillsData || []}
                  onChange={(v) => part("skillsData", v)}
                  limit={25}
                />
                <section className="space-y-3">
                  <h3 className="font-medium">语言</h3>
                  {p.languageData.map((item, i) => (
                    <div className="grid grid-cols-2 items-end gap-4" key={i}>
                      <Field
                        label="语言"
                        value={item.language}
                        onChange={(v) =>
                          part(
                            "languageData",
                            p.languageData.map((old, n) =>
                              n === i ? { ...old, language: v } : old,
                            ),
                          )
                        }
                      />
                      <Field
                        label="熟练程度"
                        value={item.proficiency}
                        onChange={(v) =>
                          part(
                            "languageData",
                            p.languageData.map((old, n) =>
                              n === i ? { ...old, proficiency: v } : old,
                            ),
                          )
                        }
                      />
                      <Toggle
                        label="流利"
                        value={!!item.fluent}
                        onChange={(v) =>
                          part(
                            "languageData",
                            p.languageData.map((old, n) =>
                              n === i ? { ...old, fluent: v } : old,
                            ),
                          )
                        }
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() =>
                          part(
                            "languageData",
                            p.languageData.filter((_, n) => n !== i),
                          )
                        }
                      >
                        移除
                      </Button>
                    </div>
                  ))}
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() =>
                      part("languageData", [
                        ...p.languageData,
                        { language: "", proficiency: "" },
                      ])
                    }
                  >
                    添加语言
                  </Button>
                </section>
              </Card.Content>
            </Card>
            <Card id="links">
              <Card.Header>
                <Card.Title>链接与附件</Card.Title>
              </Card.Header>
              <Card.Content className="gap-6">
                {textGroup("websiteData", {
                  linkedin: "LinkedIn",
                  github: "GitHub",
                  portfolio: "作品集",
                })}
                <Tags
                  label="其他链接"
                  value={p.websiteData.websites || []}
                  onChange={(v) =>
                    part("websiteData", { ...p.websiteData, websites: v })
                  }
                />
                {(["resumeData", "transcriptData"] as const).map((key) => {
                  const resume = key === "resumeData";
                  const label = resume ? "简历" : "成绩单";
                  const saved = record.profile[key];
                  const bytes = resume
                    ? record.profile.resumeData.resumeBase64
                    : record.profile.transcriptData?.transcriptBase64;
                  const changed = !same(p[key], base[key]);
                  return (
                    <section key={key} className="space-y-2" aria-label={label}>
                      <h3 className="font-medium">{label}</h3>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 break-all text-sm text-muted">
                          {saved?.fileName || "未上传"}
                        </p>
                        {saved?.fileName && bytes && (
                          <Button
                            variant="tertiary"
                            size="sm"
                            onPress={() => {
                              try {
                                const data = Uint8Array.from(atob(bytes), (byte) => byte.charCodeAt(0));
                                download(saved.fileName!, new Blob([data], { type: "application/pdf" }));
                              } catch {
                                store.report(Error("无法下载已保存的 PDF " + label));
                              }
                            }}
                          >
                            {resume ? "下载 PDF" : "下载成绩单 PDF"}
                          </Button>
                        )}
                        {!resume && p.transcriptData?.fileName && (
                          <Button variant="ghost" size="sm" onPress={() => part(key, {})}>
                            移除成绩单
                          </Button>
                        )}
                      </div>
                      {changed && !p[key]?.fileName && (
                        <p className="text-sm text-muted">保存更改后将移除{label}</p>
                      )}
                      <Upload
                        key={p[key]?.dateUploaded || "empty"}
                        label={`上传${label} PDF（最大 1 MB）`}
                        accept=".pdf"
                        onFile={async (f) => {
                          const { data, ...metadata } = await readPdf(f, label);
                          part(key, { ...metadata, [resume ? "resumeBase64" : "transcriptBase64"]: data });
                        }}
                      />
                      {changed && p[key]?.fileName && (
                        <p className="break-all text-sm text-muted">待保存 · {p[key]?.fileName}</p>
                      )}
                    </section>
                  );
                })}
              </Card.Content>
            </Card>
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
