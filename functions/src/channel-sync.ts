// 예약 채널 연동의 읽기·쓰기 (task.md 9.9).
// channelFeeds/{지점}: 연결 주소·마지막 확인 결과·내보내기 열쇠 (예약 관리 권한만 읽기, 쓰기는 이 파일만)
// channelBookings/{id}: 채널에서 들어온 예약, channelEvents/{id}: 새 예약·날짜 변경·취소 기록
// bookingCalendars/{지점}.external: 채널 예약·막힘의 밤 (누구나 읽음, 날짜만)
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { logger } from "firebase-functions";
import {
  FieldValue,
  getFirestore,
  Timestamp,
  type DocumentSnapshot,
  type Transaction,
} from "firebase-admin/firestore";
import {
  buildIcs,
  ChannelError,
  parseAirbnbUrl,
  parseFeed,
  planSync,
  upcomingNights,
  type Channel,
  type DateRange,
  type Feed,
  type NaverInput,
  type StoredBooking,
} from "./channels.js";
import { todayKst } from "./reservation.js";

const LOCAL = process.env.FUNCTIONS_EMULATOR === "true";
const MAX_BYTES = 2_000_000;

const feeds = () => getFirestore().collection("channelFeeds");
const bookings = () => getFirestore().collection("channelBookings");
const events = () => getFirestore().collection("channelEvents");
const calendar = (branchId: string) =>
  getFirestore().collection("bookingCalendars").doc(branchId);

export const readAirbnbUrl = (raw: unknown) => parseAirbnbUrl(raw, LOCAL);

// 주소에 열쇠가 들어 있으므로 오류·로그에 주소를 남기지 않는다
async function fetchFeed(url: string): Promise<Feed> {
  let target = url;
  for (let hop = 0; hop < 4; hop++) {
    let res: Response;
    let text: string;
    try {
      res = await fetch(target, {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: { accept: "text/calendar" },
      });
      text = await res.text();
    } catch {
      throw new ChannelError("에어비앤비가 응답하지 않습니다");
    }
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next) {
      // 옮겨 간 주소도 에어비앤비 달력일 때만 따라간다
      target = readAirbnbUrl(new URL(next, target).href);
      continue;
    }
    if (!res.ok)
      throw new ChannelError(
        res.status === 404 || res.status === 410
          ? "달력 주소가 더 이상 맞지 않습니다. 에어비앤비에서 주소를 다시 복사해 주세요"
          : `에어비앤비가 오류로 답했습니다 (${res.status})`,
      );
    if (text.length > MAX_BYTES) throw new ChannelError("달력이 너무 큽니다");
    return parseFeed(text);
  }
  throw new ChannelError("달력 주소가 계속 다른 곳으로 넘어갑니다");
}

const bookingId = (branchId: string, channel: Channel, key: string) =>
  createHash("sha256")
    .update(`${branchId}|${channel}|${key}`)
    .digest("hex")
    .slice(0, 32);

const range = (d: DocumentSnapshot): DateRange => ({
  checkIn: d.get("checkIn") as string,
  checkOut: d.get("checkOut") as string,
});

const activeQuery = (branchId: string) =>
  bookings().where("branchId", "==", branchId).where("status", "==", "active");

const blocksOf = (feed: DocumentSnapshot): DateRange[] => {
  const b = feed.get("airbnb.blocks");
  return Array.isArray(b) ? (b as DateRange[]) : [];
};

function writeExternal(
  tx: Transaction,
  branchId: string,
  ranges: DateRange[],
  today: string,
) {
  tx.set(
    calendar(branchId),
    { external: upcomingNights(ranges, today) },
    { merge: true },
  );
}

function logEvent(
  tx: Transaction,
  e: DateRange & {
    branchId: string;
    channel: Channel;
    kind: "new" | "moved" | "cancelled";
    before?: DateRange;
    actorUid?: string;
  },
) {
  tx.create(events().doc(), { ...e, at: FieldValue.serverTimestamp() });
}

export interface SyncResult {
  ok: boolean;
  error: string | null;
  added: number;
  moved: number;
  cancelled: number;
}

