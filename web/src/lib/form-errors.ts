// 폼 입력 검사 (12/13). 칸 바로 아래에 보여줄 한 줄 안내를 돌려준다. 문제가 없으면 null.
// 상담 신청·예약 신청이 같은 연락처 규칙을 쓰도록 한곳에 둔다.

export const PHONE_PATTERN = /^[0-9-+ ]{8,20}$/;

export function requiredError(value: string, message: string): string | null {
  return value.trim() ? null : message;
}

export function phoneError(value: string): string | null {
  const v = value.trim();
  if (!v) return "연락처를 입력해 주세요";
  if (!PHONE_PATTERN.test(v))
    return "연락처는 숫자와 - 로 8~20자 입력해 주세요. 예: 010-1234-5678";
  return null;
}

// 이메일 (12/15 상담 이메일 답변). 화면·보안 규칙·서버 함수가 같은 규칙을 쓴다
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const EMAIL_MAX = 100;

export function emailError(value: string): string | null {
  const v = value.trim();
  if (!v) return "이메일 주소를 입력해 주세요";
  if (v.length > EMAIL_MAX || !EMAIL_PATTERN.test(v))
    return "이메일 주소 형식을 확인해 주세요. 예: name@example.com";
  return null;
}

// 정해진 순서대로 보고 처음 틀린 칸의 이름을 돌려준다 (제출 때 그 칸으로 포커스를 옮긴다)
export function firstInvalid<K extends string>(
  order: readonly K[],
  errors: Record<K, string | null>,
): K | null {
  return order.find((k) => errors[k]) ?? null;
}
