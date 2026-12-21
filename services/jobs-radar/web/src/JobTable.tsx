import { useState } from "react";
import { Button, Chip, Modal, buttonVariants } from "@heroui/react";
import {
  jobHref,
  names,
  salaryText,
  removalLabel,
  type Job,
  type UndoTarget,
} from "./job-board-model";
import type { JobKind } from "./JobWorkspace";
import { JobList } from "./JobList";
import { ActionMenu, type MenuAction } from "./ListControls";
import { listDate as date } from "./list-date";
import { useManagement } from "./manage/store";
import { defaultProfile } from "./manage/profile-choice";
const sources = (job: Job) =>
  job.sources.map((source) => names[source] || source).join(" · ");
function ScreeningBadge({ job }: { job: Job }) {
  if (job.status === "submitted")
    return (
      <span className="text-success job-badge" aria-label="已投递">
        ✓ 已投递
      </span>
    );
  if (job.review?.manual_keep || !["pending", "review"].includes(job.screening))
    return null;
  return (
    <Chip
      size="sm"
      variant="soft"
      color={job.screening === "review" ? "warning" : "default"}
      className="job-badge"
      title={job.review?.detail}
    >
      <Chip.Label>
        {job.screening === "pending" ? "待初筛" : "待核实"}
      </Chip.Label>
    </Chip>
  );
}
const tierNames = { 1: "第一档", 2: "第二档", 3: "第三档" } as const;
const developmentText = (job: Job) =>
  job.development_scope === "general" ? "通用开发" : job.development_scope === "specialized" ? "专项开发" : null;
const hiringText = (job: Job) =>
  job.hiring_scope === "pooled" ? "统招" : job.hiring_scope === "team" ? "组招" : null;
const directionText = (job: Job) =>
  job.company_direction
    ? `公司方向：${job.company_direction.label}${job.company_direction.set_by === "owner" ? "（人工指定）" : ""}`
    : "公司方向：待判断";
const recentText = (job: Job) =>
  `这家公司近 30 天已投 ${job.company_recent_applications} 条`;
