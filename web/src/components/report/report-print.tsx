"use client";

import { useEffect, useState } from "react";
import { toSnapshot } from "@/lib/diagnosis/snapshot-store";
import { DEFAULT_PERMIT_CONTENT } from "@/lib/diagnosis/permits";
import type { PermitContent } from "@/lib/diagnosis/permits";
import { loadPermitContent } from "@/lib/site-content/store";
import { readPrintData, type PrintData } from "@/lib/report/print-data";
import { ReportDocument } from "./report-view";

// 서버 PDF용 인쇄 화면 (task.md 11.8). 서버 크롬이 넣어 준 자료만 그리고, 자료를 직접 읽지 않는다.
// 인허가 문구(공개 자료)까지 읽은 뒤 그려야 data-report-ready를 보고 인쇄하는 서버가 기본 문구를 찍지 않는다
export function ReportPrint() {
  const [state, setState] = useState<{
    data: PrintData | null;
    permits: PermitContent;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadPermitContent()
      .then(
        (r) => r.value,
        () => DEFAULT_PERMIT_CONTENT,
      )
      .then(
        (permits) => !cancelled && setState({ data: readPrintData(), permits }),
      );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!state) return <p className="p-4 text-base">불러오는 중…</p>;
  const { data, permits } = state;
  if (!data)
    return (
      <p className="p-4 text-base">
        PDF를 만들 때만 쓰는 화면입니다. 리포트는 마이페이지에서 열어 주세요.
      </p>
    );
  return (
    <div data-report-ready>
      <ReportDocument
        assessmentId={data.assessmentId}
        address={data.address}
        snapshot={toSnapshot(
          data.snapshotId,
          data.snapshot,
          data.createdAtMs === null ? null : new Date(data.createdAtMs),
        )}
        permitContent={permits}
      />
    </div>
  );
}
