import { describe, expect, it } from "vitest";
import {
  buildIcs,
  CANCEL_AFTER_MS,
  ChannelError,
  parseAirbnbUrl,
  parseFeed,
  parseNaverInput,
  planSync,
  toRanges,
  upcomingNights,
  type StoredBooking,
} from "./channels.js";

const ics = (...events: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR", ""].join(
    "\r\n",
  );
const ev = (...lines: string[]) =>
  ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const RESERVED = ev(
  "DTEND;VALUE=DATE:20261226",
  "DTSTART;VALUE=DATE:20261224",
  "UID:abc@airbnb.com",
  "DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de",
  " tails/HMABCDEF12\\nPhone Number (Last 4 Digits): 9876",
  "SUMMARY:Reserved",
);
const BLOCK = ev(
  "DTEND;VALUE=DATE:20270102",
  "DTSTART;VALUE=DATE:20261231",
  "UID:blk@airbnb.com",
  "SUMMARY:Airbnb (Not available)",
);

describe("parseFeed", () => {
  it("예약과 막힘을 나누고 줄이 나뉜 예약 코드를 읽는다", () => {
    const f = parseFeed(ics(RESERVED, BLOCK));
    expect(f.bookings).toEqual([
      {
        key: "HMABCDEF12",
        code: "HMABCDEF12",
        checkIn: "2026-12-24",
        checkOut: "2026-12-26",
      },
    ]);
    expect(f.blocks).toEqual([
      { checkIn: "2026-12-31", checkOut: "2027-01-02" },
    ]);
  });
  it("손님 전화번호는 담지 않는다", () => {
    expect(JSON.stringify(parseFeed(ics(RESERVED)))).not.toContain("9876");
  });
  it("모르는 문구는 예약으로 본다", () => {
    const f = parseFeed(
      ics(ev("DTSTART;VALUE=DATE:20261224", "UID:u1", "SUMMARY:예약됨")),
    );
    expect(f.bookings[0]).toMatchObject({
      key: "u1",
      checkIn: "2026-12-24",
      checkOut: "2026-12-25",
    });
  });
  it("UTC 시각은 한국 날짜로 바꾼다", () => {
    const f = parseFeed(
      ics(ev("DTSTART:20261223T150000Z", "DTEND:20261225T020000Z", "UID:u")),
    );
    expect(f.bookings[0]).toMatchObject({
      checkIn: "2026-12-24",
      checkOut: "2026-12-25",
    });
  });
  it("빈 달력은 정상이다", () => {
    expect(parseFeed(ics())).toEqual({ bookings: [], blocks: [] });
  });
  it.each([
    "<html>로그인</html>",
    "",
    ics(RESERVED).replace("END:VCALENDAR", ""),
    ics(ev("DTSTART:언젠가", "UID:x")),
  ])("달력이 아니거나 잘린 응답은 오류다 %#", (t) => {
    expect(() => parseFeed(t)).toThrow(ChannelError);
  });
});

describe("parseAirbnbUrl", () => {
  it("에어비앤비 달력 주소만 받는다", () => {
    const ok = "https://www.airbnb.co.kr/calendar/ical/123.ics?t=abc";
    expect(parseAirbnbUrl(` ${ok} `)).toBe(ok);
    // 열쇠가 경로에 들어 있는 형식
    const byToken = "https://www.airbnb.co.kr/calendar/ical/t/0123abcdef.ics";
    expect(parseAirbnbUrl(byToken)).toBe(byToken);
  });
  it.each([
    "http://www.airbnb.co.kr/calendar/ical/1.ics",
    "https://www.airbnb.co.kr.evil.com/calendar/ical/1.ics",
    "https://evil.com/calendar/ical/1.ics",
    "https://user@www.airbnb.com/calendar/ical/1.ics",
    "https://www.airbnb.com:8080/calendar/ical/1.ics",
    "https://www.airbnb.com/rooms/1",
    "https://www.airbnb.com/calendar/ical/../../rooms/1.ics",
    "https://www.airbnb.com/calendar/ical/t/",
    "http://127.0.0.1/calendar/ical/1.ics",
    "http://169.254.169.254/",
    "",
    null,
  ])("다른 주소는 거절한다 %s", (u) => {
    expect(() => parseAirbnbUrl(u)).toThrow(ChannelError);
  });
});

