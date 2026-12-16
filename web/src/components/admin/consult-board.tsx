"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  canTransition,
  isBackward,
  suggestAssignee,
  CONSULT_STAGE_LABELS,
  CONSULT_STAGES,
  CONSULT_TYPE_LABELS,
  CONSULT_TYPES,
  type ConsultStage,
  type ConsultType,
} from "@/lib/consult/status";
import {
  createProxyConsultation,
  listConsultationsFor,
  listEvents,
  listStaff,
  OWNERSHIP_LABELS,
  OWNERSHIPS,
  updateConsultation,
  type Consultation,
  type ConsultEvent,
  type Ownership,
  type StaffMember,
} from "@/lib/consult/store";
import { diagnosisCode } from "@/lib/diagnosis/store";
import { emailError, EMAIL_MAX } from "@/lib/form-errors";
import { dateTime } from "./format";
import { useStaff } from "./staff-context";
import { DTag } from "./d-tag";
import { buttonClass } from "../ui";

const btn = buttonClass();
const btnDark = buttonClass({ variant: "primary" });
const field =
  "h-11 w-full rounded-md border border-line-2 bg-surface px-3 text-base";

const EVENT_LABEL = {
  status: "단계",
  assignee: "담당자",
  memo: "메모",
  email: "이메일",
} as const;

