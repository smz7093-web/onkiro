"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { listBranches, type BranchSummary } from "@/lib/branches/store";
import { can } from "@/lib/permissions";
import {
  airbnbReservationUrl,
  buildDays,
  findConflicts,
  isBroken,
  SOURCE_LABELS,
  type CalendarBooking,
  type ChannelFeed,
  type DayInfo,
  type Source,
} from "@/lib/reservations/channels";
import {
  addNaverBooking,
  cancelNaverBooking,
  connectAirbnb,
  createExport,
  disconnectAirbnb,
  exportUrl,
  listCalendarBookings,
  listChannelEvents,
  listChannelFeeds,
  syncAirbnb,
  type ChannelEvent,
  type SyncResult,
} from "@/lib/reservations/channel-store";
import {
  addDays,
  monthCells,
  nightsOf,
  shortDate,
  todayKst,
} from "@/lib/reservations/rules";
import { getCalendar } from "@/lib/reservations/store";
import { Button, buttonClass, Card, Notice, Pill } from "../ui";
import { useStaff } from "./staff-context";

// 색만으로 구분하지 않게 칸마다 짧은 글자도 같이 보인다
const SOURCE_STYLE: Record<Source, { cell: string; short: string }> = {
  airbnb: { cell: "bg-crit-soft text-crit", short: "에어" },
  naver: { cell: "bg-good-soft text-good", short: "네이버" },
  onkiro: { cell: "bg-info-soft text-info", short: "온기로" },
};
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const input =
  "h-12 w-full rounded-md border border-line-2 bg-surface px-3 text-base text-ink";

const when = (r: { checkIn: string; checkOut: string }) =>
  `${shortDate(r.checkIn)} → ${shortDate(r.checkOut)} (${nightsOf(r.checkIn, r.checkOut).length}박)`;
const messageOf = (e: unknown) =>
  e instanceof Error && e.message ? e.message : "처리하지 못했습니다.";
const syncMessage = (r: SyncResult) =>
  !r.ok
    ? (r.error ?? "달력을 확인하지 못했습니다.")
    : r.added + r.moved + r.cancelled === 0
      ? "확인했습니다. 바뀐 예약이 없습니다."
      : `확인했습니다. 새 예약 ${r.added}건, 날짜 변경 ${r.moved}건, 취소 ${r.cancelled}건.`;

interface Data {
  branches: BranchSummary[];
  feeds: ChannelFeed[];
  bookings: CalendarBooking[];
  events: ChannelEvent[];
  blocked: Record<string, string[]>;
  // 불러온 시각 (연결 끊김 판정 기준)
  now: Date;
}

async function load(): Promise<Data> {
  const [branches, feeds, bookings, events] = await Promise.all([
    listBranches(),
    listChannelFeeds(),
    listCalendarBookings(),
    listChannelEvents(),
  ]);
  const blocked = Object.fromEntries(
    await Promise.all(
      branches.map(async (b) => [b.id, (await getCalendar(b.id)).blocked]),
    ),
  ) as Record<string, string[]>;
  return { branches, feeds, bookings, events, blocked, now: new Date() };
}

