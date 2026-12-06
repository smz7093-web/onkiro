"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getBranch } from "@/lib/branches/store";
import {
  canEditEntry,
  canReviewEntry,
  isSelfReviewed,
  compareCosts,
  COST_LIMITS,
  COST_STATUS_LABEL,
  evidenceFileError,
  validateCostDraft,
  type CostDraft,
  type CostEntry,
  type CostEvidence,
  type CostStatus,
} from "@/lib/costs/compare";
import {
  addCost,
  deleteCost,
  evidenceUrl,
  findAssessmentByCode,
  getBaseline,
  listCosts,
  reviewCost,
  setBaseline,
  updateCost,
  type CostBaseline,
} from "@/lib/costs/store";
import { getSnapshot } from "@/lib/diagnosis/snapshot-store";
import { diagnosisCode } from "@/lib/diagnosis/store";
import {
  PROCESS_IDS,
  PROCESS_LABELS,
  type EstimateResult,
  type ProcessId,
} from "@/lib/engine/types";
import { can } from "@/lib/permissions";
import { Button, Card, Notice, Pill, type PillTone } from "@/components/ui";
import { dateTime, man, won } from "./format";
import { NumberInput } from "./number-input";
import { useStaff } from "./staff-context";

const TONE: Record<CostStatus, PillTone> = {
  pending: "warn",
  approved: "good",
  rejected: "crit",
};
const field =
  "h-12 w-full rounded-md border border-line-2 bg-surface px-3 text-base text-ink";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const signedPct = (r: number | null) =>
  r === null ? "–" : `${r > 0 ? "+" : ""}${(r * 100).toFixed(1)}%`;

