import { describe, expect, it } from "vitest";
import {
  addDays,
  daysInMonth,
  emptyDay,
  expandBooking,
  isDate,
  markUnavailable,
  operationStart,
  parseAirbnb,
  parseDate,
  parseWon,
  planImport,
  shiftMonth,
  summarizeMonth,
  validateCosts,
  validateDaily,
  type DailyRecord,
} from "./model";

const TAB = String.fromCharCode(9);
const NL = String.fromCharCode(10);
const tsv = (rows: string[][]) => rows.map((r) => r.join(TAB)).join(NL);

describe("날짜·금액 읽기", () => {
  it("여러 날짜 모양을 yyyy-mm-dd로", () => {
    expect(parseDate("2026-11-03")).toBe("2026-11-03");
    expect(parseDate("2026. 11. 3.")).toBe("2026-11-03");
    expect(parseDate("2026/11/3")).toBe("2026-11-03");
    expect(parseDate("11/03/2026")).toBe("2026-11-03");
    expect(parseDate("2026년 11월 3일")).toBe("2026-11-03");
    expect(parseDate("2026-02-30")).toBeNull();
    expect(parseDate("어제")).toBeNull();
  });
  it("원 단위 금액", () => {
    expect(parseWon("₩120,000")).toBe(120000);
    expect(parseWon("120000.40")).toBe(120000);
    expect(parseWon("KRW 99,500")).toBe(99500);
    expect(parseWon("-5,000")).toBe(-5000);
    expect(parseWon("")).toBeNull();
    expect(parseWon("무료")).toBeNull();
  });
  it("달·날 계산", () => {
    expect(daysInMonth("2026-02")).toHaveLength(28);
    expect(daysInMonth("2028-02")).toHaveLength(29);
    expect(daysInMonth("2026-12")[30]).toBe("2026-12-31");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(isDate("2026-13-01")).toBe(false);
  });
});

describe("검사", () => {
  it("판매한 날은 판매 불가일 수 없고, 판매하지 않은 날엔 순매출 없음, 사유 필수", () => {
    const d = emptyDay("2026-12-01");
    expect(validateDaily(d)).toEqual([]);
    expect(
      validateDaily({ ...d, sold: true, unavailable: true, reason: "owner" }),
    ).toContain("판매한 날은 판매 불가일로 표시할 수 없습니다");
    expect(validateDaily({ ...d, netRevenue: 1000 })).toContain(
      "판매하지 않은 날에는 순매출을 넣을 수 없습니다",
    );
    expect(validateDaily({ ...d, unavailable: true })).toContain(
      "판매 불가 사유를 골라 주세요",
    );
    expect(validateDaily({ ...d, sold: true, netRevenue: 1.5 })).toHaveLength(
      1,
    );
  });
  it("기간 판매 불가: 판매한 날·이미 같은 사유인 날은 건너뛴다", () => {
    const cur = (d: string) =>
      d === "2026-10-03"
        ? { ...emptyDay(d), sold: true, netRevenue: 1000 }
        : d === "2026-10-04"
          ? { ...emptyDay(d), unavailable: true, reason: "closed" as const }
          : emptyDay(d);
    expect(
      markUnavailable("2026-10-01", "2026-10-05", "closed", cur).map(
        (r) => r.date,
      ),
    ).toEqual(["2026-10-01", "2026-10-02", "2026-10-05"]);
    expect(markUnavailable("2026-10-05", "2026-10-01", "closed", cur)).toEqual(
      [],
    );
  });

  it("운영비 항목", () => {
    expect(
      validateCosts([{ name: "전기", amount: 50000, kind: "variable" }]),
    ).toEqual([]);
    expect(
      validateCosts([{ name: "", amount: -1, kind: "fixed" }]),
    ).toHaveLength(2);
  });
});

