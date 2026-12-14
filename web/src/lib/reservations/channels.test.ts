import { describe, expect, it } from "vitest";
import {
  buildDays,
  findConflicts,
  isBroken,
  STALE_MS,
  type CalendarBooking,
  type ChannelFeed,
} from "./channels";

const booking = (o: Partial<CalendarBooking> = {}): CalendarBooking => ({
  id: "a",
  branchId: "onkiro-1",
  source: "airbnb",
  code: null,
  memo: "",
  checkIn: "2026-12-24",
  checkOut: "2026-12-26",
  ...o,
});
const today = "2026-12-14";

describe("findConflicts", () => {
  it("다른 채널의 예약이 겹치면 첫 밤과 함께 알려 준다", () => {
    const a = booking();
    const b = booking({
      id: "b",
      source: "naver",
      checkIn: "2026-12-25",
      checkOut: "2026-12-27",
    });
    expect(findConflicts([b, a], today)).toEqual([
      { a, b, night: "2026-12-25" },
    ]);
  });
  it("체크아웃 날 체크인은 겹침이 아니다", () => {
    const b = booking({
      id: "b",
      checkIn: "2026-12-26",
      checkOut: "2026-12-27",
    });
    expect(findConflicts([booking(), b], today)).toEqual([]);
  });
  it("다른 숙소끼리는 겹치지 않는다", () => {
    expect(
      findConflicts([booking(), booking({ id: "b", branchId: "x-2" })], today),
    ).toEqual([]);
  });
  it("지나간 겹침은 알리지 않는다", () => {
    const a = booking({ checkIn: "2026-12-10", checkOut: "2026-12-16" });
    const b = booking({
      id: "b",
      checkIn: "2026-12-11",
      checkOut: "2026-12-13",
    });
    const c = booking({
      id: "c",
      checkIn: "2026-12-12",
      checkOut: "2026-12-15",
    });
    expect(findConflicts([a, b, c], today)).toEqual([
      { a, b: c, night: today },
    ]);
  });
});

describe("buildDays", () => {
  it("밤마다 예약·막은 날을 모으고 범위 밖은 버린다", () => {
    const b = booking();
    const days = buildDays(
      [b],
      ["2026-12-25", "2027-03-01"],
      [{ checkIn: "2026-12-30", checkOut: "2030-01-01" }],
      "2026-12-01",
      "2027-01-01",
    );
    expect([...days.keys()].sort()).toEqual([
      "2026-12-24",
      "2026-12-25",
      "2026-12-30",
      "2026-12-31",
    ]);
    expect(days.get("2026-12-25")).toEqual({
      bookings: [b],
      blocked: true,
      airbnbBlock: false,
    });
  });
});

describe("isBroken", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const feed = (
    lastSuccessAt: Date | null,
    lastError: string | null,
  ): ChannelFeed => ({
    branchId: "onkiro-1",
    exportToken: null,
    airbnb: { url: "u", blocks: [], lastSuccessAt, lastError },
  });
  it("한 번 실패한 것만으로는 끊김이 아니다", () => {
    const at = new Date(now.getTime() - STALE_MS);
    expect(isBroken(feed(at, "응답 없음"), now)).toBe(false);
  });
  it("오래 확인하지 못했거나 처음부터 실패하면 끊김이다", () => {
    const at = new Date(now.getTime() - STALE_MS - 1);
    expect(isBroken(feed(at, null), now)).toBe(true);
    expect(isBroken(feed(null, "주소 오류"), now)).toBe(true);
    expect(isBroken(feed(null, null), now)).toBe(false);
  });
  it("연결하지 않은 숙소는 끊김이 아니다", () => {
    expect(
      isBroken({ branchId: "x", airbnb: null, exportToken: null }, now),
    ).toBe(false);
  });
});
