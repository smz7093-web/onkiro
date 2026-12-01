import { describe, expect, it } from "vitest";
import {
  emptyInput,
  headsCsv,
  housesCsv,
  matchesQuery,
  matchPhotos,
  normalizePhone,
  parseCount,
  parseHeadTable,
  parseHouseTable,
  splitTable,
  validateHead,
} from "./model";

const TAB = String.fromCharCode(9);
const NL = String.fromCharCode(10);

// 이름·전화번호는 모두 가짜 (실제 이장님 연락처는 저장소에 넣지 않는다)

describe("normalizePhone", () => {
  it("휴대폰·지역번호·서울 번호를 하이픈 모양으로", () => {
    expect(normalizePhone("01012345678")).toBe("010-1234-5678");
    expect(normalizePhone("010 1234 5678")).toBe("010-1234-5678");
    expect(normalizePhone("0416311234")).toBe("041-631-1234");
    expect(normalizePhone("021234567")).toBe("02-123-4567");
  });
  it("엑셀이 앞의 0을 지운 번호를 되살린다", () => {
    expect(normalizePhone("1012345678")).toBe("010-1234-5678");
  });
  it("빈칸은 null, 모르는 모양은 그대로", () => {
    expect(normalizePhone("  ")).toBeNull();
    expect(normalizePhone("마을회관 문의")).toBe("마을회관 문의");
  });
});

describe("splitTable", () => {
  it("엑셀 붙여 넣기(탭)", () => {
    expect(splitTable("주소\t이장\na\tb\n")).toEqual([
      ["주소", "이장"],
      ["a", "b"],
    ]);
  });
  it("CSV 따옴표 안의 쉼표·줄바꿈, BOM, 빈 줄", () => {
    expect(
      splitTable('﻿주소,메모\r\n"홍성군, 1","줄1\n줄2"\r\n\r\n,\r\n'),
    ).toEqual([
      ["주소", "메모"],
      ["홍성군, 1", "줄1\n줄2"],
    ]);
  });
});

// PM 엑셀 '홍성군빈집현황' 시트와 같은 모양 (제목·설명 줄 포함해 통째로 복사한 경우)
const HOUSE_SHEET = [
  "주소별 경로당 근접 배정 · 집계 근거",
  "입력: 사용자 제공 주소 72건 / 좌표: 조회",
  "지도번호\t관리번호\t원문주소\t법정리\t추정 영농회\t경로당 거리(m)\t집계대상(1/0)\t좌표상태\t검토사항\t주소좌표출처",
  "1\t홍성군-3\t홍성군 홍성읍 가나길 200\t가나리\t가나1구\t24\t1\t주소 일치\t\thttps://example.com/a",
  "2\t홍성군-4\t홍성군 홍성읍 다라길48-18\t미확인\t미확인\t\t0\t위치 미확인\t좌표 미확인 집계 제외\t",
  "3\t홍성군-5\t홍성군 홍성읍 가나길 200\t가나리\t가나 1구\t30\t0\t주소 일치\t동일 주소 중복\thttps://example.com/b",
  "4\t홍성군-6\t\t가나리\t가나2구\t\t\t\t\t",
  "5\t홍성군-7\t홍성군  홍성읍 마바로 5\t마바리\t마바3구\t50\t1\t주소 보정 후보\t원문 오탈자 확인 필요\tftp://x",
].join("\n");

