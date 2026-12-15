import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { readFileSync } from "node:fs";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { MFA, NO_MFA } from "./mfa";

// firestore.rules 테스트 (task.md 2.4, 10.1). `npm run test:rules`로 에뮬레이터 위에서 실행한다.
let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-onkiro",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});

afterAll(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users/other"), { name: "다른 회원", role: "member" });
    await setDoc(doc(db, "users/alice"), { name: "앨리스", role: "member" });
    await setDoc(doc(db, "auditLogs/log1"), { action: "setUserPermissions" });
    await setDoc(doc(db, "assessments/a1"), {
      uid: "alice",
      status: "draft",
      reached: "address",
      checklist: {},
      propertyId: null,
    });
    await setDoc(doc(db, "properties/p1"), {
      ownerUid: "alice",
      addressRoad: "홍성군 1",
      noRegistry: false,
      facts: {},
    });
    await setDoc(doc(db, "properties/p2"), {
      ownerUid: "other",
      addressRoad: "홍성군 2",
      noRegistry: false,
      facts: {},
    });
  });
});

// prd.md 4절 계정 예시와 같은 클레임
const member = () => env.authenticatedContext("alice").firestore();
const newcomer = () => env.authenticatedContext("bob").firestore();
const admin = () =>
  env.authenticatedContext("pm", { role: "admin", ...MFA }).firestore();
const staff = () =>
  env
    .authenticatedContext("juyeon", {
      role: "staff",
      ...MFA,
      photoAccess: "none",
      consultAccess: "all",
      perms: ["canEnterBranchRecords"],
    })
    .firestore();
const anonymous = () => env.unauthenticatedContext().firestore();

const consent = {
  type: "terms",
  version: "draft-2026-10-08",
  agreed: true,
  agreedAt: serverTimestamp(),
};

describe("users/{uid}", () => {
  it("로그인하지 않으면 읽을 수 없다", async () => {
    await assertFails(getDoc(doc(anonymous(), "users/alice")));
  });

  it("본인 문서는 읽고 다른 회원 문서는 읽지 못한다", async () => {
    await assertSucceeds(getDoc(doc(member(), "users/alice")));
    await assertFails(getDoc(doc(member(), "users/other")));
  });

  it("관리자는 모든 회원 문서를 읽고, 운영팀은 읽지 못한다", async () => {
    await assertSucceeds(getDoc(doc(admin(), "users/other")));
    await assertFails(getDoc(doc(staff(), "users/other")));
  });

  it("처음 로그인한 회원은 member 문서만 만들 수 있다", async () => {
    const db = newcomer();
    await assertFails(
      setDoc(doc(db, "users/bob"), {
        name: "밥",
        role: "admin",
        createdAt: serverTimestamp(),
      }),
    );
    await assertFails(
      setDoc(doc(db, "users/bob"), {
        name: "밥",
        role: "member",
        createdAt: serverTimestamp(),
        canEditPrices: true,
      }),
    );
    await assertSucceeds(
      setDoc(doc(db, "users/bob"), {
        name: "밥",
        role: "member",
        createdAt: serverTimestamp(),
      }),
    );
  });

  it("다른 사람 uid로는 만들 수 없다", async () => {
    await assertFails(
      setDoc(doc(newcomer(), "users/carol"), {
        name: "캐럴",
        role: "member",
        createdAt: serverTimestamp(),
      }),
    );
  });

  it("본인은 이름·전화만 고치고 권한 필드는 고치지 못한다", async () => {
    const db = member();
    await assertSucceeds(
      updateDoc(doc(db, "users/alice"), { name: "앨리스2" }),
    );
    await assertFails(updateDoc(doc(db, "users/alice"), { role: "admin" }));
    await assertFails(
      updateDoc(doc(db, "users/alice"), { photoAccess: "all" }),
    );
  });

  it("회원 문서는 삭제할 수 없다", async () => {
    await assertFails(deleteDoc(doc(member(), "users/alice")));
  });
});

describe("users/{uid}/consents", () => {
  it("AI 이용 선택 동의(aiProcessing, 10/19)를 본인이 남길 수 있고, 모르는 종류는 막는다", async () => {
    await assertSucceeds(
      addDoc(collection(member(), "users/alice/consents"), {
        ...consent,
        type: "aiProcessing",
        version: "draft-2026-10-19",
      }),
    );
    await assertFails(
      addDoc(collection(member(), "users/alice/consents"), {
        ...consent,
        type: "marketing",
      }),
    );
  });

  it("본인은 동의 기록을 추가할 수 있다", async () => {
    await assertSucceeds(
      addDoc(collection(member(), "users/alice/consents"), consent),
    );
  });

  it("다른 회원의 동의 기록은 추가할 수 없다", async () => {
    await assertFails(
      addDoc(collection(member(), "users/other/consents"), consent),
    );
  });

  it("모르는 항목이나 필드는 거부한다", async () => {
    const db = member();
    await assertFails(
      addDoc(collection(db, "users/alice/consents"), {
        ...consent,
        type: "marketing",
      }),
    );
    await assertFails(
      addDoc(collection(db, "users/alice/consents"), { ...consent, extra: 1 }),
    );
  });

  it("동의 기록은 고치거나 지울 수 없다", async () => {
    const db = member();
    const ref = await addDoc(collection(db, "users/alice/consents"), consent);
    await assertFails(updateDoc(ref, { agreed: false }));
    await assertFails(deleteDoc(ref));
  });
});

describe("auditLogs", () => {
  it("관리자만 읽고 누구도 쓰지 못한다", async () => {
    await assertSucceeds(getDoc(doc(admin(), "auditLogs/log1")));
    await assertFails(getDoc(doc(staff(), "auditLogs/log1")));
    await assertFails(getDoc(doc(member(), "auditLogs/log1")));
    await assertFails(setDoc(doc(admin(), "auditLogs/log2"), { action: "x" }));
  });
});

const newAssessment = (uid: string) => ({
  uid,
  propertyId: null,
  address: null,
  status: "draft",
  reached: "address",
  checklist: {},
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
});

