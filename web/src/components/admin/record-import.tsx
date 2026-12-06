"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AIRBNB_COLUMN_LABELS,
  expandBooking,
  parseAirbnb,
  planImport,
  type DailyRecord,
} from "@/lib/records/model";
import { importDays, listDays } from "@/lib/records/store";
import { Button, Card, CardHead, Notice, Pill } from "@/components/ui";
import { won } from "./format";
import { useStaff } from "./staff-context";

async function readCsv(f: File) {
  // 에어비앤비 CSV는 UTF-8. 엑셀에서 다시 저장한 옛 'CSV'(EUC-KR)도 읽는다
  const buf = await f.arrayBuffer();
  const s = new TextDecoder("utf-8").decode(buf);
  return s.includes("�") ? new TextDecoder("euc-kr").decode(buf) : s;
}

// 에어비앤비 예약·수입 내역 가져오기 (DAT-01, 12/6). 예약 한 건을 숙박한 날짜별 기록으로 나눠 저장한다.
// 게스트 이름·연락처는 읽지 않고, 확인 코드만 남긴다
export function AirbnbImport({
  branchId,
  onDone,
  onCancel,
}: {
  branchId: string;
  onDone: (msg: string) => void;
  onCancel: () => void;
}) {
  const { user, name } = useStaff();
  const [text, setText] = useState("");
  const [listing, setListing] = useState<string | null>(null);
  const [existing, setExisting] = useState<{
    key: string;
    map: Map<string, DailyRecord>;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const table = useMemo(() => (text.trim() ? parseAirbnb(text) : null), [text]);
  // 숙소가 여러 개면 이 지점 숙소를 고른다 (하나면 그것)
  const chosen =
    table && table.listings.length > 1
      ? listing && table.listings.includes(listing)
        ? listing
        : null
      : null;
  const needListing = !!table && table.listings.length > 1 && !chosen;
  const range = useMemo(() => {
    if (!table) return null;
    const ds = table.bookings
      .filter(
        (b) => !b.skip && !b.errors.length && (!chosen || b.listing === chosen),
      )
      .flatMap((b) => expandBooking(b).map((r) => r.date))
      .sort();
    return ds.length ? { from: ds[0], to: ds[ds.length - 1] } : null;
  }, [table, chosen]);
  const rangeKey = range ? `${range.from}~${range.to}` : "";

  // 덮어쓰기를 알려 주려고, 가져올 기간에 이미 저장된 기록을 읽는다
  useEffect(() => {
    if (!range) return;
    let cancelled = false;
    listDays(branchId, range.from, range.to).then(
      (days) =>
        !cancelled &&
        setExisting({
          key: rangeKey,
          map: new Map(days.map((d) => [d.date, d])),
        }),
      (e) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [branchId, range, rangeKey]);

  const ready = !!range && existing?.key === rangeKey;
  const plan =
    table && !table.missing.length && !needListing && ready
      ? planImport(table, chosen, existing.map)
      : null;
  const counts = table
    ? {
        ok: table.bookings.filter(
          (b) =>
            !b.skip && !b.errors.length && (!chosen || b.listing === chosen),
        ).length,
        other: chosen
          ? table.bookings.filter(
              (b) => !b.skip && !b.errors.length && b.listing !== chosen,
            ).length
          : 0,
        skipped: table.bookings.filter((b) => b.skip).length,
        bad: table.bookings.filter((b) => !b.skip && b.errors.length).length,
      }
    : null;

  async function run() {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      await importDays(branchId, plan.records, user, name);
      onDone(
        `에어비앤비 내역에서 ${plan.records.length}일을 저장했습니다 (순매출 ${won(
          plan.records.reduce((n, r) => n + r.netRevenue, 0),
        )}).`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Card variant="highlight">
      <CardHead title="에어비앤비 내역 가져오기" />
      <ol className="list-decimal pl-6 text-base text-ink-2">
        <li>
          에어비앤비 호스트 화면에서 <b>예약 내역</b> 또는 <b>수입 내역</b>을
          CSV로 내려받아 아래에서 고르거나, 내용을 복사해 붙여 넣습니다.
        </li>
        <li>
          예약 한 건을 숙박한 날짜별로 나눠 &lsquo;판매&rsquo;로 기록하고,
          수입은 박 수대로 나눕니다. 취소된 예약과 대금 지급·조정 줄은
          건너뜁니다.
        </li>
        <li>
          게스트 이름·연락처는 읽지 않습니다. 확인 코드만 남깁니다. 날짜에 써 둔
          메모는 그대로 둡니다.
        </li>
      </ol>
      <textarea
        className="min-h-32 w-full rounded-lg border border-line-2 bg-surface p-3 font-mono text-sm"
        value={text}
        placeholder="CSV 내용을 붙여 넣거나 아래에서 파일을 고르세요"
        onChange={(e) => setText(e.target.value)}
        disabled={busy}
        aria-label="에어비앤비 CSV 붙여 넣기"
      />
      <label className="flex flex-col gap-1 text-base">
        <span className="font-semibold">CSV 파일</span>
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void readCsv(f).then(setText);
          }}
        />
      </label>

      {table && table.missing.length > 0 && (
        <Notice tone="crit" role="alert">
          필요한 칸을 찾지 못했습니다: {table.missing.join(", ")}. 에어비앤비
          예약 내역·수입 내역 CSV인지 확인해 주세요. 머리글:{" "}
          {table.headers.join(", ") || "(없음)"}
        </Notice>
      )}

      {table && !table.missing.length && (
        <>
          <p className="text-base">
            알아본 칸:{" "}
            {table.headers.map((h, i) => {
              const c = table.columns[i];
              return c ? (
                <span key={i} className="mr-3 inline-block">
                  {h} → <b>{AIRBNB_COLUMN_LABELS[c]}</b>
                </span>
              ) : null;
            })}
          </p>
          {table.listings.length > 1 && (
            <label className="flex flex-col gap-1 text-base">
              <span className="font-semibold">
                이 지점의 숙소를 고르세요 (파일에 숙소가 {table.listings.length}
                개)
              </span>
              <select
                className="h-12 rounded-lg border border-line-2 bg-surface px-3 text-base"
                value={chosen ?? ""}
                onChange={(e) => setListing(e.target.value || null)}
                disabled={busy}
              >
                <option value="">숙소 고르기…</option>
                {table.listings.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          )}
          {counts && (
            <p className="text-base">
              예약 {counts.ok}건을 읽었습니다
              {counts.other > 0 && ` · 다른 숙소 ${counts.other}건 제외`}
              {counts.skipped > 0 && ` · 건너뜀 ${counts.skipped}줄`}
              {counts.bad > 0 && ` · 읽지 못함 ${counts.bad}줄`}.
            </p>
          )}
          {table.bookings.some((b) => !b.skip && b.errors.length > 0) && (
            <Notice tone="warn" title="읽지 못한 줄">
              {table.bookings
                .filter((b) => !b.skip && b.errors.length > 0)
                .slice(0, 10)
                .map((b) => (
                  <p key={b.line}>
                    {b.line}번째 줄{b.code ? ` (${b.code})` : ""}:{" "}
                    {b.errors.join(", ")}
                  </p>
                ))}
            </Notice>
          )}
          {!needListing && range && !ready && !error && (
            <p className="text-base">이미 저장된 기록과 비교하는 중…</p>
          )}
          {plan && (
            <>
              <p className="text-base">
                <b>{plan.records.length}일</b>을 저장합니다 ({range?.from} ~{" "}
                {range?.to}, 순매출{" "}
                {won(plan.records.reduce((n, r) => n + r.netRevenue, 0))})
                {plan.unchanged > 0 &&
                  ` · 이미 같은 값으로 저장된 ${plan.unchanged}일은 건너뜀`}
                .
              </p>
              {plan.overwrites.length > 0 && (
                <Notice tone="warn">
                  이미 다른 값이 기록된 {plan.overwrites.length}일을 새 값으로
                  바꿉니다: {plan.overwrites.slice(0, 10).join(", ")}
                  {plan.overwrites.length > 10 && " …"}
                </Notice>
              )}
              {plan.unavailableConflicts.length > 0 && (
                <Notice tone="warn">
                  판매 불가로 표시한 날에 예약이 있어 &lsquo;판매&rsquo;로
                  바꿉니다: {plan.unavailableConflicts.join(", ")}
                </Notice>
              )}
              {plan.overlaps.length > 0 && (
                <Notice tone="warn">
                  파일 안에서 예약이 겹친 날이 있어 뒤의 예약으로 기록합니다:{" "}
                  {[...new Set(plan.overlaps)].join(", ")}
                </Notice>
              )}
              <div className="max-h-72 overflow-auto rounded-lg border border-line">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-surface-2">
                    <tr>
                      <th className="p-2">날짜</th>
                      <th className="p-2">순매출</th>
                      <th className="p-2">확인 코드</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.records.map((r) => (
                      <tr key={r.date} className="border-t border-line">
                        <td className="p-2">{r.date}</td>
                        <td className="p-2">{won(r.netRevenue)}</td>
                        <td className="p-2">
                          {r.bookingRef ?? ""}{" "}
                          {plan.overwrites.includes(r.date) && (
                            <Pill tone="warn">바꿈</Pill>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="text-base text-crit">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={busy || !plan || plan.records.length === 0}
          onClick={run}
        >
          {busy ? "저장 중…" : `${plan?.records.length ?? 0}일 저장`}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          취소
        </Button>
      </div>
    </Card>
  );
}
