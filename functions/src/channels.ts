// 예약 채널 연동 (task.md 9.9): 에어비앤비 달력(iCal) 해석, 새 예약·취소 판정, 온기로 달력 내보내기.
// 이 파일은 Firebase를 import하지 않는다. 읽기·쓰기는 channel-sync.ts가 한다.
import { addDays, isDate, nightsOf } from "./reservation.js";

export type Channel = "airbnb" | "naver";

export interface DateRange {
  checkIn: string;
  // 체크아웃 날(이 날 밤은 비어 있다)
  checkOut: string;
}

export interface FeedBooking extends DateRange {
  // 같은 예약을 알아보는 값: 예약 코드가 있으면 코드, 없으면 iCal UID
  key: string;
  // 에어비앤비 예약 코드 (예약 상세 링크용)
  code: string | null;
}

export interface Feed {
  bookings: FeedBooking[];
  // 예약이 아닌 막힌 기간(호스트가 막은 날·준비 기간·온기로에서 보낸 날)
  blocks: DateRange[];
}

export class ChannelError extends Error {}

const MAX_EVENTS = 2000;
// 달력에 펼쳐 두는 앞날의 범위. 에어비앤비는 예약을 안 받는 먼 날짜를 긴 막힘으로 보내기도 한다
export const CALENDAR_DAYS = 400;

// 에어비앤비 달력 주소만 받는다 (다른 서버로 요청을 보내지 못하게).
// 형식이 둘이다: /calendar/ical/숫자.ics?열쇠 와 /calendar/ical/t/열쇠.ics (12/15 실제 주소로 확인)
export function parseAirbnbUrl(raw: unknown, allowLocal = false): string {
  const bad = new ChannelError(
    "에어비앤비 달력 주소가 아닙니다. https://www.airbnb.co.kr/calendar/ical/ 로 시작하고 .ics가 들어 있는 주소를 넣어 주세요",
  );
  if (typeof raw !== "string" || raw.length > 500) throw bad;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw bad;
  }
  if (allowLocal && u.hostname === "127.0.0.1") return u.href;
  if (
    u.protocol !== "https:" ||
    u.port !== "" ||
    u.username !== "" ||
    !/^(www\.)?airbnb\.(com|co\.kr)$/.test(u.hostname) ||
    !/^\/calendar\/ical\/([\w-]+\/)*[\w-]+\.ics$/.test(u.pathname)
  )
    throw bad;
  return u.href;
}

// 20261224 또는 20261224T150000Z → 한국 날짜
function icalDate(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(
    value,
  );
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  if (!isDate(d)) return null;
  return m[7] === "Z" && Number(m[4]) >= 15 ? addDays(d, 1) : d;
}

export function parseFeed(text: string): Feed {
  // 끝까지 다 받은 달력만 믿는다. 잘린 달력을 쓰면 있는 예약을 취소로 잘못 볼 수 있다
  if (!/^﻿?\s*BEGIN:VCALENDAR/i.test(text) || !/END:VCALENDAR\s*$/i.test(text))
    throw new ChannelError("달력 형식이 아니거나 끝까지 받지 못했습니다");
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
  const bookings = new Map<string, FeedBooking>();
  const blocks: DateRange[] = [];
  let ev: Record<string, string> | null = null;
  let count = 0;
  for (const line of lines) {
    if (/^BEGIN:VEVENT$/i.test(line.trim())) {
      ev = {};
      if (++count > MAX_EVENTS)
        throw new ChannelError("달력의 일정이 너무 많습니다");
      continue;
    }
    if (!ev) continue;
    if (!/^END:VEVENT$/i.test(line.trim())) {
      const i = line.indexOf(":");
      if (i > 0)
        ev[line.slice(0, i).split(";")[0].toUpperCase()] = line
          .slice(i + 1)
          .trim();
      continue;
    }
    const e = ev;
    ev = null;
    if (/^CANCELLED$/i.test(e.STATUS ?? "")) continue;
    const checkIn = icalDate(e.DTSTART ?? "");
    const end = e.DTEND ? icalDate(e.DTEND) : checkIn && addDays(checkIn, 1);
    if (!checkIn || !end)
      throw new ChannelError("달력에 날짜를 읽을 수 없는 일정이 있습니다");
    const checkOut = end > checkIn ? end : addDays(checkIn, 1);
    const code =
      /\/reservations\/details\/([A-Z0-9]{6,15})\b/.exec(
        e.DESCRIPTION ?? "",
      )?.[1] ?? null;
    // 예약 링크가 있거나 '막힘' 표시가 없으면 예약으로 본다 (모르는 문구를 막힘으로 보면 예약을 놓친다)
    if (!code && /not available|unavailable|blocked/i.test(e.SUMMARY ?? "")) {
      blocks.push({ checkIn, checkOut });
      continue;
    }
    const key = code ?? (e.UID || `${checkIn}_${checkOut}`);
    bookings.set(key, { key, code, checkIn, checkOut });
  }
  return { bookings: [...bookings.values()], blocks };
}

export interface StoredBooking extends DateRange {
  id: string;
  key: string;
  // 달력에서 처음 사라진 시각(ms). 다시 보이면 null
  missingSince: number | null;
}

