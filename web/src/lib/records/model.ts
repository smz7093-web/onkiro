// 지점 실적 (DAT-01, task.md 11.6). 1·2호점은 집 한 채 단위로 판매한다(12/6 PM) → 하루 0박 또는 1박.
// branches/{지점}/dailyRecords/{yyyy-mm-dd}: 판매 여부·순매출·판매 불가(사유)·출처
// branches/{지점}/monthlyCosts/{yyyy-mm}: 운영비 항목(이름·금액·고정/변동)
// 월 순매출·가동률(첫 숙박일 이후 판매 가능일 기준)·운영비·차감 후 금액은 여기서 계산한다. 예측과의 비교(DAT-02)는
// 11.5에서 지점마다 연결한 기준 진단(costBaselines/{지점})을 쓴다.
// 이 파일은 React·Firebase를 import하지 않는다.

import { splitTable } from "../table";

export type UnavailableReason = "closed" | "maintenance" | "owner" | "other";

export const UNAVAILABLE_LABELS: Record<UnavailableReason, string> = {
  // 쉬는 기간 (운영 시작 전 날은 첫 숙박일 기준으로 자동으로 빠진다, 12/7)
  closed: "휴업",
  maintenance: "정비·공사",
  owner: "소유주 사용",
  other: "기타",
};

export const UNAVAILABLE_REASONS = Object.keys(
  UNAVAILABLE_LABELS,
) as UnavailableReason[];

export type RecordSource = "manual" | "airbnb";

export interface DailyRecord {
  date: string; // yyyy-mm-dd
  sold: boolean; // 그날 밤 판매됨 (집 한 채 단위)
  netRevenue: number; // 원, 플랫폼 수수료를 뺀 호스트 수입
  unavailable: boolean; // 판매 불가일 (가동률 분모에서 뺌)
  reason: UnavailableReason | null;
  note: string;
  source: RecordSource;
  bookingRef: string | null; // 에어비앤비 확인 코드 (게스트 정보는 저장하지 않음)
}

export type CostKind = "fixed" | "variable";

export const COST_KIND_LABELS: Record<CostKind, string> = {
  fixed: "고정비",
  variable: "변동비",
};

export interface CostItem {
  name: string;
  amount: number;
  kind: CostKind;
}

export const RECORD_LIMITS = {
  note: 200,
  bookingRef: 30,
  costName: 40,
  costItems: 30,
  maxAmount: 1_000_000_000,
} as const;

// 날짜 ------------------------------------------------------------------------

export const isDate = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