const h1bText = ({ company_h1b: h1b }: Job) => {
  if (!h1b) return null;
  const years = `FY${h1b.years[0]}–${h1b.years[1]}`;
  if (!h1b.approvals) return `H-1B：${years} 未找到获批记录，同类岗位中靠后`;
  return h1b.new_hires
    ? `H-1B：${years} 新聘获批 ${h1b.new_hires} 份（${h1b.employer}）`
    : `H-1B：${years} 无新聘，续签等获批 ${h1b.approvals} 份（${h1b.employer}）`;
};
function TierBadge({ job }: { job: Job }) {
  if (job.status === "submitted") return null;
  return (
    <Chip
      size="sm"
      variant="soft"
      color={job.tier === 1 ? "accent" : "default"}
      className="job-badge"
      title={[job.rank_reason, job.analysis, directionText(job), h1bText(job),
        ...job.tier_reasons.map((r) => r.label).filter(label => label !== job.rank_reason)]
        .filter(Boolean)
        .join("\n")}
    >
      <Chip.Label>{tierNames[job.tier]}</Chip.Label>
    </Chip>
  );
}
function H1bBadge({ job }: { job: Job }) {
  if (job.status === "submitted" || !job.company_h1b || job.company_h1b.approvals) return null;
  return (
    <Chip size="sm" variant="soft" className="job-badge" title={h1bText(job) ?? undefined}>
      <Chip.Label>未找到 H-1B 记录</Chip.Label>
    </Chip>
  );
}
function RecentBadge({ job }: { job: Job }) {
  if (job.status === "submitted" || !job.company_recent_applications) return null;
  return (
    <Chip size="sm" variant="soft" className="job-badge" title={recentText(job)}>
      <Chip.Label>近 30 天已投 {job.company_recent_applications} 条</Chip.Label>
    </Chip>
  );
}
export function JobTable({
  data,
  trash,
  kind,
  saving,
  restore,
  keep,
  submission,
  undoSubmission,
  open,
}: {
  data: { jobs: Job[] };
  trash: boolean;
  kind: JobKind;
  saving: boolean;
  restore: (job: Job) => unknown;
  keep: (job: Job) => unknown;
  submission: (job: Job) => unknown;
  undoSubmission: (job: UndoTarget) => unknown;
  open: (type: "trash", job: Job) => unknown;
}) {
  const [detail, setDetail] = useState<Job | null>(null);
  const { profiles } = useManagement();
  // Every job uses the default Profile of this list's kind.
  const profile = defaultProfile(profiles, kind);
  const rows = data.jobs.map((job) => {
    const items: MenuAction[] = [
      { id: "details", label: "查看详情", onAction: () => setDetail(job) },
    ];
    if (job.status !== "submitted")
      items.push({
        id: "submitted",
        label: "标记已投递",
        disabled: saving,
        onAction: () => {
          void submission(job);
        },
      });
    else if (job.can_undo_submission)
      items.push({
        id: "undo",
        label: "撤销",
        disabled: saving,
        onAction: () => {
          void undoSubmission({ id: job.id, version: job.application_version });
        },
      });
    if (job.status !== "submitted" && job.tier_reasons.length)
      items.push({
        id: "keep",
        label: "保留，不再按这些原因排后",
        disabled: saving,
        onAction: () => {
          void keep(job);
        },
      });
    items.push({
      id: "delete",
      label: "删除",
      danger: true,
      disabled: saving,
      onAction: () => open("trash", job),
    });
    return {
      id: job.id,
      company: job.company,
      title: job.title,
      locations: job.locations,
      date: date(trash ? job.review?.reviewed_at : job.added_at),
      tier: trash ? undefined : <TierBadge job={job} />,
      source: `来源：${sources(job)}`,
      badge: trash ? (
        !job.active && (
          <Chip size="sm" variant="soft" className="job-badge">
            <Chip.Label>来源已下架</Chip.Label>
          </Chip>
        )
      ) : (
        <>
          <ScreeningBadge job={job} />
          <H1bBadge job={job} />
          <RecentBadge job={job} />
          {profile && job.status !== "submitted" && (
            <span
              className="job-badge job-profile text-muted"
              title={`投递时使用资料：${profile.profileName}`}
            >
              {profile.profileName}
            </span>
          )}
        </>
      ),
      extra: trash ? (
        <span title={job.review?.detail || undefined}>
          {removalLabel(job.review?.reason)}
        </span>
      ) : job.tier_reasons.length ? (
        <span title={job.tier_reasons.map((r) => r.quote).join("\n")}>
          {job.tier_reasons.map((r) => r.label).join("；")}
        </span>
      ) : (
        [salaryText(job.salary), developmentText(job), hiringText(job), job.tier === 3 ? job.rank_reason : null,
         job.analysis !== "已分析" ? job.analysis : null].filter(Boolean).join(" · ") || undefined
      ),
      onOpen: () => setDetail(job),
      actions: trash ? (
        <Button
          size="sm"
          variant="secondary"
          isDisabled={saving}
          onPress={() => {
            void restore(job);
          }}
        >
          恢复
        </Button>
      ) : (
        <>
          {job.status !== "submitted" &&
            jobHref(job.apply_url || job.source_url) && (
              <a
                data-jobs-id={job.id}
                data-jobs-kind={kind === "internship" ? "intern" : "newgrad"}
                className={buttonVariants({ size: "sm", variant: "secondary" })}
                href={jobHref(job.apply_url || job.source_url)}
                target="_blank"
                rel="noreferrer"
              >
                投递
              </a>
            )}
          <ActionMenu label={`更多操作：${job.title}`} items={items} />
        </>
      ),
    };
  });
  return (
    <section>
      <JobList
        rows={rows}
        label={
          trash
            ? "已删除岗位列表"
            : kind === "newgrad"
              ? "全职岗位列表"
              : "实习岗位列表"
        }
        dateLabel={trash ? "删除时间" : "收录日期"}
        extraLabel={trash ? "删除规则" : "薪资／原因"}
        tierLabel={trash ? undefined : "档位"}
        empty={trash ? "没有已删除的岗位" : "当前筛选下没有岗位"}
      />
      <Modal.Backdrop
        isOpen={!!detail}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-lg">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>岗位详情</Modal.Heading>
            </Modal.Header>
            {detail && (
              <Modal.Body className="space-y-4 break-words">
                <div>
                  <p className="text-sm text-muted">{detail.company}</p>
                  <h2 className="mt-1 font-semibold">{detail.title}</h2>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm">
                  <dt className="text-muted">地点</dt>
                  <dd>{detail.locations.join(" · ") || "地点待核实"}</dd>
                  <dt className="text-muted">来源</dt>
                  <dd>
                    {sources(detail)}
                    {trash && !detail.active ? " · 已下架" : ""}
                  </dd>
                  <dt className="text-muted">收录日期</dt>
                  <dd>{date(detail.added_at)}</dd>
                  {!trash && profile && (
                    <>
                      <dt className="text-muted">资料</dt>
                      <dd>{profile.profileName}</dd>
                    </>
                  )}
                  <dt className="text-muted">发布日期</dt>
                  <dd>{date(detail.posted_at)}</dd>
                  {trash && (
                    <>
                      <dt className="text-muted">删除时间</dt>
                      <dd>{date(detail.review?.reviewed_at)}</dd>
                      <dt className="text-muted">删除规则</dt>
                      <dd>{removalLabel(detail.review?.reason)}</dd>
                    </>
                  )}
                  {detail.salary && (
                    <>
                      <dt className="text-muted">薪资</dt>
                      <dd>{salaryText(detail.salary)}</dd>
                    </>
                  )}
                  {!trash && detail.status !== "submitted" && (
                    <>
                      <dt className="text-muted">档位</dt>
                      <dd>
                        {[tierNames[detail.tier], developmentText(detail), hiringText(detail) ?? "招聘方式待确认"].filter(Boolean).join(" · ")}
                        <span className="block">{detail.rank_reason} · {detail.analysis}</span>
                        {detail.work_quote && <q className="block text-muted">{detail.work_quote}</q>}
                        {detail.retry_after && <span className="block text-muted">可重试时间 {new Date(detail.retry_after * 1000).toLocaleString("zh-CN")}</span>}
                        <span className="block text-muted">{directionText(detail)}</span>
                        {h1bText(detail) && (
                          <span className="block text-muted">{h1bText(detail)}</span>
                        )}
                        {!!detail.company_recent_applications && (
                          <span className="block text-muted">{recentText(detail)}</span>
                        )}
                      </dd>
                    </>
                  )}
                </dl>
                {detail.review?.detail && (
                  <p className="text-sm text-muted">{detail.review.detail}</p>
                )}
                {detail.tier_reasons?.map((r, i) => (
                  <p key={i} className="text-sm">
                    <span className="font-medium">{r.label}</span>
                    <span className="block text-muted">{r.quote}</span>
                  </p>
                ))}
                {detail.review?.evidence?.map((e, i) => (
                  <a
                    key={i}
                    className="block text-sm text-accent"
                    title={e.quote}
                    href={jobHref(e.url)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    依据 {i + 1} ↗
                  </a>
                ))}
              </Modal.Body>
            )}
            <Modal.Footer>
              <Button variant="secondary" onPress={() => setDetail(null)}>
                关闭
              </Button>
              {detail && jobHref(detail.apply_url || detail.source_url) && (
                <a
                  data-jobs-id={detail.id}
                  data-jobs-kind={kind === "internship" ? "intern" : "newgrad"}
                  className={buttonVariants({ variant: "primary" })}
                  href={jobHref(detail.apply_url || detail.source_url)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {detail.status === "submitted" || trash ? "查看岗位" : "投递"}
                </a>
              )}
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </section>
  );
}