// 통합 예약 달력 (task.md 9.9): 에어비앤비·네이버·온기로 예약을 한 화면에서 본다
export function ChannelCalendar() {
  const { permissions } = useStaff();
  const allowed = can(permissions, "canEditContent");
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await load());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  // 화면을 켜 둔 동안 5분마다 새로 읽는다
  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    const run = () =>
      load().then(
        (d) => {
          if (cancelled) return;
          setData(d);
          setFailed(false);
        },
        () => !cancelled && setFailed(true),
      );
    run();
    const timer = setInterval(run, 5 * 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [allowed]);

  if (!allowed)
    return (
      <Notice tone="warn">
        예약 모니터링은 관리자 또는 콘텐츠 편집 권한(숙소 담당)이 있어야 합니다.
      </Notice>
    );

  const branchId = picked ?? data?.branches[0]?.id ?? null;
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">예약 모니터링</h1>
        <p className="text-base text-ink-2">
          예약은 에어비앤비와 네이버에서만 받고, 여기서는 현황을 봅니다.
          에어비앤비 예약은 10분마다 자동으로 확인합니다. 네이버 예약은 아직
          자동으로 가져오지 못해 아래에 기록해야 보입니다. 예약을 받거나
          취소하고 날짜를 막는 일은 에어비앤비·네이버에서 해 주세요.
        </p>
      </div>
      {failed && (
        <Notice tone="crit" role="alert">
          예약 달력을 불러오지 못했습니다.{" "}
          <button type="button" className="underline" onClick={reload}>
            다시 불러오기
          </button>
        </Notice>
      )}
      {!data && !failed && (
        <div className="h-96 rounded-lg bg-surface-2" aria-busy="true" />
      )}
      {data && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          {data.now.toLocaleTimeString("ko-KR")} 기준
          <Button size="sm" onClick={reload}>
            화면 새로고침
          </Button>
        </div>
      )}
      {data && <Alerts data={data} />}
      {data && data.branches.length > 1 && (
        <label className="flex max-w-xs flex-col gap-1 text-sm text-ink-2">
          숙소
          <select
            className={input}
            value={branchId ?? ""}
            onChange={(e) => setPicked(e.target.value)}
          >
            {data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name || b.id}
              </option>
            ))}
          </select>
        </label>
      )}
      {data && branchId && (
        <BranchCalendar
          key={branchId}
          branchId={branchId}
          data={data}
          reload={reload}
        />
      )}
    </section>
  );
}

// 겹친 예약·끊긴 연결은 모든 숙소를 통틀어 맨 위에
function Alerts({ data }: { data: Data }) {
  const name = (id: string) =>
    data.branches.find((b) => b.id === id)?.name ?? id;
  const conflicts = findConflicts(data.bookings, todayKst(data.now));
  const broken = data.feeds.filter((f) => isBroken(f, data.now));
  return (
    <>
      {conflicts.length > 0 && (
        <Notice tone="crit" role="alert" title="날짜가 겹친 예약이 있습니다">
          <ul className="list-disc pl-5">
            {conflicts.map(({ a, b, night }) => (
              <li key={`${a.id}-${b.id}`}>
                {name(a.branchId)} {shortDate(night)} 밤:{" "}
                {SOURCE_LABELS[a.source]} {when(a)} / {SOURCE_LABELS[b.source]}{" "}
                {when(b)}
              </li>
            ))}
          </ul>
          손님에게 연락한 뒤 한쪽 채널에서 예약을 취소해 주세요.
        </Notice>
      )}
      {broken.map((f) => (
        <Notice
          key={f.branchId}
          tone="crit"
          role="alert"
          title={`${name(f.branchId)}: 에어비앤비 달력을 확인하지 못하고 있습니다`}
        >
          {f.airbnb?.lastSuccessAt
            ? `마지막 확인 ${f.airbnb.lastSuccessAt.toLocaleString("ko-KR")}. 그 뒤 예약은 반영되지 않았습니다. `
            : ""}
          {f.airbnb?.lastError}
        </Notice>
      ))}
    </>
  );
}

