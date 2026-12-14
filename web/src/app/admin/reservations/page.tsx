import { ChannelCalendar } from "@/components/admin/channel-calendar";
import { ReservationBoard } from "@/components/admin/reservation-board";
import { DIRECT_BOOKING } from "@/lib/reservations/rules";

export default function ReservationsPage() {
  return (
    <div className="flex flex-col gap-10">
      <ChannelCalendar />
      {DIRECT_BOOKING && <ReservationBoard />}
    </div>
  );
}
