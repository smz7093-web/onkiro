import { createHash } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { setGlobalOptions } from "firebase-functions/v2";
import {
  onDocumentCreated,
  onDocumentDeleted,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import {
  type CallableOptions,
  type CallableRequest,
  HttpsError,
  onCall as baseOnCall,
  onRequest,
} from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import {
  claimsFromPermissions,
  permissionFieldsFromInput,
  permissionsFromDoc,
  sameClaims,
} from "./permissions.js";
import { effectiveToken, hasStaffMfa, isStaffRole } from "./mfa.js";
import { isExpired, photoRetention, type PhotoRetention } from "./retention.js";
import { canReview, parseReview, ReviewInputError } from "./review.js";
import {
  canReadReport,
  parseReportInput,
  printData,
  renderReportPdf,
  ReportInputError,
} from "./report.js";
import {
  canHandle,
  canManageAll,
  parseProxyInput,
  planUpdate,
} from "./consult.js";
import {
  canChangeStatus,
  canManageReservations,
  estimateTotal,
  extraGuestTotal,
  firstConflict,
  MAX_OPEN_REQUESTS,
  nightsOf,
  parseRequest,
  readBooking,
  RESERVATION_STATUSES,
  todayKst,
  type ReservationStatus,
} from "./reservation.js";
import { ChannelError, isBranchId, parseNaverInput } from "./channels.js";
import {
  addNaverBooking,
  cancelNaverBooking,
  connectAirbnb,
  disconnectAirbnb,
  ensureExport,
  exportCalendar,
  readAirbnbUrl,
  syncAll,
  syncBranch,
} from "./channel-sync.js";
import { AI_MODELS, claudeCaller, hasKey, type AiKind } from "./ai/claude.js";
import {
  explainGrades as explainGradesService,
  parseGradeInput,
} from "./ai/grades.js";
import {
  analyzePhotos as analyzePhotosService,
  PHOTO_PART_LABELS,
} from "./ai/photos.js";
import {
  DEFAULT_PERMIT_KNOWLEDGE,
  guidePermits,
  parseKnowledgeDoc,
  parsePermitQuery,
  retrieve,
  type KnowledgeDoc,
} from "./ai/permits.js";
import {
  isRenderTarget,
  metadataToken,
  RENDER_MODEL,
  RENDER_TARGETS,
  renderPromptVersion,
  renderPrompt,
  vertexImageCaller,
} from "./ai/render.js";
import { readCache, writeCache } from "./external/cache.js";
import { fetchJson } from "./external/http.js";
import {
  lookupProperty as lookupPropertyService,
  searchAddress as searchAddressService,
  type Deps,
} from "./external/lookup.js";
import {
  canApprove,
  COLLECTION_OF,
  VERSION_KINDS,
  validateVersion,
  type VersionKind,
} from "./versions.js";

initializeApp();

// 모든 함수는 서울 리전에서 실행한다 (prd.md 10절 데이터 위치).
setGlobalOptions({ region: "asia-northeast3", maxInstances: 10 });

// 모든 callable은 이 감싸개를 쓴다: 2단계 인증 없이 로그인한 운영팀 토큰은 일반 회원으로 바꿔 넘긴다
// (task.md 11.3, 보안 규칙 role()과 같은 규칙). 2단계 인증 등록 준비(prepareStaffMfa)만 원래 토큰을 본다.
function gate<T>(request: CallableRequest<T>): CallableRequest<T> {
  if (request.auth)
    request.auth.token = effectiveToken(
      request.auth.token as unknown as Record<string, unknown>,
    ) as unknown as typeof request.auth.token;
  return request;
}

function onCall<T = unknown, R = unknown>(
  handler: (request: CallableRequest<T>) => R,
): ReturnType<typeof baseOnCall<T, R>>;
function onCall<T = unknown, R = unknown>(
  opts: CallableOptions<T>,
  handler: (request: CallableRequest<T>) => R,
): ReturnType<typeof baseOnCall<T, R>>;
function onCall<T, R>(
  a: CallableOptions<T> | ((request: CallableRequest<T>) => R),
  b?: (request: CallableRequest<T>) => R,
) {
  if (typeof a === "function")
    return baseOnCall<T, R>((request) => a(gate(request)));
  return baseOnCall<T, R>(a, (request) => b!(gate(request)));
}

// 배포·에뮬레이터 연결 확인용. 외부 API 프록시(Phase 4)가 생기면 지운다.
export const ping = onCall(() => ({ ok: true, at: new Date().toISOString() }));

// 회원 문서의 권한 필드를 Auth 커스텀 클레임으로 옮긴다 (task.md 2.3).
// 권한 필드는 관리자 함수(setUserPermissions)나 Firebase 콘솔에서만 바뀐다. 회원 본인은 보안 규칙상 쓸 수 없다.
// 첫 관리자는 콘솔에서 본인 문서의 role을 admin으로 바꾸면 이 함수가 반영한다.
export const syncUserClaims = onDocumentWritten(
  "users/{uid}",
  async (event) => {
    const uid = event.params.uid;
    const after = event.data?.after;
    const auth = getAuth();

    let current: Record<string, unknown> | undefined;
    try {
      current = (await auth.getUser(uid)).customClaims;
    } catch (e) {
      // 콘솔에서 Auth 계정 없이 문서만 만든 경우
      logger.warn("syncUserClaims: Auth 사용자가 없습니다", {
        uid,
        error: String(e),
      });
      return;
    }

    if (!after?.exists) {
      if (current && Object.keys(current).length > 0)
        await auth.setCustomUserClaims(uid, null);
      return;
    }

    const next = claimsFromPermissions(permissionsFromDoc(after.data()));
    if (sameClaims(current, next)) return;
    await auth.setCustomUserClaims(uid, { ...next });
    logger.info("syncUserClaims: 권한 반영", {
      uid,
      role: next.role,
      perms: next.perms,
    });
  },
);

// 관리자만 다른 회원의 권한을 바꾼다 (ADM-05). 결과는 syncUserClaims가 토큰에 반영한다.
export const setUserPermissions = onCall(async (request) => {
  if (request.auth?.token.role !== "admin") {
    throw new HttpsError(
      "permission-denied",
      "관리자만 권한을 바꿀 수 있습니다",
    );
  }
  const { uid, ...rest } = (request.data ?? {}) as Record<string, unknown>;
  if (typeof uid !== "string" || uid.length === 0) {
    throw new HttpsError("invalid-argument", "uid가 필요합니다");
  }
  const parsed = permissionFieldsFromInput(rest);
  if (!parsed.ok) throw new HttpsError("invalid-argument", parsed.error);
  // 관리자가 스스로 관리자 권한을 내려 관리할 사람이 없어지는 일을 막는다
  if (uid === request.auth.uid && parsed.fields.role !== "admin") {
    throw new HttpsError(
      "failed-precondition",
      "본인의 관리자 권한은 내릴 수 없습니다",
    );
  }

  const db = getFirestore();
  const userRef = db.collection("users").doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) {
      throw new HttpsError(
        "not-found",
        "회원 문서가 없습니다. 먼저 한 번 로그인해야 합니다",
      );
    }
    const before = Object.fromEntries(
      Object.keys(parsed.fields).map((k) => [k, snap.get(k) ?? null]),
    );
    tx.update(userRef, parsed.fields);
    tx.create(db.collection("auditLogs").doc(), {
      path: userRef.path,
      actorUid: request.auth!.uid,
      action: "setUserPermissions",
      before,
      after: parsed.fields,
      at: FieldValue.serverTimestamp(),
    });
  });
  return { ok: true };
});

