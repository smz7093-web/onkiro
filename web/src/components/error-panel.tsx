"use client";

import { Button, ButtonLink } from "./ui";

// 오류 안내 (12/14). 화면 단위 error.tsx가 함께 쓴다.
// 화면 안 자료 읽기 실패는 각 화면이 직접 안내하고, 여기는 예상하지 못한 오류로 화면을 그리지 못했을 때만 나온다
export type ErrorProps = {
  error: Error & { digest?: string };
  retry: () => void;
};

// 새 버전을 배포하면 열어 둔 화면이 찾는 예전 파일이 없어질 수 있다.
// 이때는 다시 그려도 똑같이 실패하므로 화면을 새로 받는다
export const needsReload = (error: Error) => error.name === "ChunkLoadError";

export function ErrorPanel({
  error,
  retry,
  homeHref = "/",
  homeLabel = "홈으로",
  reload = () => window.location.reload(),
}: ErrorProps & {
  homeHref?: string;
  homeLabel?: string;
  reload?: () => void;
}) {
  return (
    <div role="alert" className="flex flex-col items-start gap-4 py-8">
      <h1 className="text-2xl font-semibold">화면을 보여 드리지 못했습니다</h1>
      <p className="text-base text-ink-2">
        일시적인 문제일 수 있습니다. 다시 시도해도 같은 화면이 나오면 잠시 뒤에
        다시 들어와 주세요.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button
          variant="primary"
          onClick={() => (needsReload(error) ? reload() : retry())}
        >
          다시 시도
        </Button>
        <ButtonLink href={homeHref}>{homeLabel}</ButtonLink>
      </div>
      {/* 서버 오류일 때만 있다. 서버 로그에서 같은 번호로 찾는다 */}
      {error.digest && (
        <p className="text-sm text-muted">오류 번호 {error.digest}</p>
      )}
    </div>
  );
}
