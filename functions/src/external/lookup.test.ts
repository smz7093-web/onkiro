import { describe, expect, it } from "vitest";
import {
  buildingParams,
  lookupProperty,
  searchAddress,
  type Deps,
} from "./lookup.js";

const KEYS = { juso: "k", kakao: "k", dataGoKr: "k", vworld: "k" };

function deps(
  over: Partial<Deps> & { responses?: Record<string, unknown> } = {},
): Deps & { calls: string[] } {
  const calls: string[] = [];
  const responses = over.responses ?? {};
  return {
    calls,
    fetchJson: async (_url, { api }) => {
      calls.push(api);
      if (!(api in responses)) throw new Error(`${api} 실패`);
      return responses[api];
    },
    readCache: async () => null,
    writeCache: async () => {},
    now: () => new Date("2026-10-13T00:00:00.000Z"),
    ...over,
  };
}

describe("외부 조회 실패 (시연용 저장 데이터 없음, 11/14)", () => {
  it("예전 시연 주소도 외부를 부르고, 실패하면 실패를 그대로 알린다", async () => {
    const d = deps();
    const s = await searchAddress("홍성군 홍성읍 오관리 595-1", KEYS, d);
    expect(d.calls).toContain("juso");
    expect(s).toMatchObject({ ok: false });
    const r = await lookupProperty(
      { pnu: "4480025021105950001", lat: 36.598, lng: 126.659 },
      KEYS,
      d,
    );
    expect(d.calls).toEqual(
      expect.arrayContaining(["building", "vworld", "tour"]),
    );
    expect(r.building.ok).toBe(false);
    expect(r.land.ok).toBe(false);
    expect(r.tour.ok).toBe(false);
  });

  it("좌표가 없으면 관광지는 조회하지 않고 실패로 알린다", async () => {
    const r = await lookupProperty(
      { pnu: "1111111111100010000", lat: null, lng: null },
      KEYS,
      deps(),
    );
    expect(r.building.ok).toBe(false);
    expect(r.tour).toMatchObject({
      ok: false,
      error: expect.stringContaining("좌표"),
    });
  });
});

describe("출처별로 따로 성공·실패", () => {
  it("대장은 성공, 토지는 실패해도 대장 값은 돌려준다", async () => {
    const d = deps({
      responses: {
        building: {
          response: {
            header: { resultCode: "00" },
            body: { items: { item: { totArea: "60", strctCdNm: "목구조" } } },
          },
        },
      },
    });
    const r = await lookupProperty(
      { pnu: "4480025021103120001", lat: null, lng: null },
      KEYS,
      d,
    );
    expect(r.building).toMatchObject({
      ok: true,
      source: "buildingRegistry",
      fetchedAt: "2026-10-13T00:00:00.000Z",
    });
    expect(r.land.ok).toBe(false);
  });

  it("캐시에 있으면 외부를 부르지 않고 캐시 시각을 쓴다", async () => {
    const d = deps({
      readCache: async <T>() => ({
        value: { found: false, facts: {} } as T,
        fetchedAt: "2026-10-01T00:00:00.000Z",
      }),
    });
    const r = await lookupProperty(
      { pnu: "4480025021103120001", lat: null, lng: null },
      KEYS,
      d,
    );
    expect(d.calls).not.toContain("building");
    expect(r.building).toMatchObject({
      ok: true,
      fetchedAt: "2026-10-01T00:00:00.000Z",
    });
  });

  it("토지 빈 응답은 저장하지 않고 실패로, 예전에 저장된 빈 응답은 무시하고 다시 부른다 (10/20)", async () => {
    const written: string[] = [];
    const d = deps({
      readCache: async <T>(api: string) =>
        api === "land-v2"
          ? {
              value: {
                landCategory: null,
                zoning: null,
                officialLandPrice: null,
                priceYear: null,
                landArea: null,
                roadSide: null,
                terrain: null,
                landUse: null,
              } as T,
              fetchedAt: "2026-10-19T13:08:49.646Z",
            }
          : null,
      writeCache: async (api) => {
        written.push(api);
      },
      responses: { vworld: { landCharacteristicss: { field: [] } } },
    });
    const r = await lookupProperty(
      { pnu: "4480025021105950001", lat: null, lng: null },
      KEYS,
      d,
    );
    expect(d.calls).toContain("vworld");
    expect(r.land).toMatchObject({
      ok: false,
      error: expect.stringContaining("비어 있습니다"),
    });
    expect(written).not.toContain("land-v2");
  });

  it("브이월드 키가 임시값(pending)이면 토지만 건너뛴다", async () => {
    const d = deps();
    const r = await lookupProperty(
      { pnu: "4480025021103120001", lat: null, lng: null },
      { ...KEYS, vworld: "pending" },
      d,
    );
    expect(d.calls).toEqual(["building"]);
    expect(r.land).toMatchObject({ ok: false });
  });

  it("키가 없으면 호출하지 않고 실패로 알린다", async () => {
    const d = deps();
    const r = await searchAddress("홍성군", {}, d);
    expect(d.calls).toEqual([]);
    expect(r).toMatchObject({ ok: false });
  });
});

