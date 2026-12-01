// 빈집 목록 (12/1, PM 요청). PM이 따로 모은 빈집(주소·대표 사진)과 영농회(마을)별 담당 이장님(성함·연락처).
// 빈집은 '영농회'로 이장님과 이어진다 — 이장님이 바뀌면 한 곳만 고친다.
// 관리자만 본다(firestore.rules vacantHouses·villageHeads). 엑셀 표를 복사해 붙여 넣어 한꺼번에 올린다.

export type VacantHouseStatus = "new" | "contacted" | "visited" | "excluded";

export const STATUS_LABELS: Record<VacantHouseStatus, string> = {
  new: "확인 전",
  contacted: "이장님 연락함",
  visited: "현장 확인함",
  excluded: "대상 아님",
};

export const STATUSES = Object.keys(STATUS_LABELS) as VacantHouseStatus[];

export interface VacantHousePhoto {
  path: string;
  name: string;
}

export interface VacantHouseInput {
  address: string; // 원문 주소
  addressRoad: string | null; // '주소 확인'으로 찾은 도로명주소
  addressJibun: string | null;
  pnu: string | null;
  lat: number | null;
  lng: number | null;
  manageNo: string | null; // 관리번호 (예: 홍성군-3)
  ri: string | null; // 법정리 (예: 오관리)
  village: string | null; // 영농회·행정리 (예: 오관4구) — 이장님 연락처와 잇는 열쇠
  status: VacantHouseStatus;
  memo: string | null;
  link: string | null; // 위치 확인 링크 (https)
}

export interface VillageHeadInput {
  unit: string; // 영농회·행정리 (예: 오관4구). 문서 id로 쓴다
  name: string | null;
  phone: string | null;
  memo: string | null;
  // 엑셀 '빈집 수(추정)' 값 그대로 (경로당 근접 배정으로 센 추정치, 모르면 null).
  // 목록에 실제로 등록된 빈집 수는 따로 센다
  estimate: number | null;
}

export const emptyInput = (): VacantHouseInput => ({
  address: "",
  addressRoad: null,
  addressJibun: null,
  pnu: null,
  lat: null,
  lng: null,
  manageNo: null,
  ri: null,
  village: null,
  status: "new",
  memo: null,
  link: null,
});

// 저장된 빈집에서 입력 칸만 (id·사진·기록 칸이 섞이면 보안 규칙이 저장을 막는다)
export const toInput = (v: VacantHouseInput): VacantHouseInput => ({
  address: v.address,
  addressRoad: v.addressRoad,
  addressJibun: v.addressJibun,
  pnu: v.pnu,
  lat: v.lat,
  lng: v.lng,
  manageNo: v.manageNo,
  ri: v.ri,
  village: v.village,
  status: v.status,
  memo: v.memo,
  link: v.link,
});

export const toHeadInput = (v: VillageHeadInput): VillageHeadInput => ({
  unit: v.unit,
  name: v.name,
  phone: v.phone,
  memo: v.memo,
  estimate: v.estimate,
});

export const LIMITS = {
  address: 200,
  manageNo: 50,
  ri: 30,
  village: 30,
  headName: 30,
  phone: 30,
  memo: 1000,
  link: 500,
} as const;

const blankToNull = (s: string | null | undefined) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? t : null;
};