export function daysInMonth(month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from(
    { length: n },
    (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`,
  );
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

// '2026-11-03', '2026. 11. 3.', '2026/11/3', '11/03/2026'(에어비앤비 영문), '2026년 11월 3일' → yyyy-mm-dd
export function parseDate(raw: string): string | null {
  const t = raw.trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*[.일]?$/.exec(
    t,
  );
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t)))
    [y, m, d] = [Number(r[3]), Number(r[1]), Number(r[2])];
  else return null;
  const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isDate(s) ? s : null;
}

// '₩120,000', '120000.00', 'KRW 120,000', '-5,000' → 원 (소수점은 반올림). 숫자가 아니면 null
export function parseWon(raw: string): number | null {
  const t = raw.replace(/[₩,\s원]|KRW/gi, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Math.round(Number(t));
}

// 검사 ------------------------------------------------------------------------

export function validateDaily(r: DailyRecord): string[] {
  const e: string[] = [];
  if (!isDate(r.date)) e.push("날짜가 올바르지 않습니다");
  if (r.sold && r.unavailable)
    e.push("판매한 날은 판매 불가일로 표시할 수 없습니다");
  if (!Number.isInteger(r.netRevenue) || r.netRevenue < 0)
    e.push("순매출은 0 이상의 원 단위 숫자입니다");
  if (r.netRevenue > RECORD_LIMITS.maxAmount) e.push("순매출이 너무 큽니다");
  if (!r.sold && r.netRevenue > 0)
    e.push("판매하지 않은 날에는 순매출을 넣을 수 없습니다");
  if (r.unavailable && !r.reason) e.push("판매 불가 사유를 골라 주세요");
  if (r.note.length > RECORD_LIMITS.note)
    e.push(`메모는 ${RECORD_LIMITS.note}자까지입니다`);
  if ((r.bookingRef ?? "").length > RECORD_LIMITS.bookingRef)
    e.push("확인 코드가 너무 깁니다");
  return e;
}

export function validateCosts(items: CostItem[]): string[] {
  const e: string[] = [];
  if (items.length > RECORD_LIMITS.costItems)
    e.push(`운영비 항목은 ${RECORD_LIMITS.costItems}개까지입니다`);
  items.forEach((c, n) => {
    if (!c.name.trim()) e.push(`${n + 1}번 항목: 이름을 적어 주세요`);
    if (c.name.length > RECORD_LIMITS.costName)
      e.push(`${n + 1}번 항목: 이름은 ${RECORD_LIMITS.costName}자까지입니다`);
    if (
      !Number.isInteger(c.amount) ||
      c.amount < 0 ||
      c.amount > RECORD_LIMITS.maxAmount
    )
      e.push(`${n + 1}번 항목: 금액은 0 이상의 원 단위 숫자입니다`);
  });
  return e;
}

// 기간을 한꺼번에 판매 불가로 (판매한 날은 건드리지 않는다). 바뀌는 날만 돌려준다
export function markUnavailable(
  from: string,
  to: string,
  reason: UnavailableReason,
  current: (date: string) => DailyRecord,
): DailyRecord[] {
  if (!isDate(from) || !isDate(to) || from > to) return [];
  const out: DailyRecord[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const r = current(d);
    if (r.sold || (r.unavailable && r.reason === reason)) continue;
    out.push({ ...r, unavailable: true, reason, source: "manual" });
  }
  return out;
}

// 빈 기록 = 저장할 필요가 없는 날 (판매도, 판매 불가도, 메모도 없음)
export const isEmptyDay = (r: DailyRecord) =>
  !r.sold && !r.unavailable && r.netRevenue === 0 && !r.note.trim();

export const emptyDay = (date: string): DailyRecord => ({
  date,
  sold: false,
  netRevenue: 0,
  unavailable: false,
  reason: null,
  note: "",
  source: "manual",
  bookingRef: null,
});

// 월 요약 ---------------------------------------------------------------------

export interface MonthSummary {
  days: number; // 그 달 날 수
  countedDays: number; // 가동률 계산에 넣는 날 = 운영 시작일(첫 숙박일) 이후 날 수
  unavailableDays: number; // 그중 판매 불가일
  availableDays: number; // 판매 가능일 = 계산에 넣는 날 − 판매 불가일
  nightsSold: number;
  occupancy: number | null; // 판매 박 ÷ 판매 가능일 (운영 시작 전 달·판매 가능일 0이면 null)
  revenue: number; // 월 순매출
  adr: number | null; // 판매 1박당 평균 순매출
  fixedCost: number;
  variableCost: number;
  costTotal: number;
  net: number; // 차감 후 금액 = 순매출 − 운영비
  recordedDays: number; // 기록이 있는 날 (입력이 빠진 달을 알아보기 위해)
}

// 운영 시작일 = 그 지점의 첫 숙박일 (12/7 PM: 가동률은 첫 숙박이 발생한 날부터 계산).
// firstSold = 저장된 기록 중 가장 이른 판매일, monthSold = 이 달 화면(저장 전 포함)의 판매일.
// 첫 숙박일이 이 달 안이면 화면 값이 우선(판매를 고치는 중일 수 있어서)
export function operationStart(
  firstSold: string | null,
  month: string,
  monthSold: string[],
): string | null {
  const candidates = [...monthSold.filter((d) => d.startsWith(`${month}-`))];
  if (firstSold && !firstSold.startsWith(`${month}-`))
    candidates.push(firstSold);
  return candidates.length ? candidates.sort()[0] : null;
}

// start = 운영 시작일(첫 숙박일). 그 전 날은 가동률에서 뺀다(없으면 아직 운영 시작 전 → 가동률 없음).
// 순매출·운영비는 날짜와 상관없이 모두 센다
export function summarizeMonth(
  month: string,
  records: DailyRecord[],
  costs: CostItem[],
  start: string | null,
): MonthSummary {
  const days = daysInMonth(month);
  const counted = start ? days.filter((d) => d >= start) : [];
  const countedSet = new Set(counted);
  const inMonth = records.filter((r) => r.date.startsWith(`${month}-`));
  const unavailableDays = inMonth.filter(
    (r) => r.unavailable && countedSet.has(r.date),
  ).length;
  const nightsSold = inMonth.filter((r) => r.sold).length;
  const revenue = inMonth.reduce((n, r) => n + r.netRevenue, 0);
  const availableDays = counted.length - unavailableDays;
  const fixedCost = costs
    .filter((c) => c.kind === "fixed")
    .reduce((n, c) => n + c.amount, 0);
  const variableCost = costs
    .filter((c) => c.kind === "variable")
    .reduce((n, c) => n + c.amount, 0);
  return {
    days: days.length,
    countedDays: counted.length,
    unavailableDays,
    availableDays,
    nightsSold,
    occupancy: availableDays > 0 ? nightsSold / availableDays : null,
    revenue,
    adr: nightsSold > 0 ? Math.round(revenue / nightsSold) : null,
    fixedCost,
    variableCost,
    costTotal: fixedCost + variableCost,
    net: revenue - fixedCost - variableCost,
    recordedDays: inMonth.filter((r) => !isEmptyDay(r)).length,
  };
}

// 에어비앤비 가져오기 -----------------------------------------------------------
// 예약 내역·수입 내역 CSV(한국어·영어 화면 모두)를 칸 이름으로 알아본다. 게스트 이름·연락처 칸은 읽지 않는다.

export type AirbnbColumn =
  | "type"
  | "status"
  | "code"
  | "start"
  | "end"
  | "nights"
  | "listing"
  | "earnings"
  | "amount"
  | "gross";

export const AIRBNB_COLUMN_LABELS: Record<AirbnbColumn, string> = {
  type: "유형",
  status: "상태",
  code: "확인 코드",
  start: "체크인(시작일)",
  end: "체크아웃(종료일)",
  nights: "박 수",
  listing: "숙소",
  earnings: "수입",
  amount: "금액",
  gross: "총 수입",
};

// 앞쪽 규칙이 먼저. 같은 칸이 둘이면 앞의 것만
const AIRBNB_RULES: [AirbnbColumn, RegExp][] = [
  ["code", /^(확인코드|예약코드|confirmationcode)$/i],
  ["gross", /^(총수입|호스팅총수입|grossearnings)$/i],
  ["earnings", /^(수입|예상수입|호스트수입|earnings|expectedearnings)$/i],
  ["amount", /^(금액|amount)$/i],
  ["start", /^(시작일|체크인|체크인날짜|startdate|checkin|check-in)$/i],
  ["end", /^(종료일|체크아웃|체크아웃날짜|enddate|checkout|check-out)$/i],
  ["nights", /^(박|박수|숙박일수|#ofnights|nights)$/i],
  ["listing", /^(숙소|숙소이름|리스팅|listing)$/i],
  ["status", /^(상태|예약상태|status)$/i],
  ["type", /^(유형|종류|type)$/i],
];

function mapColumns(headers: string[]) {
  const used = new Set<AirbnbColumn>();
  return headers.map((h) => {
    const k = h.replace(/\s/g, "");
    const hit = AIRBNB_RULES.find(([, re]) => re.test(k));
    if (!hit || used.has(hit[0])) return null;
    used.add(hit[0]);
    return hit[0];
  });
}

export interface AirbnbBooking {
  line: number; // 머리글 아래 몇 번째 줄 (1부터)
  code: string | null;
  listing: string | null;
  start: string | null;
  nights: number | null;
  earnings: number | null; // 이 예약의 호스트 수입 (원)
  skip: string | null; // 건너뛰는 이유 (취소·대금 지급 줄 등)
  errors: string[];
}

export interface AirbnbTable {
  headers: string[];
  columns: (AirbnbColumn | null)[];
  bookings: AirbnbBooking[];
  missing: string[]; // 꼭 필요한데 못 찾은 칸
  listings: string[]; // 숙소 이름들 (지점을 고르기 위해)
}

const CANCELED = /취소|canceled|cancelled/i;
// 수입 내역의 '대금 지급'·'조정' 같은 줄은 예약이 아니다
const RESERVATION_TYPE = /^(예약|reservation)$/i;

export function parseAirbnb(text: string): AirbnbTable {
  const table = splitTable(text);
  // 머리글: 시작일 칸이 처음 나오는 줄
  const hi = Math.max(
    0,
    table.findIndex((r) => mapColumns(r).includes("start")),
  );
  const headers = table[hi] ?? [];
  const columns = mapColumns(headers);
  const has = (c: AirbnbColumn) => columns.includes(c);
  const missing: string[] = [];
  if (!has("start")) missing.push("체크인(시작일)");
  if (!has("nights") && !has("end")) missing.push("박 수 또는 체크아웃");
  if (!has("earnings") && !has("amount") && !has("gross"))
    missing.push("수입(금액)");
  const money: AirbnbColumn = has("earnings")
    ? "earnings"
    : has("amount")
      ? "amount"
      : "gross";

  const bookings = table.slice(hi + 1).map((cells, i): AirbnbBooking => {
    const get = (c: AirbnbColumn) => {
      const idx = columns.indexOf(c);
      return idx >= 0 ? (cells[idx] ?? "").trim() : "";
    };
    const errors: string[] = [];
    const type = get("type");
    const status = get("status");
    let skip: string | null = null;
    if (has("type") && type && !RESERVATION_TYPE.test(type))
      skip = `예약이 아닌 줄 (${type})`;
    else if (CANCELED.test(status)) skip = "취소된 예약";
    const start = parseDate(get("start"));
    let nights: number | null = null;
    const n = get("nights");
    if (/^\d{1,3}$/.test(n)) nights = Number(n);
    else {
      const end = parseDate(get("end"));
      if (start && end) {
        const diff =
          (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
          86_400_000;
        if (diff > 0 && diff <= 365) nights = diff;
      }
    }
    const earnings = parseWon(get(money));
    if (!skip) {
      if (!start) errors.push("체크인 날짜를 읽지 못함");
      if (!nights) errors.push("박 수를 읽지 못함");
      if (earnings === null) errors.push("수입을 읽지 못함");
      else if (earnings < 0) errors.push("수입이 0보다 작음");
    }
    return {
      line: i + 1,
      code: get("code") || null,
      listing: get("listing") || null,
      start,
      nights,
      earnings,
      skip,
      errors,
    };
  });
  const listings = [
    ...new Set(
      bookings
        .filter((b) => !b.skip)
        .map((b) => b.listing)
        .filter((x): x is string => !!x),
    ),
  ];
  return { headers, columns, bookings, missing, listings };
}

// 예약 한 건 → 숙박한 날짜별 기록. 수입은 박 수대로 나누고 나머지 원은 첫날에 붙인다
export function expandBooking(b: AirbnbBooking): DailyRecord[] {
  if (!b.start || !b.nights || b.earnings === null || b.earnings < 0) return [];
  const per = Math.floor(b.earnings / b.nights);
  const rest = b.earnings - per * b.nights;
  return Array.from({ length: b.nights }, (_, k) => ({
    ...emptyDay(addDays(b.start!, k)),
    sold: true,
    netRevenue: per + (k === 0 ? rest : 0),
    source: "airbnb" as const,
    bookingRef: b.code ? b.code.slice(0, RECORD_LIMITS.bookingRef) : null,
  }));
}

export interface ImportPlan {
  records: DailyRecord[]; // 저장할 날
  overlaps: string[]; // 한 파일 안에서 두 예약이 겹친 날 (뒤의 예약으로 덮음)
  overwrites: string[]; // 이미 기록이 있는 날 (덮어씀)
  unavailableConflicts: string[]; // 판매 불가로 표시한 날에 예약이 있음 (판매로 바꿈)
  unchanged: number; // 이미 같은 값으로 저장된 날 (건너뜀)
}

// listing: 고른 숙소 이름(없으면 전부). existing: 이미 저장된 날짜별 기록
export function planImport(
  table: AirbnbTable,
  listing: string | null,
  existing: Map<string, DailyRecord>,
): ImportPlan {
  const byDate = new Map<string, DailyRecord>();
  const overlaps: string[] = [];
  for (const b of table.bookings) {
    if (b.skip || b.errors.length) continue;
    if (listing && b.listing !== listing) continue;
    for (const r of expandBooking(b)) {
      if (byDate.has(r.date)) overlaps.push(r.date);
      byDate.set(r.date, r);
    }
  }
  const records = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const overwrites: string[] = [];
  const unavailableConflicts: string[] = [];
  const unchanged = new Set<string>();
  for (const r of records) {
    const old = existing.get(r.date);
    if (!old || isEmptyDay(old)) continue;
    // 이미 쓴 메모는 남긴다
    r.note = old.note;
    if (old.unavailable) unavailableConflicts.push(r.date);
    else if (
      old.sold === r.sold &&
      old.netRevenue === r.netRevenue &&
      old.bookingRef === r.bookingRef
    )
      // 같은 파일을 다시 올린 경우: 바뀐 게 없으면 저장하지 않는다
      unchanged.add(r.date);
    else overwrites.push(r.date);
  }
  return {
    records: records.filter((r) => !unchanged.has(r.date)),
    overlaps,
    overwrites,
    unavailableConflicts,
    unchanged: unchanged.size,
  };
}
