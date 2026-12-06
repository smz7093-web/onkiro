"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getBranch } from "@/lib/branches/store";
import { can } from "@/lib/permissions";
import {
  COST_KIND_LABELS,
  daysInMonth,
  emptyDay,
  shiftMonth,
  summarizeMonth,
  UNAVAILABLE_LABELS,
  UNAVAILABLE_REASONS,
  validateCosts,
  validateDaily,
  markUnavailable,
  operationStart,
  type CostItem,
  type CostKind,
  type DailyRecord,
  type UnavailableReason,
} from "@/lib/records/model";
import {
  firstSoldDate,
  listLog,
  listMonth,
  loadCosts,
  saveCosts,
  saveDays,
  type RecordLog,
} from "@/lib/records/store";
import { Button, Card, CardHead, Pill } from "@/components/ui";
import { dateTime, man, pct, won } from "./format";
import { NumberInput } from "./number-input";
import { AirbnbImport } from "./record-import";
import { monthLabel, thisMonth } from "./record-list";
import { useStaff } from "./staff-context";

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const weekday = (date: string) =>
  WEEK[new Date(`${date}T00:00:00Z`).getUTCDay()];

const same = (a: DailyRecord, b: DailyRecord) =>
  a.sold === b.sold &&
  a.netRevenue === b.netRevenue &&
  a.unavailable === b.unavailable &&
  (a.unavailable ? a.reason : null) === (b.unavailable ? b.reason : null) &&
  a.note.trim() === b.note.trim();

const cell = "h-10 rounded-md border border-line-2 bg-surface px-2 text-sm";