// 전화번호: 숫자만 남겨 010-1234-5678 / 041-123-4567 / 02-123-4567 모양으로. 모르는 모양은 적은 그대로
export function normalizePhone(raw: string | null | undefined): string | null {
  const t = blankToNull(raw);
  if (!t) return null;
  let d = t.replace(/\D/g, "");
  // 엑셀이 앞의 0을 지운 경우(1012345678)
  if (/^1[016789]\d{7,8}$/.test(d)) d = `0${d}`;
  if (/^02\d{7,8}$/.test(d))
    return `02-${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
  if (/^0\d{9,10}$/.test(d))
    return `${d.slice(0, 3)}-${d.slice(3, d.length - 4)}-${d.slice(-4)}`;
  return t;
}

// 영농회 이름 비교용: 공백 무시 ('오관 4구' = '오관4구')
export const unitKey = (s: string) => s.replace(/\s/g, "");

// 같은 주소인지: 공백·쉼표 무시
export const addressKey = (s: string) => s.replace(/[\s,]+/g, "").toLowerCase();

// 영농회 이름은 문서 id로 쓴다 → '/' 없이 30자까지, '.'·'..'만인 이름은 못 쓴다
export const validUnit = (s: string) =>
  /^[^/\s]{1,30}$/.test(s) && s !== "." && s !== "..";

export function validateInput(v: VacantHouseInput): string[] {
  const errors: string[] = [];
  if (!v.address.trim()) errors.push("주소를 적어 주세요");
  if (v.address.length > LIMITS.address)
    errors.push(`주소는 ${LIMITS.address}자까지입니다`);
  if ((v.manageNo ?? "").length > LIMITS.manageNo)
    errors.push(`관리번호는 ${LIMITS.manageNo}자까지입니다`);
  if ((v.ri ?? "").length > LIMITS.ri)
    errors.push(`법정리는 ${LIMITS.ri}자까지입니다`);
  if ((v.village ?? "").length > LIMITS.village)
    errors.push(`영농회는 ${LIMITS.village}자까지입니다`);
  if ((v.memo ?? "").length > LIMITS.memo)
    errors.push(`메모는 ${LIMITS.memo}자까지입니다`);
  if (v.link && (!/^https:\/\//.test(v.link) || v.link.length > LIMITS.link))
    errors.push("링크는 https://로 시작하는 주소만 됩니다");
  return errors;
}

export function validateHead(v: VillageHeadInput): string[] {
  const errors: string[] = [];
  if (!v.unit) errors.push("영농회(마을) 이름을 적어 주세요");
  else if (!validUnit(v.unit))
    errors.push(`영농회 이름은 ${LIMITS.village}자까지, '/' 없이 적어 주세요`);
  if ((v.name ?? "").length > LIMITS.headName)
    errors.push(`이장 성함은 ${LIMITS.headName}자까지입니다`);
  if ((v.phone ?? "").length > LIMITS.phone)
    errors.push(`연락처는 ${LIMITS.phone}자까지입니다`);
  if ((v.memo ?? "").length > LIMITS.memo)
    errors.push(`메모는 ${LIMITS.memo}자까지입니다`);
  if (
    v.estimate !== null &&
    (!Number.isInteger(v.estimate) || v.estimate < 0 || v.estimate > 9999)
  )
    errors.push("추정 빈집 수는 0~9999 사이 정수입니다");
  return errors;
}

// '9', '9곳', '9건', '1,024' → 숫자. 엑셀 셀 서식(예: 0"곳")은 복사하면 단위가 붙어 온다 → 숫자 뒤 한글 2자까지는 뗀다.
// 빈칸·'미확인' 같은 글자는 null (모름)
export function parseCount(raw: string | null | undefined): number | null {
  const m = /^(\d{1,4})[가-힣]{0,2}$/.exec((raw ?? "").replace(/[,\s]/g, ""));
  return m ? Number(m[1]) : null;
}

// 표 붙여 넣기 ---------------------------------------------------------------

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

type Rules<C extends string> = [C, RegExp][];

// 머리글 글자로 칸을 알아본다 (공백 빼고 비교, 앞쪽 규칙이 먼저, 같은 칸이 둘이면 앞의 것만)
function mapColumns<C extends string>(headers: string[], rules: Rules<C>) {
  const used = new Set<C>();
  return headers.map((h) => {
    const k = h.replace(/\s/g, "");
    if (!k) return null;
    const hit = rules.find(([, re]) => re.test(k));
    if (!hit || used.has(hit[0])) return null;
    used.add(hit[0]);
    return hit[0];
  });
}

// 머리글 줄 찾기: 엑셀 위쪽의 제목·설명 줄을 같이 복사해도 된다.
// 필수 칸을 포함해 알아본 칸이 2개 이상인 첫 줄이 머리글 (설명 문장 한 칸을 머리글로 오인하지 않게)
function headerIndex<C extends string>(
  table: string[][],
  rules: Rules<C>,
  required: C,
) {
  const i = table.findIndex((r) => {
    const cols = mapColumns(r, rules);
    return cols.includes(required) && cols.filter(Boolean).length >= 2;
  });
  return i < 0 ? 0 : i;
}

export interface ParsedTable<C extends string, R> {
  headers: string[];
  columns: (C | null)[];
  rows: R[];
  missingRequired: boolean;
}

// 빈집 표 ------------------------------------------------------------------

export type HouseColumn =
  | "manageNo"
  | "address"
  | "ri"
  | "village"
  | "status"
  | "memo"
  | "locNote"
  | "link"
  | "photoFile"
  | "headName"
  | "headPhone";

export const HOUSE_COLUMN_LABELS: Record<HouseColumn, string> = {
  manageNo: "관리번호",
  address: "주소",
  ri: "법정리",
  village: "영농회",
  status: "상태",
  memo: "메모",
  locNote: "메모(좌표 상태)",
  link: "위치 링크",
  photoFile: "사진 파일 이름",
  headName: "이장 성함",
  headPhone: "이장 연락처",
};

const HOUSE_RULES: Rules<HouseColumn> = [
  ["photoFile", /사진|파일|photo|image/i],
  ["link", /출처|링크|url/i],
  ["locNote", /좌표상태|위치상태/],
  ["manageNo", /관리번호|빈집번호/],
  ["headPhone", /연락|전화|휴대|핸드폰|phone|tel/i],
  ["headName", /이장|성함|성명|담당자|name/i],
  ["ri", /법정리|법정동/],
  ["village", /영농회|행정리|^마을$|^마을이름$|^마을명$|^리명$|village/i],
  ["address", /주소|소재지|지번|도로명|address/i],
  ["status", /^상태$/],
  ["memo", /메모|비고|참고|특이|검토|memo|note/i],
];

export interface ParsedHouse {
  line: number; // 머리글 아래 몇 번째 줄인지 (1부터)
  input: VacantHouseInput;
  photoFile: string | null;
  // 빈집 표에 이장 성함·연락처가 같이 있으면 영농회 연락처로 함께 올린다
  head: { name: string | null; phone: string | null } | null;
  errors: string[];
  duplicate: "existing" | "inTable" | null;
}

const statusOf = (s: string): VacantHouseStatus =>
  STATUSES.find((k) => STATUS_LABELS[k] === s.trim() || k === s.trim()) ??
  "new";

// existingAddresses = 이미 저장된 빈집 주소(중복 표시용)
export function parseHouseTable(
  text: string,
  existingAddresses: string[] = [],
): ParsedTable<HouseColumn, ParsedHouse> {
  const table = splitTable(text);
  const hi = headerIndex(table, HOUSE_RULES, "address");
  const headers = table[hi] ?? [];
  const columns = mapColumns(headers, HOUSE_RULES);
  const existing = new Set(existingAddresses.map(addressKey));
  const seen = new Set<string>();
  const rows = table.slice(hi + 1).map((cells, i): ParsedHouse => {
    const get = (col: HouseColumn) => {
      const idx = columns.indexOf(col);
      return idx >= 0 ? (cells[idx] ?? "") : "";
    };
    const village = blankToNull(get("village"));
    const loc = blankToNull(get("locNote"));
    // 좌표 상태는 '주소 일치'가 아닐 때만 메모에 남긴다 (위치 미확인·보정 후보 등)
    const memo = [
      blankToNull(get("memo")),
      loc && !/^주소 일치$/.test(loc) ? `좌표: ${loc}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const link = blankToNull(get("link"));
    const input: VacantHouseInput = {
      ...emptyInput(),
      address: blankToNull(get("address")) ?? "",
      manageNo: blankToNull(get("manageNo")),
      ri: blankToNull(get("ri")),
      // '미확인'은 영농회가 없는 것으로
      village: village && village !== "미확인" ? unitKey(village) : null,
      status: statusOf(get("status")),
      memo: memo || null,
      link: link && /^https:\/\//.test(link) ? link : null,
    };
    if (input.ri === "미확인") input.ri = null;
    const name = blankToNull(get("headName"));
    const phone = normalizePhone(get("headPhone"));
    const key = addressKey(input.address);
    const duplicate =
      key && existing.has(key)
        ? "existing"
        : key && seen.has(key)
          ? "inTable"
          : null;
    if (key) seen.add(key);
    return {
      line: i + 1,
      input,
      photoFile: blankToNull(get("photoFile")),
      head: name || phone ? { name, phone } : null,
      errors: validateInput(input),
      duplicate,
    };
  });
  return {
    headers,
    columns,
    rows,
    missingRequired: !columns.includes("address"),
  };
}

