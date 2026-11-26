import { describe, expect, it } from "vitest";
import {
  compareInspection,
  emptyInspection,
  readInspection,
  validateInspection,
} from "./model";

const original = {
  processes: [
    {
      id: "roof" as const,
      grade: "partial" as const,
      baseCost: 0,
      repairCost: 0,
      cost: 6_500_000,
      days: 12,
    },
    {
      id: "structure" as const,
      grade: "partial" as const,
      baseCost: 0,
      repairCost: 0,
      cost: 3_000_000,
      days: 8,
    },
  ],
};

describe("현장진단 결과 (CON-03, 11.5)", () => {
  it("빈 양식은 원 진단의 공정 판정을 미리 채우고 금액은 비워 둔다", () => {
    const i = emptyInspection({
      assessmentId: "a",
      snapshotId: "s",
      estimate: original,
      floorArea: 72,
    });
    expect(i.processes.roof).toEqual({
      grade: "partial",
      amount: null,
      note: "",
    });
    expect(i.measured.floorArea).toBe(72);
    expect(i.baseSnapshotId).toBe("s");
  });

  it("진단일·진단자는 필수, 연면적·층수 범위 검사", () => {
    const i = emptyInspection();
    expect(validateInspection(i)).toEqual(
      expect.arrayContaining(["진단일을 입력하세요.", "진단자를 입력하세요."]),
    );
    const ok = { ...i, inspectedOn: "2026-11-30", inspectorName: "석원" };
    expect(validateInspection(ok)).toEqual([]);
    expect(
      validateInspection({ ...ok, measured: { ...ok.measured, floors: 1.5 } }),
    ).toHaveLength(1);
  });

  it("확정 금액을 넣은 공정끼리 원 진단과 비교한다", () => {
    const i = emptyInspection({
      assessmentId: "a",
      snapshotId: "s",
      estimate: original,
    });
    i.processes.roof = { grade: "full", amount: 8_000_000, note: "" };
    i.processes.kitchen = {
      grade: "full",
      amount: 2_000_000,
      note: "현장 확인",
    };
    const c = compareInspection(original, i);
    const roof = c.rows.find((r) => r.process === "roof")!;
    expect(roof.diff).toBe(1_500_000);
    expect(roof.originalGrade).toBe("partial");
    expect(roof.grade).toBe("full");
    expect(c.rows.find((r) => r.process === "structure")!.diff).toBeNull();
    expect(c.rows.find((r) => r.process === "kitchen")!.originalCost).toBe(0);
    expect(c.confirmedSubtotal).toBe(10_000_000);
    expect(c.originalOfConfirmed).toBe(6_500_000);
    expect(c.originalSubtotal).toBe(9_500_000);
    expect(c.allConfirmed).toBe(false);
  });

  it("저장값 읽기: 모르는 값은 기본값으로", () => {
    const r = readInspection({
      inspectedOn: "2026-11-30",
      risks: { crack: "present", tilt: "x" },
      processes: {
        roof: { grade: "full", amount: 1 },
        pool: { grade: "full" },
      },
    })!;
    expect(r.risks).toEqual({
      crack: "present",
      tilt: "none",
      roofCollapse: "none",
    });
    expect(Object.keys(r.processes)).toEqual(["roof"]);
    expect(readInspection(null)).toBeNull();
  });
});