function BranchCalendar({
  branchId,
  data,
  reload,
}: {
  branchId: string;
  data: Data;
  reload: () => Promise<void>;
}) {
  const [offset, setOffset] = useState(0);
  const today = todayKst(data.now);
  const feed = data.feeds.find((f) => f.branchId === branchId) ?? null;
  const bookings = data.bookings.filter((b) => b.branchId === branchId);
  const months = [0, 1].map((i) => {
    const t = new Date(
      Date.UTC(
        Number(today.slice(0, 4)),
        Number(today.slice(5, 7)) - 1 + offset + i,
        1,
      ),
    );
    return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1 };
  });
  const cells = months.map((m) => monthCells(m.year, m.month));
  const shown = cells.flat().filter((d): d is string => d !== null);
  const days = buildDays(
    bookings,
    data.blocked[branchId] ?? [],
    feed?.airbnb?.blocks ?? [],
    shown[0],
    addDays(shown[shown.length - 1], 1),
  );
  const upcoming = bookings
    .filter((b) => b.checkOut > today)
    .sort((a, b) => a.checkIn.localeCompare(b.checkIn));
  const events = data.events
    .filter((e) => e.branchId === branchId)
    .slice(0, 10);

  return (
    <>
      <Card>
        <div className="flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            disabled={offset <= 0}
            onClick={() => setOffset((o) => o - 1)}
          >
            ← 이전 달
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={offset >= 11}
            onClick={() => setOffset((o) => o + 1)}
          >
            다음 달 →
          </Button>
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          {months.map((m, i) => (
            <div key={`${m.year}-${m.month}`} className="flex flex-col gap-2">
              <h2 className="text-base font-semibold">
                {m.year}년 {m.month}월
              </h2>
              <div className="grid grid-cols-7 gap-1 text-center text-sm">
                {WEEK.map((w) => (
                  <span key={w} className="py-1 text-ink-2">
                    {w}
                  </span>
                ))}
                {cells[i].map((d, j) =>
                  d ? (
                    <DayCell
                      key={d}
                      date={d}
                      today={today}
                      info={days.get(d)}
                    />
                  ) : (
                    <span key={`e${j}`} />
                  ),
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="text-sm text-ink-2">
          칸은 그 날 밤 기준입니다. &lsquo;겹침&rsquo;은 예약이 둘 이상,
          &lsquo;막힘&rsquo;은 예약 없이 에어비앤비에서 막힌 날입니다.
        </p>
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="text-lg font-semibold">
            다가오는 예약 {upcoming.length}건
          </h2>
          {upcoming.length === 0 ? (
            <p className="text-base text-muted">예약이 없습니다.</p>
          ) : (
            <ul className="flex flex-col">
              {upcoming.map((b) => (
                <BookingRow key={b.id} b={b} reload={reload} />
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="text-lg font-semibold">최근 바뀐 예약</h2>
          {events.length === 0 ? (
            <p className="text-base text-muted">아직 기록이 없습니다.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {events.map((e) => (
                <li key={e.id} className="text-base">
                  <span className="text-sm text-ink-2">
                    {e.at?.toLocaleString("ko-KR", {
                      month: "numeric",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </span>{" "}
                  {SOURCE_LABELS[e.channel]}{" "}
                  <b>
                    {e.kind === "new"
                      ? "새 예약"
                      : e.kind === "moved"
                        ? "날짜 변경"
                        : "취소"}
                  </b>{" "}
                  {e.before && `${when(e.before)}에서 `}
                  {when(e)}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <NaverForm branchId={branchId} today={today} reload={reload} />
      <AirbnbSettings
        branchId={branchId}
        feed={feed}
        now={data.now}
        reload={reload}
      />
    </>
  );
}

function DayCell({
  date,
  today,
  info,
}: {
  date: string;
  today: string;
  info: DayInfo | undefined;
}) {
  const n = info?.bookings.length ?? 0;
  const [style, label] =
    n > 1
      ? ["bg-crit text-white font-semibold", "겹침"]
      : info && n === 1
        ? [
            SOURCE_STYLE[info.bookings[0].source].cell,
            SOURCE_STYLE[info.bookings[0].source].short,
          ]
        : info?.blocked
          ? ["bg-surface-2 text-ink-2", "휴무"]
          : info?.airbnbBlock
            ? ["bg-surface-2 text-ink-2", "막힘"]
            : ["bg-surface text-ink", ""];
  return (
    <div
      className={`flex h-12 flex-col items-center justify-center rounded-md ${style} ${date < today ? "opacity-50" : ""} ${date === today ? "outline-2 outline-accent" : ""}`}
    >
      <span className="text-base leading-tight">{Number(date.slice(8))}</span>
      {label && <span className="text-xs leading-tight">{label}</span>}
    </div>
  );
}

function BookingRow({
  b,
  reload,
}: {
  b: CalendarBooking;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    if (
      !window.confirm(
        `네이버 예약 ${when(b)}을 취소로 바꿀까요? 온기로 달력에서 이 날짜가 다시 열립니다. 네이버에서도 취소됐는지 먼저 확인해 주세요.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await cancelNaverBooking(b.id);
      await reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-line py-2 last:border-0">
      <Pill
        tone={
          b.source === "airbnb"
            ? "crit"
            : b.source === "naver"
              ? "good"
              : "info"
        }
      >
        {SOURCE_LABELS[b.source]}
      </Pill>
      <span className="text-base">{when(b)}</span>
      {b.memo && <span className="text-sm text-ink-2">{b.memo}</span>}
      {b.code && (
        <a
          href={airbnbReservationUrl(b.code)}
          target="_blank"
          rel="noreferrer"
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          예약 보기
        </a>
      )}
      {b.source === "naver" && (
        <Button
          size="sm"
          variant="danger"
          className="ml-auto"
          disabled={busy}
          onClick={cancel}
        >
          취소 처리
        </Button>
      )}
      {error && (
        <p role="alert" className="w-full text-sm text-crit">
          {error}
        </p>
      )}
    </li>
  );
}

function NaverForm({
  branchId,
  today,
  reload,
}: {
  branchId: string;
  today: string;
  reload: () => Promise<void>;
}) {
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      await addNaverBooking({ branchId, checkIn, checkOut, memo });
      setCheckIn("");
      setCheckOut("");
      setMemo("");
      setResult({
        ok: true,
        text: "넣었습니다. 에어비앤비가 온기로 달력을 다음에 읽을 때(보통 3시간 안) 이 날짜가 막힙니다. 급하면 에어비앤비의 연결된 달력에서 '새로고침'을 눌러 주세요.",
      });
      await reload();
    } catch (err) {
      setResult({ ok: false, text: messageOf(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="text-lg font-semibold">네이버 예약 기록</h2>
      <form
        onSubmit={submit}
        className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_2fr_auto]"
      >
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          체크인
          <input
            type="date"
            required
            min={addDays(today, -60)}
            className={input}
            value={checkIn}
            onChange={(e) => {
              const v = e.target.value;
              setCheckIn(v);
              if (v && (!checkOut || checkOut <= v)) setCheckOut(addDays(v, 1));
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          체크아웃
          <input
            type="date"
            required
            min={checkIn ? addDays(checkIn, 1) : today}
            className={input}
            value={checkOut}
            onChange={(e) => setCheckOut(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          메모 (이름·전화번호는 쓰지 마세요)
          <input
            maxLength={200}
            className={input}
            placeholder="예: 4명"
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
          />
        </label>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "넣는 중…" : "넣기"}
        </Button>
      </form>
      <p
        role="status"
        className={`text-sm ${result && !result.ok ? "text-crit" : "text-ink-2"}`}
      >
        {result?.text}
      </p>
    </Card>
  );
}

function AirbnbSettings({
  branchId,
  feed,
  now,
  reload,
}: {
  branchId: string;
  feed: ChannelFeed | null;
  now: Date;
  reload: () => Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const airbnb = feed?.airbnb ?? null;
  const token = feed?.exportToken ?? null;

  async function run(job: () => Promise<{ ok: boolean; text: string }>) {
    setBusy(true);
    setResult(null);
    try {
      setResult(await job());
      await reload();
    } catch (e) {
      setResult({ ok: false, text: messageOf(e) });
    } finally {
      setBusy(false);
    }
  }
  const synced = (r: SyncResult) => ({ ok: r.ok, text: syncMessage(r) });

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">에어비앤비 연결</h2>
        <Pill
          tone={
            !airbnb
              ? "neutral"
              : feed && isBroken(feed, now)
                ? "crit"
                : airbnb.lastError
                  ? "warn"
                  : "good"
          }
        >
          {!airbnb
            ? "연결 전"
            : feed && isBroken(feed, now)
              ? "끊김"
              : airbnb.lastError
                ? "다시 시도 중"
                : "연결됨"}
        </Pill>
        {airbnb?.lastSuccessAt && (
          <span className="text-sm text-ink-2">
            마지막 확인 {airbnb.lastSuccessAt.toLocaleString("ko-KR")}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-base font-semibold">
          1. 에어비앤비 → 온기로 (예약 가져오기)
        </h3>
        {airbnb ? (
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => synced(await syncAirbnb(branchId)))
              }
            >
              {busy ? "확인 중…" : "지금 확인"}
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    "에어비앤비 연결을 끊을까요? 가져온 예약이 달력에서 빠지고 새 예약이 반영되지 않습니다.",
                  )
                )
                  run(async () => {
                    await disconnectAirbnb(branchId);
                    return { ok: true, text: "연결을 끊었습니다." };
                  });
              }}
            >
              연결 끊기
            </Button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const r = await connectAirbnb(branchId, url);
                if (r.ok) setUrl("");
                return r.ok
                  ? { ok: true, text: `연결했습니다. 예약 ${r.added}건.` }
                  : synced(r);
              });
            }}
          >
            <p className="text-base text-ink-2">
              에어비앤비(PC 웹) 달력 → 숙소 선택 → 예약 가능일 → 달력 연결하기 →
              다른 웹사이트에 연결하기에서 에어비앤비 달력 링크를 복사해 넣어
              주세요. 이 주소를 아는 사람은 예약 날짜를 볼 수 있으니 다른 곳에
              올리지 마세요.
            </p>
            <label className="flex flex-col gap-1 text-sm text-ink-2">
              에어비앤비 달력 주소
              <input
                type="url"
                required
                autoComplete="off"
                className={input}
                placeholder="https://www.airbnb.co.kr/calendar/ical/….ics?…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <Button
              type="submit"
              variant="primary"
              className="self-start"
              disabled={busy}
            >
              {busy ? "연결하는 중…" : "연결"}
            </Button>
          </form>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <h3 className="text-base font-semibold">
          2. 온기로 → 에어비앤비 (날짜 막기)
        </h3>
        <p className="text-base text-ink-2">
          기록한 네이버 예약 날짜가 에어비앤비에서 막힙니다. 아래 주소를
          에어비앤비의 같은 화면 달력 주소 입력란에 넣고 이름은
          &lsquo;온기로&rsquo;로 적은 뒤 &lsquo;달력 추가&rsquo;를 눌러 주세요.
          에어비앤비는 약 3시간마다 읽습니다.
        </p>
        {token ? (
          <div className="flex flex-wrap gap-2">
            <input
              readOnly
              aria-label="온기로 달력 주소"
              className={`${input} min-w-0 flex-1`}
              value={exportUrl(branchId, token)}
              onFocus={(e) => e.target.select()}
            />
            <Button
              onClick={() =>
                run(async () => {
                  await navigator.clipboard.writeText(
                    exportUrl(branchId, token),
                  );
                  return { ok: true, text: "주소를 복사했습니다." };
                })
              }
            >
              복사
            </Button>
          </div>
        ) : (
          <Button
            className="self-start"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await createExport(branchId);
                return { ok: true, text: "주소를 만들었습니다." };
              })
            }
          >
            주소 만들기
          </Button>
        )}
      </div>
      <p
        role="status"
        className={`text-sm ${result && !result.ok ? "text-crit" : "text-ink-2"}`}
      >
        {result?.text}
      </p>
    </Card>
  );
}
