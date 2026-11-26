// 현장진단 결과 (CON-03, task.md 11.5). 항목은 D10 권장안(11/26 PM 결정 — 석원이 써 보고 고칠 점을 알려 주면 반영).
// 상담 건마다 consultations/{상담}/inspection/current 한 문서. 원래 진단 스냅샷은 고치지 않고 나란히 비교만 한다.
// 이 파일은 React·Firebase를 import하지 않는다.
import {
  PROCESS_IDS,
  type ConditionGrade,
  type EstimateResult,
  type ProcessId,
} from "../engine/types";

export type RiskCheck = "none" | "present" | "detailed";
export const RISK_CHECK_LABEL: Record<RiskCheck, string> = {
  none: "없음",
  present: "있음",
  detailed: "정밀안전진단 필요",
};
export const RISK_ITEMS = [
  { id: "crack", label: "큰 균열" },
  { id: "tilt", label: "기울어짐" },
  { id: "roofCollapse", label: "지붕 붕괴" },
] as const;
export type RiskItemId = (typeof RISK_ITEMS)[number]["id"];

export const STRUCTURES = [
  "목조",
  "조적조(벽돌)",
  "블록조",
  "철근콘크리트",
  "흙벽·한옥",
  "기타",
] as const;

export interface InspectionProcess {
  grade: ConditionGrade;
  // 확정 견적 (원, 지역계수 적용 뒤 공정 금액, 예비비 제외). 비우면 이 공정은 공사 없음
  amount: number | null;
  note: string;
}

export interface InspectionPhoto {
  path: string;
  name: string;
  contentType: string;
  size: number;
}

export interface Inspection {
  inspectedOn: string; // YYYY-MM-DD
  inspectorName: string;
  measured: {
    floorArea: number | null;
    floors: number | null;
    structure: string;
    roofMaterial: string;
    slate: boolean;
  };
  risks: Record<RiskItemId, RiskCheck>;
  processes: Partial<Record<ProcessId, InspectionProcess>>;
  days: number | null;
  summary: string;
  photos: InspectionPhoto[];
  // 비교한 원래 진단 스냅샷
  baseAssessmentId: string | null;
  baseSnapshotId: string | null;
}

export const INSPECTION_LIMITS = {
  inspectorName: 40,
  text: 60,
  note: 300,
  summary: 2000,
  photos: 10,
  maxAmount: 10_000_000_000,
};

export function emptyInspection(base?: {
  assessmentId: string | null;
  snapshotId: string | null;
  estimate?: Pick<EstimateResult, "processes"> | null;
  floorArea?: number | null;
  floors?: number | null;
}): Inspection {
  const processes: Inspection["processes"] = {};
  // 원 진단에 있던 공정을 먼저 채워 둔다 (판정만, 금액은 현장에서 확정)
  for (const p of base?.estimate?.processes ?? [])
    processes[p.id] = { grade: p.grade, amount: null, note: "" };
  return {
    inspectedOn: "",
    inspectorName: "",
    measured: {
      floorArea: base?.floorArea ?? null,
      floors: base?.floors ?? null,
      structure: "",
      roofMaterial: "",
      slate: false,
    },
    risks: { crack: "none", tilt: "none", roofCollapse: "none" },
    processes,
    days: null,
    summary: "",
    photos: [],
    baseAssessmentId: base?.assessmentId ?? null,
    baseSnapshotId: base?.snapshotId ?? null,
  };
}

export function validateInspection(i: Inspection): string[] {
  const errors: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.inspectedOn))
    errors.push("진단일을 입력하세요.");
  if (!i.inspectorName.trim()) errors.push("진단자를 입력하세요.");
  if (i.inspectorName.length > INSPECTION_LIMITS.inspectorName)
    errors.push(`진단자는 ${INSPECTION_LIMITS.inspectorName}자까지입니다.`);
  const m = i.measured;
  if (m.floorArea !== null && !(m.floorArea > 0 && m.floorArea < 10000))
    errors.push("실측 연면적은 0보다 크고 10,000㎡ 미만이어야 합니다.");
  if (
    m.floors !== null &&
    !(Number.isInteger(m.floors) && m.floors >= 1 && m.floors <= 10)
  )
    errors.push("층수는 1~10 사이 정수로 입력하세요.");
  if (
    m.structure.length > INSPECTION_LIMITS.text ||
    m.roofMaterial.length > INSPECTION_LIMITS.text
  )
    errors.push(`구조·지붕 재료는 ${INSPECTION_LIMITS.text}자까지입니다.`);
  for (const [id, p] of Object.entries(i.processes)) {
    if (!p) continue;
    if (!(PROCESS_IDS as readonly string[]).includes(id))
      errors.push(`알 수 없는 공정: ${id}`);
    if (
      p.amount !== null &&
      !(p.amount >= 0 && p.amount <= INSPECTION_LIMITS.maxAmount)
    )
      errors.push("공정 확정 금액(원)을 확인하세요.");
    if (p.note.length > INSPECTION_LIMITS.note)
      errors.push(`공정 메모는 ${INSPECTION_LIMITS.note}자까지입니다.`);
  }
  if (i.days !== null && !(i.days >= 0 && i.days <= 365))
    errors.push("공기는 0~365일로 입력하세요.");
  if (i.summary.length > INSPECTION_LIMITS.summary)
    errors.push(`종합 의견은 ${INSPECTION_LIMITS.summary}자까지입니다.`);
  if (i.photos.length > INSPECTION_LIMITS.photos)
    errors.push(`현장 사진은 ${INSPECTION_LIMITS.photos}장까지입니다.`);
  return errors;
}