async function applyFeed(
  branchId: string,
  url: string,
  feed: Feed,
): Promise<SyncResult> {
  const now = new Date();
  const today = todayKst(now);
  return getFirestore().runTransaction(async (tx) => {
    const feedRef = feeds().doc(branchId);
    const [feedSnap, active] = await Promise.all([
      tx.get(feedRef),
      tx.get(activeQuery(branchId)),
    ]);
    // 읽는 사이에 연결이 바뀌거나 끊겼으면 버린다
    if (feedSnap.get("airbnb.url") !== url)
      throw new ChannelError("연결 주소가 바뀌었습니다. 다시 확인해 주세요");
    const stored: StoredBooking[] = active.docs
      .filter((d) => d.get("channel") === "airbnb")
      .map((d) => ({
        id: d.id,
        key: d.get("key") as string,
        ...range(d),
        missingSince:
          (d.get("missingSince") as Timestamp | null)?.toMillis() ?? null,
      }));
    const plan = planSync(stored, feed.bookings, today, now.getTime());
    // 처음 연결할 때 이미 있던 예약은 '새 예약' 기록으로 남기지 않는다
    const first = !feedSnap.get("airbnb.lastSuccessAt");
    const at = FieldValue.serverTimestamp();
    const base = { branchId, channel: "airbnb" as const };

    for (const b of plan.added) {
      tx.set(bookings().doc(bookingId(branchId, "airbnb", b.key)), {
        ...base,
        ...b,
        source: "ical",
        status: "active",
        memo: "",
        missingSince: null,
        cancelledAt: null,
        createdAt: at,
        updatedAt: at,
      });
      if (!first)
        logEvent(tx, {
          ...base,
          kind: "new",
          checkIn: b.checkIn,
          checkOut: b.checkOut,
        });
    }
    for (const { stored: s, next } of plan.moved) {
      tx.update(bookings().doc(s.id), {
        checkIn: next.checkIn,
        checkOut: next.checkOut,
        missingSince: null,
        updatedAt: at,
      });
      logEvent(tx, {
        ...base,
        kind: "moved",
        checkIn: next.checkIn,
        checkOut: next.checkOut,
        before: { checkIn: s.checkIn, checkOut: s.checkOut },
      });
    }
    for (const s of plan.cancelled) {
      tx.update(bookings().doc(s.id), {
        status: "cancelled",
        cancelledAt: at,
        updatedAt: at,
      });
      logEvent(tx, {
        ...base,
        kind: "cancelled",
        checkIn: s.checkIn,
        checkOut: s.checkOut,
      });
    }
    for (const s of plan.missing)
      tx.update(bookings().doc(s.id), {
        missingSince: Timestamp.fromDate(now),
      });
    for (const s of plan.back)
      tx.update(bookings().doc(s.id), { missingSince: null });

    const changed = new Set([
      ...plan.moved.map((m) => m.stored.id),
      ...plan.cancelled.map((s) => s.id),
    ]);
    const blocks = feed.blocks.filter((b) => b.checkOut > today);
    writeExternal(
      tx,
      branchId,
      [
        ...active.docs.filter((d) => !changed.has(d.id)).map(range),
        ...plan.moved.map((m) => m.next),
        ...plan.added,
        ...blocks,
      ],
      today,
    );
    tx.update(feedRef, {
      "airbnb.blocks": blocks,
      "airbnb.lastSuccessAt": at,
      "airbnb.lastAttemptAt": at,
      "airbnb.lastError": null,
    });
    return {
      ok: true,
      error: null,
      added: plan.added.length,
      moved: plan.moved.length,
      cancelled: plan.cancelled.length,
    };
  });
}

// 지점 하나를 지금 확인한다. 읽기에 실패하면 예약·달력은 그대로 두고 실패만 적는다
export async function syncBranch(branchId: string): Promise<SyncResult> {
  const ref = feeds().doc(branchId);
  const url = (await ref.get()).get("airbnb.url") as string | null | undefined;
  if (!url) throw new ChannelError("에어비앤비 달력이 연결되어 있지 않습니다");
  try {
    const result = await applyFeed(branchId, url, await fetchFeed(url));
    if (result.added + result.moved + result.cancelled > 0)
      logger.info("채널 예약 반영", { branchId, ...result });
    return result;
  } catch (e) {
    const known = e instanceof ChannelError;
    const error = known ? e.message : "달력을 확인하지 못했습니다";
    logger.warn("채널 달력 확인 실패", {
      branchId,
      error: known ? e.message : String(e),
    });
    await getFirestore().runTransaction(async (tx) => {
      // 그사이 연결을 끊었으면 적지 않는다
      if ((await tx.get(ref)).get("airbnb.url") !== url) return;
      tx.update(ref, {
        "airbnb.lastAttemptAt": FieldValue.serverTimestamp(),
        "airbnb.lastError": error,
      });
    });
    return { ok: false, error, added: 0, moved: 0, cancelled: 0 };
  }
}

// 지점 하나가 실패해도 나머지는 계속 확인한다
export async function syncAll() {
  const all = await feeds().get();
  for (const d of all.docs) {
    if (!d.get("airbnb.url")) continue;
    try {
      await syncBranch(d.id);
    } catch (e) {
      logger.error("채널 동기화 오류", { branchId: d.id, error: String(e) });
    }
  }
}

const newToken = () => randomBytes(24).toString("hex");

