// 서버 PDF용 인쇄 화면이 받는 값 (task.md 11.8). 함수 createReportPdf(functions/src/report.ts printData)가
// 헤드리스 크롬의 window에 넣는다. 회원 브라우저에는 이 값이 없다.
export interface PrintData {
  assessmentId: string;
  address: string | null;
  snapshotId: string;
  snapshot: Record<string, unknown>;
  createdAtMs: number | null;
}

export function readPrintData(): PrintData | null {
  const w = window as unknown as { __ONKIRO_REPORT__?: PrintData };
  return w.__ONKIRO_REPORT__ ?? null;
}
