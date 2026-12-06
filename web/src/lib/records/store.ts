import type { User } from "firebase/auth";
import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
  type DocumentData,
} from "firebase/firestore";
import { db } from "../firebase/client";
import {
  isEmptyDay,
  UNAVAILABLE_REASONS,
  type CostItem,
  type DailyRecord,
  type UnavailableReason,
} from "./model";

// 지점 실적 (DAT-01, task.md 11.6). branches/{지점}/dailyRecords·monthlyCosts·recordLog — 실적 입력 권한자·관리자만

const daily = (b: string) => collection(db, "branches", b, "dailyRecords");
const costsRef = (b: string, month: string) =>
  doc(db, "branches", b, "monthlyCosts", month);
const logCol = (b: string) => collection(db, "branches", b, "recordLog");

const str = (v: unknown) => (typeof v === "string" ? v : "");

function readDay(id: string, x: DocumentData): DailyRecord {
  return {
    date: id,
    sold: x.sold === true,
    netRevenue: typeof x.netRevenue === "number" ? x.netRevenue : 0,
    unavailable: x.unavailable === true,
    reason: UNAVAILABLE_REASONS.includes(x.reason)
      ? (x.reason as UnavailableReason)
      : null,
    note: str(x.note),
    source: x.source === "airbnb" ? "airbnb" : "manual",
    bookingRef: typeof x.bookingRef === "string" ? x.bookingRef : null,
  };
}

// from~to (yyyy-mm-dd, 둘 다 포함) 사이의 기록
export async function listDays(
  branchId: string,
  from: string,
  to: string,
): Promise<DailyRecord[]> {
  const snap = await getDocs(
    query(
      daily(branchId),
      where(documentId(), ">=", from),
      where(documentId(), "<=", to),
    ),
  );
  return snap.docs.map((d) => readDay(d.id, d.data()));
}

export const listMonth = (branchId: string, month: string) =>
  listDays(branchId, `${month}-01`, `${month}-31`);

// 그 지점의 첫 숙박일 (가동률 계산 시작일, 12/7 PM). 판매 기록이 없으면 null
export async function firstSoldDate(branchId: string): Promise<string | null> {
  const snap = await getDocs(
    query(
      daily(branchId),
      where("sold", "==", true),
      orderBy(documentId()),
      limit(1),
    ),
  );
  return snap.empty ? null : snap.docs[0].id;
}

// 저장할 값: 판매 불가가 아니면 사유는 비운다
const toDoc = (r: DailyRecord, user: User, userName: string | null) => ({
  date: r.date,
  sold: r.sold,
  netRevenue: r.netRevenue,
  unavailable: r.unavailable,
  reason: r.unavailable ? r.reason : null,
  note: r.note.trim(),
  source: r.source,
  bookingRef: r.bookingRef,
  updatedBy: user.uid,
  updatedByName: userName,
  updatedAt: serverTimestamp(),
});

// 이력에 남길 요약 (누가 언제는 이력 문서에)
const brief = (r: DailyRecord | null) =>
  r
    ? {
        sold: r.sold,
        netRevenue: r.netRevenue,
        unavailable: r.unavailable,
        reason: r.unavailable ? r.reason : null,
        note: r.note.trim(),
        source: r.source,
      }
    : null;

const logDoc = (
  kind: "daily" | "costs",
  key: string,
  action: "set" | "delete" | "import",
  before: unknown,
  after: unknown,
  user: User,
  userName: string | null,
) => ({
  kind,
  key,
  action,
  before: before ?? null,
  after: after ?? null,
  by: user.uid,
  byName: userName,
  at: serverTimestamp(),
});

