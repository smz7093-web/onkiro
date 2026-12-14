// 통합 예약 달력 (task.md 9.9): 채널 예약·온기로 예약을 한 달력에 모으고 겹침·연결 끊김을 찾는다.
// 이 파일은 React·Firebase를 import하지 않는다.
import { nightsOf } from "./rules";

export type Source = "airbnb" | "naver" | "onkiro";

export const SOURCE_LABELS: Record<Source, string> = {
  airbnb: "에어비앤비",
  naver: "네이버",
  onkiro: "온기로",
};

export interface DateRange {
  checkIn: string;
  checkOut: string;
}

// 통합 달력에 놓이는 예약 하나
export interface CalendarBooking extends DateRange {
  id: string;
  branchId: string;
  source: Source;
  // 에어비앤비 예약 코드
  code: string | null;
  memo: string;
}

// 에어비앤비 연결 상태 (channelFeeds/{지점}.airbnb)
export interface AirbnbFeed {
  url: string;
  blocks: DateRange[];
  lastSuccessAt: Date | null;
  lastError: string | null;
}

export interface ChannelFeed {
  branchId: string;
  airbnb: AirbnbFeed | null;
  exportToken: string | null;
}

export interface DayInfo {
  bookings: CalendarBooking[];
  // 온기로에서 막은 날
  blocked: boolean;
  // 예약이 아닌데 에어비앤비에서 막힌 날
  airbnbBlock: boolean;
}

// 밤마다 무엇이 있는지
export function buildDays(
  bookings: readonly CalendarBooking[],
  blocked: readonly string[],
  airbnbBlocks: readonly DateRange[],
  // 긴 막힘을 다 펼치지 않게 보이는 범위만
  from: string,
  to: string,
): Map<string, DayInfo> {
  const days = new Map<string, DayInfo>();
  const day = (d: string) => {
    let v = days.get(d);
    if (!v) {
      v = { bookings: [], blocked: false, airbnbBlock: false };
      days.set(d, v);
    }
    return v;
  };
  const nights = (r: DateRange) =>
    nightsOf(
      r.checkIn > from ? r.checkIn : from,
      r.checkOut < to ? r.checkOut : to,
    );
  for (const b of bookings) for (const n of nights(b)) day(n).bookings.push(b);
  for (const d of blocked) if (d >= from && d < to) day(d).blocked = true;
  for (const r of airbnbBlocks)
    for (const n of nights(r)) day(n).airbnbBlock = true;
  return days;
}

export interface Conflict {
  a: CalendarBooking;
  b: CalendarBooking;
  // 겹치는 첫 밤
  night: string;
}

// 같은 숙소에서 밤이 겹치는 예약 쌍 (아직 끝나지 않은 것만)
export function findConflicts(
  bookings: readonly CalendarBooking[],
  today: string,
): Conflict[] {
  const live = bookings
    .filter((b) => b.checkOut > today)
    .sort((x, y) => x.checkIn.localeCompare(y.checkIn));
  const out: Conflict[] = [];
  live.forEach((a, i) => {
    for (const b of live.slice(i + 1)) {
      if (a.branchId !== b.branchId) continue;
      // a가 먼저 시작하므로 b의 체크인이 겹치는 첫 밤이다. 체크아웃 날 체크인은 겹침이 아니다
      const night = b.checkIn > today ? b.checkIn : today;
      if (night < a.checkOut && night < b.checkOut) out.push({ a, b, night });
    }
  });
  return out;
}

// 이만큼 새로 확인하지 못하면 연결이 끊긴 것으로 본다 (10분마다 확인하므로 여러 번 실패한 뒤)
export const STALE_MS = 60 * 60_000;

export function isBroken(feed: ChannelFeed, now: Date): boolean {
  const a = feed.airbnb;
  if (!a) return false;
  if (!a.lastSuccessAt) return a.lastError !== null;
  return now.getTime() - a.lastSuccessAt.getTime() > STALE_MS;
}

export const airbnbReservationUrl = (code: string) =>
  `https://www.airbnb.co.kr/hosting/reservations/details/${code}`;