// 메일 앱으로 여는 답변 초안 (12/15 PM 결정: 서버 발송 없이 운영팀 메일 프로그램으로 보낸다)
function replyMailto(c: Consultation): string {
  const subject = `[온기로] ${CONSULT_TYPE_LABELS[c.type]} 상담 답변드립니다`;
  const body = [
    `${c.applicantName}님, 안녕하세요. 온기로입니다.`,
    "",
    `신청해 주신 ${CONSULT_TYPE_LABELS[c.type]} 상담에 답변드립니다.`,
    "",
    "",
    "",
    "궁금한 점은 이 메일에 답장해 주세요.",
    "온기로 드림 · https://onkiro.kr",
  ].join("\n");
  return `mailto:${encodeURIComponent(c.email ?? "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// 상담 관리 칸반 (CON-02, task.md 9.2). 변경은 서버 함수 updateConsultation이 하고 이력을 남긴다.
export function ConsultBoard() {
  const { user, permissions } = useStaff();
  const canSee =
    permissions.role === "admin" || permissions.consultAccess !== "none";
  const manageAll =
    permissions.role === "admin" || permissions.consultAccess === "all";
  const [list, setList] = useState<Consultation[] | null>(null);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [typeFilter, setTypeFilter] = useState<ConsultType | "all">("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [showProxy, setShowProxy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      listConsultationsFor(user.uid, permissions).then(setList, () =>
        setError("상담 목록을 불러오지 못했습니다."),
      ),
    [user.uid, permissions],
  );

  useEffect(() => {
    if (!canSee) return;
    let cancelled = false;
    listConsultationsFor(user.uid, permissions).then(
      (l) => !cancelled && setList(l),
      () => !cancelled && setError("상담 목록을 불러오지 못했습니다."),
    );
    if (manageAll)
      listStaff().then(
        (s) => !cancelled && setStaff(s),
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [canSee, manageAll, user.uid, permissions]);

  if (!canSee) {
    return (
      <p role="alert" className="text-base">
        상담 관리 권한이 없습니다.
      </p>
    );
  }

  const shown = (list ?? []).filter(
    (c) => typeFilter === "all" || c.type === typeFilter,
  );
  const current = list?.find((c) => c.id === selected) ?? null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">
          상담 관리 <DTag ids={["D13"]} />
        </h1>
        <div className="flex flex-wrap gap-2">
          {(["all", ...CONSULT_TYPES] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={typeFilter === t}
              onClick={() => setTypeFilter(t)}
              className={`h-11 rounded-full border px-4 text-base ${
                typeFilter === t
                  ? "border-accent bg-accent text-accent-ink"
                  : "border-line-2"
              }`}
            >
              {t === "all" ? "전체" : CONSULT_TYPE_LABELS[t]}
            </button>
          ))}
          {manageAll && (
            <button
              type="button"
              className={btn}
              onClick={() => setShowProxy((v) => !v)}
            >
              {showProxy ? "닫기" : "+ 전화 접수"}
            </button>
          )}
        </div>
      </div>
      <p className="text-sm text-ink-2">
        접수 후 영업일 1일 안에 첫 연락합니다.{" "}
        {permissions.consultAccess === "assigned" &&
          "내게 배정된 상담만 보입니다."}
      </p>
      {error && (
        <p role="alert" className="text-sm text-crit">
          {error}
        </p>
      )}

      {showProxy && (
        <ProxyForm
          onDone={() => {
            setShowProxy(false);
            void load();
          }}
        />
      )}

      {!list ? (
        <p className="text-base">불러오는 중…</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
          {CONSULT_STAGES.map((stage) => {
            const cards = shown.filter((c) => c.status === stage);
            return (
              <section
                key={stage}
                className="flex flex-col gap-2 rounded-lg bg-surface-2 p-2"
              >
                <h2 className="flex justify-between px-1 text-sm font-semibold">
                  {CONSULT_STAGE_LABELS[stage]}
                  <span className="text-muted">{cards.length}</span>
                </h2>
                {cards.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelected(c.id === selected ? null : c.id)}
                    className={`flex flex-col gap-1 rounded-md border bg-surface p-2 text-left text-sm ${
                      c.id === selected
                        ? "border-accent ring-3 ring-accent-soft"
                        : "border-line"
                    }`}
                  >
                    <span className="font-semibold">
                      {CONSULT_TYPE_LABELS[c.type]}
                    </span>
                    <span>{c.applicantName}</span>
                    <span className="text-muted">
                      {c.createdAt?.toLocaleDateString("ko-KR")}
                      {c.assigneeName ? ` · ${c.assigneeName}` : " · 미배정"}
                    </span>
                    {c.proxyEnteredBy && (
                      <span className="text-muted">전화 접수</span>
                    )}
                  </button>
                ))}
              </section>
            );
          })}
        </div>
      )}

      {current && (
        <ConsultDetail
          key={current.id}
          c={current}
          staff={staff}
          manageAll={manageAll}
          onChanged={() => void load()}
        />
      )}
    </div>
  );
}

function ConsultDetail({
  c,
  staff,
  manageAll,
  onChanged,
}: {
  c: Consultation;
  staff: StaffMember[];
  manageAll: boolean;
  onChanged: () => void;
}) {
  const [memo, setMemo] = useState(c.staffMemo);
  const [events, setEvents] = useState<ConsultEvent[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [eventsVersion, setEventsVersion] = useState(0);
  const [mailOpened, setMailOpened] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listEvents(c.id).then(
      (e) => !cancelled && setEvents(e),
      () => !cancelled && setEvents([]),
    );
    return () => {
      cancelled = true;
    };
  }, [c.id, eventsVersion]);

  const nameOf = (uid: string | null) =>
    uid ? (staff.find((s) => s.uid === uid)?.name ?? uid.slice(0, 6)) : "없음";

  async function change(update: Parameters<typeof updateConsultation>[1]) {
    setBusy(true);
    setError(null);
    try {
      await updateConsultation(c.id, update);
      onChanged();
      setEventsVersion((v) => v + 1);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "변경하지 못했습니다.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  // 보류 직전 단계: 변경 이력에서 마지막으로 보류로 옮긴 기록 (D13)
  const heldFrom =
    c.status === "onHold"
      ? ((events ?? []).find((e) => e.kind === "status" && e.after === "onHold")
          ?.before as ConsultStage | undefined)
      : undefined;
  const nextStages = CONSULT_STAGES.filter((s) =>
    canTransition(c.status, s, heldFrom),
  );
  const suggested =
    manageAll && !c.assigneeUid
      ? suggestAssignee(
          c.type,
          staff.map((m) => ({ uid: m.uid, name: m.name ?? "", handles: [] })),
        )
      : null;

  // 되돌릴 때는 운영팀 메모에 이유를 적어야 한다 (D13)
  function moveTo(to: ConsultStage) {
    if (isBackward(c.status, to)) {
      if (memo.trim() === c.staffMemo.trim()) {
        setError(
          "단계를 되돌릴 때는 아래 운영팀 메모에 이유를 적은 뒤 다시 골라 주세요.",
        );
        return;
      }
      return change({ status: to, memo });
    }
    return change({ status: to });
  }

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-line-2 bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {CONSULT_TYPE_LABELS[c.type]} · {c.applicantName}
        </h2>
        <span className="text-sm text-ink-2">접수 {dateTime(c.createdAt)}</span>
      </div>
      <dl className="grid grid-cols-[7rem_1fr] gap-y-1 text-base">
        <dt className="text-ink-2">연락처</dt>
        <dd>
          <a href={`tel:${c.phone}`} className="underline">
            {c.phone}
          </a>
          {c.phoneRequested && " · 전화 상담 요청"}
        </dd>
        <dt className="text-ink-2">이메일</dt>
        <dd className="break-all">
          {c.email ? (
            <>
              {c.email}
              {c.emailRequested && " · 이메일 답변 요청"}
            </>
          ) : (
            "–"
          )}
        </dd>
        <dt className="text-ink-2">소유 관계</dt>
        <dd>
          {OWNERSHIP_LABELS[c.ownership]}
          {c.ownership === "coHeir" && " (계약 단계에서 동의서 필요)"}
        </dd>
        <dt className="text-ink-2">희망 연락일</dt>
        <dd>{c.preferredDate ?? "–"}</dd>
        <dt className="text-ink-2">연결 진단</dt>
        <dd>
          {c.assessmentId ? (
            c.snapshotId ? (
              <Link
                href={`/report/${c.assessmentId}/${c.snapshotId}`}
                className="underline"
              >
                {diagnosisCode(c.assessmentId)} 신청 당시 리포트
              </Link>
            ) : (
              diagnosisCode(c.assessmentId)
            )
          ) : (
            "없음"
          )}
        </dd>
        <dt className="text-ink-2">현장진단</dt>
        <dd>
          <Link
            href={`/admin/consults/${c.id}/inspection`}
            className="underline"
          >
            현장진단 결과 입력·보기
          </Link>
        </dd>
        <dt className="text-ink-2">신청 메모</dt>
        <dd className="whitespace-pre-wrap">
          {c.memo || "–"}
          {c.proxyEnteredBy && " (전화 접수)"}
        </dd>
      </dl>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          단계 옮기기
          <select
            className={field}
            value=""
            disabled={busy}
            onChange={(e) =>
              e.target.value && moveTo(e.target.value as ConsultStage)
            }
          >
            <option value="">{CONSULT_STAGE_LABELS[c.status]} → …</option>
            {nextStages.map((s) => (
              <option key={s} value={s}>
                {CONSULT_STAGE_LABELS[s]}
                {isBackward(c.status, s) ? " (되돌리기·메모 필요)" : ""}
              </option>
            ))}
          </select>
        </label>
        {suggested && (
          <button
            type="button"
            className={buttonClass()}
            disabled={busy}
            onClick={() => change({ assigneeUid: suggested })}
          >
            추천 담당 배정: {staff.find((m) => m.uid === suggested)?.name}
          </button>
        )}
        {manageAll && (
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            담당자
            <select
              className={field}
              value={c.assigneeUid ?? ""}
              disabled={busy}
              onChange={(e) => change({ assigneeUid: e.target.value || null })}
            >
              <option value="">미배정</option>
              {staff.map((s) => (
                <option key={s.uid} value={s.uid}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {c.email && (
        <div className="flex flex-col gap-2 rounded-md bg-surface-2 p-3">
          <div className="flex flex-wrap gap-2">
            <a
              href={replyMailto(c)}
              className={btnDark}
              onClick={() => setMailOpened(true)}
            >
              이메일로 답변하기
            </a>
            {mailOpened && (
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() =>
                  // 답변을 보냈으면 연락한 것이므로 '접수'는 '연락'으로 넘긴다 (12/16 PM)
                  change({
                    emailReplied: true,
                    ...(c.status === "received" ? { status: "contacted" } : {}),
                  }).then((ok) => ok && setMailOpened(false))
                }
              >
                보냈어요 · 이력에 남기기
              </button>
            )}
          </div>
          <span className="text-sm text-ink-2">
            쓰시는 메일 프로그램이 받는 사람·제목·인사말이 채워진 채로 열립니다.
            보낸 뒤 &lsquo;보냈어요&rsquo;를 누르면 변경 이력에 남고, 접수
            단계였으면 연락 단계로 넘어갑니다. 메일 프로그램이 열리지 않으면
            주소를 복사해 직접 보내 주세요.
          </span>
        </div>
      )}

      <label className="flex flex-col gap-1 text-sm text-ink-2">
        상담 메모 (운영팀만 봄)
        <textarea
          className="min-h-24 w-full rounded-md border border-line-2 px-3 py-2 text-base bg-surface text-ink"
          maxLength={2000}
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
        />
      </label>
      <div>
        <button
          type="button"
          className={btnDark}
          disabled={busy || memo === c.staffMemo}
          onClick={() => change({ memo })}
        >
          메모 저장
        </button>
      </div>
      {error && (
        <p role="alert" className="break-all text-sm text-crit">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold">변경 이력</h3>
        {!events ? (
          <p className="text-sm">불러오는 중…</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-muted">아직 변경이 없습니다.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {events.map((e) => (
              <li key={e.id}>
                {dateTime(e.at)} · {nameOf(e.actorUid)} · {EVENT_LABEL[e.kind]}{" "}
                {e.kind === "status"
                  ? `${CONSULT_STAGE_LABELS[e.before as ConsultStage] ?? e.before} → ${CONSULT_STAGE_LABELS[e.after as ConsultStage] ?? e.after}`
                  : e.kind === "assignee"
                    ? `${nameOf(e.before)} → ${nameOf(e.after)}`
                    : e.kind === "email"
                      ? `답변 보냄 (${e.after ?? ""})`
                      : "수정"}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// 전화 접수 대리 입력 (CON-02). 회원 계정이 없는 신청인을 운영팀이 대신 넣는다.
function ProxyForm({ onDone }: { onDone: () => void }) {
  const [type, setType] = useState<ConsultType>("inspection");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [ownership, setOwnership] = useState<Ownership>("self");
  const [preferredDate, setPreferredDate] = useState("");
  const [memo, setMemo] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const emailBad = email.trim() ? emailError(email) : null;
    if (emailBad) {
      setError(emailBad);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await createProxyConsultation({
        type,
        applicantName: name,
        phone,
        ownership,
        preferredDate: preferredDate || null,
        memo,
        email: email.trim() || null,
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "등록하지 못했습니다.");
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line-2 bg-surface p-4">
      <h2 className="text-lg font-semibold">전화 접수 대리 입력</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          유형
          <select
            className={field}
            value={type}
            onChange={(e) => setType(e.target.value as ConsultType)}
          >
            {CONSULT_TYPES.map((t) => (
              <option key={t} value={t}>
                {CONSULT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          신청인
          <input
            className={field}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          연락처
          <input
            className={field}
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          이메일 (선택 · 이메일 답변을 원할 때)
          <input
            className={field}
            type="email"
            maxLength={EMAIL_MAX}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          소유 관계
          <select
            className={field}
            value={ownership}
            onChange={(e) => setOwnership(e.target.value as Ownership)}
          >
            {OWNERSHIPS.map((o) => (
              <option key={o} value={o}>
                {OWNERSHIP_LABELS[o]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          희망 연락일
          <input
            className={field}
            type="date"
            value={preferredDate}
            onChange={(e) => setPreferredDate(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          메모
          <input
            className={field}
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
          />
        </label>
      </div>
      {error && <p className="break-all text-sm text-crit">{error}</p>}
      <div>
        <button
          type="button"
          className={btnDark}
          disabled={busy || !name || !phone}
          onClick={submit}
        >
          {busy ? "등록 중…" : "접수 등록"}
        </button>
      </div>
    </section>
  );
}
