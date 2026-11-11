import { Field } from "./components";
import type { Profile } from "./model";
import schema from "../../../jobs_radar/profile.schema.json";

const sections: Record<string, string> = schema["x-noteSections"];
const application = schema.properties.applicationData.properties;
const hints: Record<string, string> = {
  circumstances:
    "例如：亲属在某家公司或政府部门任职、持有的安全许可、仍然有效的竞业协议。没有就留空。",
  identity: "例如：姓名的写法和用法、自我认定题需要补充的事实。",
  authorization: "例如：身份和工作许可的起止时间、换雇主或地点的限制。",
  experience: "例如：经历条目里没写的职责、技术和成果。",
  education: "例如：成绩和换算、在读安排、课程和荣誉。",
  preferences: "例如：到岗时间、地点、出差和班次方面的补充。",
  other: "还没归类的备注。原来的整块备注保留在这里，可以剪切到上面对应的模块。",
};
// The unsorted section is the earlier single notes field; the others live under notes.
export function ProfileNotes({
  p,
  onChange,
}: {
  p: Profile;
  onChange: (p: Profile) => void;
}) {
  const app = p.applicationData || {};
  const notes: Record<string, string> = app.notes || {};
  const set = (key: string, text: string) => {
    const data: Record<string, any> = { ...app };
    if (key === "other") {
      if (text) data.aiNotes = text;
      else delete data.aiNotes;
    } else {
      const next = { ...notes, [key]: text };
      if (!text) delete next[key];
      if (Object.keys(next).length) data.notes = next;
      else delete data.notes;
    }
    onChange({ ...p, applicationData: data });
  };
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        备注只写事实，按模块填写；填了的模块会连同标题一起交给
        AI。固定的答法在“个人”和“偏好”里用选项设置。
      </p>
      {Object.entries(sections).map(([key, label]) => (
        <Field
          key={key}
          label={label}
          multiline
          maxLength={
            key === "other"
              ? application.aiNotes.maxLength
              : application.notes.properties.circumstances.maxLength
          }
          description={hints[key]}
          value={key === "other" ? app.aiNotes : notes[key]}
          onChange={(v) => set(key, v)}
        />
      ))}
    </div>
  );
}