// 지점 실제 공사비 (CON-07, task.md 11.5, 목업 adm-cost)
export function CostBoard({ branchId }: { branchId: string }) {
  const { user, name, permissions } = useStaff();
  const allowed = can(permissions, "canReviewCosts");
  const isAdmin = permissions.role === "admin";
  const [branchName, setBranchName] = useState<string>(branchId);
  const [baseline, setBaselineState] = useState<CostBaseline | null>(null);
  const [estimate, setEstimate] = useState<EstimateResult | null>(null);
  const [entries, setEntries] = useState<CostEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CostEntry | "new" | null>(null);

  const [tick, setTick] = useState(0);
  // 다시 읽기: 숫자를 올리면 아래 effect가 다시 불러온다
  const reload = useCallback(async () => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    (async () => {
      const [b, base, list] = await Promise.all([
        getBranch(branchId),
        getBaseline(branchId),
        listCosts(branchId),
      ]);
      const est = base
        ? ((await getSnapshot(base.assessmentId, base.snapshotId))?.estimate ??
          null)
        : null;
      return { b, base, list, est };
    })().then(
      ({ b, base, list, est }) => {
        if (cancelled) return;
        setBranchName(b?.name || branchId);
        setBaselineState(base);
        setEntries(list);
        setEstimate(est);
      },
      (e) => !cancelled && setError(errText(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [allowed, branchId, tick]);

  if (!allowed)
    return (
      <p role="alert" className="text-base">
        실제 공사비는 &lsquo;공사비 검수&rsquo; 권한이 있는 담당자만 볼 수
        있습니다.
      </p>
    );
  if (error)
    return (
      <p role="alert" className="text-base">
        불러오지 못했습니다: {error}
      </p>
    );
  if (!entries) return <p className="text-base">불러오는 중…</p>;

  const cmp = compareCosts(estimate, entries);
  const pendingForMe = entries.filter((e) =>
    canReviewEntry(e, user.uid, true, isAdmin),
  ).length;

  return (
    <div className="flex flex-col gap-6">
      <Link href="/admin/costs" className="text-base underline">
        ← 실제 공사비 지점 목록
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{branchName} · 실제 공사비</h1>
        <div className="flex flex-wrap items-center gap-2">
          {pendingForMe > 0 && (
            <Pill tone="warn">내가 검수할 {pendingForMe}건</Pill>
          )}
          <Button variant="primary" onClick={() => setEditing("new")}>
            + 공정 비용 입력
          </Button>
        </div>
      </div>

      <BaselineCard
        branchId={branchId}
        baseline={baseline}
        onChanged={reload}
        user={user}
        userName={name}
      />

      {editing && (
        <CostForm
          key={editing === "new" ? "new" : editing.id}
          branchId={branchId}
          entry={editing === "new" ? null : editing}
          onDone={async () => {
            setEditing(null);
            await reload();
          }}
          onCancel={() => setEditing(null)}
          user={user}
          userName={name}
        />
      )}

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">예측 vs 실제 (공정 소계)</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-base">
            <thead>
              <tr className="border-b border-line text-left text-sm text-ink-2">
                <th className="py-2">공정</th>
                <th className="text-right">예측</th>
                <th className="text-right">실제(검수 완료)</th>
                <th className="text-right">오차</th>
                <th className="text-right">공기(일)</th>
                <th className="text-right">증빙</th>
                <th className="text-right">검수 대기</th>
              </tr>
            </thead>
            <tbody>
              {cmp.rows.map((r) => (
                <tr key={r.process} className="border-b border-line">
                  <td className="py-2">{PROCESS_LABELS[r.process]}</td>
                  <td className="text-right">
                    {r.predicted ? man(r.predicted) : "–"}
                  </td>
                  <td className="text-right">
                    {r.actual ? man(r.actual) : "–"}
                  </td>
                  <td className="text-right">{signedPct(r.error)}</td>
                  <td className="text-right">{r.days || "–"}</td>
                  <td className="text-right">
                    {r.evidence}
                    {r.noEvidence > 0 && (
                      <span className="text-crit"> (없음 {r.noEvidence})</span>
                    )}
                  </td>
                  <td className="text-right">
                    {r.pending ? man(r.pending) : "–"}
                  </td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="py-2">공정 소계 (예비비 제외)</td>
                <td className="text-right">{man(cmp.predictedSubtotal)}</td>
                <td className="text-right">{man(cmp.actualSubtotal)}</td>
                <td className="text-right">{signedPct(cmp.error)}</td>
                <td className="text-right">{cmp.days || "–"}</td>
                <td />
                <td className="text-right">
                  {cmp.pendingTotal ? man(cmp.pendingTotal) : "–"}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <Notice tone="info">
          오차 = (실제 − 예측) ÷ 실제. 소계는 검수 완료 실적이 있는 공정만
          더합니다(공사가 끝나지 않은 공정까지 넣으면 오차가 부풀려집니다).
          예측은 기준 진단 견적의 공정별 비용이며 예비비는 실제 공정 비용이
          아니라서 뺍니다. 검수 대기·반려 항목은 계산에 넣지 않습니다.
          {cmp.mape !== null &&
            ` 공정별 절대 오차 평균(MAPE): ${(cmp.mape * 100).toFixed(1)}%.`}
        </Notice>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">입력 기록</h2>
        {entries.length === 0 ? (
          <p className="text-base text-ink-2">
            아직 입력한 공사비가 없습니다. &lsquo;+ 공정 비용 입력&rsquo;으로
            시작하세요.
          </p>
        ) : (
          entries.map((e) => (
            <CostEntryCard
              key={e.id}
              branchId={branchId}
              entry={e}
              canReview={canReviewEntry(e, user.uid, true, isAdmin)}
              canEdit={canEditEntry(e, user.uid, isAdmin)}
              onEdit={() => setEditing(e)}
              onChanged={reload}
              user={user}
              userName={name}
            />
          ))
        )}
      </section>
    </div>
  );
}

type UserProps = {
  user: ReturnType<typeof useStaff>["user"];
  userName: string | null;
};

function BaselineCard({
  branchId,
  baseline,
  onChanged,
  user,
  userName,
}: {
  branchId: string;
  baseline: CostBaseline | null;
  onChanged: () => Promise<void>;
} & UserProps) {
  const [open, setOpen] = useState(!baseline);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function link(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const a = await findAssessmentByCode(code);
      await setBaseline(branchId, a, user, userName);
      setOpen(false);
      setCode("");
      await onChanged();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card variant="flat">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-1 text-base">
          <b>기준 진단 (예측)</b>
          {baseline ? (
            <span>
              <span className="font-mono">
                {diagnosisCode(baseline.assessmentId)}
              </span>{" "}
              · {baseline.address ?? "주소 없음"} ·{" "}
              {baseline.kind === "review" ? "담당자 검수 견적" : "자동 견적"}{" "}
              <Link
                href={`/report/${baseline.assessmentId}/${baseline.snapshotId}`}
                className="underline"
              >
                리포트
              </Link>
              <span className="block text-sm text-ink-2">
                연결 {baseline.setByName ?? ""} · {dateTime(baseline.setAt)}
              </span>
            </span>
          ) : (
            <span className="text-ink-2">
              아직 연결하지 않았습니다. 이 집으로 만든 진단의 코드를 넣으세요.
            </span>
          )}
        </div>
        {baseline && !open && (
          <Button size="sm" onClick={() => setOpen(true)}>
            기준 진단 바꾸기
          </Button>
        )}
      </div>
      {open && (
        <form onSubmit={link} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-base">
            진단 코드
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="DX-XXXXXXXX"
              className="h-12 w-56 rounded-lg border border-line-2 bg-surface px-3 font-mono"
            />
          </label>
          <Button type="submit" disabled={busy || code.trim().length < 8}>
            {busy ? "연결 중…" : "연결"}
          </Button>
          {baseline && (
            <Button variant="ghost" onClick={() => setOpen(false)}>
              취소
            </Button>
          )}
          <p className="basis-full text-sm text-ink-2">
            담당자 검수(보정) 견적이 지금 입력 기준이면 그 견적, 아니면 자동
            견적을 기준으로 씁니다. 진단 검수 권한이 있어야 진단을 찾을 수
            있습니다.
          </p>
        </form>
      )}
      {error && (
        <Notice tone="crit" role="alert">
          {error}
        </Notice>
      )}
    </Card>
  );
}

function CostEntryCard({
  branchId,
  entry: e,
  canReview,
  canEdit,
  onEdit,
  onChanged,
  user,
  userName,
}: {
  branchId: string;
  entry: CostEntry;
  canReview: boolean;
  canEdit: boolean;
  onEdit: () => void;
  onChanged: () => Promise<void>;
} & UserProps) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function run(f: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await f();
      await onChanged();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function open(ev: CostEvidence) {
    try {
      window.open(await evidenceUrl(ev.path), "_blank", "noopener");
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={TONE[e.status]}>{COST_STATUS_LABEL[e.status]}</Pill>
        <b className="text-base">{PROCESS_LABELS[e.process]}</b>
        {e.material && <span className="text-base">{e.material}</span>}
        <span className="ml-auto text-base font-semibold">{won(e.amount)}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
        <span>공기 {e.days}일</span>
        <span>
          입력 {e.enteredByName ?? ""} · {dateTime(e.enteredAt)}
        </span>
        {e.reviewedAt && (
          <span>
            {e.status === "approved"
              ? isSelfReviewed(e)
                ? "본인 검수"
                : "검수"
              : "반려"}{" "}
            {e.reviewedByName ?? ""} · {dateTime(e.reviewedAt)}
          </span>
        )}
      </div>
      {e.note && <p className="text-base whitespace-pre-line">{e.note}</p>}
      {e.status === "rejected" && e.rejectReason && (
        <Notice tone="crit">반려 사유: {e.rejectReason}</Notice>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-ink-2">증빙</span>
        {e.evidence.length === 0 ? (
          <span className="text-crit">없음</span>
        ) : (
          e.evidence.map((ev) => (
            <button
              key={ev.path}
              type="button"
              onClick={() => open(ev)}
              className="inline-flex h-10 items-center rounded-md border border-line-2 px-2 underline"
            >
              {ev.name}
            </button>
          ))
        )}
      </div>
      {(canReview || canEdit) && (
        <div className="flex flex-wrap gap-2">
          {canReview && !rejecting && (
            <>
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  run(() =>
                    reviewCost(branchId, e.id, true, "", user, userName),
                  )
                }
              >
                {e.enteredBy === user.uid ? "본인 검수 완료" : "검수 완료"}
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => setRejecting(true)}
              >
                반려…
              </Button>
            </>
          )}
          {canEdit && (
            <>
              <Button size="sm" disabled={busy} onClick={onEdit}>
                {e.status === "rejected" ? "고쳐서 다시 올리기" : "수정"}
              </Button>
              {!confirmDelete ? (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                >
                  삭제…
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onClick={() => run(() => deleteCost(branchId, e))}
                  >
                    삭제 확인 (증빙 파일도 지움)
                  </Button>
                  <Button size="sm" onClick={() => setConfirmDelete(false)}>
                    취소
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      )}
      {!canReview && e.status === "pending" && e.enteredBy === user.uid && (
        <p className="text-sm text-ink-2">
          본인이 입력한 건이라 다른 담당자가 검수합니다.
        </p>
      )}
      {rejecting && (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-base">
            반려 사유 (입력한 사람에게 보입니다)
            <input
              value={reason}
              onChange={(ev) => setReason(ev.target.value)}
              maxLength={COST_LIMITS.rejectReason}
              placeholder="예: 세금계산서 금액과 다름, 공정 분류 확인 필요"
              className={field}
            />
          </label>
          <div className="flex gap-2">
            <Button
              variant="danger"
              size="sm"
              disabled={busy || reason.trim().length < 2}
              onClick={() =>
                run(async () => {
                  await reviewCost(
                    branchId,
                    e.id,
                    false,
                    reason,
                    user,
                    userName,
                  );
                  setRejecting(false);
                  setReason("");
                })
              }
            >
              반려 확인
            </Button>
            <Button size="sm" onClick={() => setRejecting(false)}>
              취소
            </Button>
          </div>
        </div>
      )}
      {error && (
        <Notice tone="crit" role="alert">
          {error}
        </Notice>
      )}
    </Card>
  );
}

function CostForm({
  branchId,
  entry,
  onDone,
  onCancel,
  user,
  userName,
}: {
  branchId: string;
  entry: CostEntry | null;
  onDone: () => Promise<void>;
  onCancel: () => void;
} & UserProps) {
  const [draft, setDraft] = useState<CostDraft>(
    entry
      ? {
          process: entry.process,
          material: entry.material,
          amount: entry.amount,
          days: entry.days,
          note: entry.note,
        }
      : {
          process: "",
          material: "",
          amount: undefined,
          days: undefined,
          note: "",
        },
  );
  const [files, setFiles] = useState<File[]>([]);
  const [removed, setRemoved] = useState<CostEvidence[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const kept = (entry?.evidence ?? []).filter(
    (ev) => !removed.some((r) => r.path === ev.path),
  );

  function pick(list: FileList | null) {
    const picked = Array.from(list ?? []);
    const bad = picked
      .map((f) => [f.name, evidenceFileError(f)] as const)
      .filter(([, err]) => err);
    const ok = picked.filter((f) => !evidenceFileError(f));
    const total = kept.length + files.length + ok.length;
    const errs = bad.map(([n, err]) => `${n}: ${err}`);
    if (total > COST_LIMITS.evidence)
      errs.push(`증빙은 ${COST_LIMITS.evidence}개까지입니다.`);
    setErrors(errs);
    if (total <= COST_LIMITS.evidence) setFiles([...files, ...ok]);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const errs = validateCostDraft(draft);
    setErrors(errs);
    if (errs.length) return;
    setBusy(true);
    try {
      if (entry) await updateCost(branchId, entry, draft, files, removed);
      else await addCost(branchId, draft, files, user, userName);
      await onDone();
    } catch (err) {
      setErrors([errText(err)]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={save} className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">
          {entry
            ? "공정 비용 수정 (저장하면 다시 검수 대기)"
            : "공정 비용 입력"}
        </h2>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-base">
            공정
            <select
              value={draft.process}
              onChange={(ev) =>
                setDraft({ ...draft, process: ev.target.value as ProcessId })
              }
              className={field}
            >
              <option value="">고르기…</option>
              {PROCESS_IDS.map((id) => (
                <option key={id} value={id}>
                  {PROCESS_LABELS[id]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-base">
            자재·내용
            <input
              value={draft.material}
              maxLength={COST_LIMITS.material}
              onChange={(ev) =>
                setDraft({ ...draft, material: ev.target.value })
              }
              placeholder="예: 기와 교체, 방수 시트"
              className={field}
            />
          </label>
          <label className="flex flex-col gap-1 text-base">
            금액 (원, 부가세 포함 실제 지출)
            <NumberInput
              value={draft.amount}
              onChange={(v) => setDraft({ ...draft, amount: v })}
              placeholder="예: 7,200,000 또는 720만"
              className={field}
            />
          </label>
          <label className="flex flex-col gap-1 text-base">
            공기 (일)
            <NumberInput
              value={draft.days}
              onChange={(v) => setDraft({ ...draft, days: v })}
              placeholder="예: 7"
              className={field}
            />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-base">
          메모
          <textarea
            value={draft.note}
            maxLength={COST_LIMITS.note}
            onChange={(ev) => setDraft({ ...draft, note: ev.target.value })}
            rows={2}
            className="rounded-md border border-line-2 bg-surface p-3 text-base"
          />
        </label>
        <div className="flex flex-col gap-2 text-base">
          <span>
            증빙 (세금계산서·견적서·사진, PDF·사진 15MB까지,{" "}
            {COST_LIMITS.evidence}개까지)
          </span>
          {(kept.length > 0 || files.length > 0) && (
            <ul className="flex flex-wrap gap-2 text-sm">
              {kept.map((ev) => (
                <li
                  key={ev.path}
                  className="flex items-center gap-1 rounded-md border border-line-2 px-2 py-1"
                >
                  {ev.name}
                  <button
                    type="button"
                    className="text-crit underline"
                    onClick={() => setRemoved([...removed, ev])}
                  >
                    빼기
                  </button>
                </li>
              ))}
              {files.map((f, i) => (
                <li
                  key={`${f.name}-${i}`}
                  className="flex items-center gap-1 rounded-md border border-accent px-2 py-1"
                >
                  {f.name} (새 파일)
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
          <input
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf"
            onChange={(ev) => {
              pick(ev.target.files);
              ev.target.value = "";
            }}
            className="text-sm"
          />
        </div>
        {errors.length > 0 && (
          <Notice tone="crit" role="alert">
            <ul className="list-disc pl-5">
              {errors.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </Notice>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "저장 중…" : entry ? "수정 저장" : "입력 (검수 대기로)"}
          </Button>
          <Button onClick={onCancel} disabled={busy}>
            취소
          </Button>
        </div>
      </form>
    </Card>
  );
}