// 2단계 인증(TOTP) 등록 준비 (task.md 11.3). Firebase는 이메일이 인증된 계정에만 2단계 인증을 붙인다.
// 카카오 로그인(OIDC)은 이메일 인증 여부를 넘겨주지 않아 emailVerified가 false로 남으므로,
// 운영팀 계정에 한해 카카오가 준 이메일을 인증된 것으로 표시한다(카카오계정 이메일은 카카오가 인증한 주소).
// 2단계 인증 전 토큰으로 부르는 함수라 감싸개(gate)를 거치지 않고 원래 역할을 본다.
export const prepareStaffMfa = baseOnCall(async (request) => {
  if (!request.auth)
    throw new HttpsError("unauthenticated", "로그인이 필요합니다");
  const token = request.auth.token as unknown as Record<string, unknown>;
  if (!isStaffRole(token))
    throw new HttpsError(
      "permission-denied",
      "운영팀 계정만 2단계 인증을 등록합니다",
    );
  const auth = getAuth();
  const user = await auth.getUser(request.auth.uid);
  if (!user.email)
    throw new HttpsError(
      "failed-precondition",
      "카카오 계정 이메일이 없어 2단계 인증을 등록할 수 없습니다. 로그아웃 후 다시 로그인하면서 카카오 이메일 제공에 동의해 주세요",
    );
  const changed = !user.emailVerified;
  if (changed) {
    await auth.updateUser(user.uid, { emailVerified: true });
    logger.info("prepareStaffMfa: 이메일 인증 표시", { uid: user.uid });
  }
  return {
    ok: true,
    changed,
    enrolled: (user.multiFactor?.enrolledFactors.length ?? 0) > 0,
    mfaSession: hasStaffMfa(token),
  };
});

// 운영팀 계정의 2단계 인증 등록 여부 (관리자 회원·권한 화면, task.md 11.3)
export const staffMfaStatus = onCall(async (request) => {
  if (request.auth?.token.role !== "admin")
    throw new HttpsError("permission-denied", "관리자만 볼 수 있습니다");
  const uids = (request.data as Record<string, unknown> | null)?.uids;
  if (
    !Array.isArray(uids) ||
    uids.length > 100 ||
    !uids.every((u) => typeof u === "string" && u.length > 0)
  )
    throw new HttpsError(
      "invalid-argument",
      "uid 목록(100개 이하)이 필요합니다",
    );
  const result = await getAuth().getUsers(
    (uids as string[]).map((uid) => ({ uid })),
  );
  const status: Record<string, boolean> = {};
  for (const u of result.users)
    status[u.uid] = (u.multiFactor?.enrolledFactors.length ?? 0) > 0;
  return { status };
});

// 인증 앱 분실 시 2단계 인증 초기화 (관리자, prd.md ADM-05). 그 사람은 다음 관리 화면 진입 때 다시 등록한다.
export const resetStaffMfa = onCall(async (request) => {
  if (request.auth?.token.role !== "admin")
    throw new HttpsError(
      "permission-denied",
      "관리자만 2단계 인증을 초기화할 수 있습니다",
    );
  const uid = (request.data as Record<string, unknown> | null)?.uid;
  if (typeof uid !== "string" || uid.length === 0)
    throw new HttpsError("invalid-argument", "uid가 필요합니다");
  const auth = getAuth();
  const user = await auth.getUser(uid);
  const removed = user.multiFactor?.enrolledFactors.length ?? 0;
  if (removed > 0) {
    await auth.updateUser(uid, { multiFactor: { enrolledFactors: null } });
    await getFirestore()
      .collection("auditLogs")
      .doc()
      .create({
        path: `users/${uid}`,
        actorUid: request.auth.uid,
        action: "resetStaffMfa",
        before: { mfaFactors: removed },
        after: { mfaFactors: 0 },
        at: FieldValue.serverTimestamp(),
      });
  }
  return { ok: true, removed };
});

// 단가 DB·가정값 초안을 적용한다 (ADM-01·02, task.md 5.1~5.3).
// 초안을 검증한 뒤, 기존 적용 버전을 retired로 바꾸고 이 버전을 active로 만든다. 적용 버전은 하나뿐이다.
// 클라이언트는 보안 규칙상 status를 바꿀 수 없고 이 함수만 바꾼다.
export const activateVersion = onCall(async (request) => {
  const token = request.auth?.token as Record<string, unknown> | undefined;
  if (!request.auth || !canApprove(token)) {
    throw new HttpsError(
      "permission-denied",
      "적용 권한(canApproveVersions)이 없습니다",
    );
  }
  const { kind, version } = (request.data ?? {}) as Record<string, unknown>;
  if (!VERSION_KINDS.includes(kind as VersionKind)) {
    throw new HttpsError(
      "invalid-argument",
      "kind는 price 또는 assumption이어야 합니다",
    );
  }
  if (typeof version !== "string" || version.length === 0) {
    throw new HttpsError("invalid-argument", "version이 필요합니다");
  }

  const db = getFirestore();
  const col = db.collection(COLLECTION_OF[kind as VersionKind]);
  const ref = col.doc(version);
  const actorUid = request.auth.uid;
  const actor = await db.collection("users").doc(actorUid).get();
  const actorName = (actor.get("name") as string | null) ?? null;

  const retired = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "버전이 없습니다");
    if (snap.get("status") !== "draft") {
      throw new HttpsError(
        "failed-precondition",
        "초안(draft)만 적용할 수 있습니다",
      );
    }
    const errors = validateVersion(
      kind as VersionKind,
      snap.get("data"),
      version,
    );
    if (errors.length > 0) {
      throw new HttpsError(
        "invalid-argument",
        `검증 실패: ${errors.join(" / ")}`,
      );
    }
    const actives = await tx.get(col.where("status", "==", "active"));
    const now = FieldValue.serverTimestamp();
    for (const a of actives.docs) {
      tx.update(a.ref, { status: "retired", retiredAt: now });
    }
    tx.update(ref, {
      status: "active",
      effectiveFrom: now,
      approvedBy: actorUid,
      approvedByName: actorName,
      approvedAt: now,
    });
    tx.create(db.collection("auditLogs").doc(), {
      path: ref.path,
      actorUid,
      action: "activateVersion",
      before: { status: "draft", retired: actives.docs.map((d) => d.id) },
      after: { status: "active" },
      at: now,
    });
    return actives.docs.map((d) => d.id);
  });
  return { ok: true, version, retired };
});

// 상담 상태·담당자·메모 변경 (CON-02, task.md 9.2). 바뀐 항목마다 events에 이력을 남기고,
// 담당자를 배정하면 연결 진단의 assigneeUid에 복사한다(사진 "담당 건" 권한 판정용).
export const updateConsultation = onCall(async (request) => {
  if (!request.auth)
    throw new HttpsError("unauthenticated", "로그인이 필요합니다");
  const token = request.auth.token as Record<string, unknown>;
  const actorUid = request.auth.uid;
  const { id, ...rest } = (request.data ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || id === "")
    throw new HttpsError("invalid-argument", "상담 id가 필요합니다");

  const db = getFirestore();
  const ref = db.collection("consultations").doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "상담이 없습니다");
    const current = {
      status: snap.get("status") as string,
      assigneeUid: (snap.get("assigneeUid") as string | null) ?? null,
      // 운영팀 메모 (신청인이 쓴 memo와 따로 둔다)
      memo: (snap.get("staffMemo") as string | null) ?? "",
      email: (snap.get("email") as string | null) ?? null,
    };
    if (!canHandle(token, actorUid, current.assigneeUid)) {
      throw new HttpsError(
        "permission-denied",
        "이 상담을 다룰 권한이 없습니다",
      );
    }
    const plan = planUpdate(current, rest);
    if (!plan.ok) throw new HttpsError("invalid-argument", plan.error);
    if (plan.events.length === 0) return;

    const { memo, ...rest2 } = plan.changes;
    const update: Record<string, unknown> = {
      ...rest2,
      ...(memo !== undefined ? { staffMemo: memo } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (plan.changes.assigneeUid !== undefined) {
      if (!canManageAll(token)) {
        throw new HttpsError(
          "permission-denied",
          "담당자 배정은 전체 상담 권한이 있어야 합니다",
        );
      }
      let assigneeName: string | null = null;
      if (plan.changes.assigneeUid) {
        const user = await tx.get(
          db.collection("users").doc(plan.changes.assigneeUid),
        );
        if (
          !user.exists ||
          !["staff", "admin"].includes(user.get("role") as string)
        ) {
          throw new HttpsError(
            "invalid-argument",
            "운영팀 계정에만 배정할 수 있습니다",
          );
        }
        assigneeName = (user.get("name") as string | null) ?? null;
      }
      update.assigneeName = assigneeName;
      const assessmentId = snap.get("assessmentId") as string | null;
      if (assessmentId) {
        tx.update(db.collection("assessments").doc(assessmentId), {
          assigneeUid: plan.changes.assigneeUid,
        });
      }
    }
    tx.update(ref, update);
    for (const e of plan.events) {
      tx.create(ref.collection("events").doc(), {
        ...e,
        actorUid,
        at: FieldValue.serverTimestamp(),
      });
    }
  });
  return { ok: true };
});

