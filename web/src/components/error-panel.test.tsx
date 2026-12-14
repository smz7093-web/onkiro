import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorPanel } from "./error-panel";

afterEach(cleanup);

const show = (error: Error & { digest?: string }) => {
  const retry = vi.fn();
  const reload = vi.fn();
  render(<ErrorPanel error={error} retry={retry} reload={reload} />);
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  return { retry, reload };
};

describe("ErrorPanel", () => {
  it("다시 시도를 누르면 화면을 다시 그린다", () => {
    const { retry, reload } = show(new Error("x"));
    expect(retry).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it("배포로 예전 파일이 없어진 오류는 화면을 새로 받는다", () => {
    const error = new Error("x");
    error.name = "ChunkLoadError";
    const { retry, reload } = show(error);
    expect(reload).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });

  it("오류 내용은 숨기고 오류 번호만 보여 준다", () => {
    show(Object.assign(new Error("비밀 내용"), { digest: "123" }));
    expect(screen.queryByText(/비밀 내용/)).toBeNull();
    expect(screen.getByText("오류 번호 123")).toBeTruthy();
  });
});
