import type { JobKind } from "../JobWorkspace";
import type { ProfileSummary } from "./model";

// A Profile's tag names the kind of job it applies to; each tag has one
// default. A job uses its kind's default, never a Profile of the other kind.
export type ProfileTag = JobKind;
export type ProfileSnapshot = {
  profileId: string;
  profileName?: string;
  profileVersion?: string;
  resumeName?: string;
  resumeSha256?: string;
  // "marked": assumed when the job was marked 已投递 on the board; a receipt
  // from the extension replaces it with the Profile actually used.
  profileSource?: "marked";
};

export const tagLabel = (tag?: ProfileTag | null) =>
  tag === "internship" ? "实习" : tag === "newgrad" ? "全职" : "未设标签";

/** The kinds the person has Profiles for, full-time first. */
export function profileKinds(profiles: ProfileSummary[]): JobKind[] {
  return (["newgrad", "internship"] as const).filter((kind) =>
    profiles.some((p) => p.tag === kind),
  );
}

/** The kinds the 已投递 view offers (its Profiles' tags and any kind with
 * records: history is never hidden) and the one it shows for the person's
 * last choice. The view and its tab count use the same kind. */
export function appliedKinds(
  kinds: JobKind[],
  records: { kind?: string | null }[],
  chosen: JobKind,
) {
  const shown = (["newgrad", "internship"] as const).filter(
    (k) => kinds.includes(k) || records.some((r) => r.kind === k),
  );
  return { shown, kind: shown.includes(chosen) ? chosen : shown[0] || chosen };
}

export function defaultProfile(profiles: ProfileSummary[], kind: JobKind) {
  return profiles.find((p) => p.tag === kind && p.isDefault);
}

/** Whether a record's Profile was deleted or changed after it was used. */
export function snapshotState(
  snapshot: ProfileSnapshot | undefined,
  profiles: ProfileSummary[],
): "" | "deleted" | "changed" {
  if (!snapshot?.profileId) return "";
  const live = profiles.find((p) => p.id === snapshot.profileId);
  if (!live) return "deleted";
  return snapshot.profileVersion && live.last_sync !== snapshot.profileVersion
    ? "changed"
    : "";
}

export function profileSnapshot(
  profile: ProfileSummary | undefined,
): ProfileSnapshot | undefined {
  return profile
    ? {
        profileId: profile.id,
        profileName: profile.profileName.slice(0, 200),
        profileVersion: profile.last_sync,
        ...(profile.resumeFileName
          ? { resumeName: profile.resumeFileName.slice(0, 300) }
          : {}),
      }
    : undefined;
}
