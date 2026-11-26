"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { getConsultation, type Consultation } from "@/lib/consult/store";
import { getSnapshot } from "@/lib/diagnosis/snapshot-store";
import {
  diagnosisCode,
  getAssessment,
  reviewIsCurrent,
} from "@/lib/diagnosis/store";
import {
  PROCESS_IDS,
  PROCESS_LABELS,
  type ConditionGrade,
  type EstimateResult,
  type ProcessId,
} from "@/lib/engine/types";
import {
  compareInspection,
  emptyInspection,
  INSPECTION_LIMITS,
  RISK_CHECK_LABEL,
  RISK_ITEMS,
  STRUCTURES,
  validateInspection,
  type Inspection,
  type InspectionPhoto,
  type InspectionProcess,
  type RiskCheck,
} from "@/lib/inspection/model";
import {
  inspectionPhotoUrl,
  loadInspection,
  saveInspection,
  type SavedInspection,
} from "@/lib/inspection/store";
import { can } from "@/lib/permissions";
import { Button, Card, Notice } from "@/components/ui";
import { dateTime, man } from "./format";
import { NumberInput } from "./number-input";
import { useStaff } from "./staff-context";

const GRADE_LABEL: Record<ConditionGrade, string> = {
  good: "양호",
  partial: "부분 보수",
  full: "전면 교체",
};
const field =
  "h-12 w-full rounded-md border border-line-2 bg-surface px-3 text-base text-ink";
