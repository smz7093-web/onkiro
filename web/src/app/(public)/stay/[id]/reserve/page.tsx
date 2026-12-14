import { redirect } from "next/navigation";
import { RequireConsent } from "@/components/require-consent";
import { SiteFooter, SiteHeader } from "@/components/site-chrome";
import { ReserveForm } from "@/components/stay/reserve-form";
import { DIRECT_BOOKING } from "@/lib/reservations/rules";

// 숙소 예약 신청 (STY-06, task.md 9.8). 로그인·필수 동의 후 신청한다
export const metadata = { title: "예약 신청 · 온기로" };

export default async function ReservePage({
  params,
}: PageProps<"/stay/[id]/reserve">) {
  const { id } = await params;
  // 직접 예약을 쓰지 않으면 외부 예약 버튼이 있는 숙소 화면으로 보낸다
  if (!DIRECT_BOOKING) redirect(`/stay/${encodeURIComponent(id)}`);
  return (
    <div className="flex flex-1 flex-col bg-paper text-ink">
      <SiteHeader />
      <main
        id="main-content"
        className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-8"
      >
        <RequireConsent>
          <ReserveForm branchId={id} />
        </RequireConsent>
      </main>
      <SiteFooter />
    </div>
  );
}
