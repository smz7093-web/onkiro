import { CostBoard } from "@/components/admin/cost-board";

export default async function Page(
  props: PageProps<"/admin/costs/[branchId]">,
) {
  const { branchId } = await props.params;
  return <CostBoard branchId={decodeURIComponent(branchId)} />;
}