describe("월 요약", () => {
  const day = (date: string, p: Partial<DailyRecord>): DailyRecord => ({
    ...emptyDay(date),
    ...p,
  });
  it("가동률 = 판매 박 ÷ (날 수 − 판매 불가일), 차감 후 = 순매출 − 운영비", () => {
    const s = summarizeMonth(
      "2026-11",
      [
        day("2026-11-01", { sold: true, netRevenue: 200000 }),
        day("2026-11-02", { sold: true, netRevenue: 180000 }),
        day("2026-11-10", { unavailable: true, reason: "maintenance" }),
        day("2026-12-01", { sold: true, netRevenue: 999999 }), // 다른 달
      ],
      [
        { name: "관리비", amount: 100000, kind: "fixed" },
        { name: "청소", amount: 60000, kind: "variable" },
      ],
      "2026-10-31", // 첫 숙박일이 지난달 → 이 달은 모두 계산
    );
    expect(s).toEqual({
      days: 30,
      countedDays: 30,
      unavailableDays: 1,
      availableDays: 29,
      nightsSold: 2,
      occupancy: 2 / 29,
      revenue: 380000,
      adr: 190000,
      fixedCost: 100000,
      variableCost: 60000,
      costTotal: 160000,
      net: 220000,
      recordedDays: 3,
    });
  });
  it("기록이 없는 달 (운영 시작 뒤)", () => {
    const s = summarizeMonth("2026-12", [], [], "2026-10-31");
    expect(s.occupancy).toBe(0);
    expect(s.adr).toBeNull();
    expect(s.net).toBe(0);
    expect(s.recordedDays).toBe(0);
  });

  it("가동률은 첫 숙박일부터 (12/7 PM): 그 전 날·그 전 판매 불가일은 빼고, 순매출·운영비는 모두 센다", () => {
    const recs = [
      day("2026-10-05", { unavailable: true, reason: "maintenance" }), // 첫 숙박 전 → 빼기
      day("2026-10-31", { sold: true, netRevenue: 239869 }),
    ];
    const costs = [{ name: "관리비", amount: 50000, kind: "fixed" as const }];
    const s = summarizeMonth("2026-10", recs, costs, "2026-10-31");
    expect(s).toMatchObject({
      countedDays: 1,
      unavailableDays: 0,
      availableDays: 1,
      nightsSold: 1,
      occupancy: 1,
      revenue: 239869,
      costTotal: 50000,
      net: 189869,
    });
    // 첫 숙박 전 달·숙박 기록이 없는 지점: 가동률 없음
    expect(
      summarizeMonth("2026-09", [], costs, "2026-10-31").occupancy,
    ).toBeNull();
    expect(summarizeMonth("2026-09", [], costs, null)).toMatchObject({
      countedDays: 0,
      occupancy: null,
      net: -50000,
    });
  });

  it("운영 시작일: 저장된 첫 숙박일과 이 달 화면의 판매일 중 이른 날", () => {
    // 첫 숙박이 지난달 → 그대로
    expect(operationStart("2026-10-31", "2026-11", ["2026-11-07"])).toBe(
      "2026-10-31",
    );
    // 첫 숙박이 이 달 → 화면 값 (판매를 고치는 중)
    expect(operationStart("2026-10-31", "2026-10", ["2026-10-20"])).toBe(
      "2026-10-20",
    );
    expect(operationStart("2026-10-31", "2026-10", [])).toBeNull();
    // 첫 숙박이 다음 달인데 이 달에 판매를 넣는 중
    expect(operationStart("2026-11-07", "2026-10", ["2026-10-31"])).toBe(
      "2026-10-31",
    );
    expect(operationStart("2026-11-07", "2026-10", [])).toBe("2026-11-07");
    expect(operationStart(null, "2026-10", [])).toBeNull();
  });
});