// 지점 실적 한 지점·한 달 (DAT-01, task.md 11.6): 요약 → 날짜별 기록 → 월 운영비 → 에어비앤비 가져오기 → 수정 이력
export function RecordBoard({ branchId }: { branchId: string }) {
  const { user, name, permissions } = useStaff();
  const allowed = can(permissions, "canEnterBranchRecords");
  const [branchName, setBranchName] = useState<string | null>(null);
  const [month, setMonth] = useState(thisMonth());
  const [saved, setSaved] = useState<Map<string, DailyRecord> | null>(null);
  const [draft, setDraft] = useState<Map<string, DailyRecord>>(new Map());
  const [costs, setCosts] = useState<CostItem[] | null>(null);
  const [costDraft, setCostDraft] = useState<CostItem[]>([]);
  const [log, setLog] = useState<RecordLog[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [firstSold, setFirstSold] = useState<string | null>(null);
  // 기간 판매 불가 (운영 전·휴업 등): 이 달 안의 날짜(일)
  const [rangeFrom, setRangeFrom] = useState("1");
  const [rangeTo, setRangeTo] = useState("1");
  const [rangeReason, setRangeReason] = useState<UnavailableReason>("closed");

  const fetchMonth = useCallback(
    () =>
      Promise.all([
        listMonth(branchId, month),
        loadCosts(branchId, month),
        listLog(branchId),
        firstSoldDate(branchId),
      ]),
    [branchId, month],
  );
  const apply = useCallback(
    ([days, c, l, first]: Awaited<ReturnType<typeof fetchMonth>>) => {
      setFirstSold(first);
      const m = new Map(days.map((d) => [d.date, d]));
      setSaved(m);
      setDraft(new Map(m));
      setCosts(c);
      setCostDraft(c.map((x) => ({ ...x })));
      setLog(l);
    },
    [],
  );
  const load = useCallback(() => fetchMonth().then(apply), [fetchMonth, apply]);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    getBranch(branchId).then(
      (b) => !cancelled && setBranchName(b?.name ?? branchId),
      () => {},
    );
    fetchMonth().then(
      (d) => !cancelled && apply(d),
      (e) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [allowed, branchId, fetchMonth, apply]);

  const dates = useMemo(() => daysInMonth(month), [month]);
  const dayOf = (date: string) => draft.get(date) ?? emptyDay(date);
  const changed = saved
    ? dates.filter((d) => !same(dayOf(d), saved.get(d) ?? emptyDay(d)))
    : [];
  const rowErrors = new Map(
    changed
      .map((d) => [d, validateDaily(dayOf(d))] as const)
      .filter(([, e]) => e.length > 0),
  );
  const costsChanged =
    costs !== null && JSON.stringify(costs) !== JSON.stringify(costDraft);
  const costErrors = validateCosts(costDraft);
  const start = operationStart(
    firstSold,
    month,
    [...draft.values()].filter((r) => r.sold).map((r) => r.date),
  );
  const summary = summarizeMonth(month, [...draft.values()], costDraft, start);

  if (!allowed)
    return (
      <p role="alert" className="text-base">
        지점 실적은 &lsquo;지점 실적 입력&rsquo; 권한이 있는 담당자만 볼 수
        있습니다.
      </p>
    );
  if (error)
    return (
      <p role="alert" className="text-base">
        불러오지 못했습니다: {error}
      </p>
    );
  if (!saved || !costs) return <p className="text-base">불러오는 중…</p>;

  const dirty = changed.length > 0 || costsChanged;
  const setDay = (date: string, patch: Partial<DailyRecord>) => {
    const next = new Map(draft);
    const cur = dayOf(date);
    const r = { ...cur, ...patch };
    // 손으로 고치면 출처는 직접 입력 (확인 코드는 남긴다)
    if (!same(r, cur)) r.source = "manual";
    next.set(date, r);
    setDraft(next);
  };

  function applyRange() {
    const pad = (x: string) => `${month}-${x.padStart(2, "0")}`;
    const ups = markUnavailable(
      pad(rangeFrom),
      pad(rangeTo),
      rangeReason,
      dayOf,
    );
    if (ups.length === 0) {
      setMessage("바꿀 날이 없습니다 (판매한 날은 건너뜁니다).");
      return;
    }
    const next = new Map(draft);
    for (const r of ups) next.set(r.date, r);
    setDraft(next);
    setMessage(
      `${ups.length}일을 '${UNAVAILABLE_LABELS[rangeReason]}'(으)로 표시했습니다. '변경 저장'을 눌러야 저장됩니다.`,
    );
  }

  function goMonth(n: number) {
    if (
      dirty &&
      !window.confirm("저장하지 않은 변경이 있습니다. 다른 달로 옮길까요?")
    )
      return;
    setMessage(null);
    setSaved(null);
    setMonth(shiftMonth(month, n));
  }

  async function saveAll() {
    if (rowErrors.size > 0 || costErrors.length > 0 || !saved || !costs) return;
    setBusy(true);
    setMessage(null);
    try {
      if (changed.length > 0)
        await saveDays(
          branchId,
          changed.map((d) => ({
            before: saved.get(d) ?? null,
            after: dayOf(d),
          })),
          user,
          name,
        );
      if (costsChanged)
        await saveCosts(branchId, month, costs, costDraft, user, name);
      setMessage(
        `저장했습니다${changed.length ? ` (날짜 ${changed.length}일` : " ("}${costsChanged ? `${changed.length ? ", " : ""}운영비` : ""}).`,
      );
      await load();
    } catch (e) {
      setMessage(
        `저장하지 못했습니다. ${e instanceof Error ? e.message : ""}`.trim(),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Link href="/admin/records" className="text-base underline">
        ← 지점 실적 목록
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{branchName ?? "…"} 실적</h1>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" onClick={() => goMonth(-1)} aria-label="이전 달">
            ◀
          </Button>
          <b className="min-w-28 text-center text-lg">{monthLabel(month)}</b>
          <Button size="sm" onClick={() => goMonth(1)} aria-label="다음 달">
            ▶
          </Button>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {(
          [
            ["순매출", man(summary.revenue)],
            [
              "판매 · 가동률",
              `${summary.nightsSold}박 · ${summary.occupancy === null ? "–" : pct(summary.occupancy)}`,
            ],
            ["1박 평균", summary.adr === null ? "–" : man(summary.adr)],
            ["운영비", man(summary.costTotal)],
            ["차감 후", man(summary.net)],
          ] as [string, string][]
        ).map(([k, v]) => (
          <div
            key={k}
            className="flex flex-col gap-1 rounded-lg bg-surface-2 p-4"
          >
            <dt className="text-sm text-ink-2">{k}</dt>
            <dd
              className={`text-xl font-semibold ${k === "차감 후" && summary.net < 0 ? "text-crit" : ""}`}
            >
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <p className="-mt-3 text-sm text-ink-2">
        {start === null
          ? "아직 숙박 기록이 없어 가동률을 계산하지 않습니다(첫 숙박일부터 계산)."
          : start > `${month}-31`
            ? `첫 숙박일(${start}) 전 달이라 가동률을 계산하지 않습니다.`
            : `가동률 = 판매 박 ÷ 판매 가능일(${
                summary.countedDays < summary.days
                  ? `첫 숙박일 ${Number(start.slice(5, 7))}/${Number(start.slice(8))}부터 ${summary.countedDays}일`
                  : `${summary.days}일`
              } − 판매 불가 ${summary.unavailableDays}일 = ${summary.availableDays}일).`}{" "}
        순매출은 플랫폼 수수료를 뺀 호스트 수입. 기록한 날{" "}
        {summary.recordedDays}/{summary.days}일
        {dirty && " · 저장하지 않은 변경 포함"}
      </p>

      {importing ? (
        <AirbnbImport
          branchId={branchId}
          onDone={(msg) => {
            setImporting(false);
            setMessage(msg);
            void load();
          }}
          onCancel={() => setImporting(false)}
        />
      ) : (
        <div>
          <Button
            onClick={() => {
              if (
                dirty &&
                !window.confirm(
                  "저장하지 않은 변경이 있습니다. 가져오기를 열면 지금 화면의 변경은 사라집니다.",
                )
              )
                return;
              setMessage(null);
              setImporting(true);
            }}
          >
            에어비앤비 내역 가져오기
          </Button>
        </div>
      )}

      <Card>
        <CardHead title="날짜별 기록" />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">기간 판매 불가</span>
          <select
            className={cell}
            value={rangeFrom}
            aria-label="시작일"
            disabled={busy}
            onChange={(e) => setRangeFrom(e.target.value)}
          >
            {dates.map((d) => (
              <option key={d} value={String(Number(d.slice(8)))}>
                {Number(d.slice(8))}일
              </option>
            ))}
          </select>
          ~
          <select
            className={cell}
            value={rangeTo}
            aria-label="종료일"
            disabled={busy}
            onChange={(e) => setRangeTo(e.target.value)}
          >
            {dates.map((d) => (
              <option key={d} value={String(Number(d.slice(8)))}>
                {Number(d.slice(8))}일
              </option>
            ))}
          </select>
          <select
            className={cell}
            value={rangeReason}
            aria-label="사유"
            disabled={busy}
            onChange={(e) =>
              setRangeReason(e.target.value as UnavailableReason)
            }
          >
            {UNAVAILABLE_REASONS.map((k) => (
              <option key={k} value={k}>
                {UNAVAILABLE_LABELS[k]}
              </option>
            ))}
          </select>
          <Button size="sm" disabled={busy} onClick={applyRange}>
            표시
          </Button>
          <span className="text-ink-2">
            첫 숙박일 전 날은 자동으로 가동률에서 빠집니다. 그 뒤 쉬거나 정비한
            날을 표시하세요.
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="bg-surface-2">
              <tr>
                <th className="p-2">날짜</th>
                <th className="p-2">판매</th>
                <th className="p-2">순매출(원)</th>
                <th className="p-2">판매 불가</th>
                <th className="p-2">메모</th>
                <th className="p-2">출처</th>
              </tr>
            </thead>
            <tbody>
              {dates.map((date) => {
                const r = dayOf(date);
                const wd = weekday(date);
                const isChanged = changed.includes(date);
                const errs = rowErrors.get(date);
                return (
                  <tr
                    key={date}
                    className={`border-t border-line align-top ${isChanged ? "bg-accent-soft" : ""}`}
                  >
                    <td
                      className={`p-2 whitespace-nowrap ${wd === "일" ? "text-crit" : wd === "토" ? "text-info" : ""}`}
                    >
                      {Number(date.slice(8))}일 ({wd})
                    </td>
                    <td className="p-2">
                      <input
                        type="checkbox"
                        className="size-5"
                        checked={r.sold}
                        disabled={busy}
                        aria-label={`${date} 판매`}
                        onChange={(e) =>
                          setDay(date, {
                            sold: e.target.checked,
                            netRevenue: e.target.checked ? r.netRevenue : 0,
                            unavailable: e.target.checked
                              ? false
                              : r.unavailable,
                          })
                        }
                      />
                    </td>
                    <td className="p-2">
                      <NumberInput
                        className={`${cell} w-32 text-right`}
                        aria-label={`${date} 순매출`}
                        value={r.sold ? r.netRevenue : undefined}
                        readOnly={!r.sold || busy}
                        placeholder={r.sold ? "0" : ""}
                        onChange={(v) =>
                          setDay(date, { netRevenue: Math.round(v ?? 0) })
                        }
                      />
                    </td>
                    <td className="p-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          className="size-5"
                          checked={r.unavailable}
                          disabled={busy || r.sold}
                          aria-label={`${date} 판매 불가`}
                          onChange={(e) =>
                            setDay(date, {
                              unavailable: e.target.checked,
                              reason: e.target.checked
                                ? (r.reason ?? "maintenance")
                                : null,
                            })
                          }
                        />
                        {r.unavailable && (
                          <select
                            className={cell}
                            value={r.reason ?? "maintenance"}
                            aria-label={`${date} 판매 불가 사유`}
                            disabled={busy}
                            onChange={(e) =>
                              setDay(date, {
                                reason: e.target.value as UnavailableReason,
                              })
                            }
                          >
                            {UNAVAILABLE_REASONS.map((k) => (
                              <option key={k} value={k}>
                                {UNAVAILABLE_LABELS[k]}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </td>
                    <td className="p-2">
                      <input
                        className={`${cell} w-full min-w-32`}
                        value={r.note}
                        maxLength={200}
                        disabled={busy}
                        aria-label={`${date} 메모`}
                        onChange={(e) => setDay(date, { note: e.target.value })}
                      />
                      {errs && (
                        <p role="alert" className="mt-1 text-xs text-crit">
                          {errs.join(" · ")}
                        </p>
                      )}
                    </td>
                    <td className="p-2 whitespace-nowrap">
                      {r.source === "airbnb" ? (
                        <Pill tone="info">에어비앤비</Pill>
                      ) : r.sold || r.unavailable || r.note ? (
                        <span className="text-xs text-ink-2">직접 입력</span>
                      ) : null}
                      {r.bookingRef && (
                        <span className="block text-xs text-muted">
                          {r.bookingRef}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHead title={`${monthLabel(month)} 운영비`} />
        <p className="text-sm text-ink-2">
          관리비·공과금·청소·소모품·플랫폼 외 수수료 등. 고정비는 매달 나가는
          비용, 변동비는 판매에 따라 달라지는 비용입니다.
        </p>
        <ul className="flex flex-col gap-2">
          {costDraft.map((c, n) => (
            <li
              key={n}
              className="grid items-center gap-2 sm:grid-cols-[1fr_10rem_8rem_auto]"
            >
              <input
                className={`${cell} h-12 text-base`}
                value={c.name}
                maxLength={40}
                placeholder="항목 (예: 전기요금)"
                aria-label={`운영비 ${n + 1} 항목`}
                disabled={busy}
                onChange={(e) =>
                  setCostDraft(
                    costDraft.map((x, k) =>
                      k === n ? { ...x, name: e.target.value } : x,
                    ),
                  )
                }
              />
              <NumberInput
                className={`${cell} h-12 text-right text-base`}
                aria-label={`운영비 ${n + 1} 금액`}
                value={c.amount}
                readOnly={busy}
                onChange={(v) =>
                  setCostDraft(
                    costDraft.map((x, k) =>
                      k === n ? { ...x, amount: Math.round(v ?? 0) } : x,
                    ),
                  )
                }
              />
              <select
                className={`${cell} h-12 text-base`}
                value={c.kind}
                aria-label={`운영비 ${n + 1} 구분`}
                disabled={busy}
                onChange={(e) =>
                  setCostDraft(
                    costDraft.map((x, k) =>
                      k === n ? { ...x, kind: e.target.value as CostKind } : x,
                    ),
                  )
                }
              >
                {(Object.keys(COST_KIND_LABELS) as CostKind[]).map((k) => (
                  <option key={k} value={k}>
                    {COST_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  setCostDraft(costDraft.filter((_, k) => k !== n))
                }
              >
                빼기
              </Button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={busy || costDraft.length >= 30}
            onClick={() =>
              setCostDraft([
                ...costDraft,
                { name: "", amount: 0, kind: "fixed" },
              ])
            }
          >
            + 항목 추가
          </Button>
          <span className="text-sm text-ink-2">
            고정비 {won(summary.fixedCost)} · 변동비 {won(summary.variableCost)}
          </span>
        </div>
        {costErrors.length > 0 && (
          <p role="alert" className="text-sm text-crit">
            {costErrors.join(" · ")}
          </p>
        )}
      </Card>

      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-line bg-paper py-3">
        <Button
          variant="primary"
          disabled={
            busy || !dirty || rowErrors.size > 0 || costErrors.length > 0
          }
          onClick={saveAll}
        >
          {busy
            ? "저장 중…"
            : dirty
              ? `변경 저장 (날짜 ${changed.length}일${costsChanged ? " · 운영비" : ""})`
              : "변경 없음"}
        </Button>
        {dirty && !busy && (
          <Button onClick={() => void load()}>되돌리기</Button>
        )}
        {(rowErrors.size > 0 || costErrors.length > 0) && (
          <span className="text-sm text-crit">
            빨간 글씨를 고쳐야 저장됩니다.
          </span>
        )}
        {message && (
          <span role="status" className="text-base">
            {message}
          </span>
        )}
      </div>

      <Card>
        <CardHead title="수정 이력 (최근 30건)" />
        {log.length === 0 ? (
          <p className="text-sm text-ink-2">아직 기록이 없습니다.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {log.map((l) => (
              <li key={l.id} className="flex flex-wrap gap-x-3">
                <span className="text-ink-2">{dateTime(l.at)}</span>
                <span>{l.byName ?? ""}</span>
                <span>{describeLog(l)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function describeDay(x: Record<string, unknown> | null) {
  if (!x) return "기록 없음";
  if (x.sold) return `판매 ${won(Number(x.netRevenue ?? 0))}`;
  if (x.unavailable)
    return `판매 불가(${UNAVAILABLE_LABELS[x.reason as UnavailableReason] ?? "기타"})`;
  return "판매 안 함";
}

function describeLog(l: RecordLog) {
  if (l.kind === "costs")
    return `${monthLabel(l.key)} 운영비 ${l.action === "delete" ? "모두 지움" : "저장"}`;
  if (l.action === "import") {
    const a = l.after ?? {};
    return `에어비앤비 가져오기 ${a.days}일 (${a.from} ~ ${a.to}, 순매출 ${won(Number(a.revenue ?? 0))})`;
  }
  return `${l.key}: ${describeDay(l.before)} → ${l.action === "delete" ? "기록 지움" : describeDay(l.after)}`;
}