// 전화 접수 대리 입력 (CON-02). 회원 계정 없이 운영팀(전체 상담 권한)이 상담을 만든다.
export const createProxyConsultation = onCall(async (request) => {
  if (
    !request.auth ||
    !canManageAll(request.auth.token as Record<string, unknown>)
  ) {
    throw new HttpsError(
      "permission-denied",
      "전체 상담 권한이 있어야 대리 입력할 수 있습니다",
    );
  }
  const parsed = parseProxyInput(request.data);
  if (!parsed.ok) throw new HttpsError("invalid-argument", parsed.error);
  const db = getFirestore();
  const ref = db.collection("consultations").doc();
  const now = FieldValue.serverTimestamp();
  await ref.create({
    ...parsed.value,
    uid: null,
    assessmentId: null,
    snapshotId: null,
    phoneRequested: true,
    emailRequested: parsed.value.email !== null,
    status: "received",
    assigneeUid: null,
    assigneeName: null,
    proxyEnteredBy: request.auth.uid,
    createdAt: now,
    updatedAt: now,
  });
  return { ok: true, id: ref.id };
});

// ── 외부 API (task.md 4.1~4.6) ──────────────────────────────────────────────
// 키는 Secret Manager에 있다(npx firebase functions:secrets:set 이름). 키가 저장되기 전에는 이 함수들을 배포할 수 없다.
const JUSO_API_KEY = defineSecret("JUSO_API_KEY");
const DATA_GO_KR_KEY = defineSecret("DATA_GO_KR_KEY");
const VWORLD_API_KEY = defineSecret("VWORLD_API_KEY");
const KAKAO_REST_API_KEY = defineSecret("KAKAO_REST_API_KEY");

// 키는 앞뒤 공백·줄바꿈을 지우고 쓴다 (11/14: 키에 공백이 섞이면 브이월드가 INVALID_KEY)
async function externalDeps(): Promise<Deps> {
  const db = getFirestore();
  return {
    fetchJson: (url, opts) => fetchJson(url, opts),
    readCache: (api, key, days) => readCache(db, api, key, days),
    writeCache: (api, key, value) => writeCache(db, api, key, value),
    now: () => new Date(),
  };
}

// 주소 검색 (SIM-01). 실패하면 { ok: false }를 돌려주고 화면은 직접 입력으로 안내한다.
export const searchAddress = onCall(
  { secrets: [JUSO_API_KEY, KAKAO_REST_API_KEY], timeoutSeconds: 30 },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    const keyword = (request.data as { keyword?: unknown } | undefined)
      ?.keyword;
    if (
      typeof keyword !== "string" ||
      keyword.trim().length < 2 ||
      keyword.length > 80
    ) {
      throw new HttpsError("invalid-argument", "검색어는 2~80자여야 합니다");
    }
    const res = await searchAddressService(
      keyword.trim(),
      {
        juso: JUSO_API_KEY.value().trim(),
        kakao: KAKAO_REST_API_KEY.value().trim(),
      },
      await externalDeps(),
    );
    // 실패 사유를 남긴다 (11/26 화면에 '주소 검색을 쓸 수 없습니다'만 보여 원인을 알 수 없었다)
    if (!res.ok) logger.warn("주소 검색 실패", { error: res.error });
    return res;
  },
);

// 빈집 정보 조회 (SIM-02, 03, 04): 건축물대장·토지·주변 관광지를 출처별로 돌려준다.
export const lookupProperty = onCall(
  // 카카오 REST 키: 주변 관광지 경로 기준 이동시간 (11.7)
  {
    secrets: [DATA_GO_KR_KEY, VWORLD_API_KEY, KAKAO_REST_API_KEY],
    timeoutSeconds: 30,
  },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    const { pnu, lat, lng } = (request.data ?? {}) as Record<string, unknown>;
    const okNum = (v: unknown) =>
      v === null || (typeof v === "number" && Number.isFinite(v));
    if (
      !(pnu === null || (typeof pnu === "string" && /^\d{19}$/.test(pnu))) ||
      !okNum(lat) ||
      !okNum(lng)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "pnu(19자리)·좌표 형식이 올바르지 않습니다",
      );
    }
    return lookupPropertyService(
      {
        pnu: pnu as string | null,
        lat: lat as number | null,
        lng: lng as number | null,
      },
      {
        dataGoKr: DATA_GO_KR_KEY.value().trim(),
        vworld: VWORLD_API_KEY.value().trim(),
        kakao: KAKAO_REST_API_KEY.value().trim(),
      },
      await externalDeps(),
    );
  },
);

// ── AI (등급 설명·사진 분석) ─────────────────────────────────────────────────
// 키: Secret Manager ANTHROPIC_API_KEY (임시값 pending이면 AI 기능만 꺼진다).
// 금액은 단가 DB로 계산한 값을 그대로 쓰고, AI는 설명·제안만 한다.
// 같은 입력이면 저장된 결과를 돌려준다(assessments/{id}/ai/{kind}). 회원당 하루 호출 수를 제한한다.
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
const AI_DAILY_LIMIT = 30;

const sha = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

// 진단 주인(또는 관리자)만 쓴다
async function ownedAssessment(aid: unknown, uid: string, admin: boolean) {
  if (typeof aid !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(aid))
    throw new HttpsError("invalid-argument", "진단 id가 올바르지 않습니다");
  const ref = getFirestore().collection("assessments").doc(aid);
  const snap = await ref.get();
  if (!snap.exists || (snap.get("uid") !== uid && !admin))
    throw new HttpsError("permission-denied", "본인 진단만 쓸 수 있습니다");
  return ref;
}

// 하루는 한국 시간 기준 (UTC로 세면 오전 9시에 초기화된다)
const kstDay = () =>
  new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

// 하루 사용 수를 하나 올리고, 실패하면 돌려준다(refund)
// 해외 AI 전송 선택 동의 (D8 10/19 확정): 진단 주인의 가장 최근 aiProcessing 기록이 동의여야 새로 부른다.
// 저장된 결과(같은 입력)는 이미 동의 후 만든 것이라 그대로 돌려준다
async function assertAiConsent(owner: string) {
  const snap = await getFirestore()
    .collection("users")
    .doc(owner)
    .collection("consents")
    .where("type", "==", "aiProcessing")
    .get();
  const latest = snap.docs
    .map((d) => ({
      agreed: d.get("agreed") === true,
      at: (d.get("agreedAt")?.toMillis?.() as number | undefined) ?? 0,
    }))
    .sort((a, b) => b.at - a.at)[0];
  if (!latest?.agreed)
    throw new HttpsError(
      "failed-precondition",
      "AI 기능을 쓰려면 'AI 사진 분석·등급 설명·가상 이미지 이용' 동의가 필요합니다",
    );
}

