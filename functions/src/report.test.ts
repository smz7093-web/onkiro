import { describe, expect, it } from "vitest";
import {
  canReadReport,
  parseReportInput,
  printData,
  ReportInputError,
} from "./report.js";

describe("parseReportInput", () => {
  it("두 id를 돌려준다", () => {
    expect(
      parseReportInput({ assessmentId: "abc1", snapshotId: "S2", x: 1 }),
    ).toEqual({ assessmentId: "abc1", snapshotId: "S2" });
  });
  it.each([
    null,
    {},
    { assessmentId: "a" },
    { assessmentId: "a/b", snapshotId: "s" },
    { assessmentId: "a", snapshotId: "../x" },
    { assessmentId: "a", snapshotId: 1 },
  ])("잘못된 값은 거절한다 %j", (raw) => {
    expect(() => parseReportInput(raw)).toThrow(ReportInputError);
  });
});

describe("canReadReport (보안 규칙과 같은 조건)", () => {
  const a = { uid: "owner", assigneeUid: "staff1" };
  it("본인과 관리자는 읽는다", () => {
    expect(canReadReport({ role: "member" }, "owner", a)).toBe(true);
    expect(canReadReport({ role: "admin" }, "x", a)).toBe(true);
  });
  it("다른 회원은 못 읽는다", () => {
    expect(canReadReport({ role: "member" }, "other", a)).toBe(false);
    expect(canReadReport(undefined, "other", a)).toBe(false);
  });
  it("상담 담당은 맡은 진단만, 전체 권한은 모두 읽는다", () => {
    const assigned = { role: "staff", consultAccess: "assigned" };
    expect(canReadReport(assigned, "staff1", a)).toBe(true);
    expect(canReadReport(assigned, "staff2", a)).toBe(false);
    expect(
      canReadReport({ role: "staff", consultAccess: "all" }, "staff2", a),
    ).toBe(true);
  });
  it("진단 보정 권한자는 읽는다", () => {
    expect(
      canReadReport({ role: "staff", perms: ["canReviewDiagnosis"] }, "s", a),
    ).toBe(true);
    expect(canReadReport({ role: "staff", perms: [] }, "s", a)).toBe(false);
  });
});

it("인쇄 화면에는 리포트에 쓰는 값만 넘긴다", () => {
  const d = printData(
    "a1",
    "홍성읍 1",
    "s1",
    { inputs: 1, options: 2, result: 3, reason: "pdf", createdBy: "uid" },
    5,
  );
  expect(JSON.stringify(d)).not.toContain("uid");
  expect(d.snapshot.parentSnapshotId).toBeNull();
  expect(d.createdAtMs).toBe(5);
});
