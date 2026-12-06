// 엑셀 붙여 넣기·CSV 파일을 표(줄 × 칸)로 나눈다. 빈집 목록(12/1)·지점 실적(12/6)이 같이 쓴다.

// 엑셀에서 복사하면 탭으로, CSV 파일은 쉼표로 나뉜다. 따옴표 안의 줄바꿈·구분자도 처리한다
export function splitTable(text: string): string[][] {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const firstLine = src.split("\n", 1)[0] ?? "";
  const sep = src.includes("\t") || firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows
    .map((r) => r.map((x) => x.trim()))
    .filter((r) => r.some((x) => x !== ""));
}
