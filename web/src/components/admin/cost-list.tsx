"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { listBranches, type BranchSummary } from "@/lib/branches/store";
import { listCosts } from "@/lib/costs/store";
import { can } from "@/lib/permissions";
import { Pill } from "@/components/ui";
import { useStaff } from "./staff-context";

// 실제 공사비 지점 목록 (CON-07, task.md 11.5). 지점마다 검수 대기 건수
export function CostList() {
  const { user, permissions } = useStaff();
  const allowed = can(permissions, "canReviewCosts");
  // 관리자는 본인이 입력한 건도 검수한다 (12/6)
  const isAdmin = permissions.role === "admin";
  const [rows, setRows] = useState<
    { b: BranchSummary; pending: number; mine: number; total: number }[] | null
  >(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    listBranches()
      .then((bs) =>
        Promise.all(
          bs.map(async (b) => {
            const costs = await listCosts(b.id);
            const pending = costs.filter((c) => c.status === "pending");
            return {
              b,
              pending: pending.filter(
                (c) => isAdmin || c.enteredBy !== user.uid,
              ).length,
              mine: isAdmin
                ? 0
                : pending.filter((c) => c.enteredBy === user.uid).length,
              total: costs.length,
            };
          }),
        ),
      )
      .then((r) => !cancelled && setRows(r))
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [allowed, isAdmin, user.uid]);

  if (!allowed)
    return (
      <p role="alert" className="text-base">
        실제 공사비는 &lsquo;공사비 검수&rsquo; 권한이 있는 담당자만 볼 수
        있습니다.
      </p>
    );

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">실제 공사비</h1>
      <p className="text-base text-ink-2">
        지점별로 공정·자재·비용·공기와 증빙을 입력하면, 입력하지 않은 다른
        담당자가 검수합니다. 관리자는 본인이 입력한 건도 검수할 수 있고, 기록에
        &lsquo;본인 검수&rsquo;로 남습니다. 검수가 끝난 금액만 기준 진단의
        예측과 공정별로 비교합니다(예비비 제외).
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
          {rows.map(({ b, pending, mine, total }) => (
            <li key={b.id} className="border-b border-line">
              <Link
                href={`/admin/costs/${b.id}`}
                className="flex min-h-12 flex-wrap items-center gap-2 px-1 py-2 text-base hover:bg-surface-2"
              >
                <span className="flex-1 font-semibold">{b.name || b.id}</span>
                {pending > 0 && (
                  <Pill tone="warn">내가 검수할 {pending}건</Pill>
                )}
                {mine > 0 && <Pill>내가 올린 대기 {mine}건</Pill>}
                <span className="text-sm text-ink-2">기록 {total}건</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
