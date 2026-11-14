import { Choice, Field, Toggle } from "./components";
import { Tags } from "./ProfileWidgets";
import type { Profile } from "./model";
import schema from "../../../jobs_radar/profile.schema.json";
import options from "./profile-options.json";
export const boolChoices = { "": "未填写", true: "是", false: "否" };

// The Profile page groups its fields as 事实, 求职条件 and 答法; each section
// below edits the same fields it always did.
type SectionProps = { p: Profile; onChange: (p: Profile) => void };
type Group = "employmentData" | "applicationData";

// Writes one employment or application field; an undefined value clears it.
function setField(p: Profile, onChange: SectionProps["onChange"]) {
  return (group: Group, key: string, value: any) => {
    const app = p.applicationData || {};
    const data: Record<string, any> = { ...p[group], [key]: value };
    if (value === undefined) delete data[key];
    const next = { ...p, [group]: data };
    if (
      group === "employmentData" &&
      ["usSecurityClearanceStatus", "canObtainUsSecurityClearance"].includes(
        key,
      )
    ) {
      // Editing either independent fact retires the old ambiguous default.
      next.applicationData = {
        ...app,
        defaultAnswers: (app.defaultAnswers || []).filter(
          (v) => v !== "clearance",
        ),
      };
    }
    onChange(next);
  };
}

// 事实：身份、工作许可、担保、安全许可和需披露的关系人任职。
export function ProfileEligibility({ p, onChange }: SectionProps) {
  const emp = p.employmentData,
    app = p.applicationData || {};
  const set = setField(p, onChange);
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          label="签证或身份"
          value={app.visaStatus}
          options={{
            ...(app.visaStatus ? { [app.visaStatus]: app.visaStatus } : {}),
            "": "未填写",
            ...Object.fromEntries(
              schema.properties.applicationData.properties.visaStatus[
                "x-legacyEnum"
              ]
                .filter(Boolean)
                .map((v) => [
                  v,
                  (
                    {
                      "US citizen": "美国公民",
                      "Green card": "绿卡",
                      Other: "其他",
                    } as Record<string, string>
                  )[v] || v,
                ]),
            ),
          }}
          onChange={(v) => set("applicationData", "visaStatus", v)}
        />
        <Field
          label="年龄"
          type="number"
          value={emp.age}
          onChange={(v) => set("employmentData", "age", v ? Number(v) : "")}
        />
        {(
          [
            ["employmentData", "atLeast18", "已满 18 岁"],
            ["employmentData", "eligibilityUS", "目前有美国工作许可"],
            ["applicationData", "sponsorshipNow", "现在需要雇主担保"],
            ["applicationData", "sponsorshipFuture", "未来需要雇主担保"],
            ["applicationData", "hasRelatedPeopleAtWork", "存在需披露的关系人任职"],
          ] as const
        ).map(([group, key, label]) => (
          <Choice
            key={key}
            label={label}
            options={boolChoices}
            value={
              (p[group] as any)?.[key] === undefined
                ? ""
                : String((p[group] as any)?.[key])
            }
            onChange={(v) =>
              set(group, key, v === "" ? undefined : v === "true")
            }
          />
        ))}
      </div>
      <Tags
        label="国籍（国家名称）"
        value={emp.citizenships || []}
        onChange={(v) => set("employmentData", "citizenships", v)}
      />
      <h3 className="font-medium">美国安全许可</h3>
      <p className="text-sm text-muted">
        持有经历和能否取得分别填写；无法取得不代表从未持有。
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          label="持有状态"
          value={emp.usSecurityClearanceStatus}
          options={{
            "": "未确定",
            "Never held": "从未持有",
            "Previously held, no longer active": "曾经持有，目前已失效",
            "Currently active": "当前持有有效许可",
          }}
          onChange={(v) =>
            set("employmentData", "usSecurityClearanceStatus", v || undefined)
          }
        />
        <Choice
          label="能否取得"
          value={
            emp.canObtainUsSecurityClearance === undefined
              ? ""
              : String(emp.canObtainUsSecurityClearance)
          }
          options={{ "": "未确定", true: "可以取得", false: "无法取得" }}
          onChange={(v) =>
            set(
              "employmentData",
              "canObtainUsSecurityClearance",
              v === "" ? undefined : v === "true",
            )
          }
        />
      </div>
      {!emp.usSecurityClearanceStatus &&
        app.defaultAnswers?.includes("clearance") && (
          <p className="text-sm text-muted">
            旧设置为“安全许可：无”，没有明确历史。请选择持有状态以替换它。
          </p>
        )}
    </div>
  );
}

