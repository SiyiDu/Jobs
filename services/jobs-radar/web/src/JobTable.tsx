import { useState } from "react";
import { Button, Chip, Modal, buttonVariants } from "@heroui/react";
import {
  safe,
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
import { store, useManagement } from "./manage/store";
import { effectiveProfile } from "./manage/profile-choice";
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
function TierBadge({ job }: { job: Job }) {
  if (job.status === "submitted" || job.tier === 4) return null;
  return (
    <Chip
      size="sm"
      variant="soft"
      color={job.tier === 1 ? "accent" : "default"}
      className="job-badge"
    >
      <Chip.Label>{tierNames[job.tier]}</Chip.Label>
    </Chip>
  );
}
export function JobTable({
  data,
  trash,
  advisedAgainst,
  kind,
  saving,
  restore,
  submission,
  undoSubmission,
  open,
}: {
  data: { jobs: Job[] };
  trash: boolean;
  advisedAgainst: boolean;
  kind: JobKind;
  saving: boolean;
  restore: (job: Job) => unknown;
  submission: (job: Job) => unknown;
  undoSubmission: (job: UndoTarget) => unknown;
  open: (type: "trash", job: Job) => unknown;
}) {
  const [detail, setDetail] = useState<Job | null>(null);
  const { profiles, docs, pending } = useManagement();
  const choices = docs.jobsProfileChoices?.value;
  // Each job uses its own choice, else the default of this list's kind.
  const sameKind = profiles.filter((p) => p.tag === kind);
  const profileOf = (job: Job) =>
    effectiveProfile(profiles, choices, job.id, kind);
  const rows = data.jobs.map((job) => {
    const profile = profileOf(job);
    const items: MenuAction[] = [
      { id: "details", label: "查看详情", onAction: () => setDetail(job) },
    ];
    if (!trash && job.status !== "submitted" && sameKind.length > 1)
      for (const option of sameKind)
        if (option.id !== profile?.id)
          items.push({
            id: "profile:" + option.id,
            label: `改用资料：${option.profileName}`,
            disabled: pending > 0,
            onAction: () => {
              // The default needs no per-job choice; it follows later default changes.
              void store
                .chooseProfile(
                  job.id,
                  kind,
                  option.isDefault ? null : option.id,
                )
                .catch(store.report);
            },
          });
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
      source: `来源：${sources(job)}`,
      badge: trash ? (
        !job.active && (
          <Chip size="sm" variant="soft" className="job-badge">
            <Chip.Label>来源已下架</Chip.Label>
          </Chip>
        )
      ) : (
        <>
          <TierBadge job={job} />
          <ScreeningBadge job={job} />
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
      ) : advisedAgainst ? (
        <span title={job.tier_reasons.map((r) => r.quote).join("\n")}>
          {job.tier_reasons.map((r) => r.label).join("；")}
        </span>
      ) : (
        salaryText(job.salary) || undefined
      ),
      onOpen: () => setDetail(job),
      actions: trash || advisedAgainst ? (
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
            safe(job.apply_url || job.source_url) && (
              <a
                data-jobs-id={job.id}
                data-jobs-kind={kind === "internship" ? "intern" : "newgrad"}
                data-jobs-profile={profile?.id}
                className={buttonVariants({ size: "sm", variant: "secondary" })}
                href={safe(job.apply_url || job.source_url)}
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
        extraLabel={trash ? "删除规则" : advisedAgainst ? "不建议原因" : "薪资"}
        empty={trash ? "没有已删除的岗位" : advisedAgainst ? "没有不建议的岗位" : "当前筛选下没有岗位"}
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
                    {detail.group === "faang" ? " · FAANG+" : ""}
                    {trash && !detail.active ? " · 已下架" : ""}
                  </dd>
                  <dt className="text-muted">收录日期</dt>
                  <dd>{date(detail.added_at)}</dd>
                  {!trash && profileOf(detail) && (
                    <>
                      <dt className="text-muted">资料</dt>
                      <dd>{profileOf(detail)!.profileName}</dd>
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
                    href={safe(e.url)}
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
              {detail && safe(detail.apply_url || detail.source_url) && (
                <a
                  data-jobs-id={detail.id}
                  data-jobs-kind={kind === "internship" ? "intern" : "newgrad"}
                  data-jobs-profile={profileOf(detail)?.id}
                  className={buttonVariants({ variant: "primary" })}
                  href={safe(detail.apply_url || detail.source_url)}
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