describe("assessments·properties (진단)", () => {
  it("본인 진단만 만들고, draft로만 시작한다", async () => {
    await assertSucceeds(
      setDoc(doc(member(), "assessments/a2"), newAssessment("alice")),
    );
    await assertFails(
      setDoc(doc(member(), "assessments/a3"), newAssessment("other")),
    );
    await assertFails(
      setDoc(doc(member(), "assessments/a4"), {
        ...newAssessment("alice"),
        status: "saved",
      }),
    );
  });

  it("본인 진단만 읽는다, 관리자는 읽을 수 있다", async () => {
    await assertSucceeds(getDoc(doc(member(), "assessments/a1")));
    await assertFails(getDoc(doc(newcomer(), "assessments/a1")));
    await assertSucceeds(getDoc(doc(admin(), "assessments/a1")));
  });

  it("단계·체크리스트는 고치고, 상태·주인은 못 고친다", async () => {
    const ref = doc(member(), "assessments/a1");
    await assertSucceeds(
      updateDoc(ref, {
        reached: "confirm",
        checklist: { leak: "no" },
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(ref, { status: "saved", updatedAt: serverTimestamp() }),
    );
    await assertFails(
      updateDoc(ref, { uid: "bob", updatedAt: serverTimestamp() }),
    );
  });

  it("마지막 이용 시각(lastUsedAt)은 본인이 지금 시각으로만 바꾼다 (11.2 사진 보관 기간)", async () => {
    const ref = doc(member(), "assessments/a1");
    await assertSucceeds(updateDoc(ref, { lastUsedAt: serverTimestamp() }));
    // 과거 시각으로 바꿔 보관 기간을 줄이거나 늘릴 수 없다
    await assertFails(
      updateDoc(ref, { lastUsedAt: new Date("2030-01-01T00:00:00Z") }),
    );
    // 다른 칸과 함께 바꾸는 것은 이 규칙으로 열리지 않는다
    await assertFails(
      updateDoc(ref, { lastUsedAt: serverTimestamp(), status: "saved" }),
    );
    // 남의 진단은 안 된다
    await assertFails(
      updateDoc(doc(newcomer(), "assessments/a1"), {
        lastUsedAt: serverTimestamp(),
      }),
    );
    // 사진 삭제 기록(photosPurgedAt)은 서버만 쓴다
    await assertFails(updateDoc(ref, { photosPurgedAt: serverTimestamp() }));
  });

  it("빈집 문서를 만들며 진단에 연결할 수 있고, 남의 빈집은 연결하지 못한다", async () => {
    const db = member();
    const batch = writeBatch(db);
    batch.set(doc(db, "properties/p3"), {
      ownerUid: "alice",
      addressRoad: "홍성군 3",
      addressJibun: null,
      pnu: null,
      lat: null,
      lng: null,
      noRegistry: false,
      facts: {},
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, "assessments/a1"), {
      propertyId: "p3",
      address: "홍성군 3",
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
    await assertFails(
      updateDoc(doc(db, "assessments/a1"), {
        propertyId: "p2",
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it("빈집 정보는 주인만 읽고 고친다", async () => {
    await assertSucceeds(getDoc(doc(member(), "properties/p1")));
    await assertFails(getDoc(doc(member(), "properties/p2")));
    await assertSucceeds(
      updateDoc(doc(member(), "properties/p1"), {
        facts: { floorArea: { value: 72, source: "manual" } },
        noRegistry: true,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(member(), "properties/p1"), {
        ownerUid: "bob",
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it("완료 전(draft) 진단은 주인만 빈집 문서와 함께 지울 수 있다", async () => {
    await assertFails(deleteDoc(doc(newcomer(), "assessments/a1")));
    await assertFails(deleteDoc(doc(newcomer(), "properties/p1")));
    const db = member();
    const batch = writeBatch(db);
    batch.delete(doc(db, "assessments/a1"));
    batch.delete(doc(db, "properties/p1"));
    await assertSucceeds(batch.commit());
  });

  it("견적이 나왔거나 상담에 연결된 진단은 주인도 지우지 못한다", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "assessments/saved1"), {
        uid: "alice",
        status: "saved",
        latestSnapshotId: "s1",
      });
      await setDoc(doc(db, "assessments/draft-linked"), {
        uid: "alice",
        status: "draft",
        lastConsultId: "c1",
      });
    });
    await assertFails(deleteDoc(doc(member(), "assessments/saved1")));
    await assertFails(deleteDoc(doc(member(), "assessments/draft-linked")));
  });

  it("사진 기록은 진단 주인만 만들고, 사진 권한 없는 운영팀은 못 읽는다", async () => {
    const photo = {
      part: "front",
      storagePath: "users/alice/assessments/a1/photos/ph1.jpg",
      exifStripped: true,
      consentModelUse: false,
      deleteAfter: null,
      width: 1600,
      height: 1200,
      size: 300000,
      createdAt: serverTimestamp(),
    };
    await assertSucceeds(
      setDoc(doc(member(), "assessments/a1/photos/ph1"), photo),
    );
    await assertFails(
      setDoc(doc(newcomer(), "assessments/a1/photos/ph2"), photo),
    );
    await assertFails(
      setDoc(doc(member(), "assessments/a1/photos/ph3"), {
        ...photo,
        exifStripped: false,
      }),
    );
    await assertFails(getDoc(doc(staff(), "assessments/a1/photos/ph1")));
    await assertSucceeds(getDoc(doc(admin(), "assessments/a1/photos/ph1")));
  });
});

describe("snapshots (계산 스냅샷)", () => {
  const snapshot = {
    inputs: {},
    options: { module: "B", demolition: false },
    result: {},
    priceVersion: "v2026.10-1",
    assumptionVersion: "v0.3",
    formulaVersion: "v1.0",
    inputsKey: "abcd1234",
    reason: "view",
    parentSnapshotId: null,
    createdBy: "alice",
    createdAt: serverTimestamp(),
  };

  it("스냅샷을 만들며 진단을 saved로 바꾸고, 스냅샷은 고칠 수 없다", async () => {
    const db = member();
    const batch = writeBatch(db);
    batch.set(doc(db, "assessments/a1/snapshots/s1"), snapshot);
    batch.update(doc(db, "assessments/a1"), {
      latestSnapshotId: "s1",
      latestInputsKey: "abcd1234",
      status: "saved",
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
    await assertFails(
      updateDoc(doc(db, "assessments/a1/snapshots/s1"), { reason: "save" }),
    );
    await assertFails(deleteDoc(doc(db, "assessments/a1/snapshots/s1")));
  });

  it("없는 스냅샷을 연결하거나 consult로 바꾸지 못한다", async () => {
    const ref = doc(member(), "assessments/a1");
    await assertFails(
      updateDoc(ref, {
        latestSnapshotId: "nope",
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(ref, { status: "consult", updatedAt: serverTimestamp() }),
    );
  });

  it("다른 사람 진단에는 스냅샷을 만들 수 없다", async () => {
    await assertFails(
      setDoc(doc(newcomer(), "assessments/a1/snapshots/s2"), {
        ...snapshot,
        createdBy: "bob",
      }),
    );
  });
});

describe("진단 검수 (ADM-03, 11.4)", () => {
  const reviewer = (mfa = true) =>
    env
      .authenticatedContext("seokwon", {
        role: "staff",
        ...(mfa ? MFA : {}),
        photoAccess: "none",
        consultAccess: "none",
        perms: ["canReviewDiagnosis"],
      })
      .firestore();

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "assessments/a1/snapshots/s1"), { reason: "view" });
      await setDoc(doc(db, "assessments/a1/photos/ph1"), { part: "roof" });
    });
  });

  it("진단 보정 권한자는 진단·스냅샷을 읽는다 (사진은 사진 권한대로)", async () => {
    await assertSucceeds(getDoc(doc(reviewer(), "assessments/a1")));
    await assertSucceeds(
      getDoc(doc(reviewer(), "assessments/a1/snapshots/s1")),
    );
    await assertFails(getDoc(doc(reviewer(), "assessments/a1/photos/ph1")));
  });

  it("2단계 인증 없이는 못 읽고, 권한 없는 운영팀도 못 읽는다", async () => {
    await assertFails(getDoc(doc(reviewer(false), "assessments/a1")));
    await assertFails(getDoc(doc(newcomer(), "assessments/a1/snapshots/s1")));
  });

  it("검수 스냅샷·검수 기록은 화면에서 직접 쓰지 못한다 (서버 함수만)", async () => {
    await assertFails(
      setDoc(doc(reviewer(), "assessments/a1/snapshots/r1"), {
        reason: "review",
        parentSnapshotId: "s1",
        createdBy: "seokwon",
        createdAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(reviewer(), "assessments/a1"), {
        review: { status: "corrected" },
      }),
    );
    await assertFails(
      updateDoc(doc(member(), "assessments/a1"), {
        review: { status: "corrected" },
      }),
    );
  });
});

describe("실제 공사비·기준 진단 (CON-07, 11.5)", () => {
  const seokwon = () =>
    env
      .authenticatedContext("seokwon", {
        role: "staff",
        ...MFA,
        photoAccess: "all",
        consultAccess: "assigned",
        perms: ["canReviewCosts"],
      })
      .firestore();
  const cost = (uid: string) => ({
    process: "roof",
    material: "기와",
    amount: 7200000,
    days: 7,
    note: "",
    evidence: [],
    status: "pending",
    enteredBy: uid,
    enteredByName: null,
    enteredAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    rejectReason: null,
  });
  const review = (uid: string, status: string, reason: string | null) => ({
    status,
    reviewedBy: uid,
    reviewedByName: null,
    reviewedAt: serverTimestamp(),
    rejectReason: reason,
  });

  it("공사비 검수 권한자만 입력하고 읽는다", async () => {
    await assertSucceeds(setDoc(doc(seokwon(), "branches/b1/costs/c1"), cost("seokwon")));
    await assertSucceeds(getDoc(doc(admin(), "branches/b1/costs/c1")));
    await assertFails(getDoc(doc(staff(), "branches/b1/costs/c1")));
    await assertFails(setDoc(doc(staff(), "branches/b1/costs/c2"), cost("juyeon")));
    await assertFails(
      setDoc(doc(seokwon(), "branches/b1/costs/c3"), { ...cost("seokwon"), status: "approved" }),
    );
    await assertFails(
      setDoc(doc(seokwon(), "branches/b1/costs/c4"), { ...cost("seokwon"), process: "pool" }),
    );
  });

  it("본인이 입력한 건은 검수하지 못하고, 다른 사람이 검수한다. 반려는 사유 필수", async () => {
    await assertSucceeds(setDoc(doc(seokwon(), "branches/b1/costs/c1"), cost("seokwon")));
    await assertFails(
      updateDoc(doc(seokwon(), "branches/b1/costs/c1"), review("seokwon", "approved", null)),
    );
    await assertFails(
      updateDoc(doc(admin(), "branches/b1/costs/c1"), review("pm", "rejected", null)),
    );
    await assertSucceeds(
      updateDoc(doc(admin(), "branches/b1/costs/c1"), review("pm", "rejected", "증빙 부족")),
    );
    // 반려된 건은 본인이 고쳐 다시 검수 대기로
    await assertSucceeds(
      updateDoc(doc(seokwon(), "branches/b1/costs/c1"), {
        amount: 7000000,
        status: "pending",
        rejectReason: null,
        reviewedBy: null,
        reviewedByName: null,
        reviewedAt: null,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(admin(), "branches/b1/costs/c1"), review("pm", "approved", null)),
    );
    // 검수 완료 건은 고치거나 지우지 못한다
    await assertFails(
      updateDoc(doc(seokwon(), "branches/b1/costs/c1"), {
        amount: 1,
        status: "pending",
        rejectReason: null,
        reviewedBy: null,
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(deleteDoc(doc(seokwon(), "branches/b1/costs/c1")));
  });

  it("관리자는 본인이 입력한 건도 검수한다 (12/6), 운영팀은 본인 건 검수 불가", async () => {
    await assertSucceeds(setDoc(doc(admin(), "branches/b1/costs/c6"), cost("pm")));
    await assertSucceeds(
      updateDoc(doc(admin(), "branches/b1/costs/c6"), review("pm", "approved", null)),
    );
    await assertSucceeds(setDoc(doc(seokwon(), "branches/b1/costs/c7"), cost("seokwon")));
    await assertFails(
      updateDoc(doc(seokwon(), "branches/b1/costs/c7"), review("seokwon", "approved", null)),
    );
  });

  it("검수 대기 건은 입력한 본인이 지운다", async () => {
    await assertSucceeds(setDoc(doc(admin(), "branches/b1/costs/c5"), cost("pm")));
    await assertFails(deleteDoc(doc(seokwon(), "branches/b1/costs/c5")));
    await assertSucceeds(deleteDoc(doc(admin(), "branches/b1/costs/c5")));
  });

  it("기준 진단은 실제 있는 스냅샷만 연결한다", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "assessments/a1/snapshots/s1"), { reason: "view" });
    });
    const base = (sid: string) => ({
      assessmentId: "a1",
      snapshotId: sid,
      kind: "auto",
      address: null,
      setBy: "seokwon",
      setByName: null,
      setAt: serverTimestamp(),
    });
    await assertSucceeds(setDoc(doc(seokwon(), "costBaselines/b1"), base("s1")));
    await assertFails(setDoc(doc(seokwon(), "costBaselines/b1"), base("nope")));
    await assertFails(getDoc(doc(staff(), "costBaselines/b1")));
  });
});

describe("현장진단 결과 consultations/{id}/inspection (CON-03, 11.5)", () => {
  const seokwon = () =>
    env
      .authenticatedContext("seokwon", {
        role: "staff",
        ...MFA,
        photoAccess: "all",
        consultAccess: "assigned",
        perms: ["canReviewCosts"],
      })
      .firestore();
  const wonil = () =>
    env
      .authenticatedContext("wonil", {
        role: "staff",
        ...MFA,
        photoAccess: "assigned",
        consultAccess: "all",
        perms: ["canEditAssumptions"],
      })
      .firestore();
  const ins = (uid: string) => ({
    inspectedOn: "2026-11-30",
    inspectorName: "석원",
    measured: { floorArea: 72, floors: 1, structure: "조적조(벽돌)", roofMaterial: "기와", slate: false },
    risks: { crack: "none", tilt: "none", roofCollapse: "none" },
    processes: { roof: { grade: "full", amount: 8000000, note: "" } },
    days: 30,
    summary: "",
    photos: [],
    baseAssessmentId: "a1",
    baseSnapshotId: "s1",
    updatedBy: uid,
    updatedByName: null,
    updatedAt: serverTimestamp(),
  });

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "consultations/k1"), { uid: "alice", assigneeUid: "seokwon" });
      await setDoc(doc(ctx.firestore(), "consultations/k2"), { uid: "alice", assigneeUid: null });
    });
  });

  it("담당으로 배정된 공사비 검수 권한자가 쓰고, 상담 담당자는 읽는다", async () => {
    await assertSucceeds(setDoc(doc(seokwon(), "consultations/k1/inspection/current"), ins("seokwon")));
    await assertSucceeds(getDoc(doc(wonil(), "consultations/k1/inspection/current")));
    await assertFails(setDoc(doc(wonil(), "consultations/k1/inspection/current"), ins("wonil")));
    await assertFails(getDoc(doc(member(), "consultations/k1/inspection/current")));
  });

  it("배정되지 않은 상담·다른 문서 이름·필수 칸 누락은 막는다", async () => {
    await assertFails(setDoc(doc(seokwon(), "consultations/k2/inspection/current"), ins("seokwon")));
    await assertSucceeds(setDoc(doc(admin(), "consultations/k2/inspection/current"), ins("pm")));
    await assertFails(setDoc(doc(admin(), "consultations/k2/inspection/other"), ins("pm")));
    await assertFails(
      setDoc(doc(admin(), "consultations/k2/inspection/current"), { ...ins("pm"), inspectorName: "" }),
    );
  });
});

describe("consultations (상담)", () => {
  const consult = (uid: string, assessmentId: string | null = null) => ({
    uid,
    type: "inspection",
    assessmentId,
    snapshotId: null,
    applicantName: "앨리스",
    phone: "010-1234-5678",
    ownership: "self",
    preferredDate: null,
    memo: "",
    phoneRequested: false,
    status: "received",
    assigneeUid: null,
    assigneeName: null,
    proxyEnteredBy: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  it("회원은 본인 진단에 상담을 신청하며 진단을 consult로 바꾼다", async () => {
    const db = member();
    const batch = writeBatch(db);
    batch.set(doc(db, "consultations/c1"), consult("alice", "a1"));
    batch.update(doc(db, "assessments/a1"), {
      status: "consult",
      lastConsultId: "c1",
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
    await assertSucceeds(getDoc(doc(db, "consultations/c1")));
  });

  it("남의 진단에 연결하거나 접수 외 상태로 만들 수 없다", async () => {
    await assertFails(
      setDoc(doc(newcomer(), "consultations/c2"), consult("bob", "a1")),
    );
    await assertFails(
      setDoc(doc(member(), "consultations/c3"), {
        ...consult("alice"),
        status: "contracted",
      }),
    );
  });

  it("회원은 상담을 고칠 수 없고, 전체 상담 권한 운영팀은 읽는다", async () => {
    await assertSucceeds(
      setDoc(doc(member(), "consultations/c4"), consult("alice")),
    );
    await assertFails(
      updateDoc(doc(member(), "consultations/c4"), { status: "contacted" }),
    );
    await assertSucceeds(getDoc(doc(staff(), "consultations/c4")));
    await assertFails(getDoc(doc(newcomer(), "consultations/c4")));
  });

  it("이메일로도 답변 받기: 요청하면 올바른 주소가 있어야 한다 (12/15)", async () => {
    await assertSucceeds(
      setDoc(doc(member(), "consultations/e1"), {
        ...consult("alice"),
        emailRequested: true,
        email: "alice@example.com",
      }),
    );
    await assertSucceeds(
      setDoc(doc(member(), "consultations/e2"), {
        ...consult("alice"),
        emailRequested: false,
        email: null,
      }),
    );
    await assertFails(
      setDoc(doc(member(), "consultations/e3"), {
        ...consult("alice"),
        emailRequested: true,
        email: null,
      }),
    );
    await assertFails(
      setDoc(doc(member(), "consultations/e4"), {
        ...consult("alice"),
        emailRequested: true,
        email: "not-an-email",
      }),
    );
    await assertFails(
      setDoc(doc(member(), "consultations/e5"), {
        ...consult("alice"),
        emailRequested: "yes",
        email: "alice@example.com",
      }),
    );
  });
});

describe("siteContent (D7 인허가·D9 촬영 가이드 문구, 10/15)", () => {
  const permits = (uid: string) => ({
    general: [{ id: "g1", title: "민박 신고", nextAction: "문의", agency: "" }],
    conditional: {},
    updatedBy: uid,
    updatedByName: null,
    updatedAt: serverTimestamp(),
  });
  const guides = (uid: string) => ({
    guides: { front: "집 전체가 나오게" },
    updatedBy: uid,
    updatedByName: null,
    updatedAt: serverTimestamp(),
  });
  const wonil = () =>
    env
      .authenticatedContext("wonil", {
        role: "staff",
        ...MFA,
        perms: ["canEditAssumptions"],
      })
      .firestore();
  const haesoon = () =>
    env
      .authenticatedContext("haesoon", {
        role: "staff",
        ...MFA,
        perms: ["canEditContent"],
      })
      .firestore();

  it("누구나 읽고, 인허가는 가정값·콘텐츠 권한, 촬영 가이드는 콘텐츠 권한만 쓴다", async () => {
    await assertSucceeds(getDoc(doc(anonymous(), "siteContent/permits")));
    await assertSucceeds(
      setDoc(doc(wonil(), "siteContent/permits"), permits("wonil")),
    );
    await assertSucceeds(
      setDoc(doc(haesoon(), "siteContent/permits"), permits("haesoon")),
    );
    await assertSucceeds(
      setDoc(doc(haesoon(), "siteContent/photoGuides"), guides("haesoon")),
    );
    await assertSucceeds(
      setDoc(doc(admin(), "siteContent/photoGuides"), guides("pm")),
    );
    await assertFails(
      setDoc(doc(wonil(), "siteContent/photoGuides"), guides("wonil")),
    );
    await assertFails(
      setDoc(doc(member(), "siteContent/permits"), permits("alice")),
    );
  });

  it("홈 첫 화면 사진(home)은 콘텐츠 편집 권한자만 바꾼다", async () => {
    const home = (uid: string) => ({
      hero: {
        url: "https://example.com/a.jpg",
        caption: "거실",
        label: "1호점",
        branchId: "onkiro-1",
      },
      updatedBy: uid,
      updatedByName: null,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(getDoc(doc(anonymous(), "siteContent/home")));
    await assertSucceeds(
      setDoc(doc(haesoon(), "siteContent/home"), home("haesoon")),
    );
    await assertSucceeds(setDoc(doc(admin(), "siteContent/home"), home("pm")));
    await assertFails(setDoc(doc(wonil(), "siteContent/home"), home("wonil")));
    await assertFails(setDoc(doc(member(), "siteContent/home"), home("alice")));
    await assertFails(
      setDoc(doc(admin(), "siteContent/home"), {
        ...home("pm"),
        hero: { url: "" },
      }),
    );
  });

  it("시행 예정 법 개정 참고(lawChange)는 인허가 문구와 같은 권한, 형식을 지킨다", async () => {
    const law = (uid: string) => ({
      enabled: true,
      title: "2027년 10월 시행 예정",
      note: "참고",
      items: [{ title: "빈집재생민박", body: "요약" }],
      updatedBy: uid,
      updatedByName: null,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(getDoc(doc(anonymous(), "siteContent/lawChange")));
    await assertSucceeds(
      setDoc(doc(wonil(), "siteContent/lawChange"), law("wonil")),
    );
    await assertSucceeds(
      setDoc(doc(haesoon(), "siteContent/lawChange"), law("haesoon")),
    );
    await assertFails(
      setDoc(doc(member(), "siteContent/lawChange"), law("alice")),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/lawChange"), {
        ...law("pm"),
        title: "가".repeat(81),
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/lawChange"), {
        ...law("pm"),
        items: Array.from({ length: 9 }, () => ({ title: "t", body: "b" })),
      }),
    );
  });

  it("사회적 가치(socialValue)는 누구나 읽고, 인허가 문구와 같은 권한이 형식대로 고친다 (11/26)", async () => {
    const sv = (uid: string) => ({
      enabled: true,
      designation: "2026년 11월 18일 예비사회적기업 지정",
      mission: "빈집을 다시 머무는 집으로",
      vision: "자립형 로컬재생 플랫폼",
      strategyTitle: "BOT·N",
      strategy: [{ tag: "BUILD", title: "발굴", body: "" }],
      goalsTitle: "2035",
      goals: [{ value: "50채", label: "빈집 재생" }],
      items: [{ title: "빈집 재생", body: "요약" }],
      activities: [
        { title: "교육", date: "2026. 8. 28.", body: "", photos: [] },
      ],
      updatedBy: uid,
      updatedByName: null,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(getDoc(doc(anonymous(), "siteContent/socialValue")));
    await assertSucceeds(
      setDoc(doc(wonil(), "siteContent/socialValue"), sv("wonil")),
    );
    await assertSucceeds(
      setDoc(doc(haesoon(), "siteContent/socialValue"), sv("haesoon")),
    );
    await assertFails(
      setDoc(doc(member(), "siteContent/socialValue"), sv("alice")),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/socialValue"), {
        ...sv("pm"),
        mission: "",
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/socialValue"), {
        ...sv("pm"),
        extra: "x",
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/socialValue"), {
        ...sv("pm"),
        items: Array.from({ length: 9 }, () => ({ title: "t", body: "b" })),
      }),
    );
    // 언론 보도 (12/1): 목록 8개까지
    await assertSucceeds(
      setDoc(doc(admin(), "siteContent/socialValue"), {
        ...sv("pm"),
        press: [{ title: "t", outlet: "o", date: "", url: "https://x.kr" }],
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/socialValue"), {
        ...sv("pm"),
        press: "https://x.kr",
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/socialValue"), {
        ...sv("pm"),
        press: Array.from({ length: 9 }, () => ({ title: "t", url: "https://x.kr" })),
      }),
    );
  });

  it("약관·처리방침·사업자 정보(terms·privacy·company)는 누구나 읽고, 인허가 문구와 같은 권한이 형식대로 고친다", async () => {
    const legal = (uid: string) => ({
      effectiveDate: "2026년 11월 4일",
      body: "# 제1조\n본문",
      updatedBy: uid,
      updatedByName: null,
      updatedAt: serverTimestamp(),
    });
    const company = (uid: string) => ({
      operator: "온기로 팀",
      ceo: "장상민",
      bizNumber: "",
      mailOrderNumber: "",
      address: "",
      phone: "010-0000-0000",
      email: "",
      privacyOfficer: "장상민",
      privacyContact: "010-0000-0000",
      copyright: "© 2026 온기로",
      updatedBy: uid,
      updatedByName: null,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(getDoc(doc(anonymous(), "siteContent/privacy")));
    await assertSucceeds(getDoc(doc(anonymous(), "siteContent/company")));
    await assertSucceeds(
      setDoc(doc(wonil(), "siteContent/privacy"), legal("wonil")),
    );
    await assertSucceeds(
      setDoc(doc(haesoon(), "siteContent/terms"), legal("haesoon")),
    );
    await assertSucceeds(
      setDoc(doc(admin(), "siteContent/company"), company("pm")),
    );
    await assertFails(
      setDoc(doc(member(), "siteContent/terms"), legal("alice")),
    );
    await assertFails(
      setDoc(doc(member(), "siteContent/company"), company("alice")),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/terms"), { ...legal("pm"), body: "" }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/privacy"), {
        ...legal("pm"),
        body: "가".repeat(20001),
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/company"), {
        ...company("pm"),
        extra: "x",
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "siteContent/company"), {
        ...company("pm"),
        phone: 1,
      }),
    );
    await assertFails(deleteDoc(doc(admin(), "siteContent/privacy")));
  });

  it("정해진 문서·필드만, 작성자 위장·삭제 금지", async () => {
    await assertFails(setDoc(doc(admin(), "siteContent/home"), guides("pm")));
    await assertFails(
      setDoc(doc(admin(), "siteContent/permits"), {
        ...permits("pm"),
        extra: 1,
      }),
    );
    await assertFails(
      setDoc(doc(wonil(), "siteContent/permits"), permits("pm")),
    );
    await assertFails(deleteDoc(doc(admin(), "siteContent/permits")));
  });
});

describe("branches", () => {
  const branch = (uid: string) => ({
    name: "1호점",
    content: { headline: "감나무집" },
    airbnbUrl: null,
    naverUrl: null,
    updatedBy: uid,
    updatedByName: null,
    updatedAt: serverTimestamp(),
  });

  it("숙소 상세는 누구나 읽고, 콘텐츠 편집 권한자만 쓴다", async () => {
    await assertSucceeds(getDoc(doc(anonymous(), "branches/b1")));
    await assertSucceeds(
      setDoc(doc(admin(), "branches/hongseong-1"), branch("pm")),
    );
    const editor = env
      .authenticatedContext("haesoon", {
        role: "staff",
        ...MFA,
        perms: ["canEditContent"],
      })
      .firestore();
    await assertSucceeds(
      setDoc(doc(editor, "branches/hongseong-2"), branch("haesoon")),
    );
    await assertFails(
      setDoc(doc(staff(), "branches/hongseong-3"), branch("juyeon")),
    );
    await assertFails(
      setDoc(doc(member(), "branches/hongseong-4"), branch("alice")),
    );
  });

  it("숙소 id 형식과 필드를 검사하고, 삭제는 막는다", async () => {
    await assertFails(
      setDoc(doc(admin(), "branches/Hong Seong"), branch("pm")),
    );
    await assertFails(
      setDoc(doc(admin(), "branches/b2"), { ...branch("pm"), price: 1 }),
    );
    await assertFails(deleteDoc(doc(admin(), "branches/b1")));
  });

  it("지점 실적 하위 컬렉션은 막혀 있다", async () => {
    await assertFails(
      getDoc(doc(anonymous(), "branches/b1/dailyRecords/2026-10-10")),
    );
  });
});

describe("reservations·bookingCalendars (예약 신청, STY-06)", () => {
  const haesoon = () =>
    env
      .authenticatedContext("haesoon", {
        role: "staff",
        ...MFA,
        perms: ["canEditContent"],
      })
      .firestore();
  const calendar = (uid: string) => ({
    blocked: ["2026-11-07"],
    updatedBy: uid,
    updatedAt: serverTimestamp(),
  });

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "reservations/r1"), {
        uid: "alice",
        branchId: "onkiro-1",
        status: "requested",
      });
      await setDoc(doc(db, "reservations/r1/events/e1"), { kind: "status" });
      await setDoc(doc(db, "bookingCalendars/onkiro-1"), {
        blocked: [],
        booked: ["2026-11-01"],
      });
    });
  });

  it("예약은 본인과 예약 관리 권한(관리자·콘텐츠 편집)만 읽는다", async () => {
    await assertSucceeds(getDoc(doc(member(), "reservations/r1")));
    await assertSucceeds(getDoc(doc(haesoon(), "reservations/r1")));
    await assertSucceeds(getDoc(doc(admin(), "reservations/r1")));
    await assertFails(getDoc(doc(staff(), "reservations/r1")));
    await assertFails(getDoc(doc(newcomer(), "reservations/r1")));
    await assertFails(getDoc(doc(anonymous(), "reservations/r1")));
    await assertSucceeds(getDoc(doc(haesoon(), "reservations/r1/events/e1")));
    await assertFails(getDoc(doc(member(), "reservations/r1/events/e1")));
  });

  it("채널 연동 자료는 예약 관리 권한만 읽고 아무도 직접 쓰지 못한다", async () => {
    for (const path of [
      "channelFeeds/onkiro-1",
      "channelBookings/b1",
      "channelEvents/e1",
    ]) {
      await env.withSecurityRulesDisabled((ctx) =>
        setDoc(doc(ctx.firestore(), path), { branchId: "onkiro-1" }),
      );
      await assertSucceeds(getDoc(doc(haesoon(), path)));
      await assertSucceeds(getDoc(doc(admin(), path)));
      await assertFails(getDoc(doc(staff(), path)));
      await assertFails(getDoc(doc(member(), path)));
      await assertFails(getDoc(doc(anonymous(), path)));
      await assertFails(updateDoc(doc(admin(), path), { branchId: "x" }));
      await assertFails(deleteDoc(doc(admin(), path)));
    }
    // 채널 예약의 밤(external)도 화면에서 고치지 못한다
    await assertFails(
      updateDoc(doc(admin(), "bookingCalendars/onkiro-1"), {
        ...calendar("pm"),
        external: [],
      }),
    );
  });

  it("예약은 화면에서 직접 만들거나 고치지 못한다(서버 함수만)", async () => {
    await assertFails(
      setDoc(doc(member(), "reservations/r2"), {
        uid: "alice",
        status: "confirmed",
      }),
    );
    await assertFails(
      updateDoc(doc(member(), "reservations/r1"), { status: "cancelled" }),
    );
    await assertFails(
      updateDoc(doc(admin(), "reservations/r1"), { status: "confirmed" }),
    );
  });

  it("달력은 누구나 읽고, 막은 날짜(blocked)만 콘텐츠 편집 권한자가 고친다", async () => {
    await assertSucceeds(getDoc(doc(anonymous(), "bookingCalendars/onkiro-1")));
    await assertSucceeds(
      updateDoc(
        doc(haesoon(), "bookingCalendars/onkiro-1"),
        calendar("haesoon"),
      ),
    );
    await assertSucceeds(
      setDoc(doc(admin(), "bookingCalendars/onkiro-2"), calendar("pm")),
    );
    await assertFails(
      updateDoc(doc(staff(), "bookingCalendars/onkiro-1"), calendar("juyeon")),
    );
    await assertFails(
      updateDoc(doc(member(), "bookingCalendars/onkiro-1"), calendar("alice")),
    );
  });

  it("확정 예약의 밤(booked)은 화면에서 못 바꾸고, 작성자 위장·삭제 금지", async () => {
    await assertFails(
      updateDoc(doc(admin(), "bookingCalendars/onkiro-1"), {
        ...calendar("pm"),
        booked: [],
      }),
    );
    await assertFails(
      updateDoc(doc(haesoon(), "bookingCalendars/onkiro-1"), calendar("pm")),
    );
    await assertFails(deleteDoc(doc(admin(), "bookingCalendars/onkiro-1")));
  });
});

describe("permitKnowledge (AI 인허가 안내 자료, 10/26)", () => {
  const kdoc = (uid: string, extra: Record<string, unknown> = {}) => ({
    title: "농어촌민박사업이란",
    source: "농어촌정비법",
    url: null,
    body: "연면적 230㎡ 미만 단독주택",
    tags: ["민박"],
    reviewed: false,
    updatedBy: uid,
    updatedByName: null,
    updatedAt: serverTimestamp(),
    ...extra,
  });
  const wonil = () =>
    env
      .authenticatedContext("wonil", {
        role: "staff",
        ...MFA,
        perms: ["canEditAssumptions"],
      })
      .firestore();

  it("가정값·콘텐츠 권한자가 쓰고, 운영팀만 읽는다", async () => {
    await assertSucceeds(
      setDoc(doc(wonil(), "permitKnowledge/K01"), kdoc("wonil")),
    );
    await assertSucceeds(getDoc(doc(staff(), "permitKnowledge/K01")));
    await assertFails(getDoc(doc(member(), "permitKnowledge/K01")));
    await assertFails(getDoc(doc(anonymous(), "permitKnowledge/K01")));
    // 콘텐츠·가정값 권한이 없는 운영팀은 못 쓴다
    await assertFails(
      setDoc(doc(staff(), "permitKnowledge/K02"), kdoc("juyeon")),
    );
    await assertFails(
      setDoc(doc(member(), "permitKnowledge/K02"), kdoc("alice")),
    );
    await assertSucceeds(deleteDoc(doc(wonil(), "permitKnowledge/K01")));
  });

  it("형식이 틀리면 거부", async () => {
    await assertFails(
      setDoc(doc(wonil(), "permitKnowledge/K03"), kdoc("wonil", { body: "" })),
    );
    await assertFails(
      setDoc(doc(wonil(), "permitKnowledge/K03"), kdoc("wonil", { extra: 1 })),
    );
    await assertFails(setDoc(doc(wonil(), "permitKnowledge/K03"), kdoc("pm")));
    await assertFails(
      setDoc(doc(wonil(), "permitKnowledge/bad id"), kdoc("wonil")),
    );
  });
});

describe("feedback (사용자 피드백, 10/26)", () => {
  const fb = (uid: string | null, extra: Record<string, unknown> = {}) => ({
    testerType: "owner",
    rating: 4,
    trust: null,
    good: "사진만으로 금액이 나와 좋았다",
    improve: "",
    page: "/diagnose",
    uid,
    status: "new",
    createdAt: serverTimestamp(),
    ...extra,
  });

  it("비로그인·회원 누구나 보내고, 운영팀만 읽는다", async () => {
    await assertSucceeds(setDoc(doc(anonymous(), "feedback/f1"), fb(null)));
    await assertSucceeds(setDoc(doc(member(), "feedback/f2"), fb("alice")));
    await assertSucceeds(getDoc(doc(staff(), "feedback/f1")));
    await assertFails(getDoc(doc(member(), "feedback/f2")));
    await assertFails(getDoc(doc(anonymous(), "feedback/f1")));
  });

  it("다른 사람 uid·개인정보 필드·범위 밖 점수·처리 상태 지정은 거부", async () => {
    await assertFails(setDoc(doc(anonymous(), "feedback/f3"), fb("alice")));
    await assertFails(setDoc(doc(member(), "feedback/f3"), fb(null)));
    await assertFails(
      setDoc(doc(anonymous(), "feedback/f3"), fb(null, { phone: "010" })),
    );
    await assertFails(
      setDoc(doc(anonymous(), "feedback/f3"), fb(null, { rating: 6 })),
    );
    await assertFails(
      setDoc(doc(anonymous(), "feedback/f3"), fb(null, { status: "done" })),
    );
  });

  it("운영팀은 처리 상태·메모만 바꾸고, 회원은 못 바꾼다", async () => {
    await env.withSecurityRulesDisabled((ctx) =>
      setDoc(doc(ctx.firestore(), "feedback/f9"), fb(null)),
    );
    await assertSucceeds(
      updateDoc(doc(staff(), "feedback/f9"), {
        status: "done",
        note: "글씨 크기 키움",
        handledBy: "juyeon",
        handledByName: "주연",
        handledAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(staff(), "feedback/f9"), {
        rating: 5,
        handledBy: "juyeon",
        handledAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(member(), "feedback/f9"), {
        status: "done",
        handledBy: "alice",
        handledAt: serverTimestamp(),
      }),
    );
    await assertFails(deleteDoc(doc(staff(), "feedback/f9")));
    await assertSucceeds(deleteDoc(doc(admin(), "feedback/f9")));
  });
});

describe("지점 실적 dailyRecords·monthlyCosts·recordLog (DAT-01, 12/6)", () => {
  // staff() = 주연: canEnterBranchRecords만, 사진·검수 권한 없음
  const noPerm = () =>
    env
      .authenticatedContext("seokwon", { role: "staff", ...MFA, perms: ["canReviewCosts"] })
      .firestore();
  const day = (uid: string, extra: Record<string, unknown> = {}) => ({
    date: "2026-11-03",
    sold: true,
    netRevenue: 125000,
    unavailable: false,
    reason: null,
    note: "",
    source: "airbnb",
    bookingRef: "HMABC123",
    updatedBy: uid,
    updatedByName: null,
    updatedAt: serverTimestamp(),
    ...extra,
  });
  const P = "branches/b1/dailyRecords/2026-11-03";

  it("실적 입력 권한자·관리자만 읽고 쓴다", async () => {
    await assertSucceeds(setDoc(doc(staff(), P), day("juyeon")));
    await assertSucceeds(setDoc(doc(admin(), P), day("pm")));
    await assertSucceeds(getDoc(doc(staff(), P)));
    await assertFails(getDoc(doc(noPerm(), P)));
    await assertFails(getDoc(doc(member(), P)));
    await assertFails(setDoc(doc(noPerm(), P), day("seokwon")));
    await assertSucceeds(deleteDoc(doc(admin(), P)));
  });

  it("판매+판매 불가·판매 안 한 날 순매출·사유 누락·소수·날짜 불일치·게스트 칸은 거부", async () => {
    const db = admin();
    await assertFails(setDoc(doc(db, P), day("pm", { unavailable: true, reason: "owner" })));
    await assertFails(setDoc(doc(db, P), day("pm", { sold: false })));
    await assertFails(
      setDoc(doc(db, P), day("pm", { sold: false, netRevenue: 0, unavailable: true })),
    );
    await assertFails(setDoc(doc(db, P), day("pm", { reason: "owner" })));
    await assertFails(setDoc(doc(db, P), day("pm", { netRevenue: 1.5 })));
    await assertFails(setDoc(doc(db, P), day("pm", { date: "2026-11-04" })));
    await assertFails(setDoc(doc(db, P), day("pm", { guestName: "홍길동" })));
    await assertFails(setDoc(doc(db, P), day("pm", { source: "naver" })));
    await assertSucceeds(
      setDoc(
        doc(db, P),
        day("pm", {
          sold: false,
          netRevenue: 0,
          unavailable: true,
          reason: "maintenance",
          source: "manual",
          bookingRef: null,
        }),
      ),
    );
    // 운영 전·휴업 (12/7)
    await assertSucceeds(
      setDoc(
        doc(db, "branches/b1/dailyRecords/2026-10-01"),
        day("pm", {
          date: "2026-10-01",
          sold: false,
          netRevenue: 0,
          unavailable: true,
          reason: "closed",
          source: "manual",
          bookingRef: null,
        }),
      ),
    );
    await assertFails(
      setDoc(
        doc(db, "branches/b1/dailyRecords/2026-10-02"),
        day("pm", {
          date: "2026-10-02",
          sold: false,
          netRevenue: 0,
          unavailable: true,
          reason: "vacation",
          source: "manual",
          bookingRef: null,
        }),
      ),
    );
  });

  it("월 운영비: 형식대로, 30개까지", async () => {
    const costs = (items: unknown[]) => ({
      month: "2026-11",
      items,
      updatedBy: "pm",
      updatedByName: null,
      updatedAt: serverTimestamp(),
    });
    const M = "branches/b1/monthlyCosts/2026-11";
    await assertSucceeds(
      setDoc(doc(admin(), M), costs([{ name: "관리비", amount: 100000, kind: "fixed" }])),
    );
    await assertFails(getDoc(doc(noPerm(), M)));
    await assertFails(setDoc(doc(admin(), "branches/b1/monthlyCosts/2026-13"), costs([])));
    await assertFails(
      setDoc(doc(admin(), M), costs(Array.from({ length: 31 }, () => ({}))) ),
    );
  });

  it("수정 이력은 추가만 한다", async () => {
    const log = {
      kind: "daily",
      key: "2026-11-03",
      action: "set",
      before: null,
      after: { sold: true, netRevenue: 125000 },
      by: "pm",
      byName: "PM",
      at: serverTimestamp(),
    };
    await assertSucceeds(setDoc(doc(admin(), "branches/b1/recordLog/l1"), log));
    await assertFails(setDoc(doc(admin(), "branches/b1/recordLog/l2"), { ...log, by: "other" }));
    await assertFails(updateDoc(doc(admin(), "branches/b1/recordLog/l1"), { key: "x" }));
    await assertFails(deleteDoc(doc(admin(), "branches/b1/recordLog/l1")));
    await assertFails(getDoc(doc(noPerm(), "branches/b1/recordLog/l1")));
  });
});

describe("vacantHouses·villageHeads (빈집 목록, 12/1)", () => {
  const adminNoMfa = () =>
    env.authenticatedContext("pm", { role: "admin", ...NO_MFA }).firestore();
  const house = (extra: Record<string, unknown> = {}) => ({
    address: "홍성군 홍성읍 가나길 200",
    addressRoad: null,
    addressJibun: null,
    pnu: null,
    lat: null,
    lng: null,
    manageNo: "홍성군-3",
    ri: "가나리",
    village: "가나1구",
    status: "new",
    memo: null,
    link: "https://example.com/a",
    photo: null,
    createdBy: "pm",
    createdAt: serverTimestamp(),
    updatedBy: "pm",
    updatedByName: "PM",
    updatedAt: serverTimestamp(),
    ...extra,
  });
  const head = (extra: Record<string, unknown> = {}) => ({
    unit: "가나1구",
    name: "홍길동",
    phone: "010-0000-0001",
    memo: null,
    createdBy: "pm",
    createdAt: serverTimestamp(),
    updatedBy: "pm",
    updatedByName: "PM",
    updatedAt: serverTimestamp(),
    ...extra,
  });

  it("관리자(2단계 인증)만 만들고 읽는다 — 운영팀·회원·2단계 없는 관리자는 못 본다", async () => {
    await assertSucceeds(setDoc(doc(admin(), "vacantHouses/h1"), house()));
    await assertSucceeds(setDoc(doc(admin(), "villageHeads/가나1구"), head()));
    await assertSucceeds(getDoc(doc(admin(), "vacantHouses/h1")));
    await assertSucceeds(getDoc(doc(admin(), "villageHeads/가나1구")));
    for (const db of [staff(), member(), anonymous(), adminNoMfa()]) {
      await assertFails(getDoc(doc(db, "vacantHouses/h1")));
      await assertFails(getDoc(doc(db, "villageHeads/가나1구")));
    }
    await assertFails(
      setDoc(doc(staff(), "vacantHouses/h2"), house({ createdBy: "juyeon", updatedBy: "juyeon" })),
    );
    await assertFails(setDoc(doc(adminNoMfa(), "vacantHouses/h2"), house()));
  });

  it("빈집: 주소 없음·모르는 칸·잘못된 상태·https 아닌 링크·남의 경로 사진은 거부", async () => {
    const db = admin();
    await assertFails(setDoc(doc(db, "vacantHouses/h2"), house({ address: "" })));
    await assertFails(setDoc(doc(db, "vacantHouses/h2"), house({ headPhone: "010" })));
    await assertFails(setDoc(doc(db, "vacantHouses/h2"), house({ status: "sold" })));
    await assertFails(setDoc(doc(db, "vacantHouses/h2"), house({ link: "http://x" })));
    await assertFails(setDoc(doc(db, "vacantHouses/h2"), house({ updatedBy: "other" })));
    await assertFails(
      setDoc(
        doc(db, "vacantHouses/h2"),
        house({ photo: { path: "vacantHouses/h9/abc.jpg", name: "a.jpg" } }),
      ),
    );
    await assertSucceeds(
      setDoc(
        doc(db, "vacantHouses/h2"),
        house({ photo: { path: "vacantHouses/h2/abc123.jpg", name: "a.jpg" } }),
      ),
    );
  });

  it("빈집: 고칠 때 처음 만든 기록은 못 바꾸고, 지우기는 관리자만", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "vacantHouses/h3"), {
        ...house(),
        createdAt: new Date("2026-12-01"),
        updatedAt: new Date("2026-12-01"),
      });
    });
    await assertSucceeds(
      updateDoc(doc(admin(), "vacantHouses/h3"), {
        status: "contacted",
        updatedBy: "pm",
        updatedByName: "PM",
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(admin(), "vacantHouses/h3"), {
        createdBy: "other",
        updatedBy: "pm",
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(deleteDoc(doc(staff(), "vacantHouses/h3")));
    await assertSucceeds(deleteDoc(doc(admin(), "vacantHouses/h3")));
  });

  it("이장님: 문서 id = 영농회 이름, 모르는 칸 거부", async () => {
    const db = admin();
    await assertFails(setDoc(doc(db, "villageHeads/가나2구"), head()));
    await assertFails(
      setDoc(doc(db, "villageHeads/가나1구"), head({ address: "x" })),
    );
    await assertFails(
      setDoc(doc(db, "villageHeads/가나1구"), head({ name: "가".repeat(31) })),
    );
    // 추정 빈집 수: 0 이상 정수 또는 null
    await assertFails(setDoc(doc(db, "villageHeads/가나1구"), head({ estimate: -1 })));
    await assertFails(setDoc(doc(db, "villageHeads/가나1구"), head({ estimate: 1.5 })));
    await assertFails(setDoc(doc(db, "villageHeads/가나1구"), head({ estimate: "9" })));
    await assertSucceeds(
      setDoc(doc(db, "villageHeads/가나3구"), head({ unit: "가나3구", estimate: null })),
    );
    await assertSucceeds(setDoc(doc(db, "villageHeads/가나1구"), head({ estimate: 9 })));
    await assertSucceeds(
      updateDoc(doc(db, "villageHeads/가나1구"), {
        name: "김철수",
        phone: "010-0000-0002",
        memo: "새 이장님",
        estimate: 0,
        updatedBy: "pm",
        updatedByName: "PM",
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(doc(db, "villageHeads/가나1구"), {
        unit: "가나2구",
        updatedBy: "pm",
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(deleteDoc(doc(db, "villageHeads/가나1구")));
  });
});

describe("나머지 경로", () => {
  it("규칙이 없는 컬렉션은 관리자도 막힌다", async () => {
    await assertFails(getDoc(doc(admin(), "unknownCollection/x1")));
    await assertFails(setDoc(doc(admin(), "unknownCollection/x1"), { x: 1 }));
  });
});