export interface InspectionRow {
  process: ProcessId;
  originalGrade: ConditionGrade | null;
  originalCost: number;
  grade: ConditionGrade | null;
  amount: number | null;
  // 확정 − 원래 (확정 금액이 없으면 null)
  diff: number | null;
}

// 원 진단(예비비 전 공정 비용) vs 현장 확정 견적. 확정 금액을 넣은 공정끼리만 소계 비교
export function compareInspection(
  original: Pick<EstimateResult, "processes"> | null,
  i: Pick<Inspection, "processes">,
) {
  const orig = new Map((original?.processes ?? []).map((p) => [p.id, p]));
  const rows: InspectionRow[] = [];
  for (const id of PROCESS_IDS) {
    const o = orig.get(id);
    const n = i.processes[id];
    if (!o && !n) continue;
    rows.push({
      process: id,
      originalGrade: o?.grade ?? null,
      originalCost: o?.cost ?? 0,
      grade: n?.grade ?? null,
      amount: n?.amount ?? null,
      diff: n?.amount != null ? n.amount - (o?.cost ?? 0) : null,
    });
  }
  const confirmed = rows.filter((r) => r.amount !== null);
  const originalSubtotal = (original?.processes ?? []).reduce(
    (s, p) => s + p.cost,
    0,
  );
  const confirmedSubtotal = confirmed.reduce((s, r) => s + (r.amount ?? 0), 0);
  return {
    rows,
    originalSubtotal,
    confirmedSubtotal,
    // 확정 금액을 넣은 공정만의 원 진단 금액 (같은 범위끼리 비교)
    originalOfConfirmed: confirmed.reduce((s, r) => s + r.originalCost, 0),
    allConfirmed: rows.length > 0 && confirmed.length === rows.length,
  };
}

// 저장값 → 화면 (빈 칸은 기본값)
export function readInspection(raw: unknown): Inspection | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const base = emptyInspection();
  const m = (r.measured ?? {}) as Record<string, unknown>;
  const risks = (r.risks ?? {}) as Record<string, unknown>;
  const risk = (v: unknown): RiskCheck =>
    v === "present" || v === "detailed" ? v : "none";
  const procs: Inspection["processes"] = {};
  const rp = (r.processes ?? {}) as Record<string, Record<string, unknown>>;
  for (const id of PROCESS_IDS) {
    const p = rp[id];
    if (!p) continue;
    procs[id] = {
      grade: p.grade === "partial" || p.grade === "full" ? p.grade : "good",
      amount: typeof p.amount === "number" ? p.amount : null,
      note: typeof p.note === "string" ? p.note : "",
    };
  }
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    ...base,
    inspectedOn: str(r.inspectedOn),
    inspectorName: str(r.inspectorName),
    measured: {
      floorArea: num(m.floorArea),
      floors: num(m.floors),
      structure: str(m.structure),
      roofMaterial: str(m.roofMaterial),
      slate: m.slate === true,
    },
    risks: {
      crack: risk(risks.crack),
      tilt: risk(risks.tilt),
      roofCollapse: risk(risks.roofCollapse),
    },
    processes: procs,
    days: num(r.days),
    summary: str(r.summary),
    photos: Array.isArray(r.photos) ? (r.photos as InspectionPhoto[]) : [],
    baseAssessmentId: (r.baseAssessmentId as string) ?? null,
    baseSnapshotId: (r.baseSnapshotId as string) ?? null,
  };
}