describe("에어비앤비 가져오기", () => {
  // 수입 내역 CSV(한국어)와 같은 모양. 게스트 칸은 읽지 않는다 (이름은 가짜)
  const KO = tsv([
    [
      "날짜",
      "유형",
      "확인 코드",
      "시작일",
      "박",
      "게스트",
      "숙소",
      "통화",
      "금액",
      "총 수입",
    ],
    [
      "2026-11-05",
      "예약",
      "HMABC123",
      "2026-11-03",
      "2",
      "홍길동",
      "온기로 1호점",
      "KRW",
      "250,001",
      "290000",
    ],
    ["2026-11-06", "대금 지급", "", "", "", "", "", "KRW", "250001", ""],
    [
      "2026-11-10",
      "예약",
      "HMDEF456",
      "11/20/2026",
      "1",
      "김철수",
      "온기로 2호점",
      "KRW",
      "150000",
      "170000",
    ],
    [
      "2026-11-12",
      "예약",
      "HMBAD",
      "",
      "1",
      "이영희",
      "온기로 1호점",
      "KRW",
      "100000",
      "",
    ],
  ]);

  it("칸을 알아보고, 예약 줄만 읽고, 수입은 '금액'을 쓴다 (총 수입보다 우선)", () => {
    const t = parseAirbnb(KO);
    expect(t.missing).toEqual([]);
    expect(t.columns).toEqual([
      null,
      "type",
      "code",
      "start",
      "nights",
      null,
      "listing",
      null,
      "amount",
      "gross",
    ]);
    expect(t.bookings[0]).toMatchObject({
      code: "HMABC123",
      start: "2026-11-03",
      nights: 2,
      earnings: 250001,
      listing: "온기로 1호점",
      skip: null,
      errors: [],
    });
    expect(t.bookings[1].skip).toContain("예약이 아닌 줄");
    expect(t.bookings[2].start).toBe("2026-11-20");
    expect(t.bookings[3].errors).toContain("체크인 날짜를 읽지 못함");
    expect(t.listings).toEqual(["온기로 1호점", "온기로 2호점"]);
  });

  it("예약 내역 CSV(영어): 체크아웃으로 박 수를 계산하고 취소는 건너뛴다", () => {
    const t = parseAirbnb(
      [
        "Confirmation code,Status,Guest name,Start date,End date,Listing,Earnings",
        'HM1,Confirmed,A,12/01/2026,12/04/2026,Onkiro 1,"₩300,000"',
        "HM2,Canceled by guest,B,12/10/2026,12/11/2026,Onkiro 1,₩0",
      ].join(NL),
    );
    expect(t.missing).toEqual([]);
    expect(t.bookings[0]).toMatchObject({ nights: 3, earnings: 300000 });
    expect(t.bookings[1].skip).toBe("취소된 예약");
  });

  it("실제 에어비앤비 수입 내역 CSV 모양 (12/7 PM 파일): Payout(영어)·'금액' 두 칸·리스팅·따옴표 쉼표", () => {
    // 값·코드는 가짜. 첫 '금액' = 수수료·세금 뺀 호스트 수입, 둘째 '금액' = Payout 줄의 송금액
    const t = parseAirbnb(
      [
        "﻿날짜,입금 예정일,종류,예약 코드,예약 상태,예약일,시작일,종료일,숙박일 수,게스트,연락처,성인,어린이,유아,리스팅,세부 정보,결제 참조 번호,통화 단위,금액,금액,서비스 수수료,신속 수령 수수료,청소비,호스팅 총수입,에어비앤비가 수금 및 납부한 세금,서비스 수수료에 부과되는 판매세,수입 발생 연도",
        '12/06/2026,12/11/2026,Payout,,,,,,,,,,,,,"주식회사 가나, 0000 (KRW)(으)로 이체",,KRW,,100000.00,,,,,,,',
        '12/06/2026,,예약,HMTEST0001,게스트 후기 기다리는 중,11/27/2026,12/05/2026,12/07/2026,2,게스트,연락처,2,0,0,가나스테이,,,KRW,200001.00,,"37,000",,15000.00,240000.00,0.00,"3,000",2026',
      ].join(NL),
    );
    expect(t.missing).toEqual([]);
    expect(t.listings).toEqual(["가나스테이"]);
    expect(t.bookings[0].skip).toBe("예약이 아닌 줄 (Payout)");
    expect(t.bookings[1]).toMatchObject({
      code: "HMTEST0001",
      start: "2026-12-05",
      nights: 2,
      earnings: 200001,
      errors: [],
    });
    const p = planImport(t, null, new Map());
    expect(p.records.map((r) => [r.date, r.netRevenue])).toEqual([
      ["2026-12-05", 100001],
      ["2026-12-06", 100000],
    ]);
  });

  it("필요한 칸이 없으면 알린다", () => {
    expect(parseAirbnb("날짜,게스트\n2026-11-01,A").missing).toEqual([
      "체크인(시작일)",
      "박 수 또는 체크아웃",
      "수입(금액)",
    ]);
  });

  it("예약을 날짜별로 나누고 나머지 원은 첫날에", () => {
    const days = expandBooking(parseAirbnb(KO).bookings[0]);
    expect(
      days.map((d) => [d.date, d.sold, d.netRevenue, d.source, d.bookingRef]),
    ).toEqual([
      ["2026-11-03", true, 125001, "airbnb", "HMABC123"],
      ["2026-11-04", true, 125000, "airbnb", "HMABC123"],
    ]);
  });

  it("숙소를 고르고, 덮어쓰기·판매 불가 충돌·같은 값(건너뜀)을 알려 준다", () => {
    const t = parseAirbnb(KO);
    const existing = new Map<string, DailyRecord>([
      [
        "2026-11-03",
        {
          ...emptyDay("2026-11-03"),
          sold: true,
          netRevenue: 125001,
          source: "airbnb",
          bookingRef: "HMABC123",
          note: "메모",
        },
      ],
      [
        "2026-11-04",
        { ...emptyDay("2026-11-04"), unavailable: true, reason: "owner" },
      ],
    ]);
    const p = planImport(t, "온기로 1호점", existing);
    expect(p.records.map((r) => r.date)).toEqual(["2026-11-04"]);
    expect(p.unchanged).toBe(1);
    expect(p.unavailableConflicts).toEqual(["2026-11-04"]);
    expect(p.overwrites).toEqual([]);
    const all = planImport(t, null, new Map());
    expect(all.records.map((r) => r.date)).toEqual([
      "2026-11-03",
      "2026-11-04",
      "2026-11-20",
    ]);
  });

  it("한 파일 안에서 예약이 겹치면 알린다", () => {
    const t = parseAirbnb(
      tsv([
        ["시작일", "박", "수입"],
        ["2026-11-01", "2", "200000"],
        ["2026-11-02", "1", "90000"],
      ]),
    );
    const p = planImport(t, null, new Map());
    expect(p.overlaps).toEqual(["2026-11-02"]);
    expect(p.records.find((r) => r.date === "2026-11-02")?.netRevenue).toBe(
      90000,
    );
  });
});