// 달력에서 사라진 예약은 이만큼 지나서도 없을 때만 취소로 본다 (한 번 잘못 읽은 것으로 날짜를 열지 않게)
export const CANCEL_AFTER_MS = 8 * 60_000;

export interface SyncPlan {
  added: FeedBooking[];
  moved: { stored: StoredBooking; next: FeedBooking }[];
  cancelled: StoredBooking[];
  // 이번에 처음 사라진 예약
  missing: StoredBooking[];
  // 사라졌다가 다시 보인 예약
  back: StoredBooking[];
}

// 저장된 '살아 있는' 예약과 방금 읽은 달력을 견준다
export function planSync(
  stored: readonly StoredBooking[],
  feed: readonly FeedBooking[],
  today: string,
  nowMs: number,
): SyncPlan {
  const plan: SyncPlan = {
    added: [],
    moved: [],
    cancelled: [],
    missing: [],
    back: [],
  };
  const byKey = new Map(stored.map((s) => [s.key, s]));
  const seen = new Set<string>();
  for (const f of feed) {
    seen.add(f.key);
    const s = byKey.get(f.key);
    if (!s) {
      // 이미 끝난 예약은 새로 만들지 않는다
      if (f.checkOut > today) plan.added.push(f);
    } else if (s.checkIn !== f.checkIn || s.checkOut !== f.checkOut)
      plan.moved.push({ stored: s, next: f });
    else if (s.missingSince !== null) plan.back.push(s);
  }
  for (const s of stored) {
    // 체크인한 예약은 달력에서 빠지는 것이 정상이라 취소로 보지 않는다
    if (seen.has(s.key) || s.checkIn <= today) continue;
    if (s.missingSince === null) plan.missing.push(s);
    else if (nowMs - s.missingSince >= CANCEL_AFTER_MS) plan.cancelled.push(s);
  }
  return plan;
}

// 여러 기간의 밤을 오늘부터 CALENDAR_DAYS 안에서 모은다
export function upcomingNights(
  ranges: readonly DateRange[],
  today: string,
): string[] {
  const last = addDays(today, CALENDAR_DAYS);
  const out = new Set<string>();
  for (const r of ranges) {
    const from = r.checkIn > today ? r.checkIn : today;
    const to = r.checkOut < last ? r.checkOut : last;
    for (const n of nightsOf(from, to)) out.add(n);
  }
  return [...out].sort();
}

// 이어지는 밤을 한 기간으로 묶는다
export function toRanges(nights: readonly string[]): DateRange[] {
  const out: DateRange[] = [];
  for (const n of [...new Set(nights)].sort()) {
    const prev = out.at(-1);
    if (prev && prev.checkOut === n) prev.checkOut = addDays(n, 1);
    else out.push({ checkIn: n, checkOut: addDays(n, 1) });
  }
  return out;
}

// 에어비앤비가 읽어 갈 온기로 달력. 날짜만 담고 손님 정보는 넣지 않는다
export function buildIcs(
  branchId: string,
  nights: readonly string[],
  now: Date,
): string {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const compact = (d: string) => d.replaceAll("-", "");
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Onkiro//Booking Calendar//KO",
      "CALSCALE:GREGORIAN",
      ...toRanges(nights).flatMap((r) => [
        "BEGIN:VEVENT",
        `UID:${branchId}-${compact(r.checkIn)}-${compact(r.checkOut)}@onkiro.kr`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${compact(r.checkIn)}`,
        `DTEND;VALUE=DATE:${compact(r.checkOut)}`,
        "SUMMARY:Not available",
        "END:VEVENT",
      ]),
      "END:VCALENDAR",
    ].join("\r\n") + "\r\n"
  );
}

export interface NaverInput extends DateRange {
  branchId: string;
  memo: string;
}

export const isBranchId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z0-9][a-z0-9-]{1,39}$/.test(v);

// 네이버 예약 직접 입력 (자동 연동 방법이 정해질 때까지)
export function parseNaverInput(raw: unknown, today: string): NaverInput {
  const d = (raw ?? {}) as Record<string, unknown>;
  const { branchId, checkIn, checkOut } = d;
  if (!isBranchId(branchId)) throw new ChannelError("숙소가 올바르지 않습니다");
  if (!isDate(checkIn) || !isDate(checkOut) || checkOut <= checkIn)
    throw new ChannelError("체크아웃은 체크인 다음 날부터 고를 수 있습니다");
  if (checkOut <= today)
    throw new ChannelError("이미 끝난 날짜는 넣을 수 없습니다");
  if (checkIn > addDays(today, CALENDAR_DAYS))
    throw new ChannelError(`${CALENDAR_DAYS}일 안의 날짜만 넣을 수 있습니다`);
  if (nightsOf(checkIn, checkOut).length > 60)
    throw new ChannelError("한 번에 60박까지 넣을 수 있습니다");
  const memo = typeof d.memo === "string" ? d.memo.trim() : "";
  if (memo.length > 200)
    throw new ChannelError("메모는 200자까지 쓸 수 있습니다");
  return { branchId, checkIn, checkOut, memo };
}
