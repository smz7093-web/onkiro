import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  Timestamp,
  where,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { firebaseConfig } from "../firebase/config";
import { db, functions, USE_EMULATORS } from "../firebase/client";
import {
  findConflicts,
  isBroken,
  type CalendarBooking,
  type ChannelFeed,
  type DateRange,
} from "./channels";
import { todayKst } from "./rules";

// 예약 채널 연동 (task.md 9.9). 읽기는 예약 관리 권한자, 쓰기는 서버 함수 manageChannels만.

const toDate = (v: unknown) => (v instanceof Timestamp ? v.toDate() : null);

export async function listChannelFeeds(): Promise<ChannelFeed[]> {
  const snap = await getDocs(collection(db, "channelFeeds"));
  return snap.docs.map((d) => {
    const a = d.get("airbnb") as Record<string, unknown> | null | undefined;
    return {
      branchId: d.id,
      exportToken: (d.get("exportToken") as string) ?? null,
      airbnb: a?.url
        ? {
            url: a.url as string,
            blocks: Array.isArray(a.blocks) ? (a.blocks as DateRange[]) : [],
            lastSuccessAt: toDate(a.lastSuccessAt),
            lastError: (a.lastError as string) ?? null,
          }
        : null,
    };
  });
}

// 에어비앤비·네이버 예약 + 온기로 확정 예약
export async function listCalendarBookings(): Promise<CalendarBooking[]> {
  const [channel, own] = await Promise.all([
    getDocs(
      query(collection(db, "channelBookings"), where("status", "==", "active")),
    ),
    getDocs(
      query(collection(db, "reservations"), where("status", "==", "confirmed")),
    ),
  ]);
  return [
    ...channel.docs.map((d) => ({
      id: d.id,
      branchId: d.get("branchId") as string,
      source: d.get("channel") as "airbnb" | "naver",
      code: (d.get("code") as string) ?? null,
      memo: (d.get("memo") as string) ?? "",
      checkIn: d.get("checkIn") as string,
      checkOut: d.get("checkOut") as string,
    })),
    ...own.docs.map((d) => ({
      id: d.id,
      branchId: d.get("branchId") as string,
      source: "onkiro" as const,
      code: null,
      memo: (d.get("guestName") as string) ?? "",
      checkIn: d.get("checkIn") as string,
      checkOut: d.get("checkOut") as string,
    })),
  ];
}

export interface ChannelEvent extends DateRange {
  id: string;
  branchId: string;
  channel: "airbnb" | "naver";
  kind: "new" | "moved" | "cancelled";
  before: DateRange | null;
  at: Date | null;
}

export async function listChannelEvents(): Promise<ChannelEvent[]> {
  const snap = await getDocs(
    query(collection(db, "channelEvents"), orderBy("at", "desc"), limit(50)),
  );
  return snap.docs.map((d) => ({
    id: d.id,
    branchId: d.get("branchId") as string,
    channel: d.get("channel") as "airbnb" | "naver",
    kind: d.get("kind") as ChannelEvent["kind"],
    checkIn: d.get("checkIn") as string,
    checkOut: d.get("checkOut") as string,
    before: (d.get("before") as DateRange) ?? null,
    at: toDate(d.get("at")),
  }));
}

// 메뉴 배지·준비 현황용
export async function loadChannelAlerts() {
  const [feeds, bookings] = await Promise.all([
    listChannelFeeds(),
    listCalendarBookings(),
  ]);
  const now = new Date();
  return {
    conflicts: findConflicts(bookings, todayKst(now)).length,
    broken: feeds.filter((f) => isBroken(f, now)).length,
  };
}

export interface SyncResult {
  ok: boolean;
  error: string | null;
  added: number;
  moved: number;
  cancelled: number;
}

async function manage<T>(data: Record<string, unknown>): Promise<T> {
  const res = await httpsCallable<Record<string, unknown>, T>(
    functions,
    "manageChannels",
    { timeout: 90_000 },
  )(data);
  return res.data;
}

export const connectAirbnb = (branchId: string, url: string) =>
  manage<SyncResult>({ action: "connect", branchId, url });
export const disconnectAirbnb = (branchId: string) =>
  manage({ action: "disconnect", branchId });
export const syncAirbnb = (branchId: string) =>
  manage<SyncResult>({ action: "sync", branchId });
export const createExport = (branchId: string) =>
  manage({ action: "export", branchId });
export const addNaverBooking = (
  input: DateRange & { branchId: string; memo: string },
) => manage({ action: "addNaver", ...input });
export const cancelNaverBooking = (id: string) =>
  manage({ action: "cancelNaver", id });

// 에어비앤비에 붙여 넣을 온기로 달력 주소
export const exportUrl = (branchId: string, token: string) =>
  USE_EMULATORS
    ? `http://127.0.0.1:5001/demo-onkiro/asia-northeast3/channelCalendar/${branchId}/${token}.ics`
    : `https://asia-northeast3-${firebaseConfig.projectId}.cloudfunctions.net/channelCalendar/${branchId}/${token}.ics`;
