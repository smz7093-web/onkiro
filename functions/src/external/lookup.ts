// 주소 검색·빈집 정보 조회 (task.md 4.1~4.6). 캐시 → 외부 API 순서로 조회한다.
// - 시연용 저장 데이터(config/demo 스위치·실패 시 대체)는 11/14 시연이 끝나 뺐다. 실패하면 화면이 직접 입력으로 안내한다.
// - 출처별(대장·토지·관광)로 따로 실패할 수 있다. 하나가 실패해도 나머지는 돌려준다(화면은 실패한 값만 직접 입력).

import { logger } from "firebase-functions";
import {
  parseBuildingTitle,
  parseJuso,
  parseKakaoAddress,
  parseKakaoCandidates,
  parseLandCharacteristics,
  parseDirections,
  parseTourCandidates,
  rankSpots,
  type AddressCandidate,
  type BuildingFacts,
  type LandFacts,
  type TourRoute,
  type TourSpot,
} from "./parsers.js";

export const ENDPOINTS = {
  juso: "https://business.juso.go.kr/addrlink/addrLinkApi.do",
  kakaoAddress: "https://dapi.kakao.com/v2/local/search/address.json",
  // 카카오모빌리티 자동차 길찾기 (11.7, 하루 1만 건 무료). 카카오디벨로퍼스 REST 키 그대로
  kakaoDirections: "https://apis-navi.kakaomobility.com/v1/directions",
  building: "https://apis.data.go.kr/1613000/BldRgstHubService/getBrTitleInfo",
  vworldLand: "https://api.vworld.kr/ned/data/getLandCharacteristics",
  tour: "https://apis.data.go.kr/B551011/KorService2/locationBasedList2",
};

// 브이월드 키는 신청할 때 적은 서비스 주소(도메인)에 묶여 있다.
// https://를 붙이면 400 Bad Request가 난다(10/14 확인) — 호스트 이름만 보낸다
export const VWORLD_DOMAIN = "onkiro-web--onkiro-2fe12.asia-east1.hosted.app";

// kakao: 도로명주소 API가 응답하지 않아 카카오 주소 검색으로 대신 찾은 후보 (11/26)
export type Source =
  "buildingRegistry" | "vworld" | "tourApi" | "juso" | "kakao";

export interface Sourced<T> {
  ok: true;
  value: T;
  source: Source;
  fetchedAt: string;
}
export interface Failed {
  ok: false;
  error: string;
}
export type Outcome<T> = Sourced<T> | Failed;

export interface Keys {
  juso?: string;
  kakao?: string;
  dataGoKr?: string;
  vworld?: string;
}

export interface Deps {
  fetchJson: (
    url: string,
    opts: { api: string; headers?: Record<string, string> },
  ) => Promise<unknown>;
  readCache: <T>(
    api: string,
    key: string,
    maxAgeDays: number,
  ) => Promise<{ value: T; fetchedAt: string } | null>;
  writeCache: (api: string, key: string, value: unknown) => Promise<void>;
  now: () => Date;
}

const CACHE_DAYS = { juso: 7, building: 30, land: 30, tour: 30 };
// 캐시 이름. 응답에서 꺼내는 값이 늘면 이름을 바꿔 이전 캐시를 쓰지 않는다 (10/14: 층수·주용도·도로 접면 등 추가)
// tour: 반경 20km 결과 (10/25 잠시 10km·tour-v2로 바꿨다가 20km로 되돌림)
// tour-v3: 경로 기준 이동시간 포함 (12/8, 11.7)
// building-v3: 대지/산 구분이 주소와 대장에서 다를 때 반대로 다시 찾음 (12/15) — 예전 '대장 없음' 저장값을 쓰지 않으려고
const CACHE_API = { building: "building-v3", land: "land-v2", tour: "tour-v3" };

// 경로를 조회할 관광지 수 (직선거리 가까운 순). 이 중 이동시간 짧은 3곳을 보인다
export const TOUR_ROUTE_CANDIDATES = 5;

// 주변 관광지 조회 반경(m). 사업계획서 2-1도 '반경 20km'로 맞춘다 (PM 결정 10/25)
export const TOUR_RADIUS_M = 20_000;

const qs = (params: Record<string, string | number>) =>
  new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)]),
  ).toString();

const fail = (e: unknown): Failed => ({
  ok: false,
  error: e instanceof Error ? e.message : String(e),
});

