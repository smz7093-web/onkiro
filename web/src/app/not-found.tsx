import { SiteFooter, SiteHeader } from "@/components/site-chrome";
import { ButtonLink } from "@/components/ui";

export const metadata = { title: "없는 페이지 · 온기로" };

// 없는 주소로 들어왔을 때 (12/14). 주소가 맞지 않는 모든 화면에 나온다
export default function NotFound() {
  return (
    <div className="flex flex-1 flex-col bg-paper text-ink">
      <SiteHeader />
      <main
        id="main-content"
        className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-start gap-4 px-4 py-16"
      >
        <h1 className="text-2xl font-semibold">페이지를 찾을 수 없습니다</h1>
        <p className="text-base text-ink-2">
          주소가 잘못되었거나 없어진 페이지입니다. 주소를 다시 확인하거나
          아래에서 이동해 주세요.
        </p>
        <div className="flex flex-wrap gap-3">
          <ButtonLink href="/" variant="primary">
            홈으로
          </ButtonLink>
          <ButtonLink href="/diagnose">빈집 진단하기</ButtonLink>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
