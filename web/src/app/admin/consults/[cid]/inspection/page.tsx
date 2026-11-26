import { InspectionForm } from "@/components/admin/inspection-form";

export default async function Page(
  props: PageProps<"/admin/consults/[cid]/inspection">,
) {
  const { cid } = await props.params;
  return <InspectionForm consultId={decodeURIComponent(cid)} />;
}
