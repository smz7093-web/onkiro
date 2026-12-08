// 외부 조회 결과를 확인 단계 값에 합친다 (task.md 4.3~4.5, 6.3).
// 형태는 functions/src/external/lookup.ts의 PropertyLookup과 같다.
// 이 파일은 React·Firebase를 import하지 않는다.

import {
  manualFact,
  type Fact,
  type FactKey,
  type Facts,
  type FactSource,
} from "./facts";

// kakao: 도로명주소 API 장애 때 카카오 주소 검색으로 대신 찾은 주소 후보 (11/26, 주소 검색에만 쓰인다)
export type LookupSource =
  "buildingRegistry" | "vworld" | "tourApi" | "juso" | "kakao" | "demoFixture";

export type Outcome<T> =
  | { ok: true; value: T; source: LookupSource; fetchedAt: string }
  | { ok: false; error: string };

export interface BuildingFacts {
  floorArea: number | null;
  landArea: number | null;
  structure: string | null;
  roofStructure: string | null;
  approvalDate: string | null;
  // 10/14 추가 — 이전 캐시·저장 데이터에는 없을 수 있다
  floors?: number | null;
  mainPurpose?: string | null;
}

export interface LandFacts {
  landCategory: string | null;
  zoning: string | null;
  officialLandPrice: number | null;
  priceYear: string | null;
  // 토지면적(㎡). 10/14 추가 — 이전 캐시·저장 데이터에는 없을 수 있다
  landArea?: number | null;
  roadSide?: string | null;
  terrain?: string | null;
  landUse?: string | null;
}

// 경로 기준 이동 (카카오모빌리티 자동차 길찾기, 11.7). 도보는 경로 1.2km 이하일 때 시속 4km 추정
export interface TourRoute {
  mode: "car" | "walk";
  minutes: number;
  km: number;
}

export interface TourSpot {
  title: string;
  distanceKm: number; // 직선거리
  // 경로 조회 실패·12/8 이전에 저장한 진단은 없음 → 직선거리로 보인다
  route?: TourRoute | null;
}

// 관광지 한 곳의 이동 표시 ("차량 13분 · 8.3km", "도보 약 15분 · 1.0km", 경로가 없으면 "직선 1.2km")
export function tourDistanceLabel(s: TourSpot): string {
  const r = s.route;
  if (!r) return `직선 ${s.distanceKm.toFixed(1)}km`;
  return r.mode === "walk"
    ? `도보 약 ${r.minutes}분 · ${r.km.toFixed(1)}km`
    : `차량 ${r.minutes}분 · ${r.km.toFixed(1)}km`;
}

export interface PropertyLookup {
  building: Outcome<{ found: boolean; facts: BuildingFacts }>;
  land: Outcome<LandFacts>;
  tour: Outcome<TourSpot[]>;
}

// 빈집 문서에 남기는 주변 관광지 (SIM-04 시연판: 직선거리)
export interface Nearby {
  spots: TourSpot[];
  source: LookupSource;
  fetchedAt: string;
}

const factSource = (s: LookupSource): FactSource =>
  s === "demoFixture"
    ? "demoFixture"
    : s === "vworld"
      ? "vworld"
      : "buildingRegistry";

// 사용자가 이미 값을 넣은 칸은 건드리지 않는다. 비어 있거나(결측) 아직 없는 칸만 조회값으로 채운다.
function fill(
  facts: Facts,
  key: FactKey,
  value: number | string | null,
  source: FactSource,
  fetchedAt: string,
) {
  const cur = facts[key];
  if (cur && cur.value !== null) return;
  const f: Fact = {
    value,
    source,
    fetchedAt,
    userEdited: false,
    originalValue: null,
  };
  facts[key] =
    value === null && !cur ? { ...manualFact(null), source, fetchedAt } : f;
}

export interface MergeResult {
  facts: Facts;
  nearby: Nearby | null;
  // 대장 조회는 됐는데 건물이 없을 때 (화면이 '대장 없음' 선택을 권한다)
  registryNotFound: boolean;
  // 출처별 실패 메시지 (화면에 '직접 입력해 주세요'와 함께 보여준다)
  failures: { source: "building" | "land" | "tour"; error: string }[];
}

export function mergeLookup(
  current: Facts,
  lookup: PropertyLookup,
): MergeResult {
  const facts: Facts = { ...current };
  const failures: MergeResult["failures"] = [];
  let registryNotFound = false;

  if (lookup.building.ok) {
    const { found, facts: b } = lookup.building.value;
    registryNotFound = !found;
    if (found) {
      const s = factSource(lookup.building.source);
      const at = lookup.building.fetchedAt;
      fill(facts, "floorArea", b.floorArea, s, at);
      fill(facts, "landArea", b.landArea, s, at);
      fill(facts, "structure", b.structure, s, at);
      fill(facts, "roofStructure", b.roofStructure, s, at);
      fill(facts, "approvalDate", b.approvalDate, s, at);
      fill(facts, "floors", b.floors ?? null, s, at);
      fill(facts, "mainPurpose", b.mainPurpose ?? null, s, at);
    }
  } else failures.push({ source: "building", error: lookup.building.error });

  if (lookup.land.ok) {
    const s = factSource(lookup.land.source);
    const at = lookup.land.fetchedAt;
    fill(facts, "landCategory", lookup.land.value.landCategory, s, at);
    fill(facts, "zoning", lookup.land.value.zoning, s, at);
    fill(
      facts,
      "officialLandPrice",
      lookup.land.value.officialLandPrice,
      s,
      at,
    );
    // 대장에 대지면적이 없을 때만 토지면적으로 채운다 (대장 값이 먼저 들어가 있으면 건드리지 않는다)
    fill(facts, "landArea", lookup.land.value.landArea ?? null, s, at);
    fill(facts, "roadSide", lookup.land.value.roadSide ?? null, s, at);
    fill(facts, "terrain", lookup.land.value.terrain ?? null, s, at);
    fill(facts, "landUse", lookup.land.value.landUse ?? null, s, at);
  } else failures.push({ source: "land", error: lookup.land.error });

  const nearby = lookup.tour.ok
    ? {
        spots: lookup.tour.value,
        source: lookup.tour.source,
        fetchedAt: lookup.tour.fetchedAt,
      }
    : null;
  if (!lookup.tour.ok)
    failures.push({ source: "tour", error: lookup.tour.error });

  return { facts, nearby, registryNotFound, failures };
}