describe("planSync", () => {
  const today = "2026-12-14";
  const now = 1_000_000_000;
  const stored = (o: Partial<StoredBooking> = {}): StoredBooking => ({
    id: "1",
    key: "A",
    checkIn: "2026-12-24",
    checkOut: "2026-12-26",
    missingSince: null,
    ...o,
  });
  const feed = (o = {}) => ({
    key: "A",
    code: null,
    checkIn: "2026-12-24",
    checkOut: "2026-12-26",
    ...o,
  });
  const empty = { added: [], moved: [], cancelled: [], missing: [], back: [] };

  it("그대로면 할 일이 없다", () => {
    expect(planSync([stored()], [feed()], today, now)).toEqual(empty);
  });
  it("새 예약은 더하고 끝난 예약은 더하지 않는다", () => {
    const past = feed({
      key: "P",
      checkIn: "2026-12-12",
      checkOut: "2026-12-14",
    });
    expect(planSync([], [feed(), past], today, now).added).toEqual([feed()]);
  });
  it("날짜가 바뀌면 옮긴다", () => {
    const next = feed({ checkOut: "2026-12-27" });
    expect(planSync([stored()], [next], today, now).moved).toEqual([
      { stored: stored(), next },
    ]);
  });
  it("처음 사라지면 기다리고, 시간이 지나도 없으면 취소다", () => {
    expect(planSync([stored()], [], today, now)).toEqual({
      ...empty,
      missing: [stored()],
    });
    const soon = stored({ missingSince: now - CANCEL_AFTER_MS + 1 });
    expect(planSync([soon], [], today, now)).toEqual(empty);
    const late = stored({ missingSince: now - CANCEL_AFTER_MS });
    expect(planSync([late], [], today, now).cancelled).toEqual([late]);
  });
  it("사라졌다 다시 보이면 취소하지 않는다", () => {
    const s = stored({ missingSince: now - CANCEL_AFTER_MS * 2 });
    expect(planSync([s], [feed()], today, now)).toEqual({
      ...empty,
      back: [s],
    });
  });
  it("묵는 중이거나 끝난 예약은 사라져도 취소가 아니다", () => {
    const s = stored({ checkIn: today, missingSince: 1 });
    expect(planSync([s], [], today, now)).toEqual(empty);
  });
});

describe("달력 만들기", () => {
  it("밤을 모으고 이어진 밤은 한 기간으로 묶는다", () => {
    const nights = upcomingNights(
      [
        { checkIn: "2026-12-12", checkOut: "2026-12-16" },
        { checkIn: "2026-12-16", checkOut: "2026-12-17" },
        { checkIn: "2026-12-20", checkOut: "2026-12-21" },
      ],
      "2026-12-14",
    );
    expect(nights).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-20",
    ]);
    expect(toRanges(nights)).toEqual([
      { checkIn: "2026-12-14", checkOut: "2026-12-17" },
      { checkIn: "2026-12-20", checkOut: "2026-12-21" },
    ]);
  });
  it("아주 먼 막힘은 범위 안에서만 펼친다", () => {
    expect(
      upcomingNights(
        [{ checkIn: "2026-12-14", checkOut: "2036-01-01" }],
        "2026-12-14",
      ),
    ).toHaveLength(400);
  });
  it("내보낸 달력은 다시 읽으면 같은 날짜의 막힘이다", () => {
    const text = buildIcs(
      "onkiro-1",
      ["2026-12-31", "2027-01-01"],
      new Date("2026-12-14T00:00:00Z"),
    );
    expect(parseFeed(text)).toEqual({
      bookings: [],
      blocks: [{ checkIn: "2026-12-31", checkOut: "2027-01-02" }],
    });
    expect(text).toContain("DTSTAMP:20261214T000000Z");
  });
});

describe("parseNaverInput", () => {
  const ok = {
    branchId: "onkiro-1",
    checkIn: "2026-12-20",
    checkOut: "2026-12-21",
    memo: " 2명 ",
  };
  it("입력을 다듬어 돌려준다", () => {
    expect(parseNaverInput(ok, "2026-12-14")).toEqual({ ...ok, memo: "2명" });
  });
  it.each([
    { checkOut: "2026-12-20" },
    { checkIn: "2026-12-10", checkOut: "2026-12-14" },
    { checkIn: "2026-02-30" },
    { branchId: "../x" },
    { checkOut: "2027-06-01" },
    { memo: "가".repeat(201) },
  ])("잘못된 입력은 거절한다 %#", (o) => {
    expect(() => parseNaverInput({ ...ok, ...o }, "2026-12-14")).toThrow(
      ChannelError,
    );
  });
});