describe("parseHouseTable", () => {
  it("제목 줄을 건너뛰고 머리글을 찾아 칸을 읽는다", () => {
    const t = parseHouseTable(HOUSE_SHEET, ["홍성군 홍성읍 마바로 5"]);
    expect(t.missingRequired).toBe(false);
    expect(t.headers[0]).toBe("지도번호");
    expect(t.columns).toEqual([
      null,
      "manageNo",
      "address",
      "ri",
      "village",
      null,
      null,
      "locNote",
      "memo",
      "link",
    ]);
    expect(t.rows).toHaveLength(5);
    expect(t.rows[0]).toMatchObject({
      line: 1,
      errors: [],
      duplicate: null,
      head: null,
      input: {
        address: "홍성군 홍성읍 가나길 200",
        manageNo: "홍성군-3",
        ri: "가나리",
        village: "가나1구",
        status: "new",
        memo: null,
        link: "https://example.com/a",
      },
    });
  });

  it("'미확인'은 비우고, 좌표 상태가 '주소 일치'가 아니면 메모에 남긴다", () => {
    const r = parseHouseTable(HOUSE_SHEET).rows[1].input;
    expect(r.ri).toBeNull();
    expect(r.village).toBeNull();
    expect(r.memo).toBe("좌표 미확인 집계 제외 · 좌표: 위치 미확인");
    expect(r.link).toBeNull();
  });

  it("영농회 이름의 공백을 지우고, 겹치는 주소·빈 주소·https 아닌 링크를 표시한다", () => {
    const rows = parseHouseTable(HOUSE_SHEET, ["홍성군 홍성읍 마바로 5"]).rows;
    expect(rows[2].input.village).toBe("가나1구");
    expect(rows[2].duplicate).toBe("inTable");
    expect(rows[3].errors).toContain("주소를 적어 주세요");
    // 공백이 달라도 같은 주소, ftp 링크는 버린다
    expect(rows[4].input.address).toBe("홍성군 홍성읍 마바로 5");
    expect(rows[4].duplicate).toBe("existing");
    expect(rows[4].input.link).toBeNull();
    expect(rows[4].input.memo).toBe(
      "원문 오탈자 확인 필요 · 좌표: 주소 보정 후보",
    );
  });

  it("빈집 표에 이장 성함·연락처가 같이 있으면 읽는다(내려받은 CSV 다시 올리기)", () => {
    const t = parseHouseTable(
      "주소,영농회,이장 성함,이장 연락처,상태,사진 파일 이름\n홍성군 1,가나1구,홍길동,1000000000,현장 확인함,a.jpg",
    );
    expect(t.rows[0].head).toEqual({ name: "홍길동", phone: "010-0000-0000" });
    expect(t.rows[0].input.status).toBe("visited");
    expect(t.rows[0].photoFile).toBe("a.jpg");
  });

  it("주소 칸이 없으면 알린다", () => {
    expect(parseHouseTable("이름\t전화\n김\t010").missingRequired).toBe(true);
  });
});

// PM 엑셀 '이장님 전화번호' 시트와 같은 모양
const HEAD_SHEET = [
  "홍성읍 영농회 연락처 · 빈집 수 추정 순위",
  "같은 법정리 안에서 가장 가까운 경로당 기준 추정.",
  "영농회\t성명\t전화번호\t비고\t빈집 수(추정)\t비고2",
  "가나1구\t홍길동\t010-0000-0001\t\t9\t1위",
  "가나2구\t김철수\t01000000002\t도서관 맞은편\t0\t17위",
  "가나 1구\t이영희\t010-0000-0003\t\t1\t8위",
  "\t박민수\t010-0000-0004\t\t\t",
].join("\n");

describe("parseHeadTable", () => {
  it("영농회·성명·전화·첫 비고·빈집 수(추정)를 읽고, 순위(비고2)는 쓰지 않는다", () => {
    const t = parseHeadTable(HEAD_SHEET, ["가나2구"]);
    expect(t.missingRequired).toBe(false);
    expect(t.columns).toEqual([
      "unit",
      "name",
      "phone",
      "memo",
      "estimate",
      null,
    ]);
    expect(t.rows[0]).toMatchObject({
      input: {
        unit: "가나1구",
        name: "홍길동",
        phone: "010-0000-0001",
        memo: null,
        estimate: 9,
      },
      existing: false,
      duplicate: false,
      errors: [],
    });
    expect(t.rows[1].input.phone).toBe("010-0000-0002");
    expect(t.rows[1].input.memo).toBe("도서관 맞은편");
    expect(t.rows[1].existing).toBe(true);
    expect(t.rows[1].input.estimate).toBe(0);
    expect(t.rows[2].input.unit).toBe("가나1구");
    expect(t.rows[2].duplicate).toBe(true);
    expect(t.rows[3].errors).toContain("영농회(마을) 이름을 적어 주세요");
  });

  it("추정 빈집 수: '미확인'·빈칸은 모름(null), '3건'·'1,024'는 숫자", () => {
    const t = parseHeadTable(
      [
        ["영농회", "성명", "빈집 수(추정)"],
        ["가1", "김", "미확인"],
        ["가2", "이", ""],
        ["가3", "박", "3건"],
        ["가4", "최", "1,024"],
      ]
        .map((r) => r.join(TAB))
        .join(NL),
    );
    expect(t.rows.map((r) => r.input.estimate)).toEqual([null, null, 3, 1024]);
    expect(parseCount("12345")).toBeNull();
    // 엑셀 셀 서식 0"곳"을 복사하면 '9곳'으로 온다 (12/1 PM 원본)
    expect(parseCount("9곳")).toBe(9);
    expect(parseCount("0곳")).toBe(0);
    expect(parseCount("2 개")).toBe(2);
    expect(parseCount("미확인")).toBeNull();
    expect(parseCount("9곳 이상")).toBeNull();
  });

  it("영농회 이름에 '/'는 못 쓰고, 추정 빈집 수는 0 이상 정수", () => {
    const h = {
      unit: "가나",
      name: null,
      phone: null,
      memo: null,
      estimate: null,
    };
    expect(validateHead({ ...h, unit: "가/나" })).toHaveLength(1);
    expect(validateHead({ ...h, estimate: -1 })).toHaveLength(1);
    expect(validateHead({ ...h, estimate: 1.5 })).toHaveLength(1);
    expect(validateHead({ ...h, estimate: 0 })).toHaveLength(0);
  });
});