// 캐시 → 외부 호출 → 캐시 저장
async function cached<T>(
  deps: Deps,
  api: string,
  key: string,
  days: number,
  source: Source,
  load: () => Promise<T>,
  // 빈 응답이면 저장하지 않고 실패로 본다. 예전에 저장된 빈 응답도 쓰지 않는다 (10/20)
  isEmpty?: (value: T) => boolean,
  // false면 이번 값은 돌려주되 저장하지 않는다 (경로 조회가 일부 실패한 관광지 등, 12/8)
  shouldCache?: (value: T) => boolean,
): Promise<Sourced<T>> {
  const hit = await deps.readCache<T>(api, key, days).catch(() => null);
  if (hit && !isEmpty?.(hit.value))
    return { ok: true, value: hit.value, source, fetchedAt: hit.fetchedAt };
  const value = await load();
  if (isEmpty?.(value)) throw new Error(`${api} 응답이 비어 있습니다`);
  if (shouldCache?.(value) !== false)
    await deps.writeCache(api, key, value).catch(() => {});
  return { ok: true, value, source, fetchedAt: deps.now().toISOString() };
}

// ── 4.2 주소 검색 ──────────────────────────────────────────────────────────

export async function searchAddress(
  keyword: string,
  keys: Keys,
  deps: Deps,
): Promise<Outcome<AddressCandidate[]>> {
  let jusoError: unknown;
  try {
    if (!keys.juso) throw new Error("도로명주소 API 키가 없습니다");
    return await cached(
      deps,
      "juso",
      keyword.replace(/\s+/g, " ").trim(),
      CACHE_DAYS.juso,
      "juso",
      async () => {
        const raw = await deps.fetchJson(
          `${ENDPOINTS.juso}?${qs({ confmKey: keys.juso!, currentPage: 1, countPerPage: 10, keyword, resultType: "json" })}`,
          { api: "juso" },
        );
        const list = parseJuso(raw);
        // 좌표 보완(카카오). 실패해도 후보는 돌려준다
        if (keys.kakao) {
          await Promise.all(
            list.slice(0, 5).map(async (c) => {
              try {
                const k = await deps.fetchJson(
                  `${ENDPOINTS.kakaoAddress}?${qs({ query: c.addressRoad })}`,
                  {
                    api: "kakaoAddress",
                    headers: { Authorization: `KakaoAK ${keys.kakao}` },
                  },
                );
                const xy = parseKakaoAddress(k);
                if (xy) Object.assign(c, xy);
              } catch {
                // 좌표 없이 진행 (관광지 조회만 빠진다)
              }
            }),
          );
        }
        return list;
      },
    );
  } catch (e) {
    jusoError = e;
  }
  // 도로명주소 API에 문제가 있을 때만 카카오 주소 검색으로 대신 찾는다 (11/26 PM 결정).
  // 결과가 0건인 것은 문제가 아니므로 대신 찾지 않는다(위에서 정상 반환). 대체 결과는 캐시하지 않는다(다음엔 다시 도로명주소부터)
  const jusoMsg = fail(jusoError).error;
  if (!keys.kakao) return fail(jusoError);
  try {
    const raw = await deps.fetchJson(
      `${ENDPOINTS.kakaoAddress}?${qs({ query: keyword, analyze_type: "similar", size: 10 })}`,
      {
        api: "kakaoSearch",
        headers: { Authorization: `KakaoAK ${keys.kakao}` },
      },
    );
    logger.warn("도로명주소 실패 → 카카오 주소 검색으로 대신 찾음", {
      juso: jusoMsg,
    });
    return {
      ok: true,
      value: parseKakaoCandidates(raw),
      source: "kakao",
      fetchedAt: deps.now().toISOString(),
    };
  } catch (e) {
    return {
      ok: false,
      error: `${jusoMsg} / 카카오 대체 검색도 실패: ${fail(e).error}`,
    };
  }
}

// ── 4.3~4.5 빈집 정보 조회 ─────────────────────────────────────────────────

export interface PropertyLookup {
  building: Outcome<{ found: boolean; facts: BuildingFacts }>;
  land: Outcome<LandFacts>;
  tour: Outcome<TourSpot[]>;
}

// PNU 19자리 → 건축물대장 조회 파라미터
export function buildingParams(pnu: string) {
  return {
    sigunguCd: pnu.slice(0, 5),
    bjdongCd: pnu.slice(5, 10),
    platGbCd: pnu[10] === "2" ? "1" : "0",
    bun: pnu.slice(11, 15),
    ji: pnu.slice(15, 19),
  };
}