describe("도로명주소 장애 시 카카오 대체 검색 (11/26)", () => {
  const kakao = {
    documents: [
      {
        address_name: "충남 홍성군 홍성읍 오관리 595-1",
        x: "126.659",
        y: "36.598",
        address: {
          address_name: "충남 홍성군 홍성읍 오관리 595-1",
          b_code: "4480025021",
          mountain_yn: "N",
          main_address_no: "595",
          sub_address_no: "1",
        },
        road_address: {
          address_name: "충남 홍성군 홍성읍 조양로14번길 54-12",
          main_building_no: "54",
        },
      },
    ],
  };

  it("도로명주소가 실패하면 카카오 후보(PNU·좌표 포함)를 돌려준다", async () => {
    const d = deps({ responses: { kakaoSearch: kakao } });
    const r = await searchAddress("오관리 595-1", KEYS, d);
    expect(d.calls).toEqual(["juso", "kakaoSearch"]);
    expect(r).toMatchObject({
      ok: true,
      source: "kakao",
      value: [
        {
          addressRoad: "충남 홍성군 홍성읍 조양로14번길 54-12",
          addressJibun: "충남 홍성군 홍성읍 오관리 595-1",
          pnu: "4480025021105950001",
          lat: 36.598,
          lng: 126.659,
        },
      ],
    });
  });

  it("번지 없는 도로 이름만의 결과는 후보에서 뺀다", async () => {
    const d = deps({
      responses: {
        kakaoSearch: {
          documents: [
            {
              address_name: "충남 홍성군 홍성읍 조양로",
              x: "126.66",
              y: "36.60",
              address: null,
              road_address: { address_name: "충남 홍성군 홍성읍 조양로" },
            },
          ],
        },
      },
    });
    const r = await searchAddress("홍성군 홍성읍 조양로", KEYS, d);
    expect(r).toMatchObject({ ok: true, source: "kakao", value: [] });
  });

  it("도로명주소가 정상이면(결과 0건이어도) 카카오로 대신 찾지 않는다", async () => {
    const d = deps({
      responses: {
        juso: {
          results: {
            common: { errorCode: "0", errorMessage: "정상" },
            juso: [],
          },
        },
        kakaoSearch: kakao,
      },
    });
    const r = await searchAddress("없는 주소", KEYS, d);
    expect(d.calls).toEqual(["juso"]);
    expect(r).toMatchObject({ ok: true, source: "juso", value: [] });
  });

  it("카카오도 실패하면 두 사유를 함께 알린다", async () => {
    const r = await searchAddress("오관리 595-1", KEYS, deps());
    expect(r).toMatchObject({
      ok: false,
      error: expect.stringContaining("카카오 대체 검색도 실패"),
    });
  });
});