const small =
  "h-10 rounded-md border border-line-2 bg-surface px-2 text-base text-ink";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const signedMan = (n: number | null) =>
  n === null ? "–" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${man(Math.abs(n))}`;

interface Loaded {
  consult: Consultation;
  saved: SavedInspection | null;
  original: EstimateResult | null;
  base: {
    assessmentId: string | null;
    snapshotId: string | null;
    label: string;
  };
  floorArea: number | null;
  floors: number | null;
}

// 원 진단: 담당자 검수(보정) 견적이 지금 입력 기준이면 그것, 아니면 상담 신청 당시 견적, 없으면 최신 견적
async function load(cid: string): Promise<Loaded> {
  const consult = await getConsultation(cid);
  if (!consult) throw new Error("상담을 찾을 수 없습니다");
  const saved = await loadInspection(cid);
  let assessmentId = consult.assessmentId;
  let snapshotId = saved?.value.baseSnapshotId ?? null;
  let label = "저장 당시 비교한 견적";
  if (!snapshotId && assessmentId) {
    const a = await getAssessment(assessmentId).catch(() => null);
    if (
      a?.review?.status === "corrected" &&
      a.review.snapshotId &&
      reviewIsCurrent(a)
    ) {
      snapshotId = a.review.snapshotId;
      label = "담당자 검수 견적";
    } else if (consult.snapshotId) {
      snapshotId = consult.snapshotId;
      label = "상담 신청 당시 견적";
    } else if (a?.latestSnapshotId) {
      snapshotId = a.latestSnapshotId;
      label = "최신 자동 견적";
    }
  }
  if (saved?.value.baseAssessmentId)
    assessmentId = saved.value.baseAssessmentId;
  const snap =
    assessmentId && snapshotId
      ? await getSnapshot(assessmentId, snapshotId).catch(() => null)
      : null;
  const ei = snap?.inputs.estimateInput;
  return {
    consult,
    saved,
    original: snap?.estimate ?? null,
    base: { assessmentId, snapshotId: snap ? snapshotId : null, label },
    floorArea: ei?.floorArea ?? null,
    floors: ei?.floors ?? (ei ? 1 : null),
  };
}

// 현장진단 결과 입력·보기 (CON-03, task.md 11.5, 항목 D10 권장안)
export function InspectionForm({ consultId }: { consultId: string }) {
  const { user, name, permissions } = useStaff();
  const canWrite = can(permissions, "canReviewCosts");
  const [data, setData] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<Inspection | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [files, setFiles] = useState<File[]>([]);
  const [removed, setRemoved] = useState<InspectionPhoto[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    load(consultId).then(
      (d) => {
        if (cancelled) return;
        setData(d);
        setDraft(
          d.saved
            ? structuredClone(d.saved.value)
            : {
                ...emptyInspection({
                  assessmentId: d.base.assessmentId,
                  snapshotId: d.base.snapshotId,
                  estimate: d.original,
                  floorArea: d.floorArea,
                  floors: d.floors,
                }),
                inspectorName: name ?? "",
              },
        );
      },
      (e) => !cancelled && setLoadError(errText(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [consultId, name, tick]);

  if (loadError)
    return (
      <p role="alert" className="text-base">
        불러오지 못했습니다: {loadError}
      </p>
    );
  if (!data || !draft) return <p className="text-base">불러오는 중…</p>;

  const d = draft;
  const set = (patch: Partial<Inspection>) => setDraft({ ...d, ...patch });
  const setProc = (id: ProcessId, patch: Partial<InspectionProcess>) =>
    set({
      processes: {
        ...d.processes,
        [id]: {
          grade: "good",
          amount: null,
          note: "",
          ...d.processes[id],
          ...patch,
        },
      },
    });
  const cmp = compareInspection(data.original, d);
  const shown = cmp.rows.map((r) => r.process);
  const addable = PROCESS_IDS.filter((id) => !shown.includes(id));
  const keptPhotos = d.photos.filter(
    (p) => !removed.some((r) => r.path === p.path),
  );
  const c = data.consult;

  async function save(e: FormEvent) {
    e.preventDefault();
    const errs = validateInspection({ ...d, photos: keptPhotos });
    if (keptPhotos.length + files.length > INSPECTION_LIMITS.photos)
      errs.push(`현장 사진은 ${INSPECTION_LIMITS.photos}장까지입니다.`);
    setErrors(errs);
    setMessage(null);
    if (errs.length) return;
    setBusy(true);
    try {
      await saveInspection(consultId, d, files, removed, user, name);
      setFiles([]);
      setRemoved([]);
      setMessage(
        "저장했습니다. 원래 진단 견적은 그대로 두고 나란히 비교합니다.",
      );
      setTick((n) => n + 1);
    } catch (err) {
      setErrors([errText(err)]);
    } finally {
      setBusy(false);
    }
  }

  function pick(list: FileList | null) {
    const picked = Array.from(list ?? []);
    const ok = picked.filter(
      (f) =>
        /^image\/(jpeg|png|webp|heic|heif)$/.test(f.type) &&
        f.size < 15 * 1024 * 1024,
    );
    const errs: string[] = [];
    if (ok.length < picked.length)
      errs.push("사진(JPG·PNG·WEBP·HEIC, 15MB까지)만 올릴 수 있습니다.");
    if (keptPhotos.length + files.length + ok.length > INSPECTION_LIMITS.photos)
      errs.push(`현장 사진은 ${INSPECTION_LIMITS.photos}장까지입니다.`);
    else setFiles([...files, ...ok]);
    setErrors(errs);
  }

  const ro = !canWrite;

  return (
    <form onSubmit={save} className="flex flex-col gap-6">
      <Link href="/admin/consults" className="text-base underline">
        ← 상담 목록
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          현장진단 결과 · {c.applicantName}
        </h1>
        <p className="text-base text-ink-2">
          연결 진단{" "}
          {c.assessmentId ? (
            <span className="font-mono">{diagnosisCode(c.assessmentId)}</span>
          ) : (
            "없음"
          )}
          {data.base.snapshotId && data.base.assessmentId && (
            <>
              {" · 비교 기준: "}
              <Link
                href={`/report/${data.base.assessmentId}/${data.base.snapshotId}`}
                className="underline"
              >
                {data.base.label}
              </Link>
            </>
          )}
        </p>
        {data.saved && (
          <p className="text-sm text-ink-2">
            마지막 저장 {data.saved.updatedByName ?? ""} ·{" "}
            {dateTime(data.saved.updatedAt)}
          </p>
        )}
      </div>

      {ro && (
        <Notice tone="info">
          보기 전용입니다. 현장진단 결과는 공사비 검수 권한이 있는
          담당자(석원)가 입력합니다.
        </Notice>
      )}
      {!data.original && (
        <Notice tone="warn">
          연결된 진단 견적이 없어 비교 없이 현장 결과만 기록합니다.
        </Notice>
      )}

      <fieldset disabled={ro} className="flex flex-col gap-6">
        <Card>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-base">
              진단일
              <input
                type="date"
                value={d.inspectedOn}
                onChange={(e) => set({ inspectedOn: e.target.value })}
                className={field}
              />
            </label>
            <label className="flex flex-col gap-1 text-base">
              진단자
              <input
                value={d.inspectorName}
                maxLength={INSPECTION_LIMITS.inspectorName}
                onChange={(e) => set({ inspectorName: e.target.value })}
                className={field}
              />
            </label>
          </div>
        </Card>

        <Card>
          <b className="text-lg">실측</b>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-base">
              연면적 (㎡)
              <NumberInput
                value={d.measured.floorArea ?? undefined}
                onChange={(v) =>
                  set({ measured: { ...d.measured, floorArea: v ?? null } })
                }
                className={field}
              />
            </label>
            <label className="flex flex-col gap-1 text-base">
              층수
              <NumberInput
                value={d.measured.floors ?? undefined}
                onChange={(v) =>
                  set({ measured: { ...d.measured, floors: v ?? null } })
                }
                className={field}
              />
            </label>
            <label className="flex flex-col gap-1 text-base">
              구조
              <select
                value={d.measured.structure}
                onChange={(e) =>
                  set({
                    measured: { ...d.measured, structure: e.target.value },
                  })
                }
                className={field}
              >
                <option value="">고르기…</option>
                {STRUCTURES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-base">
              지붕 재료
              <input
                value={d.measured.roofMaterial}
                maxLength={INSPECTION_LIMITS.text}
                placeholder="예: 기와, 강판, 슬레이트"
                onChange={(e) =>
                  set({
                    measured: { ...d.measured, roofMaterial: e.target.value },
                  })
                }
                className={field}
              />
            </label>
            <label className="flex min-h-12 items-center gap-3 text-base">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={d.measured.slate}
                onChange={(e) =>
                  set({ measured: { ...d.measured, slate: e.target.checked } })
                }
              />
              석면 슬레이트 지붕
            </label>
          </div>
        </Card>

        <Card>
          <b className="text-lg">위험 신호 확인</b>
          <div className="grid gap-3 md:grid-cols-3">
            {RISK_ITEMS.map((r) => (
              <label key={r.id} className="flex flex-col gap-1 text-base">
                {r.label}
                <select
                  value={d.risks[r.id]}
                  onChange={(e) =>
                    set({
                      risks: {
                        ...d.risks,
                        [r.id]: e.target.value as RiskCheck,
                      },
                    })
                  }
                  className={field}
                >
                  {(Object.keys(RISK_CHECK_LABEL) as RiskCheck[]).map((k) => (
                    <option key={k} value={k}>
                      {RISK_CHECK_LABEL[k]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </Card>

        <Card>
          <b className="text-lg">공정별 판정·확정 견적 (예비비 제외)</b>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-base">
              <thead>
                <tr className="border-b border-line text-left text-sm text-ink-2">
                  <th className="py-2">공정</th>
                  <th>원 진단</th>
                  <th>현장 판정</th>
                  <th className="text-right">확정 금액 (원)</th>
                  <th className="text-right">차이</th>
                  <th>메모</th>
                </tr>
              </thead>
              <tbody>
                {cmp.rows.map((r) => {
                  const p = d.processes[r.process];
                  return (
                    <tr key={r.process} className="border-b border-line">
                      <td className="py-2">{PROCESS_LABELS[r.process]}</td>
                      <td className="text-sm">
                        {r.originalGrade ? GRADE_LABEL[r.originalGrade] : "–"}
                        {r.originalCost ? ` · ${man(r.originalCost)}` : ""}
                      </td>
                      <td>
                        <select
                          aria-label={`${PROCESS_LABELS[r.process]} 현장 판정`}
                          value={p?.grade ?? "good"}
                          onChange={(e) =>
                            setProc(r.process, {
                              grade: e.target.value as ConditionGrade,
                            })
                          }
                          className={small}
                        >
                          {(Object.keys(GRADE_LABEL) as ConditionGrade[]).map(
                            (g) => (
                              <option key={g} value={g}>
                                {GRADE_LABEL[g]}
                              </option>
                            ),
                          )}
                        </select>
                      </td>
                      <td className="text-right">
                        <NumberInput
                          aria-label={`${PROCESS_LABELS[r.process]} 확정 금액`}
                          value={p?.amount ?? undefined}
                          onChange={(v) =>
                            setProc(r.process, { amount: v ?? null })
                          }
                          placeholder="비우면 미정"
                          className={`${small} w-36 text-right`}
                        />
                      </td>
                      <td className="text-right text-sm">
                        {signedMan(r.diff)}
                      </td>
                      <td>
                        <input
                          aria-label={`${PROCESS_LABELS[r.process]} 메모`}
                          value={p?.note ?? ""}
                          maxLength={INSPECTION_LIMITS.note}
                          onChange={(e) =>
                            setProc(r.process, { note: e.target.value })
                          }
                          className={`${small} w-full`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {addable.length > 0 && !ro && (
            <label className="flex flex-wrap items-center gap-2 text-sm">
              공정 추가
              <select
                value=""
                onChange={(e) =>
                  e.target.value && setProc(e.target.value as ProcessId, {})
                }
                className={small}
              >
                <option value="">고르기…</option>
                {addable.map((id) => (
                  <option key={id} value={id}>
                    {PROCESS_LABELS[id]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <dl className="grid grid-cols-[12rem_1fr] gap-y-1 text-base">
            <dt className="text-ink-2">원 진단 공정 소계</dt>
            <dd>{data.original ? man(cmp.originalSubtotal) : "–"}</dd>
            <dt className="text-ink-2">현장 확정 견적 합계</dt>
            <dd className="font-semibold">
              {man(cmp.confirmedSubtotal)}
              {!cmp.allConfirmed && cmp.confirmedSubtotal > 0 && (
                <span className="text-sm font-normal text-ink-2">
                  {" "}
                  (금액을 넣은 공정만 · 같은 공정의 원 진단{" "}
                  {man(cmp.originalOfConfirmed)})
                </span>
              )}
            </dd>
          </dl>
          <label className="flex max-w-xs flex-col gap-1 text-base">
            예상 공기 (일)
            <NumberInput
              value={d.days ?? undefined}
              onChange={(v) => set({ days: v ?? null })}
              className={field}
            />
          </label>
        </Card>

        <Card>
          <b className="text-lg">
            현장 사진 (선택, {INSPECTION_LIMITS.photos}장까지)
          </b>
          <InspectionPhotos
            photos={keptPhotos}
            readOnly={ro}
            onRemove={(p) => setRemoved([...removed, p])}
          />
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-2 text-sm">
              {files.map((f, i) => (
                <li
                  key={`${f.name}-${i}`}
                  className="flex items-center gap-1 rounded-md border border-accent px-2 py-1"
                >
                  {f.name} (새 사진)
                  <button
                    type="button"
                    className="text-crit underline"
                    onClick={() => setFiles(files.filter((_, k) => k !== i))}
                  >
                    빼기
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!ro && (
            <input
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
              onChange={(e) => {
                pick(e.target.files);
                e.target.value = "";
              }}
              className="text-sm"
            />
          )}
        </Card>

        <Card>
          <label className="flex flex-col gap-1 text-base">
            <b className="text-lg">종합 의견</b>
            <textarea
              value={d.summary}
              maxLength={INSPECTION_LIMITS.summary}
              rows={5}
              onChange={(e) => set({ summary: e.target.value })}
              placeholder="예: 북측 벽체 균열은 표면 균열로 구조 보강 불필요. 지붕은 전면 교체 권장."
              className="rounded-md border border-line-2 bg-surface p-3 text-base"
            />
          </label>
        </Card>
      </fieldset>

      {errors.length > 0 && (
        <Notice tone="crit" role="alert" title="저장하기 전에 고쳐 주세요">
          <ul className="list-disc pl-5">
            {errors.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Notice>
      )}
      {message && <p className="text-base">{message}</p>}
      {!ro && (
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "저장 중…" : "현장진단 결과 저장"}
          </Button>
        </div>
      )}
    </form>
  );
}

function InspectionPhotos({
  photos,
  readOnly,
  onRemove,
}: {
  photos: InspectionPhoto[];
  readOnly: boolean;
  onRemove: (p: InspectionPhoto) => void;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    Promise.all(
      photos.map(
        async (p) =>
          [p.path, await inspectionPhotoUrl(p.path).catch(() => "")] as const,
      ),
    ).then((pairs) => !cancelled && setUrls(Object.fromEntries(pairs)));
    return () => {
      cancelled = true;
    };
  }, [photos]);
  if (photos.length === 0)
    return <p className="text-base text-ink-2">올린 현장 사진이 없습니다.</p>;
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {photos.map((p) => (
        <figure key={p.path} className="flex flex-col gap-1">
          {urls[p.path] ? (
            <a href={urls[p.path]} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={urls[p.path]}
                alt={p.name}
                className="aspect-[4/3] w-full rounded-md border border-line object-cover"
              />
            </a>
          ) : (
            <div className="aspect-[4/3] rounded-md bg-surface-2" />
          )}
          {!readOnly && (
            <button
              type="button"
              className="self-start text-sm text-crit underline"
              onClick={() => onRemove(p)}
            >
              사진 빼기
            </button>
          )}
        </figure>
      ))}
    </div>
  );
}