describe("matchPhotos", () => {
  it("확장자·대소문자·공백을 무시하고 맞춘다", () => {
    const files = [{ name: "1번 집.JPG" }, { name: "b.png" }];
    expect(
      matchPhotos(
        [{ photoFile: "1번집" }, { photoFile: null }, { photoFile: "c.jpg" }],
        files,
      ),
    ).toEqual([files[0], null, null]);
  });
});

describe("matchesQuery", () => {
  const v = {
    ...emptyInput(),
    address: "홍성군 홍성읍 가나길 200",
    manageNo: "홍성군-3",
    village: "가나1구",
  };
  const head = {
    unit: "가나1구",
    name: "홍길동",
    phone: "010-0000-0001",
    memo: null,
    estimate: null,
  };
  it("주소·관리번호·영농회·이어진 이장님 성함·번호(하이픈 없이도)로 찾는다", () => {
    expect(matchesQuery(v, null, "")).toBe(true);
    expect(matchesQuery(v, null, "가나길")).toBe(true);
    expect(matchesQuery(v, null, "홍성군-3")).toBe(true);
    expect(matchesQuery(v, head, "홍길동")).toBe(true);
    expect(matchesQuery(v, head, "01000000001")).toBe(true);
    expect(matchesQuery(v, null, "홍길동")).toBe(false);
  });
});

describe("CSV 내려받기", () => {
  it("빈집: BOM·이장님 연결·따옴표 처리, 다시 올리면 같은 값", () => {
    const heads = new Map([
      [
        "가나1구",
        {
          unit: "가나1구",
          name: "홍길동",
          phone: "010-0000-0001",
          memo: null,
          estimate: null,
        },
      ],
    ]);
    const out = housesCsv(
      [
        {
          ...emptyInput(),
          address: "홍성군, 1",
          village: "가나1구",
          memo: '말 "많음"',
          photoName: null,
        },
      ],
      heads,
    );
    expect(out.startsWith("﻿관리번호,주소,")).toBe(true);
    expect(out).toContain('"홍성군, 1"');
    expect(out).toContain('"말 ""많음"""');
    expect(out).toContain("홍길동,010-0000-0001,확인 전");
    const back = parseHouseTable(out).rows[0];
    expect(back.input).toMatchObject({
      address: "홍성군, 1",
      village: "가나1구",
      memo: '말 "많음"',
    });
    expect(back.head).toEqual({ name: "홍길동", phone: "010-0000-0001" });
  });

  it("이장님: 추정·등록 빈집 수 포함, 다시 올리면 같은 값(등록 수는 읽지 않음)", () => {
    const out = headsCsv(
      [
        {
          unit: "가나1구",
          name: "홍길동",
          phone: "010-0000-0001",
          memo: "비고",
          estimate: 9,
        },
      ],
      () => 3,
    );
    expect(out).toContain("빈집 수(추정),등록된 빈집");
    expect(out).toContain("가나1구,홍길동,010-0000-0001,비고,9,3");
    expect(parseHeadTable(out).rows[0].input).toEqual({
      unit: "가나1구",
      name: "홍길동",
      phone: "010-0000-0001",
      memo: "비고",
      estimate: 9,
    });
  });
});
