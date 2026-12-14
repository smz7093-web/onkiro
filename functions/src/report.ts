// 서버 PDF 리포트 (SIM-16, task.md 11.8). 권한·입력 확인과 헤드리스 크롬 인쇄.
// 회원의 로그인 정보는 브라우저로 넘기지 않는다: 함수가 읽은 자료만 인쇄 전용 화면(/report/print)에 넣어 그린다.
import { canHandle } from "./consult.js";
import { canReview } from "./review.js";

export class ReportInputError extends Error {}

const ID = /^[A-Za-z0-9]{1,40}$/;

export function parseReportInput(raw: unknown) {
  const d = (raw ?? {}) as Record<string, unknown>;
  const { assessmentId, snapshotId } = d;
  if (
    typeof assessmentId !== "string" ||
    typeof snapshotId !== "string" ||
    !ID.test(assessmentId) ||
    !ID.test(snapshotId)
  )
    throw new ReportInputError("리포트 id가 올바르지 않습니다");
  return { assessmentId, snapshotId };
}

// 보안 규칙의 스냅샷 읽기 조건과 같다: 본인, 관리자, 맡은 상담 담당, 진단 보정 권한자
export function canReadReport(
  token: Record<string, unknown> | undefined,
  uid: string,
  assessment: { uid: unknown; assigneeUid: string | null },
) {
  return (
    assessment.uid === uid ||
    canHandle(token, uid, assessment.assigneeUid) ||
    canReview(token)
  );
}

type Snap = Record<string, unknown>;

// 인쇄 화면으로 넘기는 값. 리포트에 쓰는 것만 담는다 (web/src/lib/report/print-data.ts와 같은 모양)
export function printData(
  assessmentId: string,
  address: unknown,
  snapshotId: string,
  snapshot: Snap,
  createdAtMs: number | null,
) {
  return {
    assessmentId,
    address: typeof address === "string" ? address : null,
    snapshotId,
    snapshot: {
      inputs: snapshot.inputs,
      options: snapshot.options,
      result: snapshot.result,
      reason: snapshot.reason,
      parentSnapshotId: snapshot.parentSnapshotId ?? null,
      review: snapshot.review ?? null,
    },
    createdAtMs,
  };
}
export type PrintData = ReturnType<typeof printData>;

// 에뮬레이터에서는 개발 서버와 이 PC의 크롬을 쓴다 (서버용 크롬은 리눅스 전용)
const EMULATOR = process.env.FUNCTIONS_EMULATOR === "true";
const SITE = EMULATOR ? "http://localhost:3001" : "https://onkiro.kr";

async function launch() {
  // 크롬 묶음이 커서 PDF를 만들 때만 읽는다 (다른 함수의 시작 시간에 영향이 없게)
  const { default: puppeteer } = await import("puppeteer-core");
  if (EMULATOR) return puppeteer.launch({ channel: "chrome", headless: true });
  const { default: chromium } = await import("@sparticuz/chromium");
  chromium.setGraphicsMode = false;
  return puppeteer.launch({
    args: await puppeteer.defaultArgs({
      args: chromium.args,
      headless: "shell",
    }),
    executablePath: await chromium.executablePath(),
    headless: "shell",
  });
}

export async function renderReportPdf(data: PrintData): Promise<Buffer> {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.emulateTimezone("Asia/Seoul");
    await page.emulateMediaType("print");
    await page.evaluateOnNewDocument(
      `window.__ONKIRO_REPORT__ = ${JSON.stringify(data)};`,
    );
    const res = await page.goto(`${SITE}/report/print`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    if (!res?.ok()) throw new Error(`인쇄 화면 응답 ${res?.status()}`);
    await page.waitForSelector("[data-report-ready]", { timeout: 45_000 });
    // 한글 글꼴은 글자 묶음별로 나눠 받는다. 배치를 한 번 계산시켜 내려받기를 시작시킨 뒤 끝날 때까지 기다린다
    await page.evaluate(
      "document.body.offsetHeight; document.fonts.ready.then(() => true)",
    );
    const pdf = await page.pdf({
      format: "A4",
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      // 서버에는 한글 글꼴이 없어 숫자만 쓴다
      footerTemplate:
        '<div style="width:100%;text-align:center;font-size:8px;color:#76827c"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}