// 이장님 연락처 표 -----------------------------------------------------------

export type HeadColumn = "unit" | "name" | "phone" | "memo" | "estimate";

export const HEAD_COLUMN_LABELS: Record<HeadColumn, string> = {
  unit: "영농회",
  name: "이장 성함",
  phone: "연락처",
  memo: "메모",
  estimate: "추정 빈집 수",
};

const HEAD_RULES: Rules<HeadColumn> = [
  ["phone", /연락|전화|휴대|핸드폰|phone|tel/i],
  ["unit", /영농회|행정리|^마을$|^마을이름$|^마을명$|^리명$|village/i],
  ["name", /이장|성함|성명|이름|name/i],
  // '빈집 수(추정)'·'추정 빈집 수' ('등록된 빈집'은 목록에서 세는 값이라 읽지 않음)
  ["estimate", /빈집수/],
  // 첫 '비고'만 메모로 ('비고2' 순위 칸은 추정 빈집 수에서 다시 셀 수 있어 쓰지 않음)
  ["memo", /^(메모|비고|참고|특이사항|memo|note)$/i],
];

export interface ParsedHead {
  line: number;
  input: VillageHeadInput;
  errors: string[];
  existing: boolean; // 같은 영농회가 이미 있음 → 성함·연락처를 새 값으로 바꾼다
  duplicate: boolean; // 표 안에서 겹침 (뒤의 줄은 올리지 않음)
}

