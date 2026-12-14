"use client";

import { ErrorPanel, type ErrorProps } from "@/components/error-panel";

export default function AdminError(props: ErrorProps) {
  return (
    <ErrorPanel {...props} homeHref="/admin" homeLabel="관리자 첫 화면으로" />
  );
}
