"use client";

import { ErrorPanel, type ErrorProps } from "@/components/error-panel";

export default function DiagnoseError(props: ErrorProps) {
  return (
    <ErrorPanel {...props} homeHref="/diagnose" homeLabel="진단 첫 화면으로" />
  );
}
