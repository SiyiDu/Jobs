import { useEffect, useRef, useState } from "react";
import type { BoardProps } from "./JobWorkspace";
import { api, type Job, type UndoTarget } from "./job-board-model";

export function useBoardActions(
  kind: BoardProps["kind"],
  load: () => Promise<void>,
  setError: (message: string) => void,
) {
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<{ type: "trash"; job: Job } | null>(
      null,
    ),
    [detail, setDetail] = useState(""),
    [actionError, setActionError] = useState(""),
    [saving, setSaving] = useState(false);
  const [undo, setUndo] = useState<UndoTarget | null>(null);
  const mutation = useRef(false),
    keys = useRef(new Map<string, string>());
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(
        () => {
          setNotice("");
          setUndo(null);
        },
        undo ? 30000 : 4000,
      );
      return () => clearTimeout(timer);
    }
  }, [notice, undo]);
  function open(type: "trash", job: Job) {
    setDetail("");
    setActionError("");
    setAction({ type, job });
  }
  function review(job: Job, decision: "trash" | "restore" | "keep", text: string) {
    return {
      action: "review",
      job_id: job.id,
      kind,
      decision,
      reason: decision === "trash" ? "manual" : "owner_restore",
      detail: text,
      evidence:
        decision === "trash"
          ? [
              {
                url: job.apply_url || job.source_url,
                quote: job.title,
                observed_at: new Date().toISOString(),
              },
            ]
          : [],
      expected_fingerprint: job.fingerprint,
      expected_version: job.review_version,
      key: crypto.randomUUID(),
    };
  }
  async function send(payload: unknown) {
    return api("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }
  async function restore(job: Job) {
    if (saving) return;
    setSaving(true);
    try {
      await send(review(job, "restore", "用户恢复并人工保留"));
      setNotice(
        job.active
          ? "已恢复，自动初筛不会再次删除"
          : "已恢复。来源已下架，岗位列表只显示在招岗位",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function keep(job: Job) {
    if (saving) return;
    setSaving(true);
    try {
      // A role with tier reasons was never removed; the owner keeps it, and it ranks without them.
      await send(review(job, "keep", "用户保留，不再按档位原因排后"));
      setNotice("已保留，这些原因不再影响排序");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function submission(job: Job) {
    if (mutation.current) return;
    mutation.current = true;
    setSaving(true);
    setError("");
    try {
      const token = "submitted:" + job.id + ":" + job.application_version;
      if (!keys.current.has(token))
        keys.current.set(token, crypto.randomUUID());
      const v = await send({
        action: "submitted",
        job_id: job.id,
        version: job.application_version,
        key: keys.current.get(token),
        // The record names this row's Profile: the kind's default.
        kind,
      });
      setUndo({ id: job.id, version: v.version });
      setNotice("已标记为已投递");
      await load();
    } catch (e) {
      await load();
      setError((e as Error).message);
    } finally {
      mutation.current = false;
      setSaving(false);
    }
  }
  async function undoSubmission(target: UndoTarget) {
    if (mutation.current) return;
    mutation.current = true;
    setSaving(true);
    setError("");
    try {
      const token = "undo:" + target.id + ":" + target.version;
      if (!keys.current.has(token))
        keys.current.set(token, crypto.randomUUID());
      await send({
        action: "undo_submitted",
        job_id: target.id,
        version: target.version,
        key: keys.current.get(token),
      });
      setUndo(null);
      setNotice("已撤销投递标记");
      await load();
    } catch (e) {
      await load();
      setError((e as Error).message);
    } finally {
      mutation.current = false;
      setSaving(false);
    }
  }
  async function confirm() {
    if (!action || !detail.trim()) return;
    setSaving(true);
    try {
      await send(review(action.job, "trash", detail.trim()));
      setAction(null);
      setNotice("已删除，随时可在“已删除”中恢复");
      await load();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return {
    action, setAction, detail, setDetail, actionError, saving, notice, undo,
    open, keep, restore, submission, undoSubmission, confirm,
  };
}
