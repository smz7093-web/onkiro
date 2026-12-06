import { RecordBoard } from "@/components/admin/record-board";

export default async function Page(
  props: PageProps<"/admin/records/[branchId]">,
) {
  const { branchId } = await props.params;
  return <RecordBoard branchId={decodeURIComponent(branchId)} />;
}
