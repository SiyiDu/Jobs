import { CLIENT_PROTOCOL_HEADERS } from "./client-protocol";
export type Evidence = { url: string; quote: string; observed_at: string };
export type Job = {
  progress?: {
    stage: string;
    received_at: number;
    summary: string;
    email_url: string;
  } | null;
  role_family: string;
  role_basis: string;
  id: string;
  company: string;
  title: string;
  locations: string[];
  sources: string[];
  apply_url: string | null;
  source_url: string | null;
  posted_at: number | null;
  added_at: number;
  status: string;
  can_undo_submission: boolean;
  active: boolean;
  application_version: number;
  review_version: number;
  fingerprint: string;
  screening: string;
  tier: 1 | 2 | 3;
  development_scope: "general" | "specialized" | "adjacent" | "other" | "unknown";
  hiring_scope: "pooled" | "team" | "unknown";
  rank_reason: string;
  work_quote?: string;
  analysis: string;
  retry_after?: number | null;
  tier_reasons: { label: string; quote: string }[];
  company_direction: null | {
    direction: string | null;
    label: string;
    target: boolean;
    ai: boolean;
    set_by: "owner" | "model";
  };
  company_recent_applications: number;
  company_h1b: null | {
    employer: string | null;
    new_hires: number;
    approvals: number;
    years: [number, number];
  };
  salary: { min: number | null; max: number | null; period: string } | null;
  review: null | {
    reason: string;
    detail: string;
    reviewed_at: number | null;
    manual_keep: number;
    evidence: Evidence[];
  };
};
// The rule behind each deletion, named by the reason code stored with it.
// Short enough for the list column; the stored detail explains the case.
const removalLabels = new Map([
  ["manual", "手动删除"],
  ["phd", "仅限博士"],
  ["data_analyst", "Data Analyst"],
  ["data_science", "Data Science"],
  ["non_us_only", "仅限美国以外"],
  ["no_sponsorship", "不提供担保"],
  ["citizenship", "要求公民身份"],
  ["clearance", "要求安全许可"],
  ["off_target_role", "非目标岗位"],
  ["DNE", "页面不存在"],
  ["job_closed", "岗位已关闭"],
  ["applications_closed", "停止接收申请"],
]);
export const removalLabel = (reason: string | null | undefined) =>
  removalLabels.get(reason || "") || "其他规则";
export type UndoTarget = { id: string; version: number };
export type Listing = {
  jobs: Job[];
  application_counts: Record<string, number>;
  total: number;
  source_health: { last_success: number; stale: boolean }[];
};
export type Filters = {
  exclude_companies: string;
  text: string;
  added_date: string;
  page: number;
};
export const names: Record<string, string> = {
  simplify: "Simplify",
  speedyapply: "SpeedyApply",
  vanshb03: "vanshb03",
  jobright: "Jobright",
};
export type Kind = "newgrad" | "internship";

export const splitCompanies = (value: string) =>
  Array.from(
    new Map(
      value
        .split(/[,，;；\n]/)
        .map((v) => v.trim())
        .filter(Boolean)
        .map((v) => [v.normalize("NFKC").toLowerCase(), v]),
    ).values(),
  );
export const defaults: Filters = {
  exclude_companies: "",
  text: "",
  added_date: "",
  page: 1,
};
export const filterKey = "radar-filters-shared-v8";
const money = (value: number, period: string) =>
  period === "hour"
    ? `$${value}`
    : period === "month"
      ? `$${+(value / 1000).toFixed(1)}k`
      : `$${Math.round(value / 1000)}k`;
const periodNames: Record<string, string> = { hour: "/小时", month: "/月" };
export const salaryText = (salary: Job["salary"]) => {
  if (!salary) return "";
  const range = [salary.min, salary.max]
    .filter((v): v is number => v !== null)
    .map((v) => money(v, salary.period));
  return range.join("–") + (periodNames[salary.period] || "");
};
export const safe = (url: string | null) => {
  try {
    const u = new URL(url || "");
    return ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
};
export const date = (ts: number | null) =>
  ts
    ? new Intl.DateTimeFormat("zh-CN", {
        month: "2-digit",
        day: "2-digit",
      }).format(ts * 1000)
    : "—";
export async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  for (const [name, value] of Object.entries(CLIENT_PROTOCOL_HEADERS))
    headers.set(name, value);
  const r = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
  });
  let v;
  try {
    v = await r.json();
  } catch {
    throw new Error("暂时无法连接，请刷新重试");
  }
  if (!r.ok)
    throw new Error(
      r.status === 401
        ? "登录已过期，请刷新页面重新连接"
        : v.error || "操作失败",
    );
  if (path === "/api/actions" && options.method === "POST")
    window.dispatchEvent(new Event("jobs:applications-changed"));
  return v;
}