describe("주변 관광지 경로 기준 (11.7)", () => {
  const TOUR = {
    response: {
      body: {
        items: {
          item: [
            { title: "가까운데 돌아감", mapx: "126.661", mapy: "36.601" },
            { title: "조금 멀지만 빠름", mapx: "126.70", mapy: "36.62" },
            { title: "중간", mapx: "126.68", mapy: "36.61" },
            { title: "넷째", mapx: "126.72", mapy: "36.64" },
            { title: "다섯째", mapx: "126.74", mapy: "36.65" },
            { title: "여섯째(경로 조회 안 함)", mapx: "126.9", mapy: "36.8" },
          ],
        },
      },
    },
  };
  // 목적지(경도)에 따라 다른 이동시간
  const minutesByLng: Record<string, number> = {
    "126.661": 25,
    "126.7": 8,
    "126.68": 12,
    "126.72": 30,
    "126.74": 40,
  };
  const directions = (url: string) => {
    const dest = new URL(url).searchParams.get("destination")!.split(",")[0];
    const min = minutesByLng[String(Number(dest))];
    if (min === undefined) throw new Error("모르는 목적지");
    return {
      routes: [
        { result_code: 0, summary: { duration: min * 60, distance: 5000 } },
      ],
    };
  };

  it("직선 가까운 5곳의 차량 경로를 찾고 이동시간 짧은 3곳, 다 찾으면 저장", async () => {
    const urls: string[] = [];
    const written: string[] = [];
    const d = deps({
      fetchJson: async (url, { api, headers }) => {
        if (api === "tour") return TOUR;
        if (api === "kakaoDirections") {
          expect(headers?.Authorization).toBe("KakaoAK k");
          urls.push(url);
          return directions(url);
        }
        throw new Error(`${api} 실패`);
      },
      writeCache: async (api) => {
        written.push(api);
      },
    });
    const r = await lookupProperty(
      { pnu: null, lat: 36.6, lng: 126.66 },
      KEYS,
      d,
    );
    expect(urls).toHaveLength(5);
    expect(new URL(urls[0]).searchParams.get("origin")).toBe("126.66,36.6");
    expect(
      r.tour.ok && r.tour.value.map((s) => [s.title, s.route?.minutes]),
    ).toEqual([
      ["조금 멀지만 빠름", 8],
      ["중간", 12],
      ["가까운데 돌아감", 25],
    ]);
    expect(written).toContain("tour-v3");
  });

  it("길찾기가 일부 실패하면 그곳은 직선거리로 두고, 저장하지 않는다(다음에 다시 시도)", async () => {
    const written: string[] = [];
    const d = deps({
      fetchJson: async (url, { api }) => {
        if (api === "tour") return TOUR;
        if (url.includes("126.7%2C")) throw new Error("길찾기 시간 초과");
        return directions(url);
      },
      writeCache: async (api) => {
        written.push(api);
      },
    });
    const r = await lookupProperty(
      { pnu: null, lat: 36.6, lng: 126.66 },
      KEYS,
      d,
    );
    expect(r.tour.ok).toBe(true);
    if (!r.tour.ok) return;
    expect(r.tour.value.map((s) => s.title)).toEqual([
      "중간",
      "가까운데 돌아감",
      "넷째",
    ]);
    expect(written).not.toContain("tour-v3");
  });

  it("카카오 키가 없으면 직선거리 가까운 3곳 (경로 없음)", async () => {
    const d = deps({ responses: { tour: TOUR } });
    const r = await lookupProperty(
      { pnu: null, lat: 36.6, lng: 126.66 },
      { ...KEYS, kakao: undefined },
      d,
    );
    expect(d.calls).not.toContain("kakaoDirections");
    expect(r.tour.ok && r.tour.value.map((s) => [s.title, s.route])).toEqual([
      ["가까운데 돌아감", null],
      ["중간", null],
      ["조금 멀지만 빠름", null],
    ]);
  });
});

describe("대장 대지/산 구분이 주소와 다를 때 (12/15)", () => {
  const found = {
    response: {
      header: { resultCode: "00" },
      body: {
        items: { item: { totArea: "298.76", strctCdNm: "철근콘크리트구조" } },
      },
    },
  };
  const none = {
    response: { header: { resultCode: "00" }, body: { items: "" } },
  };
  function byPlat(answer: Record<string, unknown>) {
    const urls: string[] = [];
    const d = deps({
      fetchJson: async (url, { api }) => {
        if (api !== "building") throw new Error(`${api} 실패`);
        urls.push(url);
        return answer[new URL(url).searchParams.get("platGbCd")!];
      },
    });
    return { d, urls };
  }

  it("일반 지번으로 없으면 산 지번으로 다시 찾는다", async () => {
    const { d, urls } = byPlat({ "0": none, "1": found });
    const r = await lookupProperty(
      { pnu: "4420035022100740006", lat: null, lng: null },
      KEYS,
      d,
    );
    expect(urls.map((u) => new URL(u).searchParams.get("platGbCd"))).toEqual([
      "0",
      "1",
    ]);
    expect(r.building).toMatchObject({
      ok: true,
      value: { found: true, facts: { floorArea: 298.76 } },
    });
  });

  it("처음에 찾으면 다시 부르지 않고, 둘 다 없으면 대장 없음", async () => {
    const a = byPlat({ "0": found, "1": none });
    await lookupProperty(
      { pnu: "4420035022100740006", lat: null, lng: null },
      KEYS,
      a.d,
    );
    expect(a.urls).toHaveLength(1);
    const b = byPlat({ "0": none, "1": none });
    const r = await lookupProperty(
      { pnu: "4420035022100740006", lat: null, lng: null },
      KEYS,
      b.d,
    );
    expect(b.urls).toHaveLength(2);
    expect(r.building).toMatchObject({ ok: true, value: { found: false } });
  });
});

describe("PNU → 건축물대장 조회 값", () => {
  it("시군구·법정동·대지/산·번·지", () => {
    expect(buildingParams("4480025021203120001")).toEqual({
      sigunguCd: "44800",
      bjdongCd: "25021",
      platGbCd: "1",
      bun: "0312",
      ji: "0001",
    });
  });
});