export function parseHeadTable(
  text: string,
  existingUnits: string[] = [],
): ParsedTable<HeadColumn, ParsedHead> {
  const table = splitTable(text);
  const hi = headerIndex(table, HEAD_RULES, "unit");
  const headers = table[hi] ?? [];
  const columns = mapColumns(headers, HEAD_RULES);
  const existing = new Set(existingUnits.map(unitKey));
  const seen = new Set<string>();
  const rows = table.slice(hi + 1).map((cells, i): ParsedHead => {
    const get = (col: HeadColumn) => {
      const idx = columns.indexOf(col);
      return idx >= 0 ? (cells[idx] ?? "") : "";
    };
    const input: VillageHeadInput = {
      unit: unitKey(get("unit")),
      name: blankToNull(get("name")),
      phone: normalizePhone(get("phone")),
      memo: blankToNull(get("memo")),
      estimate: parseCount(get("estimate")),
    };
    const duplicate = !!input.unit && seen.has(input.unit);
    if (input.unit) seen.add(input.unit);
    return {
      line: i + 1,
      input,
      errors: validateHead(input),
      existing: existing.has(input.unit),
      duplicate,
    };
  });
  return {
    headers,
    columns,
    rows,
    missingRequired: !columns.includes("unit"),
  };
}

// 사진 ---------------------------------------------------------------------

// 사진 파일 이름 맞추기: 확장자·대소문자·공백 무시 ('1번 집.JPG' = '1번집')
export const photoKey = (name: string) =>
  name
    .replace(/\.[A-Za-z0-9]{2,5}$/, "")
    .replace(/\s/g, "")
    .toLowerCase();

export function matchPhotos<T extends { name: string }>(
  rows: { photoFile: string | null }[],
  files: T[],
): (T | null)[] {
  const byKey = new Map(files.map((f) => [photoKey(f.name), f]));
  return rows.map((r) =>
    r.photoFile ? (byKey.get(photoKey(r.photoFile)) ?? null) : null,
  );
}

// 목록 검색·내보내기 ----------------------------------------------------------

// 주소·관리번호·법정리·영농회·메모, 그리고 이어진 이장님 성함·연락처(하이픈 없이도)
export function matchesQuery(
  v: VacantHouseInput,
  head: VillageHeadInput | null,
  q: string,
): boolean {
  const k = q.replace(/\s/g, "").toLowerCase();
  if (!k) return true;
  return [
    v.address,
    v.addressRoad,
    v.addressJibun,
    v.manageNo,
    v.ri,
    v.village,
    v.memo,
    head?.name,
    head?.phone,
  ]
    .filter((x): x is string => !!x)
    .some((x) => {
      const s = x.replace(/\s/g, "").toLowerCase();
      return s.includes(k) || s.replace(/-/g, "").includes(k.replace(/-/g, ""));
    });
}

const csvCell = (s: string | null) => {
  const t = s ?? "";
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

const csv = (head: string[], rows: (string | null)[][]) =>
  `﻿${[head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;

// CSV 내려받기 (엑셀에서 한글이 깨지지 않게 BOM). 다시 올릴 수 있는 머리글로
export function housesCsv(
  rows: (VacantHouseInput & { photoName: string | null })[],
  heads: Map<string, VillageHeadInput>,
): string {
  return csv(
    [
      "관리번호",
      "주소",
      "도로명주소",
      "지번주소",
      "법정리",
      "영농회",
      "이장 성함",
      "이장 연락처",
      "상태",
      "메모",
      "위치 링크",
      "사진 파일 이름",
    ],
    rows.map((r) => {
      const h = r.village ? heads.get(unitKey(r.village)) : undefined;
      return [
        r.manageNo,
        r.address,
        r.addressRoad,
        r.addressJibun,
        r.ri,
        r.village,
        h?.name ?? null,
        h?.phone ?? null,
        STATUS_LABELS[r.status],
        r.memo,
        r.link,
        r.photoName,
      ];
    }),
  );
}

export function headsCsv(
  rows: VillageHeadInput[],
  houseCount: (unit: string) => number,
): string {
  return csv(
    ["영농회", "이장 성함", "연락처", "비고", "빈집 수(추정)", "등록된 빈집"],
    rows.map((r) => [
      r.unit,
      r.name,
      r.phone,
      r.memo,
      r.estimate === null ? null : String(r.estimate),
      String(houseCount(r.unit)),
    ]),
  );
}
