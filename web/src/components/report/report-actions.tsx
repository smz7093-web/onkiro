"use client";

import { useState } from "react";
import { Button, ButtonLink, Notice } from "@/components/ui";
import { fetchReportPdf, reportFileName, saveBlob } from "@/lib/report/pdf";

// 리포트 위쪽 버튼 (화면에만 보인다). 서버 PDF가 안 되면 브라우저 인쇄로 저장할 수 있다
export function ReportActions({
  assessmentId,
  snapshotId,
}: {
  assessmentId: string;
  snapshotId: string;
}) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">(
    "idle",
  );

  async function download() {
    setState("busy");
    try {
      saveBlob(
        await fetchReportPdf(assessmentId, snapshotId),
        reportFileName(assessmentId),
      );
      setState("done");
    } catch {
      setState("error");
    }
  }

  return (
    <div className="flex flex-col gap-2 print:hidden">
      <div className="flex flex-wrap justify-end gap-2">
        <ButtonLink href="/me">마이페이지</ButtonLink>
        <Button onClick={() => window.print()}>인쇄</Button>
        <Button
          variant="primary"
          disabled={state === "busy"}
          onClick={download}
        >
          {state === "busy" ? "PDF 만드는 중…" : "PDF 받기"}
        </Button>
      </div>
      <p role="status" className="text-right text-sm text-ink-2">
        {state === "busy" && "20초쯤 걸릴 수 있습니다. 화면을 닫지 마세요."}
        {state === "done" && "PDF를 내려받았습니다."}
      </p>
      {state === "error" && (
        <Notice tone="warn">
          PDF를 만들지 못했습니다. 잠시 뒤 다시 누르거나, &lsquo;인쇄&rsquo;를
          눌러 대상을 &lsquo;PDF로 저장&rsquo;, 용지를 A4로 고르면 저장할 수
          있습니다.
        </Notice>
      )}
    </div>
  );
}
