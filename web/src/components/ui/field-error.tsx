// 입력칸 바로 아래의 오류 문구 (12/13). 어느 칸을 고쳐야 하는지 그 자리에서 보여준다.
// 입력칸에는 fieldErrorProps(id, message)를 펼쳐 넣어 문구와 연결한다(aria-invalid·aria-describedby).
// 그러면 화면 읽기 프로그램도 칸 이름과 오류를 함께 읽는다.

export function fieldErrorProps(id: string, message: string | null) {
  return message
    ? ({ "aria-invalid": true, "aria-describedby": id } as const)
    : {};
}

export function FieldError({
  id,
  message,
}: {
  id: string;
  message: string | null;
}) {
  if (!message) return null;
  return (
    <p id={id} className="text-sm font-semibold text-crit">
      {message}
    </p>
  );
}
