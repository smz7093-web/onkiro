import type { User } from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from "firebase/firestore";
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytes,
} from "firebase/storage";
import type { ProcessId } from "../engine/types";
import { db, storage } from "../firebase/client";
import {
  diagnosisCode,
  reviewIsCurrent,
  type Assessment,
} from "../diagnosis/store";
import { listReviewQueue } from "../review/store";
import type { CostDraft, CostEntry, CostEvidence, CostStatus } from "./compare";

// 실제 공사비 (CON-07, task.md 11.5). branches/{지점}/costs/{항목}, 기준 진단은 costBaselines/{지점}.
// 증빙 파일은 Storage branches/{지점}/costs/{항목}/… (공사비 검수 권한자만 읽고 쓴다, storage.rules)

const toDate = (v: unknown) => (v instanceof Timestamp ? v.toDate() : null);

export interface CostBaseline {
  assessmentId: string;
  snapshotId: string;
  // review: 담당자 검수(보정) 견적, auto: 자동 견적
  kind: "review" | "auto";
  address: string | null;
  setByName: string | null;
  setAt: Date | null;
}

export async function getBaseline(
  branchId: string,
): Promise<CostBaseline | null> {
  const s = await getDoc(doc(db, "costBaselines", branchId));
  if (!s.exists()) return null;
  const d = s.data();
  return {
    assessmentId: String(d.assessmentId),
    snapshotId: String(d.snapshotId),
    kind: d.kind === "review" ? "review" : "auto",
    address: (d.address as string) ?? null,
    setByName: (d.setByName as string) ?? null,
    setAt: toDate(d.setAt),
  };
}

// 진단 코드(DX-XXXXXXXX)로 견적이 나온 진단 찾기 (진단 검수 목록과 같은 범위)
export async function findAssessmentByCode(code: string): Promise<Assessment> {
  const want = code.trim().toUpperCase().replace(/^DX-?/, "");
  const list = await listReviewQueue();
  const hits = list.filter(
    (a) =>
      diagnosisCode(a.id).replace(/^DX-/, "") === want || a.id === code.trim(),
  );
  if (hits.length === 0)
    throw new Error("견적이 나온 진단 중에 그 코드가 없습니다");
  if (hits.length > 1)
    throw new Error(
      "같은 코드의 진단이 여러 개입니다. 진단 id 전체를 넣어 주세요",
    );
  return hits[0];
}

// 검수(보정) 견적이 지금 입력 기준이면 그것, 아니면 자동 견적
export function baselineOf(a: Assessment) {
  if (
    a.review?.status === "corrected" &&
    a.review.snapshotId &&
    reviewIsCurrent(a)
  )
    return { snapshotId: a.review.snapshotId, kind: "review" as const };
  if (!a.latestSnapshotId) throw new Error("견적이 아직 없는 진단입니다");
  return { snapshotId: a.latestSnapshotId, kind: "auto" as const };
}

export async function setBaseline(
  branchId: string,
  a: Assessment,
  user: User,
  userName: string | null,
) {
  const b = baselineOf(a);
  await setDoc(doc(db, "costBaselines", branchId), {
    assessmentId: a.id,
    snapshotId: b.snapshotId,
    kind: b.kind,
    address: a.address ?? null,
    setBy: user.uid,
    setByName: userName,
    setAt: serverTimestamp(),
  });
}

const costsOf = (branchId: string) =>
  collection(db, "branches", branchId, "costs");

function toEntry(id: string, d: Record<string, unknown>): CostEntry {
  return {
    id,
    process: d.process as ProcessId,
    material: (d.material as string) ?? "",
    amount: Number(d.amount ?? 0),
    days: Number(d.days ?? 0),
    note: (d.note as string) ?? "",
    evidence: Array.isArray(d.evidence) ? (d.evidence as CostEvidence[]) : [],
    status: (d.status as CostStatus) ?? "pending",
    enteredBy: String(d.enteredBy ?? ""),
    enteredByName: (d.enteredByName as string) ?? null,
    enteredAt: toDate(d.enteredAt),
    reviewedBy: (d.reviewedBy as string) ?? null,
    reviewedByName: (d.reviewedByName as string) ?? null,
    reviewedAt: toDate(d.reviewedAt),
    rejectReason: (d.rejectReason as string) ?? null,
  };
}

export async function listCosts(branchId: string): Promise<CostEntry[]> {
  const snap = await getDocs(costsOf(branchId));
  return snap.docs
    .map((d) => toEntry(d.id, d.data()))
    .sort(
      (a, b) => (b.enteredAt?.getTime() ?? 0) - (a.enteredAt?.getTime() ?? 0),
    );
}

const safeName = (name: string) =>
  name.replace(/[^\w.\-가-힣]+/g, "_").slice(-80) || "file";

async function uploadEvidence(
  branchId: string,
  costId: string,
  files: File[],
): Promise<CostEvidence[]> {
  const out: CostEvidence[] = [];
  for (const f of files) {
    const path = `branches/${branchId}/costs/${costId}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${safeName(f.name)}`;
    await uploadBytes(ref(storage, path), f, { contentType: f.type });
    out.push({ path, name: f.name, contentType: f.type, size: f.size });
  }
  return out;
}

export const evidenceUrl = (path: string) => getDownloadURL(ref(storage, path));

const fields = (d: CostDraft) => ({
  process: d.process,
  material: d.material.trim(),
  amount: Math.round(d.amount ?? 0),
  days: d.days ?? 0,
  note: d.note.trim(),
});

export async function addCost(
  branchId: string,
  draft: CostDraft,
  files: File[],
  user: User,
  userName: string | null,
) {
  const r = doc(costsOf(branchId));
  const evidence = await uploadEvidence(branchId, r.id, files);
  await setDoc(r, {
    ...fields(draft),
    evidence,
    status: "pending",
    enteredBy: user.uid,
    enteredByName: userName,
    enteredAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    rejectReason: null,
  });
}

// 수정하면 다시 검수 대기로 (반려된 건을 고쳐 다시 올릴 때도)
export async function updateCost(
  branchId: string,
  entry: CostEntry,
  draft: CostDraft,
  newFiles: File[],
  removed: CostEvidence[],
) {
  const added = await uploadEvidence(branchId, entry.id, newFiles);
  const keep = entry.evidence.filter(
    (e) => !removed.some((r) => r.path === e.path),
  );
  await updateDoc(doc(costsOf(branchId), entry.id), {
    ...fields(draft),
    evidence: [...keep, ...added],
    status: "pending",
    rejectReason: null,
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    updatedAt: serverTimestamp(),
  });
  await Promise.all(
    removed.map((e) => deleteObject(ref(storage, e.path)).catch(() => {})),
  );
}

export async function reviewCost(
  branchId: string,
  entryId: string,
  approve: boolean,
  reason: string,
  user: User,
  userName: string | null,
) {
  await updateDoc(doc(costsOf(branchId), entryId), {
    status: approve ? "approved" : "rejected",
    reviewedBy: user.uid,
    reviewedByName: userName,
    reviewedAt: serverTimestamp(),
    rejectReason: approve ? null : reason.trim(),
  });
}

export async function deleteCost(branchId: string, entry: CostEntry) {
  await deleteDoc(doc(costsOf(branchId), entry.id));
  await Promise.all(
    entry.evidence.map((e) =>
      deleteObject(ref(storage, e.path)).catch(() => {}),
    ),
  );
}
