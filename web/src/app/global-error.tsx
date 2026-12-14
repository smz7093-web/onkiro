"use client";

import { Button } from "@/components/ui";
import type { ErrorProps } from "@/components/error-panel";
import "./globals.css";

// 마지막 안전망: 루트 레이아웃이나 머리말까지 오류가 났을 때. 레이아웃을 대신하므로 html·body를 직접 그리고,
// 같은 오류가 또 나지 않게 머리말·바닥글은 쓰지 않는다. 이동도 화면을 새로 받는 일반 링크로 한다
export default function GlobalError({ error }: ErrorProps) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="flex min-h-full flex-col bg-paper text-ink">
        <title>오류 · 온기로</title>
        <main
          id="main-content"
          className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-start justify-center gap-4 px-4 py-16"
        >
          <p className="text-xl font-bold">온기로</p>
          <h1 role="alert" className="text-2xl font-semibold">
            화면을 보여 드리지 못했습니다
          </h1>
          <p className="text-base text-ink-2">
            일시적인 문제일 수 있습니다. 잠시 뒤에 다시 시도해 주세요.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button variant="primary" onClick={() => window.location.reload()}>
              다시 시도
            </Button>
            {/* 앱이 깨진 상태라 화면 안 이동 대신 새로 받는다 */}
            {/* eslint-disable-next-line @next/next/no-location-assign-relative-destination */}
            <Button onClick={() => window.location.assign("/")}>홈으로</Button>
          </div>
          {error.digest && (
            <p className="text-sm text-muted">오류 번호 {error.digest}</p>
          )}
        </main>
      </body>
    </html>
  );
}
