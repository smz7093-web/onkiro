"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { listBranches, type BranchSummary } from "@/lib/branches/store";
import { can } from "@/lib/permissions";
import {
  operationStart,
  summarizeMonth,
  type MonthSummary,
} from "@/lib/records/model";
import { firstSoldDate, listMonth, loadCosts } from "@/lib/records/store";
import { man, pct } from "./format";
import { useStaff } from "./staff-context";

export const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export const monthLabel = (m: string) => {
  const [y, mo] = m.split("-");
  return `${y}년 ${Number(mo)}월`;
};

// 지점 실적 지점 목록 (DAT-01, task.md 11.6). 지점마다 이번 달 요약
export function RecordList() {
  const { permissions } = useStaff();
  const allowed = can(permissions, "canEnterBranchRecords");
  const month = thisMonth();
  const [rows, setRows] = useState<
    { b: BranchSummary; s: MonthSummary }[] | null
  >(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    listBranches()
      .then((bs) =>
        Promise.all(
          bs.map(async (b) => {
            const [days, costs, first] = await Promise.all([
              listMonth(b.id, month),
              loadCosts(b.id, month),
              firstSoldDate(b.id),
            ]);
            const start = operationStart(
              first,
              month,
              days.filter((d) => d.sold).map((d) => d.date),
            );
            return { b, s: summarizeMonth(month, days, costs, start) };
          }),
        ),
      )
      .then((r) => !cancelled && setRows(r))
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [allowed, month]);

  if (!allowed)
    return (
      <p role="alert" className="text-base">
        지점 실적은 &lsquo;지점 실적 입력&rsquo; 권한이 있는 담당자만 볼 수
        있습니다.
      </p>
    );

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">지점 실적</h1>
      <p className="text-base text-ink-2">
        지점별로 날마다 판매 여부·순매출·판매 불가일을, 달마다 운영비를
        기록합니다. 에어비앤비 예약·수입 내역 CSV를 올려 한꺼번에 채울 수
        있습니다. 월 순매출·가동률·차감 후 금액은 자동으로 계산합니다.
      </p>
      {error ? (
        <p role="alert" className="text-base">
          불러오지 못했습니다.
        </p>
      ) : !rows ? (
        <p className="text-base">불러오는 중…</p>
      ) : rows.length === 0 ? (
        <p className="text-base text-ink-2">
          등록된 숙소(지점)가 없습니다. 콘텐츠 &gt; 숙소에서 먼저 만드세요.
        </p>
      ) : (
        <ul className="flex flex-col">
          {rows.map(({ b, s }) => (
            <li key={b.id} className="border-b border-line">
              <Link
                href={`/admin/records/${b.id}`}
                className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 px-1 py-2 text-base hover:bg-surface-2"
              >
                <span className="flex-1 font-semibold">{b.name || b.id}</span>
                <span className="text-sm text-ink-2">
                  {monthLabel(month)}: 판매 {s.nightsSold}박
                  {s.occupancy !== null && ` · 가동률 ${pct(s.occupancy)}`} ·
                  순매출 {man(s.revenue)} · 차감 후 {man(s.net)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
