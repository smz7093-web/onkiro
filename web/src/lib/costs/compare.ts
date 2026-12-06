// 실제 공사비 기록 (CON-07, task.md 11.5). 지점의 기준 진단(예측) vs 검수 완료된 실제 공사비를 공정별로 비교한다.
// - 비교는 공정 소계 기준(예비비 제외, prd.md CON-07). 예측 = 기준 스냅샷의 공정별 비용(지역계수 적용, 예비비 전)
// - 검수 전(pending)·반려(rejected) 항목은 오차 계산에서 뺀다
// - 오차율 = (실제 − 예측) ÷ 실제 (prd.md ADM-04와 같은 분모). 실제 0원 공정은 오차율을 내지 않는다
// 이 파일은 React·Firebase를 import하지 않는다.
import {
  PROCESS_IDS,
  type EstimateResult,
  type ProcessId,
} from "../engine/types";

export type CostStatus = "pending" | "approved" | "rejected";

export const COST_STATUS_LABEL: Record<CostStatus, string> = {
  pending: "검수 대기",
  approved: "검수 완료",
  rejected: "반려",
};

export interface CostEvidence {
  path: string;
  name: string;
  contentType: string;
  size: number;
}

export interface CostEntry {
  id: string;
  process: ProcessId;
  material: string;
  amount: number;
  days: number;
  note: string;
  evidence: CostEvidence[];
  status: CostStatus;
  enteredBy: string;
  enteredByName: string | null;
  enteredAt: Date | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
  rejectReason: string | null;
}

export interface CompareRow {
  process: ProcessId;
  predicted: number;
  actual: number;
  // 검수 대기 금액 (비교에는 넣지 않음)
  pending: number;
  days: number;
  // (실제 − 예측) ÷ 실제, 실제가 0이면 null
  error: number | null;
  entries: number;
  evidence: number;
  // 검수 완료 항목 중 증빙 없는 것
  noEvidence: number;
}

export interface Comparison {
  rows: CompareRow[];
  predictedSubtotal: number;
  actualSubtotal: number;
  pendingTotal: number;
  days: number;
  error: number | null;
  // 실제 0원이 아닌 공정의 |오차율| 평균 (ADM-04 MAPE 미리보기)
  mape: number | null;
}

export const errorRate = (predicted: number, actual: number) =>
  actual > 0 ? (actual - predicted) / actual : null;

export function compareCosts(
  baseline: Pick<EstimateResult, "processes"> | null,
  entries: CostEntry[],
): Comparison {
  const predicted = new Map<ProcessId, number>(
    (baseline?.processes ?? []).map((p) => [p.id, p.cost]),
  );
  const rows: CompareRow[] = [];
  for (const id of PROCESS_IDS) {
    const mine = entries.filter((e) => e.process === id);
    if (!predicted.has(id) && mine.length === 0) continue;
    const approved = mine.filter((e) => e.status === "approved");
    const actual = approved.reduce((s, e) => s + e.amount, 0);
    const pred = predicted.get(id) ?? 0;
    rows.push({
      process: id,
      predicted: pred,
      actual,
      pending: mine
        .filter((e) => e.status === "pending")
        .reduce((s, e) => s + e.amount, 0),
      days: approved.reduce((s, e) => s + e.days, 0),
      error: approved.length > 0 ? errorRate(pred, actual) : null,
      entries: mine.length,
      evidence: mine.reduce((s, e) => s + e.evidence.length, 0),
      noEvidence: approved.filter((e) => e.evidence.length === 0).length,
    });
  }
  // 검수 완료 실적이 있는 공정만 소계 비교 (공사가 끝나지 않은 공정까지 넣으면 오차가 부풀려진다)
  const compared = rows.filter((r) => r.actual > 0);
  const predictedSubtotal = compared.reduce((s, r) => s + r.predicted, 0);
  const actualSubtotal = compared.reduce((s, r) => s + r.actual, 0);
  const errs = compared
    .map((r) => r.error)
    .filter((e): e is number => e !== null);
  return {
    rows,
    predictedSubtotal,
    actualSubtotal,
    pendingTotal: rows.reduce((s, r) => s + r.pending, 0),
    days: rows.reduce((s, r) => s + r.days, 0),
    error: errorRate(predictedSubtotal, actualSubtotal),
    mape: errs.length
      ? errs.reduce((s, e) => s + Math.abs(e), 0) / errs.length
      : null,
  };
}

// 검수할 수 있는지: 공사비 검수 권한이 있고, 본인이 입력한 건이 아니어야 한다 (두 사람 확인, 11/26 PM 결정)
// 관리자는 본인이 입력한 건도 검수한다 (12/6 PM 결정: 관리 계정은 PM 혼자). 운영팀은 다른 사람이 입력한 건만
export function canReviewEntry(
  entry: Pick<CostEntry, "status" | "enteredBy">,
  uid: string,
  hasReviewPerm: boolean,
  isAdmin = false,
) {
  return (
    hasReviewPerm &&
    entry.status === "pending" &&
    (entry.enteredBy !== uid || isAdmin)
  );
}

// 입력한 사람이 직접 검수한 건 (화면에 '본인 검수'로 표시)
export const isSelfReviewed = (
  entry: Pick<CostEntry, "enteredBy" | "reviewedBy">,
) => !!entry.reviewedBy && entry.reviewedBy === entry.enteredBy;

// 고칠 수 있는지: 검수 완료 전이고, 입력한 본인이거나 관리자
export function canEditEntry(
  entry: Pick<CostEntry, "status" | "enteredBy">,
  uid: string,
  isAdmin: boolean,
) {
  return entry.status !== "approved" && (entry.enteredBy === uid || isAdmin);
}

export const COST_LIMITS = {
  material: 100,
  note: 500,
  rejectReason: 300,
  evidence: 10,
  fileBytes: 15 * 1024 * 1024,
  maxAmount: 10_000_000_000,
  maxDays: 365,
};

export interface CostDraft {
  process: ProcessId | "";
  material: string;
  amount: number | undefined;
  days: number | undefined;
  note: string;
}

export function validateCostDraft(d: CostDraft): string[] {
  const errors: string[] = [];
  if (!d.process) errors.push("공정을 고르세요.");
  if (d.amount === undefined || !Number.isFinite(d.amount) || d.amount < 0)
    errors.push("금액(원)을 입력하세요.");
  else if (d.amount > COST_LIMITS.maxAmount)
    errors.push("금액이 너무 큽니다. 원 단위로 입력했는지 확인하세요.");
  if (
    d.days !== undefined &&
    (!Number.isFinite(d.days) || d.days < 0 || d.days > COST_LIMITS.maxDays)
  )
    errors.push(`공기는 0~${COST_LIMITS.maxDays}일로 입력하세요.`);
  if (d.material.length > COST_LIMITS.material)
    errors.push(`자재·내용은 ${COST_LIMITS.material}자까지입니다.`);
  if (d.note.length > COST_LIMITS.note)
    errors.push(`메모는 ${COST_LIMITS.note}자까지입니다.`);
  return errors;
}

// 증빙 파일: 사진·PDF만, 15MB 이하
export function evidenceFileError(f: { type: string; size: number }) {
  if (
    !/^image\/(jpeg|png|webp|heic|heif)$/.test(f.type) &&
    f.type !== "application/pdf"
  )
    return "사진(JPG·PNG·WEBP·HEIC) 또는 PDF만 올릴 수 있습니다.";
  if (f.size > COST_LIMITS.fileBytes) return "파일은 15MB까지입니다.";
  return null;
}
