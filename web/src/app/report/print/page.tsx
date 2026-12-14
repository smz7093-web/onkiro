import { ReportPrint } from "@/components/report/report-print";

export const metadata = {
  title: "진단 리포트 · 온기로",
  robots: { index: false },
};

// 서버 PDF용 인쇄 화면 (task.md 11.8). 함수 createReportPdf만 연다
export default function ReportPrintPage() {
  return <ReportPrint />;
}
