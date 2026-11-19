import { useEffect, useState } from "react";
import { Button, Chip } from "@heroui/react";
import { ListState, PageSpinner } from "../ListState";
import { store } from "./store";
import { act, Dialog, Field, Menu } from "./components";

type Scope = "job" | "company" | "global";
export type SavedAnswer = {
  key: string;
  editable: boolean;
  question: string;
  response: string;
  questionZh?: string;
  options?: string[];
  scope: Scope | null;
  origin: string;
  via: string;
  capturedAt: string;
  jobKey: string;
  companyKey: string;
  job?: { title?: string; company?: string; url?: string } | null;
  reuse: {
    direct: boolean;
    reasons: string[];
    // Where a directly reusable answer still is not reused.
    limits?: string[];
    country?: string;
  };
};
type Listing = { revision: number; answerSince: string; rows: SavedAnswer[] };

export const scopeLabels: Record<Scope | "none", string> = {
  job: "仅本岗位",
  company: "本公司",
  global: "所有公司",
  none: "仅原岗位（未标范围）",
};
const sourceLabels: Record<string, string> = {
  page: "网页上填写",
  review: "补答卡片",
  generated: "生成回答",
  website: "网站上修改",
  "owner-message": "留言说明",
  agent: "AI 代填",
  legacy: "旧记录",
};
// Why the answer service would not fill this answer in directly now; the
// codes come from the service's own reuse rules.
export const reuseReasons: Record<string, string> = {
  profile_changed: "资料更新过，下次会核对变动是否影响本题",
  job_only: "只在原岗位直接沿用",
  no_company: "认不出公司，只作参考",
  not_person: "不是你亲自确认的，只作参考",
  missing_context: "没有记录确认时间，只作参考",
  context_mismatch: "岗位记录不一致，只作参考",
  invalid_record: "记录不完整，只作参考",
};
// Where an answer that is otherwise reused directly is still not reused.
export function reuseLimits(row: SavedAnswer) {
  const limits = row.reuse.limits || [],
    country = row.reuse.country || "";
  return [
    // One country rule for every scope (answer_context.applies).
    ...(limits.includes("country_bound") && country
      ? [`只在${country}或未写明国家的表格沿用`]
      : []),
    ...(limits.includes("options_bound") ? ["选项不同的表格不沿用"] : []),
  ];
}
const time = (value: string) => {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime())
    ? date.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })
    : "未记录时间";
};
function place(row: SavedAnswer) {
  const known = [row.job?.title, row.job?.company].filter(Boolean).join(" · ");
  if (known) return known;
  try {
    const [host] = JSON.parse(row.jobKey);
    if (typeof host === "string" && host) return host;
  } catch {
    /* No job recorded. */
  }
  return "未记录岗位";
}
// 答过的题: the person's saved answers for this Profile, how far each one
// reaches and whether it would be filled in directly now.
export function ProfileAnswers({
  profileId,
  revision,
}: {
  profileId: string;
  revision?: number;
}) {
  const path = "/" + encodeURIComponent(profileId) + "/saved-answers";
  const [listing, setListing] = useState<Listing | null>(null),
    [error, setError] = useState(""),
    [dialog, setDialog] = useState<{
      kind: "edit" | "delete";
      row: SavedAnswer;
    } | null>(null),
    [text, setText] = useState("");
  const load = async () => {
    try {
      setListing(await store.profileAPI(path));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    void load();
  }, [profileId, revision]);
  const change = async (
    row: SavedAnswer,
    method: "PATCH" | "DELETE",
    body: Record<string, unknown> = {},
  ) => {
    try {
      const result = await store.profileAPI(
        path + "/" + encodeURIComponent(row.key),
        method,
        { expected_revision: listing!.revision, ...body },
      );
      setListing(result);
      // The extension mirrors saved answers; its bridge fetches this now.
      window.postMessage({ type: "jobs:website-saved" }, location.origin);
      void store.refresh();
    } catch (e) {
      void load();
      throw e;
    }
  };
  if (error && !listing)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
        <Button size="sm" variant="secondary" onPress={() => void load()}>
          重新读取
        </Button>
      </div>
    );
  if (!listing)
    return (
      <PageSpinner label="正在读取答过的题" />
    );
  const rows = [...listing.rows].sort((a, b) =>
    b.capturedAt.localeCompare(a.capturedAt),
  );
  if (!rows.length)
    return (
      <ListState
        title="还没有答过的题"
        hint="在投递页面上确认过的回答会出现在这里。"
      />
    );
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        共 {rows.length} 道题。在 {time(listing.answerSince)}{" "}
        之前确认的回答，只有相关资料变动时才需要再确认。
      </p>
      <ul className="divide-y divide-separator" aria-label="答过的题">
        {rows.map((row, index) => (
          <li
            key={row.key || "row-" + index}
            className="py-3 space-y-2"
            data-saved-answer={row.key}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <p className="font-medium break-words">
                  {row.questionZh || row.question || "（没有题目）"}
                </p>
                <p className="text-sm break-words whitespace-pre-wrap">
                  {row.response}
                </p>
              </div>
              <Menu
                ariaLabel={`${row.questionZh || row.question || "这道题"}的操作`}
                items={[
                  ...(["job", "company", "global"] as const).map((scope) => ({
                    id: scope,
                    label: "改为" + scopeLabels[scope],
                    disabled:
                      !row.editable ||
                      row.scope === scope ||
                      (scope === "job" && !row.jobKey) ||
                      (scope === "company" && !row.companyKey),
                    action: () => act(change(row, "PATCH", { scope })),
                  })),
                  {
                    id: "edit",
                    label: "修改回答",
                    disabled: !row.editable,
                    action: () => {
                      setText(row.response);
                      setDialog({ kind: "edit", row });
                    },
                  },
                  {
                    id: "delete",
                    label: "删除",
                    danger: true,
                    disabled: !row.editable,
                    action: () => setDialog({ kind: "delete", row }),
                  },
                ]}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <Chip
                size="sm"
                variant="soft"
                color={row.scope === "global" ? "accent" : "default"}
              >
                <Chip.Label>{scopeLabels[row.scope || "none"]}</Chip.Label>
              </Chip>
              <Chip size="sm" variant="soft">
                <Chip.Label>
                  {sourceLabels[row.via] || sourceLabels.legacy}
                </Chip.Label>
              </Chip>
              <span>{time(row.capturedAt)}</span>
              <span className="break-all">{place(row)}</span>
            </div>
            <p className="text-xs text-muted">
              {row.reuse.direct
                ? ["遇到同一道题会直接沿用", ...reuseLimits(row)].join("；")
                : row.reuse.reasons
                    .map(
                      (code) =>
                        reuseReasons[code] || reuseReasons.invalid_record,
                    )
                    .join("；")}
              {!row.editable && "。这道题有重复记录，暂不能修改"}
            </p>
          </li>
        ))}
      </ul>
      {dialog?.kind === "edit" && (
        <Dialog
          title="修改回答"
          onClose={() => setDialog(null)}
          onSave={async () => {
            if (!text.trim()) throw Error("请填写回答");
            await change(dialog.row, "PATCH", { response: text });
          }}
        >
          <p className="text-sm break-words">
            {dialog.row.questionZh || dialog.row.question}
          </p>
          <Field
            label="回答"
            value={text}
            onChange={setText}
            multiline
            required
            description={
              dialog.row.options?.length
                ? "可选：" + dialog.row.options.join(" / ")
                : undefined
            }
          />
        </Dialog>
      )}
      {dialog?.kind === "delete" && (
        <Dialog
          title="删除这条回答"
          danger
          saveLabel="删除"
          onClose={() => setDialog(null)}
          onSave={() => change(dialog.row, "DELETE")}
        >
          <p className="text-sm break-words">
            删除“{dialog.row.questionZh || dialog.row.question}
            ”的回答后，下次遇到这道题会重新作答。
          </p>
        </Dialog>
      )}
    </div>
  );
}
