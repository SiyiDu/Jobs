import { Button, Card } from "@heroui/react";
import { store } from "./store";
import { blankEducation, blankJob, same, type Profile as ProfileData } from "./model";
import { Choice, Field, Upload, Toggle, download } from "./components";
import { Tags } from "./ProfileWidgets";
import { HistoryFields, readPdf } from "./ProfileEditors";
import { ProfileEligibility, ProfileQualifications } from "./ProfilePreferences";
import type { Dispatch, SetStateAction } from "react";

type Editor = {
  p: ProfileData;
  setP: Dispatch<SetStateAction<ProfileData>>;
  part: (key: keyof ProfileData, value: any) => void;
};

function Experience({ p, setP, part }: Editor) {
  return (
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
  );
}

export function ProfileFacts({
  p, setP, part, base, savedProfile,
}: Editor & { base: ProfileData; savedProfile: ProfileData }) {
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
  return (
    <>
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
      <Experience p={p} setP={setP} part={part} />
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
            const saved = savedProfile[key];
            const bytes = resume
              ? savedProfile.resumeData.resumeBase64
              : savedProfile.transcriptData?.transcriptBase64;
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
    </>
  );
}