async function countAiUse(uid: string) {
  const day = kstDay();
  const ref = getFirestore().collection("aiUsage").doc(`${uid}_${day}`);
  await getFirestore().runTransaction(async (tx) => {
    const n = ((await tx.get(ref)).get("count") as number | undefined) ?? 0;
    if (n >= AI_DAILY_LIMIT)
      throw new HttpsError(
        "resource-exhausted",
        "오늘 AI 사용 횟수를 모두 썼습니다. 내일 다시 시도해 주세요",
      );
    tx.set(ref, {
      uid,
      day,
      count: n + 1,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return async () => {
    await ref
      .update({
        count: FieldValue.increment(-1),
        updatedAt: FieldValue.serverTimestamp(),
      })
      .catch((e) =>
        logger.warn("AI 사용 수 되돌리기 실패", { error: String(e) }),
      );
  };
}

async function cachedAi<T>(
  aRef: FirebaseFirestore.DocumentReference,
  kind: AiKind,
  key: string,
  uid: string,
  run: () => Promise<T>,
): Promise<{ result: T; cached: boolean; model: string }> {
  const cRef = aRef.collection("ai").doc(kind);
  const model = AI_MODELS[kind];
  const hit = await cRef.get();
  // 입력과 모델이 모두 같을 때만 저장된 결과를 쓴다 (모델을 바꾸면 새로 만든다)
  if (hit.exists && hit.get("key") === key && hit.get("model") === model)
    return {
      result: hit.get("result") as T,
      cached: true,
      model: hit.get("model"),
    };
  if (!hasKey(ANTHROPIC_API_KEY.value()))
    throw new HttpsError("unavailable", "AI 기능을 준비 중입니다");
  await assertAiConsent((await aRef.get()).get("uid") as string);
  const refund = await countAiUse(uid);
  let result: T;
  try {
    result = await run();
  } catch (e) {
    // 실패한 호출은 하루 사용 수에서 빼 준다
    await refund();
    if (e instanceof HttpsError) throw e;
    logger.warn(`AI ${kind} 실패`, { error: String(e) });
    throw new HttpsError(
      "unavailable",
      "AI가 응답하지 않습니다. 잠시 뒤 다시 시도해 주세요",
    );
  }
  await cRef.set({
    key,
    result,
    model,
    createdBy: uid,
    createdAt: FieldValue.serverTimestamp(),
  });
  return { result, cached: false, model };
}

// 실내 마감 등급(하·중·상) 설명·추천 (화면이 단가 DB로 계산한 등급별 견적을 보낸다)
export const explainGrades = onCall(
  { secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 120 },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    const data = (request.data ?? {}) as Record<string, unknown>;
    const aRef = await ownedAssessment(
      data.assessmentId,
      request.auth.uid,
      request.auth.token.role === "admin",
    );
    const input = parseGradeInput(data.input);
    if (!input)
      throw new HttpsError(
        "invalid-argument",
        "등급 견적 형식이 올바르지 않습니다",
      );
    return cachedAi(aRef, "grades", sha(input), request.auth.uid, () =>
      explainGradesService(
        input,
        claudeCaller(ANTHROPIC_API_KEY.value(), AI_MODELS.grades),
      ),
    );
  },
);

// 사진 분석 → 체크리스트 답 제안 (적용은 회원이 화면에서 직접)
export const analyzeDiagnosisPhotos = onCall(
  { secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 180, memory: "1GiB" },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    const data = (request.data ?? {}) as Record<string, unknown>;
    const aRef = await ownedAssessment(
      data.assessmentId,
      request.auth.uid,
      request.auth.token.role === "admin",
    );
    const photos = (await aRef.collection("photos").get()).docs
      .map((d) => ({
        id: d.id,
        part: d.get("part") as string,
        path: d.get("storagePath") as string,
      }))
      .filter((p) => p.part in PHOTO_PART_LABELS && typeof p.path === "string")
      .sort(
        (a, b) =>
          Object.keys(PHOTO_PART_LABELS).indexOf(a.part) -
          Object.keys(PHOTO_PART_LABELS).indexOf(b.part),
      )
      .slice(0, 12);
    if (photos.length === 0)
      throw new HttpsError(
        "failed-precondition",
        "분석할 사진이 없습니다. 사진을 먼저 올려 주세요",
      );
    return cachedAi(
      aRef,
      "photos",
      sha(photos.map((p) => p.id)),
      request.auth.uid,
      async () => {
        const bucket = getStorage().bucket();
        const files = await Promise.all(
          photos.map(async (p) => ({
            part: p.part,
            base64: (await bucket.file(p.path).download())[0].toString(
              "base64",
            ),
          })),
        );
        return analyzePhotosService(
          files,
          claudeCaller(ANTHROPIC_API_KEY.value(), AI_MODELS.photos),
        );
      },
    );
  },
);

// 인허가 자료 (관리 화면 /admin/permits). 저장된 자료가 없으면 기본 자료(원일 검토 전 초안)로 검색한다
async function loadPermitKnowledge(): Promise<KnowledgeDoc[]> {
  const snap = await getFirestore().collection("permitKnowledge").get();
  const docs = snap.docs
    .map((d) => parseKnowledgeDoc(d.id, d.data()))
    .filter((d): d is KnowledgeDoc => d !== null);
  return docs.length > 0 ? docs : DEFAULT_PERMIT_KNOWLEDGE;
}

// AI 인허가 안내 (RAG, 10/26): 집 정보·묻는 말로 인허가 자료를 찾아 Claude가 그 자료만 근거로 안내한다.
// 같은 입력·같은 자료면 저장된 안내를 돌려준다(자료를 고치면 새로 만든다)
export const askPermitGuide = onCall(
  { secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 120 },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    const data = (request.data ?? {}) as Record<string, unknown>;
    const aRef = await ownedAssessment(
      data.assessmentId,
      request.auth.uid,
      request.auth.token.role === "admin",
    );
    const query = parsePermitQuery(data.query);
    if (!query)
      throw new HttpsError(
        "invalid-argument",
        "집 정보 형식이 올바르지 않습니다",
      );
    const found = retrieve(await loadPermitKnowledge(), query).map(
      (x) => x.doc,
    );
    if (found.length === 0)
      throw new HttpsError(
        "failed-precondition",
        "이 집에 맞는 인허가 자료를 찾지 못했습니다. 관할 시·군청에 문의해 주세요",
      );
    return cachedAi(
      aRef,
      "permits",
      sha({ query, found }),
      request.auth.uid,
      () =>
        guidePermits(
          query,
          found,
          claudeCaller(ANTHROPIC_API_KEY.value(), AI_MODELS.permits),
        ),
    );
  },
);

// 관리 화면 '기본 자료 불러오기'용 (운영팀만)
export const permitKnowledgeDefaults = onCall((request) => {
  const role = request.auth?.token.role;
  if (role !== "admin" && role !== "staff")
    throw new HttpsError("permission-denied", "운영팀만 볼 수 있습니다");
  return { docs: DEFAULT_PERMIT_KNOWLEDGE };
});

// 리모델링 후 모습 AI 가상 이미지 (외관 정면 사진 → 등급별, Vertex AI Gemini, 10/15).
// 키 없이 함수 서비스 계정으로 호출한다. 결과는 Storage users/{주인}/assessments/{id}/renders/에 저장하고,
// 같은 사진·등급·프롬프트 버전이면 저장된 이미지를 돌려준다.
export const renderRemodel = onCall(
  { timeoutSeconds: 120, memory: "512MiB" },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    const data = (request.data ?? {}) as Record<string, unknown>;
    const module = data.module;
    if (module !== "A" && module !== "B" && module !== "C")
      throw new HttpsError("invalid-argument", "등급이 올바르지 않습니다");
    const aRef = await ownedAssessment(
      data.assessmentId,
      request.auth.uid,
      request.auth.token.role === "admin",
    );
    // 대상(10/19): 전체 외관(정면 사진)·대표 방·욕실·주방. 없으면 외관
    const target = data.target ?? "exterior";
    if (!isRenderTarget(target))
      throw new HttpsError("invalid-argument", "그릴 대상이 올바르지 않습니다");
    const part = RENDER_TARGETS[target].part;
    // 그릴 사진: 화면에서 고른 사진(photoId), 없으면 그 부위에서 가장 최근에 올린 사진
    const fronts = (
      await aRef.collection("photos").where("part", "==", part).get()
    ).docs.sort(
      (a, b) =>
        (b.createTime?.toMillis() ?? 0) - (a.createTime?.toMillis() ?? 0),
    );
    const wanted = data.photoId;
    if (wanted !== undefined && typeof wanted !== "string")
      throw new HttpsError("invalid-argument", "사진 id가 올바르지 않습니다");
    const front = wanted ? fronts.find((d) => d.id === wanted) : fronts[0];
    if (!front)
      throw new HttpsError(
        "failed-precondition",
        wanted
          ? `고른 사진이 ${RENDER_TARGETS[target].label} 사진이 아닙니다`
          : `${RENDER_TARGETS[target].label} 사진이 없습니다. 사진 단계에서 먼저 올려 주세요`,
      );
    // 사진마다 따로 저장해 사진을 바꿔 골라도 다시 그리지 않는다
    const cRef = aRef
      .collection("ai")
      .doc(`render-${target}-${module}-${front.id}`);
    const key = `${target}:${front.id}:${module}:${renderPromptVersion(target)}:${RENDER_MODEL}`;
    const hit = await cRef.get();
    if (hit.exists && hit.get("key") === key)
      return {
        storagePath: hit.get("storagePath") as string,
        cached: true,
        photoId: front.id,
      };

    const aSnap = await aRef.get();
    const owner = aSnap.get("uid") as string;
    await assertAiConsent(owner);
    const refund = await countAiUse(request.auth.uid);
    const pid = aSnap.get("propertyId");
    const property =
      typeof pid === "string"
        ? await getFirestore().collection("properties").doc(pid).get()
        : null;
    const roof = property?.get("facts.roofStructure.value");
    try {
      const bucket = getStorage().bucket();
      const [photo] = await bucket
        .file(front.get("storagePath") as string)
        .download();
      const projectId = process.env.GCLOUD_PROJECT ?? "onkiro-2fe12";
      const img = await vertexImageCaller(projectId, () => metadataToken())(
        photo,
        renderPrompt(
          module,
          { roofStructure: typeof roof === "string" ? roof : null },
          target,
        ),
      );
      const ext = img.mimeType.split("/")[1];
      const storagePath = `users/${owner}/assessments/${aRef.id}/renders/${target}-${module}-${front.id}.${ext}`;
      await bucket
        .file(storagePath)
        .save(img.data, { contentType: img.mimeType, resumable: false });
      await cRef.set({
        key,
        storagePath,
        model: RENDER_MODEL,
        createdBy: request.auth.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { storagePath, cached: false, photoId: front.id };
    } catch (e) {
      await refund();
      logger.warn("AI 이미지 생성 실패", { error: String(e) });
      throw new HttpsError(
        "unavailable",
        "이미지를 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요",
      );
    }
  },
);

// 진단이 지워지면 서버가 만든 AI 결과도 지운다 (task.md 10/12 진단 삭제).
// 회원은 ai 하위 문서·renders 파일을 쓸 수 없어 화면의 삭제 기능이 지우지 못한다.
export const cleanupAssessmentAi = onDocumentDeleted(
  "assessments/{aid}",
  async (event) => {
    const aid = event.params.aid;
    const uid = event.data?.get("uid");
    await getFirestore().recursiveDelete(
      getFirestore().collection("assessments").doc(aid).collection("ai"),
    );
    if (typeof uid === "string" && uid)
      await getStorage()
        .bucket()
        .deleteFiles({ prefix: `users/${uid}/assessments/${aid}/renders/` });
    logger.info("진단 AI 결과 삭제", { aid });
  },
);

// 관리자 진단 삭제 (prd.md 8절: 견적이 나온 진단은 삭제 요청을 받아 운영팀이 관리자 화면에서 지우고 기록을 남긴다, 10/19).
// 진단과 하위 기록(스냅샷·사진·AI), 빈집 문서, Storage 파일(사진·가상 이미지)을 지운다. 연결 상담은 고를 때만 지운다.
export const deleteAssessmentAdmin = onCall(
  { timeoutSeconds: 120 },
  async (request) => {
    if (request.auth?.token.role !== "admin")
      throw new HttpsError("permission-denied", "관리자만 삭제할 수 있습니다");
    const data = (request.data ?? {}) as Record<string, unknown>;
    const aid = data.assessmentId;
    if (typeof aid !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(aid))
      throw new HttpsError("invalid-argument", "진단 id가 올바르지 않습니다");
    const withConsults = data.deleteConsults === true;
    const db = getFirestore();
    const ref = db.collection("assessments").doc(aid);
    const snap = await ref.get();
    if (!snap.exists)
      throw new HttpsError("not-found", "진단을 찾을 수 없습니다");
    const owner = snap.get("uid") as string;
    const propertyId = snap.get("propertyId");
    const address = (snap.get("address") as string | null) ?? null;

    let consultIds: string[] = [];
    if (withConsults) {
      const cs = await db
        .collection("consultations")
        .where("assessmentId", "==", aid)
        .get();
      consultIds = cs.docs.map((d) => d.id);
      for (const d of cs.docs) await db.recursiveDelete(d.ref);
    }
    await getStorage()
      .bucket()
      .deleteFiles({ prefix: `users/${owner}/assessments/${aid}/` });
    await db.recursiveDelete(ref);
    if (typeof propertyId === "string" && propertyId)
      await db.collection("properties").doc(propertyId).delete();
    await db.collection("auditLogs").add({
      path: ref.path,
      actorUid: request.auth.uid,
      action: "deleteAssessment",
      before: { owner, propertyId: propertyId ?? null, address },
      after: { deletedConsults: consultIds },
      at: FieldValue.serverTimestamp(),
    });
    logger.info("관리자 진단 삭제", { aid, consults: consultIds.length });
    return { ok: true, deletedConsults: consultIds.length };
  },
);

// ── 진단 사진 보관 기간·삭제 (task.md 11.2) ─────────────────────────────────
// 사진 파일·기록, AI 가상 이미지, 사진에서 나온 AI 결과(사진 분석·가상 이미지 기록)를 지운다.
// 진단·스냅샷·견적·AI 등급 설명·인허가 안내는 남긴다(사진이 아님).

const tsDate = (v: unknown) =>
  v instanceof Timestamp ? v.toDate() : v instanceof Date ? v : null;

async function hasConsultFor(
  aSnap: FirebaseFirestore.DocumentSnapshot,
): Promise<boolean> {
  if (aSnap.get("lastConsultId")) return true;
  const cs = await getFirestore()
    .collection("consultations")
    .where("assessmentId", "==", aSnap.id)
    .limit(1)
    .get();
  return !cs.empty;
}

async function retentionOf(
  aSnap: FirebaseFirestore.DocumentSnapshot,
): Promise<PhotoRetention | null> {
  return photoRetention({
    lastUsedAt: tsDate(aSnap.get("lastUsedAt")),
    updatedAt: tsDate(aSnap.get("updatedAt")),
    createdAt: tsDate(aSnap.get("createdAt")),
    hasConsult: await hasConsultFor(aSnap),
  });
}

async function purgeAssessmentPhotos(
  aSnap: FirebaseFirestore.DocumentSnapshot,
): Promise<number> {
  const db = getFirestore();
  const owner = aSnap.get("uid") as string;
  const photos = await aSnap.ref.collection("photos").get();
  if (typeof owner === "string" && owner) {
    const bucket = getStorage().bucket();
    const base = `users/${owner}/assessments/${aSnap.id}`;
    await bucket.deleteFiles({ prefix: `${base}/photos/` });
    await bucket.deleteFiles({ prefix: `${base}/renders/` });
  }
  const ai = await aSnap.ref.collection("ai").get();
  const batch = db.batch();
  for (const p of photos.docs) batch.delete(p.ref);
  for (const a of ai.docs)
    if (a.id === "photos" || a.id.startsWith("render-")) batch.delete(a.ref);
  batch.update(aSnap.ref, {
    photosPurgedAt: FieldValue.serverTimestamp(),
    photosExpiredAt: null,
  });
  await batch.commit();
  return photos.size;
}

// 사진 기록의 삭제 예정일(deleteAfter)을 보관 규칙에 맞춘다 (바뀐 것만 쓴다)
async function syncDeleteAfter(
  photos: FirebaseFirestore.QuerySnapshot,
  r: PhotoRetention | null,
) {
  const want = r?.kind === "expires" ? Timestamp.fromDate(r.at) : null;
  const batch = getFirestore().batch();
  let n = 0;
  for (const p of photos.docs) {
    const cur = p.get("deleteAfter");
    const same =
      want === null
        ? cur == null
        : cur instanceof Timestamp && cur.isEqual(want);
    if (!same) {
      batch.update(p.ref, { deleteAfter: want });
      n++;
    }
  }
  if (n > 0) await batch.commit();
  return n;
}

// 매일 새벽 4시(한국)에 진단 사진 보관 기간을 점검한다.
// 11/22 PM 결정: 자동으로 지우지 않는다. 기한이 지난 진단에 photosExpiredAt(기한)을 표시해
// 관리자에게 알리고(관리 메뉴 배지·첫 화면 할 일·'사진 삭제 요청' 화면 목록), 관리자가 확인 후 지운다.
// 회원이 다시 열어 기한이 늘었거나 사진이 지워졌으면 표시를 거둔다. (함수 이름은 배포 이력 때문에 그대로 둔다)
export const purgeExpiredPhotos = onSchedule(
  {
    schedule: "0 4 * * *",
    timeZone: "Asia/Seoul",
    timeoutSeconds: 540,
    memory: "512MiB",
  },
  async () => {
    const db = getFirestore();
    const now = new Date();
    let checked = 0;
    let expired = 0;
    let dated = 0;
    const all = await db
      .collection("assessments")
      .select(
        "uid",
        "lastUsedAt",
        "updatedAt",
        "createdAt",
        "lastConsultId",
        "photosExpiredAt",
      )
      .get();
    for (const aSnap of all.docs) {
      const photos = await aSnap.ref.collection("photos").get();
      const r = photos.empty ? null : await retentionOf(aSnap);
      if (!photos.empty) checked++;
      const want =
        r && isExpired(r, now) && r.kind === "expires"
          ? Timestamp.fromDate(r.at)
          : null;
      if (want) expired++;
      const cur = aSnap.get("photosExpiredAt");
      const same =
        want === null
          ? cur == null
          : cur instanceof Timestamp && cur.isEqual(want);
      if (!same) await aSnap.ref.update({ photosExpiredAt: want });
      if (!photos.empty) dated += await syncDeleteAfter(photos, r);
    }
    logger.info("진단 사진 보관 기간 점검", { checked, expired, dated });
  },
);

// 진단 검수 (ADM-03, task.md 11.4). 진단 보정 권한자가 공정별 판정·금액을 고친 결과를 새 스냅샷(reason=review,
// parentSnapshotId=원래 스냅샷)으로 저장한다. 원래 스냅샷은 그대로 둔다. '자동 견적 그대로 확인'은 스냅샷 없이 검수 기록만 남긴다.
// 회원도 결과를 본다(11/22 PM 결정): 진단 문서 review 칸 → 마이페이지·리포트.
export const reviewDiagnosis = onCall(async (request) => {
  if (!request.auth || !canReview(request.auth.token))
    throw new HttpsError("permission-denied", "진단 보정 권한이 없습니다");
  let input;
  try {
    input = parseReview(request.data);
  } catch (e) {
    if (e instanceof ReviewInputError)
      throw new HttpsError("invalid-argument", e.message);
    throw e;
  }
  const db = getFirestore();
  const aRef = db.collection("assessments").doc(input.assessmentId);
  const uid = request.auth.uid;
  const result = await db.runTransaction(async (tx) => {
    const aSnap = await tx.get(aRef);
    if (!aSnap.exists)
      throw new HttpsError("not-found", "진단을 찾을 수 없습니다");
    if (aSnap.get("latestSnapshotId") !== input.baseSnapshotId)
      throw new HttpsError(
        "failed-precondition",
        "회원이 그사이 진단을 고쳤습니다. 화면을 새로 고쳐 최신 견적으로 다시 검수해 주세요",
      );
    const baseRef = aRef.collection("snapshots").doc(input.baseSnapshotId);
    const base = await tx.get(baseRef);
    if (!base.exists)
      throw new HttpsError("not-found", "기준 스냅샷을 찾을 수 없습니다");
    const before = (aSnap.get("review") as Record<string, unknown>) ?? null;
    const baseResult = base.get("result") as Record<string, unknown>;
    let snapshotId: string | null = null;
    let summary = aSnap.get("latestSummary") ?? null;
    if (input.action === "correct") {
      const inputs = base.get("inputs") as Record<string, unknown>;
      const ei = (inputs.estimateInput ?? {}) as Record<string, unknown>;
      const sRef = aRef.collection("snapshots").doc();
      snapshotId = sRef.id;
      const est = input.estimate!;
      const scen = input.scenarios as Record<string, { net: number }>;
      tx.set(sRef, {
        inputs: {
          ...inputs,
          estimateInput: { ...ei, conditions: input.conditions },
        },
        options: base.get("options") ?? null,
        result: {
          estimate: est,
          checklist: baseResult?.checklist ?? null,
          scenarios: input.scenarios,
        },
        priceVersion: base.get("priceVersion"),
        assumptionVersion: base.get("assumptionVersion"),
        formulaVersion: base.get("formulaVersion"),
        inputsKey: base.get("inputsKey") ?? null,
        reason: "review",
        parentSnapshotId: base.id,
        review: { note: input.note, changes: input.changes },
        createdBy: uid,
        createdAt: FieldValue.serverTimestamp(),
      });
      summary = {
        total: est.total,
        rangeLow: est.rangeLow,
        rangeHigh: est.rangeHigh,
        baseNet: scen.base.net,
      };
    }
    const review = {
      status: input.action === "correct" ? "corrected" : "confirmed",
      snapshotId,
      baseSnapshotId: base.id,
      baseInputsKey: aSnap.get("latestInputsKey") ?? null,
      summary,
      note: input.note,
      changes: input.changes ?? [],
      reviewerUid: uid,
      reviewedAt: FieldValue.serverTimestamp(),
    };
    tx.update(aRef, { review });
    tx.set(db.collection("auditLogs").doc(), {
      path: aRef.path,
      actorUid: uid,
      action: "reviewDiagnosis",
      before: before
        ? {
            status: before.status ?? null,
            snapshotId: before.snapshotId ?? null,
          }
        : null,
      after: {
        status: review.status,
        snapshotId,
        total: summary?.total ?? null,
      },
      reason: input.note || null,
      at: FieldValue.serverTimestamp(),
    });
    return { status: review.status, snapshotId };
  });
  logger.info("진단 검수", { aid: input.assessmentId, ...result });
  return result;
});

// 서버 PDF 리포트 (SIM-16, task.md 11.8). 저장된 스냅샷을 인쇄 전용 화면에 그려 PDF(base64)로 돌려준다.
// 크롬이 메모리를 많이 써서 한 번에 하나씩, 최대 3대까지만 띄운다
export const createReportPdf = onCall(
  { memory: "2GiB", timeoutSeconds: 120, concurrency: 1, maxInstances: 3 },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    let input;
    try {
      input = parseReportInput(request.data);
    } catch (e) {
      if (e instanceof ReportInputError)
        throw new HttpsError("invalid-argument", e.message);
      throw e;
    }
    const aRef = getFirestore()
      .collection("assessments")
      .doc(input.assessmentId);
    const [a, s] = await Promise.all([
      aRef.get(),
      aRef.collection("snapshots").doc(input.snapshotId).get(),
    ]);
    if (
      !a.exists ||
      !canReadReport(request.auth.token, request.auth.uid, {
        uid: a.get("uid"),
        assigneeUid: (a.get("assigneeUid") as string | undefined) ?? null,
      })
    )
      throw new HttpsError("permission-denied", "리포트를 볼 권한이 없습니다");
    if (!s.exists)
      throw new HttpsError("not-found", "리포트를 찾을 수 없습니다");
    const started = Date.now();
    try {
      const pdf = await renderReportPdf(
        printData(
          a.id,
          a.get("address"),
          s.id,
          s.data()!,
          tsDate(s.get("createdAt"))?.getTime() ?? null,
        ),
      );
      logger.info("리포트 PDF", {
        aid: a.id,
        bytes: pdf.length,
        ms: Date.now() - started,
      });
      return { pdf: pdf.toString("base64") };
    } catch (e) {
      logger.error("리포트 PDF 생성 실패", { aid: a.id, error: String(e) });
      throw new HttpsError("internal", "PDF를 만들지 못했습니다");
    }
  },
);

// 관리 화면 '사진 삭제 요청' (task.md 11.2, 처리방침: 삭제 요청 10일 내 처리).
// action=inspect: 진단 코드(DX-XXXXXXXX)나 id로 찾아 사진 수·보관 기한을 보여 준다.
// action=delete: 사진만 지우고 처리 기록(auditLogs, 사유 포함)을 남긴다.
export const assessmentPhotosAdmin = onCall(
  { timeoutSeconds: 120 },
  async (request) => {
    if (request.auth?.token.role !== "admin")
      throw new HttpsError("permission-denied", "관리자만 쓸 수 있습니다");
    const data = (request.data ?? {}) as Record<string, unknown>;
    const raw = typeof data.code === "string" ? data.code.trim() : "";
    const db = getFirestore();
    let aSnap: FirebaseFirestore.DocumentSnapshot | null = null;
    if (/^[A-Za-z0-9]{9,40}$/.test(raw)) {
      const s = await db.collection("assessments").doc(raw).get();
      if (s.exists) aSnap = s;
    }
    if (!aSnap) {
      const code = raw.toUpperCase().replace(/^DX-?/, "");
      if (!/^[A-Z0-9]{8}$/.test(code))
        throw new HttpsError(
          "invalid-argument",
          "진단 코드(DX-로 시작하는 8자리)를 넣어 주세요",
        );
      // 코드는 id 앞 8자리를 대문자로 바꾼 것이라 색인으로 찾을 수 없다 → 목록에서 찾는다(베타 규모)
      const all = await db.collection("assessments").select().get();
      const hits = all.docs.filter(
        (d) => d.id.slice(0, 8).toUpperCase() === code,
      );
      if (hits.length > 1)
        throw new HttpsError(
          "failed-precondition",
          "같은 코드의 진단이 여러 개입니다. 진단 id 전체를 넣어 주세요",
        );
      if (hits.length === 1) aSnap = await hits[0].ref.get();
    }
    if (!aSnap) throw new HttpsError("not-found", "진단을 찾을 수 없습니다");

    const photos = await aSnap.ref.collection("photos").get();
    const r = await retentionOf(aSnap);
    const info = {
      assessmentId: aSnap.id,
      address: (aSnap.get("address") as string | null) ?? null,
      photos: photos.size,
      retention:
        r?.kind === "expires"
          ? { kind: "expires", at: r.at.toISOString() }
          : r?.kind === "consult"
            ? { kind: "consult" }
            : null,
      purgedAt: tsDate(aSnap.get("photosPurgedAt"))?.toISOString() ?? null,
    };
    if (data.action !== "delete") return { ...info, deleted: 0 };

    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    if (reason.length < 2 || reason.length > 500)
      throw new HttpsError(
        "invalid-argument",
        "처리 사유를 적어 주세요 (예: 회원 전화 요청 11/20)",
      );
    const deleted = await purgeAssessmentPhotos(aSnap);
    await db.collection("auditLogs").add({
      path: aSnap.ref.path,
      actorUid: request.auth.uid,
      action: "deleteAssessmentPhotos",
      before: { photos: photos.size },
      after: { photos: 0 },
      reason,
      at: FieldValue.serverTimestamp(),
    });
    logger.info("관리자 사진 삭제", { aid: aSnap.id, deleted });
    return {
      ...info,
      photos: 0,
      deleted,
      purgedAt: new Date().toISOString(),
    };
  },
);

// 사진 모델 개선 동의(photoModel)를 철회하면 그 회원의 기존 사진도 모델 개선에 쓰지 않게 표시한다 (task.md 11.2)
export const applyPhotoModelWithdrawal = onDocumentCreated(
  "users/{uid}/consents/{consentId}",
  async (event) => {
    const c = event.data;
    if (!c || c.get("type") !== "photoModel" || c.get("agreed") !== false)
      return;
    const uid = event.params.uid;
    const db = getFirestore();
    const mine = await db
      .collection("assessments")
      .where("uid", "==", uid)
      .get();
    let n = 0;
    for (const a of mine.docs) {
      const ps = await a.ref
        .collection("photos")
        .where("consentModelUse", "==", true)
        .get();
      if (ps.empty) continue;
      const batch = db.batch();
      for (const p of ps.docs) batch.update(p.ref, { consentModelUse: false });
      await batch.commit();
      n += ps.size;
    }
    logger.info("사진 모델 개선 동의 철회 반영", { uid, photos: n });
  },
);

// ── 숙소 예약 신청 (STY-06, task.md 9.8) ─────────────────────────────────────
// 막힌 날짜는 bookingCalendars/{지점 id}에 둔다: blocked = 운영팀이 막은 날(관리 화면, 규칙으로 쓰기),
// booked = 확정된 예약의 밤(이 함수들만 쓴다), external = 에어비앤비·네이버에서 온 밤(channel-sync.ts). 모두 누구나 읽어 예약 화면 달력에 표시한다.

function unavailableOf(cal: FirebaseFirestore.DocumentSnapshot): string[] {
  const list = (k: string) => {
    const v = cal.get(k);
    return Array.isArray(v) ? (v as string[]) : [];
  };
  return [...list("blocked"), ...list("booked"), ...list("external")];
}

export const requestReservation = onCall(async (request) => {
  if (!request.auth)
    throw new HttpsError("unauthenticated", "로그인이 필요합니다");
  const uid = request.auth.uid;
  const branchId = (request.data as Record<string, unknown> | null)?.branchId;
  if (
    typeof branchId !== "string" ||
    !/^[a-z0-9][a-z0-9-]{1,39}$/.test(branchId)
  )
    throw new HttpsError("invalid-argument", "숙소가 올바르지 않습니다");

  const db = getFirestore();
  const branchRef = db.collection("branches").doc(branchId);
  const calRef = db.collection("bookingCalendars").doc(branchId);
  const ref = db.collection("reservations").doc();
  await db.runTransaction(async (tx) => {
    const [branch, cal, open] = await Promise.all([
      tx.get(branchRef),
      tx.get(calRef),
      tx.get(
        db
          .collection("reservations")
          .where("uid", "==", uid)
          .where("status", "==", "requested"),
      ),
    ]);
    if (!branch.exists) throw new HttpsError("not-found", "숙소가 없습니다");
    const content = (branch.get("content") ?? {}) as Record<string, unknown>;
    const booking = readBooking(content.booking);
    const parsed = parseRequest(request.data, booking, todayKst());
    if (!parsed.ok) throw new HttpsError("invalid-argument", parsed.error);
    if (open.size >= MAX_OPEN_REQUESTS)
      throw new HttpsError(
        "resource-exhausted",
        `확인 중인 신청이 ${MAX_OPEN_REQUESTS}건 있습니다. 운영팀 확인 뒤 다시 신청해 주세요`,
      );
    const conflict = firstConflict(parsed.nights, unavailableOf(cal));
    if (conflict)
      throw new HttpsError(
        "failed-precondition",
        `${conflict}은 예약할 수 없는 날입니다. 다른 날짜를 골라 주세요`,
      );
    const price = (content.price ?? {}) as Record<string, unknown>;
    const won = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const extraFee = extraGuestTotal(
      parsed.nights.length,
      parsed.value.guests,
      booking,
    );
    const now = FieldValue.serverTimestamp();
    tx.create(ref, {
      ...parsed.value,
      uid,
      branchName: (branch.get("name") as string | null) ?? branchId,
      nights: parsed.nights.length,
      // 신청 당시 요금으로 계산한 예상 금액 (확정 금액은 운영팀이 안내)
      estimate:
        estimateTotal(parsed.nights, {
          weekday: won(price.weekday),
          weekend: won(price.weekend),
        }) + extraFee,
      // 기준 인원 초과 추가 요금 (estimate에 포함)
      extraFee,
      status: "requested",
      staffMemo: "",
      createdAt: now,
      updatedAt: now,
    });
    tx.create(ref.collection("events").doc(), {
      kind: "status",
      before: null,
      after: "requested",
      actorUid: uid,
      at: now,
    });
  });
  logger.info("예약 신청", { id: ref.id, branchId });
  return { ok: true, id: ref.id };
});

// 상태 변경·운영팀 메모. 확정하면 그 밤들을 booked에 넣고, 확정 예약을 취소하면 뺀다.
export const updateReservation = onCall(async (request) => {
  if (!request.auth)
    throw new HttpsError("unauthenticated", "로그인이 필요합니다");
  const token = request.auth.token as Record<string, unknown>;
  const actorUid = request.auth.uid;
  const data = (request.data ?? {}) as Record<string, unknown>;
  const { id, status, memo } = data;
  if (typeof id !== "string" || id === "")
    throw new HttpsError("invalid-argument", "예약 id가 필요합니다");
  if (
    status !== undefined &&
    !RESERVATION_STATUSES.includes(status as ReservationStatus)
  )
    throw new HttpsError("invalid-argument", "알 수 없는 예약 상태입니다");
  if (memo !== undefined && (typeof memo !== "string" || memo.length > 2000))
    throw new HttpsError(
      "invalid-argument",
      "메모는 2,000자 이하의 글이어야 합니다",
    );

  const db = getFirestore();
  const ref = db.collection("reservations").doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "예약이 없습니다");
    const staff = canManageReservations(token);
    const owner = snap.get("uid") === actorUid;
    if (!staff && !owner)
      throw new HttpsError(
        "permission-denied",
        "이 예약을 다룰 권한이 없습니다",
      );
    if (memo !== undefined && !staff)
      throw new HttpsError(
        "permission-denied",
        "운영팀 메모는 운영팀만 씁니다",
      );

    const from = snap.get("status") as ReservationStatus;
    const update: Record<string, unknown> = {};
    const events: { kind: string; before: string | null; after: string }[] = [];
    if (status !== undefined && status !== from) {
      const to = status as ReservationStatus;
      if (!canChangeStatus(from, to, staff ? "staff" : "owner"))
        throw new HttpsError(
          "failed-precondition",
          "지금 상태에서는 바꿀 수 없습니다",
        );
      const branchId = snap.get("branchId") as string;
      const nights = nightsOf(
        snap.get("checkIn") as string,
        snap.get("checkOut") as string,
      );
      const calRef = db.collection("bookingCalendars").doc(branchId);
      if (to === "confirmed") {
        const cal = await tx.get(calRef);
        const conflict = firstConflict(nights, unavailableOf(cal));
        if (conflict)
          throw new HttpsError(
            "failed-precondition",
            `${conflict}은 이미 막혀 있습니다(다른 확정 예약, 에어비앤비·네이버 예약, 또는 운영팀이 막은 날). 날짜를 확인해 주세요`,
          );
        tx.set(
          calRef,
          { booked: FieldValue.arrayUnion(...nights) },
          { merge: true },
        );
      } else if (from === "confirmed") {
        tx.set(
          calRef,
          { booked: FieldValue.arrayRemove(...nights) },
          { merge: true },
        );
      }
      update.status = to;
      events.push({ kind: "status", before: from, after: to });
    }
    if (memo !== undefined && memo !== snap.get("staffMemo")) {
      update.staffMemo = memo;
      events.push({ kind: "memo", before: null, after: memo });
    }
    if (events.length === 0) return;
    update.updatedAt = FieldValue.serverTimestamp();
    tx.update(ref, update);
    for (const e of events)
      tx.create(ref.collection("events").doc(), {
        ...e,
        actorUid,
        at: FieldValue.serverTimestamp(),
      });
  });
  return { ok: true };
});