// 事实：已取得的学历和证书。
export function ProfileQualifications({ p, onChange }: SectionProps) {
  const app = p.applicationData || {};
  const set = setField(p, onChange);
  return (
    <section className="space-y-4">
      <h3 className="font-medium">学历与证书</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          label="已取得最高学历"
          value={app.highestCompletedEducation}
          options={{
            "": "未填写",
            none: "尚未取得学历",
            ...Object.fromEntries(options.degrees.map((v) => [v, v])),
          }}
          onChange={(v) =>
            set("applicationData", "highestCompletedEducation", v)
          }
        />
        <Choice
          label="证书或执照"
          value={app.certificationStatus}
          options={{ "": "未填写", none: "没有", listed: "有" }}
          onChange={(v) =>
            set("applicationData", "certificationStatus", v || undefined)
          }
        />
      </div>
      {app.certificationStatus === "listed" && (
        <Tags
          label="证书或执照名称"
          value={app.certifications || []}
          onChange={(v) => set("applicationData", "certifications", v)}
        />
      )}
    </section>
  );
}

// 事实：自愿披露的身份信息。
export function ProfileDisclosure({ p, onChange }: SectionProps) {
  const emp = p.employmentData,
    app = p.applicationData || {};
  const set = setField(p, onChange);
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {(
        [
          ["gender", "性别", options.genders],
          ["ethnicity", "族裔", options.ethnicities],
        ] as const
      ).map(([key, label, choices]) => (
        <Choice
          key={key}
          label={label}
          value={emp[key]}
          options={{
            "": "未填写",
            ...Object.fromEntries(choices.map((v) => [v, v])),
          }}
          onChange={(v) => set("employmentData", key, v)}
        />
      ))}
      <Choice
        label="本人服役情况"
        value={emp.militaryService}
        options={{
          "": "未填写",
          never: "从未服役",
          active: "现役",
          guard_reserve: "国民警卫队或预备役",
          veteran: "已退役",
        }}
        onChange={(v) =>
          set("employmentData", "militaryService", v || undefined)
        }
      />
      <Choice
        label="军人配偶"
        options={boolChoices}
        value={
          emp.militarySpouse === undefined ? "" : String(emp.militarySpouse)
        }
        onChange={(v) =>
          set(
            "employmentData",
            "militarySpouse",
            v === "" ? undefined : v === "true",
          )
        }
      />
      {[
        ["hispanicOrLatino", "西班牙裔或拉丁裔"],
        ["disability", "目前存在残疾"],
        ["veteran", "退伍军人"],
      ].map(([key, label]) => (
        <Choice
          key={key}
          label={label}
          options={{ ...boolChoices, undisclosed: "不披露" }}
          value={emp[key] === undefined ? "" : String(emp[key])}
          onChange={(v) =>
            set(
              "employmentData",
              key,
              v === "" ? undefined : v === "undisclosed" ? v : v === "true",
            )
          }
        />
      ))}
      <Choice
        label="性别认同与性取向"
        value={emp.identityDefaults}
        options={{
          "": "不设置",
          cis_heterosexual: "性别认同同性别、非跨性别、异性恋、非 LGBTQ+",
          undisclosed: "不披露",
        }}
        onChange={(v) => set("employmentData", "identityDefaults", v)}
      />
      <Field
        label="代词"
        value={app.pronouns}
        onChange={(v) => set("applicationData", "pronouns", v)}
      />
    </div>
  );
}

// 求职条件：地点、到岗、时长、薪资和面试安排。
export function ProfileConditions({ p, onChange }: SectionProps) {
  const app = p.applicationData || {};
  const set = (key: string, value: any) =>
    setField(p, onChange)("applicationData", key, value);
  return (
    <div className="space-y-5">
      <Tags
        label="首选工作地点（按优先顺序添加）"
        value={app.preferredLocations || []}
        onChange={(v) => set("preferredLocations", v)}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        {[
          ["willingToRelocate", "愿意搬迁"],
          ["willingToWorkOnsite", "愿意到办公室工作"],
          ["willingToTravel", "愿意出差或为面试出行"],
        ].map(([key, label]) => (
          <Choice
            key={key}
            label={label}
            value={
              (app as any)[key] === undefined ? "" : String((app as any)[key])
            }
            options={boolChoices}
            onChange={(v) => set(key, v === "" ? undefined : v === "true")}
          />
        ))}
        <Field
          label="最早到岗日期"
          type="date"
          value={app.earliestStartDate}
          onChange={(v) => set("earliestStartDate", v)}
        />
        <Field
          label="可工作至"
          type="date"
          value={app.availableUntil}
          onChange={(v) => set("availableUntil", v)}
        />
        <Choice
          label="每周可工作时长"
          value={app.weeklyHours}
          options={{
            "": "未填写",
            ...Object.fromEntries(
              [10, 15, 20, 25, 30, 35, 40].map((n) => [n, `${n} 小时`]),
            ),
          }}
          onChange={(v) => set("weeklyHours", v)}
        />
        <Choice
          label="薪资要求"
          value={app.salaryPreference}
          options={{
            "": "未填写",
            posted_range: "接受岗位公布范围",
            negotiable: "可协商",
            custom: "指定区间",
          }}
          onChange={(v) => {
            const next: Record<string, any> = { ...app, salaryPreference: v };
            if (v === "custom" && !next.salaryCurrency)
              next.salaryCurrency = "USD";
            onChange({ ...p, applicationData: next });
          }}
        />
        {app.salaryPreference === "custom" && (
          <>
            <Field
              label="货币代码"
              value={app.salaryCurrency}
              onChange={(v) => set("salaryCurrency", v.toUpperCase())}
            />
            {(
              [
                ["salaryBaseRange", "全职年基本工资"],
                ["salaryTotalRange", "全职年总包"],
                ["salaryHourlyRange", "实习时薪"],
              ] as const
            ).map(([key, label]) => (
              <Choice
                key={key}
                label={label}
                value={app[key]}
                options={{
                  "": "不填",
                  ...Object.fromEntries(
                    schema.properties.applicationData.properties[key].enum
                      .filter(Boolean)
                      .map((v: string) => [
                        v,
                        rangeLabel(v, key === "salaryHourlyRange"),
                      ]),
                  ),
                }}
                onChange={(v) => set(key, v || undefined)}
              />
            ))}
          </>
        )}
        <Field
          label="首选面试编程语言"
          value={app.interviewLanguage}
          onChange={(v) => set("interviewLanguage", v)}
        />
      </div>
    </div>
  );
}