export async function lookupProperty(
  input: { pnu: string | null; lat: number | null; lng: number | null },
  keys: Keys,
  deps: Deps,
): Promise<PropertyLookup> {
  const pnu = input.pnu;

  const building = (async (): Promise<PropertyLookup["building"]> => {
    try {
      if (!pnu)
        throw new Error("필지번호(PNU)가 없어 건축물대장을 조회할 수 없습니다");
      if (!keys.dataGoKr) throw new Error("공공데이터포털 API 키가 없습니다");
      return await cached(
        deps,
        CACHE_API.building,
        pnu,
        CACHE_DAYS.building,
        "buildingRegistry",
        async () => {
          const fetchTitle = (params: ReturnType<typeof buildingParams>) =>
            deps
              .fetchJson(
                `${ENDPOINTS.building}?${qs({ serviceKey: keys.dataGoKr!, ...params, _type: "json", numOfRows: 20, pageNo: 1 })}`,
                { api: "building" },
              )
              .then(parseBuildingTitle);
          const params = buildingParams(pnu);
          const first = await fetchTitle(params);
          if (first.found) return first;
          // 도로명주소는 일반 지번인데 대장은 '산' 지번(또는 그 반대)으로 올라간 집이 있다
          // (12/15 아산 음봉면 충무로604번길 28: 주소 동천리 74-6, 대장 동천리 산74-6)
          return fetchTitle({
            ...params,
            platGbCd: params.platGbCd === "1" ? "0" : "1",
          });
        },
      );
    } catch (e) {
      return fail(e);
    }
  })();

  const land = (async (): Promise<PropertyLookup["land"]> => {
    try {
      if (!pnu)
        throw new Error("필지번호(PNU)가 없어 토지정보를 조회할 수 없습니다");
      // 'pending'은 승인 전 임시값(배포 도구가 선언된 키를 모두 요구한다)
      if (!keys.vworld || keys.vworld === "pending")
        throw new Error("브이월드 API 키가 없습니다");
      return await cached(
        deps,
        CACHE_API.land,
        pnu,
        CACHE_DAYS.land,
        "vworld",
        async () =>
          parseLandCharacteristics(
            await deps.fetchJson(
              `${ENDPOINTS.vworldLand}?${qs({ key: keys.vworld!, domain: VWORLD_DOMAIN, pnu, format: "json", numOfRows: 100, pageNo: 1 })}`,
              { api: "vworld" },
            ),
          ),
        // 10/19 오관리 595-1: 브이월드가 한 번 빈 응답을 줘서 30일간 토지 값이 모두 비어 보였다
        (v) => Object.values(v).every((x) => x === null),
      );
    } catch (e) {
      return fail(e);
    }
  })();

  const tour = (async (): Promise<PropertyLookup["tour"]> => {
    try {
      const { lat, lng } = input;
      if (lat === null || lng === null)
        throw new Error("좌표가 없어 주변 관광지를 조회할 수 없습니다");
      if (!keys.dataGoKr) throw new Error("공공데이터포털 API 키가 없습니다");
      const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
      let allRouted = false;
      return await cached(
        deps,
        CACHE_API.tour,
        key,
        CACHE_DAYS.tour,
        "tourApi",
        async () => {
          const candidates = parseTourCandidates(
            await deps.fetchJson(
              `${ENDPOINTS.tour}?${qs({
                serviceKey: keys.dataGoKr!,
                MobileOS: "ETC",
                MobileApp: "onkiro",
                _type: "json",
                mapX: lng,
                mapY: lat,
                radius: TOUR_RADIUS_M,
                contentTypeId: 12,
                arrange: "E",
                numOfRows: 30,
                pageNo: 1,
              })}`,
              { api: "tour" },
            ),
            lat,
            lng,
            TOUR_ROUTE_CANDIDATES,
          );
          // 경로 기준 이동 (11.7). 키가 없거나 실패하면 그 관광지는 직선거리로 대신한다
          allRouted = true;
          const routeErrors: string[] = [];
          const spots: TourSpot[] = await Promise.all(
            candidates.map(async (c) => {
              let route: TourRoute | null = null;
              if (keys.kakao)
                try {
                  route = parseDirections(
                    await deps.fetchJson(
                      `${ENDPOINTS.kakaoDirections}?${qs({
                        origin: `${lng},${lat}`,
                        destination: `${c.lng},${c.lat}`,
                        priority: "RECOMMEND",
                        summary: "true",
                      })}`,
                      {
                        api: "kakaoDirections",
                        headers: { Authorization: `KakaoAK ${keys.kakao}` },
                      },
                    ),
                  );
                } catch (e) {
                  route = null;
                  routeErrors.push(e instanceof Error ? e.message : String(e));
                }
              if (!route) allRouted = false;
              return { title: c.title, distanceKm: c.distanceKm, route };
            }),
          );
          // 키 거부·한도 초과 등은 화면에선 직선거리로만 보여 알아채기 어려워 로그에 남긴다
          if (routeErrors.length)
            logger.warn("관광지 경로 조회 실패 → 직선거리로 대신함", {
              failed: routeErrors.length,
              of: candidates.length,
              first: routeErrors[0],
            });
          return rankSpots(spots);
        },
        undefined,
        // 후보 5곳의 경로를 다 찾았을 때만 30일 저장 (일부 실패는 다음 조회 때 다시 시도 —
        // 실패한 곳이 실제로는 더 가까울 수 있어서)
        () => allRouted,
      );
    } catch (e) {
      return fail(e);
    }
  })();

  return { building: await building, land: await land, tour: await tour };
}