// ── 예약 채널 연동 (task.md 9.9) ─────────────────────────────────────────────
// 관리 화면 '예약'에서 쓴다. action: connect(에어비앤비 달력 주소 연결) · disconnect · sync(지금 확인) ·
// export(내보내기 주소 만들기) · addNaver(네이버 예약 직접 입력) · cancelNaver
export const manageChannels = onCall(
  { timeoutSeconds: 90 },
  async (request) => {
    if (!request.auth)
      throw new HttpsError("unauthenticated", "로그인이 필요합니다");
    if (!canManageReservations(request.auth.token as Record<string, unknown>))
      throw new HttpsError("permission-denied", "예약 관리 권한이 없습니다");
    const uid = request.auth.uid;
    const data = (request.data ?? {}) as Record<string, unknown>;
    try {
      if (data.action === "addNaver")
        return {
          id: await addNaverBooking(parseNaverInput(data, todayKst()), uid),
        };
      if (data.action === "cancelNaver") {
        if (typeof data.id !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(data.id))
          throw new ChannelError("예약 id가 올바르지 않습니다");
        await cancelNaverBooking(data.id, uid);
        return { ok: true };
      }
      const { branchId } = data;
      if (
        !isBranchId(branchId) ||
        !(await getFirestore().collection("branches").doc(branchId).get())
          .exists
      )
        throw new ChannelError("숙소가 올바르지 않습니다");
      switch (data.action) {
        case "connect":
          return await connectAirbnb(branchId, readAirbnbUrl(data.url), uid);
        case "disconnect":
          await disconnectAirbnb(branchId, uid);
          return { ok: true };
        case "sync":
          return await syncBranch(branchId);
        case "export":
          await ensureExport(branchId, uid);
          return { ok: true };
        default:
          throw new ChannelError("알 수 없는 요청입니다");
      }
    } catch (e) {
      if (e instanceof ChannelError)
        throw new HttpsError("failed-precondition", e.message);
      throw e;
    }
  },
);

// 10분마다 에어비앤비 달력을 확인한다
export const syncChannels = onSchedule(
  { schedule: "every 10 minutes", timeZone: "Asia/Seoul", timeoutSeconds: 300 },
  () => syncAll(),
);

// 에어비앤비가 읽어 가는 온기로 달력: /channelCalendar/{지점}/{열쇠}.ics (날짜만, 손님 정보 없음)
export const channelCalendar = onRequest(async (req, res) => {
  const m = /^\/([a-z0-9-]{2,40})\/([a-f0-9]{48})\.ics$/.exec(req.path);
  const body =
    m && req.method === "GET" ? await exportCalendar(m[1], m[2]) : null;
  if (body === null) {
    res.status(404).send("Not found");
    return;
  }
  res.set("Cache-Control", "private, no-store");
  res.type("text/calendar; charset=utf-8").send(body);
});