// 答法：由你选择的固定答法，和资料缺答案时按类使用的默认答案。
export function ProfileAnswerChoices({ p, onChange }: SectionProps) {
  const app = p.applicationData || {};
  const set = (key: string, value: any) =>
    setField(p, onChange)("applicationData", key, value);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        这些选择会作为你的固定答法交给 AI，不需要另写说明。
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          label="经历题"
          value={app.experienceAnswers}
          options={{
            "": "未设置",
            facts: "按资料事实，资料没写的留给我",
            related: "课程、项目、实习等相关经历都算",
            positive: "一律正向（年限、证书、学历等硬性事实除外）",
          }}
          onChange={(v) => set("experienceAnswers", v || undefined)}
        />
        <Choice
          label="营销邮件和人才社区订阅"
          value={app.marketingConsent}
          options={{
            "": "未设置",
            yes: "订阅",
            no: "不订阅（不影响申请沟通和保留资料）",
          }}
          onChange={(v) => set("marketingConsent", v || undefined)}
        />
        <Choice
          label="首选联系方式"
          value={app.contactMethod}
          options={{ "": "未填写", email: "邮件", phone: "电话", text: "短信" }}
          onChange={(v) => set("contactMethod", v || undefined)}
        />
        <Field
          label="得知岗位的渠道"
          value={app.defaultSource}
          onChange={(v) => set("defaultSource", v)}
        />
      </div>
    </div>
  );
}

export function ProfileDefaultAnswers({ p, onChange }: SectionProps) {
  const app = p.applicationData || {};
  const set = setField(p, onChange);
  const labels: Record<string, string> = schema["x-defaultAnswers"];
  // The unrecorded-circumstances declaration states these categories; their own choices stay stored.
  const covered: string[] = schema["x-defaultAnswerCovers"].unrecorded;
  const enabled = (key: string) =>
    app.defaultAnswers?.includes(key as any) || false;
  const toggle = (key: string, description?: string) => (
    <div key={key}>
      <Toggle
        label={labels[key]}
        description={description}
        value={enabled(key)}
        onChange={(on) =>
          set(
            "applicationData",
            "defaultAnswers",
            on
              ? [...(app.defaultAnswers || []), key]
              : (app.defaultAnswers || []).filter((v) => v !== key),
          )
        }
      />
    </div>
  );
  return (
    <div className="border-t border-separator pt-5 space-y-3">
      <h3 className="font-medium">默认答案</h3>
      <p className="text-sm text-muted">
        启用的类别在资料和同题旧回答都没有答案时使用，可逐类关闭。
      </p>
      {toggle(
        "unrecorded",
        "问到我是否有某种特殊情况，而资料、备注和已存回答里都没有记录时，按“没有”回答。特殊情况指：在雇主处或与政府官员有亲属或其他关系、政府或军队任职、安全许可、限制性协议、法律或纪律记录、被辞退、制裁、利益冲突、内推，以及同类的其他情况。记录了的情况按记录回答；工作许可、担保、年龄、学历学位、经验和自我认定按各自的条目和设置回答。",
      )}
      <div className="space-y-3 border-l border-separator pl-4">
        {enabled("unrecorded") ? (
          <p className="text-sm text-muted">
            已包含这些单独的类别，它们原来的开关状态保留不变：
            {covered.map((key) => labels[key]).join("；")}
          </p>
        ) : (
          covered
            .filter((key) => key !== "clearance")
            .map((key) => toggle(key))
        )}
      </div>
      {Object.keys(labels)
        .filter((key) => key !== "unrecorded" && !covered.includes(key))
        .map((key) => toggle(key))}
    </div>
  );
}
function rangeLabel(value: string, hourly: boolean) {
  const [low, high] = value.replace("+", "").split("-").map(Number);
  const money = (n: number) => (hourly ? "$" + n : "$" + n / 1000 + "k");
  const unit = hourly ? "/小时" : "";
  return high
    ? money(low) + "–" + money(high).slice(1) + unit
    : money(low) + unit + " 以上";
}
