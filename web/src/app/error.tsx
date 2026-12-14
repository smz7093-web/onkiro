"use client";

import { ErrorPanel, type ErrorProps } from "@/components/error-panel";
import { SiteFooter, SiteHeader } from "@/components/site-chrome";

// 예상하지 못한 오류 화면 (공개 화면·마이페이지·리포트). 진단·관리자는 각 폴더의 error.tsx가 머리말을 남긴 채 보여 준다
export default function ErrorPage(props: ErrorProps) {
  return (
    <div className="flex flex-1 flex-col bg-paper text-ink">
      <SiteHeader />
      <main
        id="main-content"
        className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8"
      >
        <ErrorPanel {...props} />
      </main>
      <SiteFooter />
    </div>
  );
}
