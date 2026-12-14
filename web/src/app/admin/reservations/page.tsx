import { ChannelCalendar } from "@/components/admin/channel-calendar";
import { ReservationBoard } from "@/components/admin/reservation-board";

export default function ReservationsPage() {
  return (
    <div className="flex flex-col gap-10">
      <ChannelCalendar />
      <ReservationBoard />
    </div>
  );
}
