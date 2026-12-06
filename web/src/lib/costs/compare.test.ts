import { describe, expect, it } from "vitest";
import {
  canEditEntry,
  canReviewEntry,
  isSelfReviewed,
  compareCosts,
  evidenceFileError,
  validateCostDraft,
  type CostEntry,
} from "./compare";

const entry = (over: Partial<CostEntry>): CostEntry => ({
  id: "c",
  process: "roof",
  material: "",
  amount: 0,
  days: 0,
  note: "",
  evidence: [],
  status: "approved",
  enteredBy: "pm",
  enteredByName: null,
  enteredAt: null,
  reviewedBy: null,
  reviewedByName: null,
  reviewedAt: null,
  rejectReason: null,
  ...over,
});

const baseline = {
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
    {
      id: "interior" as const,
      grade: "good" as const,
      baseCost: 0,
      repairCost: 0,
      cost: 15_000_000,
      days: 15,
    },
  ],
};

describe("실제 공사비 비교 (CON-07, 11.5)", () => {
  it("검수 완료 금액만 실제로 넣고, 오차율 = (실제−예측)÷실제", () => {
    const c = compareCosts(baseline, [
      entry({
        process: "roof",
        amount: 4_000_000,
        days: 4,
        evidence: [
          { path: "p", name: "a", contentType: "image/jpeg", size: 1 },
        ],
      }),
      entry({ process: "roof", amount: 3_200_000, days: 3 }),
      entry({ process: "structure", amount: 4_100_000, status: "pending" }),
      entry({ process: "kitchen", amount: 1_000_000, status: "rejected" }),
    ]);
    const roof = c.rows.find((r) => r.process === "roof")!;
    expect(roof.actual).toBe(7_200_000);
    expect(roof.days).toBe(7);
    expect(roof.error).toBeCloseTo((7_200_000 - 6_500_000) / 7_200_000);
    expect(roof.noEvidence).toBe(1);
    const structure = c.rows.find((r) => r.process === "structure")!;
    expect(structure.actual).toBe(0);
    expect(structure.pending).toBe(4_100_000);
    expect(structure.error).toBeNull();
    // 예측에 없던 공정도 행이 생긴다
    expect(c.rows.some((r) => r.process === "kitchen")).toBe(true);
    // 소계는 실적이 있는 공정(지붕)만
    expect(c.predictedSubtotal).toBe(6_500_000);
    expect(c.actualSubtotal).toBe(7_200_000);
    expect(c.pendingTotal).toBe(4_100_000);
    expect(c.mape).toBeCloseTo(Math.abs(roof.error!));
  });

  it("기준 진단이 없으면 예측 0, 실제 0원 공정은 오차율 없음", () => {
    const c = compareCosts(null, [entry({ process: "iot", amount: 0 })]);
    expect(c.rows).toHaveLength(1);
    expect(c.rows[0].error).toBeNull();
    expect(c.error).toBeNull();
  });

  it("검수는 본인이 입력하지 않은 검수 대기 건만, 수정은 검수 완료 전 본인·관리자만", () => {
    expect(
      canReviewEntry({ status: "pending", enteredBy: "seokwon" }, "pm", true),
    ).toBe(true);
    expect(
      canReviewEntry({ status: "pending", enteredBy: "pm" }, "pm", true),
    ).toBe(false);
    // 관리자는 본인 입력 건도 검수 (12/6), 검수 완료 건은 관리자도 다시 못 함
    expect(
      canReviewEntry({ status: "pending", enteredBy: "pm" }, "pm", true, true),
    ).toBe(true);
    expect(
      canReviewEntry({ status: "approved", enteredBy: "pm" }, "pm", true, true),
    ).toBe(false);
    expect(isSelfReviewed({ enteredBy: "pm", reviewedBy: "pm" })).toBe(true);
    expect(isSelfReviewed({ enteredBy: "pm", reviewedBy: "seokwon" })).toBe(
      false,
    );
    expect(isSelfReviewed({ enteredBy: "pm", reviewedBy: null })).toBe(false);
    expect(
      canReviewEntry({ status: "approved", enteredBy: "x" }, "pm", true),
    ).toBe(false);
    expect(
      canReviewEntry({ status: "pending", enteredBy: "x" }, "pm", false),
    ).toBe(false);
    expect(
      canEditEntry(
        { status: "rejected", enteredBy: "seokwon" },
        "seokwon",
        false,
      ),
    ).toBe(true);
    expect(
      canEditEntry({ status: "pending", enteredBy: "seokwon" }, "pm", true),
    ).toBe(true);
    expect(
      canEditEntry({ status: "approved", enteredBy: "pm" }, "pm", true),
    ).toBe(false);
    expect(
      canEditEntry({ status: "pending", enteredBy: "seokwon" }, "wonil", false),
    ).toBe(false);
  });

  it("입력 검사와 증빙 파일 종류", () => {
    expect(
      validateCostDraft({
        process: "",
        material: "",
        amount: undefined,
        days: undefined,
        note: "",
      }),
    ).toHaveLength(2);
    expect(
      validateCostDraft({
        process: "roof",
        material: "기와",
        amount: 7_200_000,
        days: 7,
        note: "",
      }),
    ).toEqual([]);
    expect(
      evidenceFileError({ type: "application/pdf", size: 1000 }),
    ).toBeNull();
    expect(evidenceFileError({ type: "text/plain", size: 1 })).not.toBeNull();
    expect(
      evidenceFileError({ type: "image/jpeg", size: 20 * 1024 * 1024 }),
    ).not.toBeNull();
  });
});