// 화면에서 고친 날들을 한 번에 저장한다. 빈 날(판매·판매 불가·메모 없음)은 지운다. 날마다 이력을 남긴다
export async function saveDays(
  branchId: string,
  changes: { before: DailyRecord | null; after: DailyRecord }[],
  user: User,
  userName: string | null,
) {
  // 한 묶음 500개 제한 → 기록 + 이력 = 2개씩이라 200일씩
  for (let i = 0; i < changes.length; i += 200) {
    const batch = writeBatch(db);
    for (const { before, after } of changes.slice(i, i + 200)) {
      const ref = doc(daily(branchId), after.date);
      const empty = isEmptyDay(after);
      if (empty) {
        if (!before) continue;
        batch.delete(ref);
      } else batch.set(ref, toDoc(after, user, userName));
      batch.set(
        doc(logCol(branchId)),
        logDoc(
          "daily",
          after.date,
          empty ? "delete" : "set",
          brief(before),
          empty ? null : brief(after),
          user,
          userName,
        ),
      );
    }
    await batch.commit();
  }
}

// 에어비앤비 가져오기: 날짜별 기록을 저장하고, 가져오기 한 번에 이력 한 건
export async function importDays(
  branchId: string,
  records: DailyRecord[],
  user: User,
  userName: string | null,
) {
  if (records.length === 0) return;
  for (let i = 0; i < records.length; i += 450) {
    const batch = writeBatch(db);
    for (const r of records.slice(i, i + 450))
      batch.set(doc(daily(branchId), r.date), toDoc(r, user, userName));
    await batch.commit();
  }
  const dates = records.map((r) => r.date).sort();
  const b = writeBatch(db);
  b.set(
    doc(logCol(branchId)),
    logDoc(
      "daily",
      dates[0],
      "import",
      null,
      {
        days: records.length,
        from: dates[0],
        to: dates[dates.length - 1],
        revenue: records.reduce((n, r) => n + r.netRevenue, 0),
      },
      user,
      userName,
    ),
  );
  await b.commit();
}

export async function loadCosts(
  branchId: string,
  month: string,
): Promise<CostItem[]> {
  const s = await getDoc(costsRef(branchId, month));
  const items = s.exists() ? s.data().items : null;
  return Array.isArray(items)
    ? items.map((c: Record<string, unknown>) => ({
        name: str(c.name),
        amount: typeof c.amount === "number" ? c.amount : 0,
        kind: c.kind === "variable" ? "variable" : "fixed",
      }))
    : [];
}

export async function saveCosts(
  branchId: string,
  month: string,
  before: CostItem[],
  items: CostItem[],
  user: User,
  userName: string | null,
) {
  const batch = writeBatch(db);
  const clean = items.map((c) => ({
    name: c.name.trim(),
    amount: c.amount,
    kind: c.kind,
  }));
  if (clean.length === 0) batch.delete(costsRef(branchId, month));
  else
    batch.set(costsRef(branchId, month), {
      month,
      items: clean,
      updatedBy: user.uid,
      updatedByName: userName,
      updatedAt: serverTimestamp(),
    });
  batch.set(
    doc(logCol(branchId)),
    logDoc(
      "costs",
      month,
      clean.length ? "set" : "delete",
      { items: before },
      clean.length ? { items: clean } : null,
      user,
      userName,
    ),
  );
  await batch.commit();
}

export interface RecordLog {
  id: string;
  kind: "daily" | "costs";
  key: string;
  action: "set" | "delete" | "import";
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  byName: string | null;
  at: Date | null;
}

export async function listLog(branchId: string, n = 30): Promise<RecordLog[]> {
  const snap = await getDocs(
    query(logCol(branchId), orderBy("at", "desc"), limit(n)),
  );
  return snap.docs.map((d) => {
    const x = d.data();
    return {
      id: d.id,
      kind: x.kind === "costs" ? "costs" : "daily",
      key: str(x.key),
      action:
        x.action === "delete"
          ? "delete"
          : x.action === "import"
            ? "import"
            : "set",
      before: (x.before as Record<string, unknown>) ?? null,
      after: (x.after as Record<string, unknown>) ?? null,
      byName: typeof x.byName === "string" ? x.byName : null,
      at: x.at instanceof Timestamp ? x.at.toDate() : null,
    };
  });
}
