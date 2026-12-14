import { httpsCallable } from "firebase/functions";
import { diagnosisCode } from "../diagnosis/store";
import { functions } from "../firebase/client";

// 서버 PDF 받기 (SIM-16, task.md 11.8). 첫 요청은 서버가 크롬을 준비하느라 더 걸린다
export async function fetchReportPdf(
  assessmentId: string,
  snapshotId: string,
): Promise<Blob> {
  const res = await httpsCallable<
    { assessmentId: string; snapshotId: string },
    { pdf: string }
  >(functions, "createReportPdf", { timeout: 120_000 })({
    assessmentId,
    snapshotId,
  });
  const bytes = Uint8Array.from(atob(res.data.pdf), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: "application/pdf" });
}

export const reportFileName = (assessmentId: string) =>
  `온기로_진단리포트_${diagnosisCode(assessmentId)}.pdf`;

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // 바로 지우면 일부 휴대폰 브라우저에서 저장이 취소된다
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