// 연결: 주소를 먼저 읽어 보고, 되면 저장한다
export async function connectAirbnb(
  branchId: string,
  url: string,
  uid: string,
): Promise<SyncResult> {
  await fetchFeed(url);
  const ref = feeds().doc(branchId);
  const snap = await ref.get();
  if (snap.get("airbnb.url") !== url) {
    if (snap.get("airbnb.url")) await disconnectAirbnb(branchId, uid);
    await ref.set(
      {
        exportToken: snap.get("exportToken") ?? newToken(),
        airbnb: {
          url,
          blocks: [],
          lastSuccessAt: null,
          lastAttemptAt: null,
          lastError: null,
        },
        updatedBy: uid,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  }
  return syncBranch(branchId);
}

// 연결 끊기: 가져온 예약은 '취소'가 아니라 '연결 끊김'으로 두고 달력에서 뺀다
export async function disconnectAirbnb(branchId: string, uid: string) {
  await getFirestore().runTransaction(async (tx) => {
    const ref = feeds().doc(branchId);
    const [snap, active] = await Promise.all([
      tx.get(ref),
      tx.get(activeQuery(branchId)),
    ]);
    if (!snap.exists) return;
    const at = FieldValue.serverTimestamp();
    const isAirbnb = (d: DocumentSnapshot) => d.get("channel") === "airbnb";
    for (const d of active.docs.filter(isAirbnb))
      tx.update(d.ref, { status: "disconnected", updatedAt: at });
    writeExternal(
      tx,
      branchId,
      active.docs.filter((d) => !isAirbnb(d)).map(range),
      todayKst(),
    );
    tx.update(ref, { airbnb: null, updatedBy: uid, updatedAt: at });
  });
}

// 내보내기 주소만 먼저 필요할 때 (에어비앤비 연결 전에도 쓸 수 있게)
export async function ensureExport(branchId: string, uid: string) {
  const ref = feeds().doc(branchId);
  await getFirestore().runTransaction(async (tx) => {
    if ((await tx.get(ref)).get("exportToken")) return;
    tx.set(
      ref,
      {
        exportToken: newToken(),
        updatedBy: uid,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  });
}

export async function addNaverBooking(input: NaverInput, uid: string) {
  const ref = bookings().doc();
  const { branchId, checkIn, checkOut } = input;
  await getFirestore().runTransaction(async (tx) => {
    const [feedSnap, active, branch] = await Promise.all([
      tx.get(feeds().doc(branchId)),
      tx.get(activeQuery(branchId)),
      tx.get(getFirestore().collection("branches").doc(branchId)),
    ]);
    if (!branch.exists) throw new ChannelError("숙소가 없습니다");
    const twin = active.docs.some(
      (d) =>
        d.get("channel") === "naver" &&
        d.get("checkIn") === checkIn &&
        d.get("checkOut") === checkOut,
    );
    if (twin) throw new ChannelError("같은 날짜의 네이버 예약이 이미 있습니다");
    const at = FieldValue.serverTimestamp();
    tx.create(ref, {
      ...input,
      channel: "naver",
      source: "manual",
      key: ref.id,
      code: null,
      status: "active",
      missingSince: null,
      cancelledAt: null,
      createdBy: uid,
      createdAt: at,
      updatedAt: at,
    });
    logEvent(tx, {
      branchId,
      channel: "naver",
      kind: "new",
      checkIn,
      checkOut,
      actorUid: uid,
    });
    writeExternal(
      tx,
      branchId,
      [...active.docs.map(range), input, ...blocksOf(feedSnap)],
      todayKst(),
    );
  });
  return ref.id;
}

export async function cancelNaverBooking(id: string, uid: string) {
  await getFirestore().runTransaction(async (tx) => {
    const ref = bookings().doc(id);
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("channel") !== "naver")
      throw new ChannelError("네이버 예약을 찾을 수 없습니다");
    if (snap.get("status") !== "active") return;
    const branchId = snap.get("branchId") as string;
    const [feedSnap, active] = await Promise.all([
      tx.get(feeds().doc(branchId)),
      tx.get(activeQuery(branchId)),
    ]);
    const at = FieldValue.serverTimestamp();
    tx.update(ref, { status: "cancelled", cancelledAt: at, updatedAt: at });
    logEvent(tx, {
      branchId,
      channel: "naver",
      kind: "cancelled",
      ...range(snap),
      actorUid: uid,
    });
    writeExternal(
      tx,
      branchId,
      [
        ...active.docs.filter((d) => d.id !== id).map(range),
        ...blocksOf(feedSnap),
      ],
      todayKst(),
    );
  });
}

// 에어비앤비가 읽어 갈 달력: 온기로에서 막은 날·온기로 확정 예약·네이버 예약.
// 에어비앤비에서 온 날짜는 넣지 않는다(되돌려 보내면 취소돼도 계속 막힌다). 열쇠가 틀리면 null
export async function exportCalendar(
  branchId: string,
  token: string,
): Promise<string | null> {
  const want = (await feeds().doc(branchId).get()).get("exportToken") as
    string | undefined;
  if (!want || want.length !== token.length) return null;
  if (!timingSafeEqual(Buffer.from(want), Buffer.from(token))) return null;
  const now = new Date();
  const today = todayKst(now);
  const [cal, active] = await Promise.all([
    calendar(branchId).get(),
    activeQuery(branchId).get(),
  ]);
  const list = (k: string) => {
    const v = cal.get(k);
    return Array.isArray(v) ? (v as string[]) : [];
  };
  return buildIcs(
    branchId,
    [
      ...[...list("blocked"), ...list("booked")].filter((d) => d >= today),
      ...upcomingNights(
        active.docs.filter((d) => d.get("channel") === "naver").map(range),
        today,
      ),
    ],
    now,
  );
}
