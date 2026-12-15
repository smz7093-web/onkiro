import { describe, expect, it } from "vitest";
import {
  firstInvalid,
  phoneError,
  requiredError,
  emailError,
} from "./form-errors";

describe("requiredError", () => {
  it("빈 값과 공백만 있는 값은 안내 문구를 돌려준다", () => {
    expect(requiredError("", "이름을 입력해 주세요")).toBe(
      "이름을 입력해 주세요",
    );
    expect(requiredError("   ", "이름을 입력해 주세요")).toBe(
      "이름을 입력해 주세요",
    );
  });

  it("값이 있으면 null", () => {
    expect(requiredError("장상민", "이름을 입력해 주세요")).toBeNull();
  });
});

describe("phoneError", () => {
  it("빈 값은 입력 안내", () => {
    expect(phoneError(" ")).toBe("연락처를 입력해 주세요");
  });

  it("형식이 틀리면 예시와 함께 안내", () => {
    expect(phoneError("010")).toMatch(/예: 010-1234-5678/);
    expect(phoneError("공일공-1234-5678")).toMatch(/숫자와 -/);
  });

  it("휴대폰·지역번호·국제번호 형식은 통과", () => {
    expect(phoneError("010-1234-5678")).toBeNull();
    expect(phoneError("01012345678")).toBeNull();
    expect(phoneError("041-123-4567")).toBeNull();
    expect(phoneError("+82 10 1234 5678")).toBeNull();
  });
});

describe("firstInvalid", () => {
  it("순서대로 보고 처음 틀린 칸을 돌려준다", () => {
    expect(
      firstInvalid(["name", "phone"] as const, { name: null, phone: "틀림" }),
    ).toBe("phone");
    expect(
      firstInvalid(["name", "phone"] as const, { name: "틀림", phone: "틀림" }),
    ).toBe("name");
  });

  it("모두 맞으면 null", () => {
    expect(
      firstInvalid(["name", "phone"] as const, { name: null, phone: null }),
    ).toBeNull();
  });
});

describe("emailError (12/15)", () => {
  it("비었거나 형식이 틀리면 안내, 맞으면 null", () => {
    expect(emailError("")).toContain("입력");
    expect(emailError("abc")).toContain("형식");
    expect(emailError("a@b")).toContain("형식");
    expect(emailError(`${"a".repeat(95)}@b.com`)).toContain("형식");
    expect(emailError(" name@example.com ")).toBeNull();
  });
});
