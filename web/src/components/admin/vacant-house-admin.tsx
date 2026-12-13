"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Card, Notice, Pill, type PillTone } from "@/components/ui";
import {
  headsCsv,
  housesCsv,
  matchesQuery,
  STATUS_LABELS,
  STATUSES,
  type VacantHouseStatus,
} from "@/lib/vacant-houses/model";
import {
  deleteVacantHouse,
  listVacantHouses,
  listVillageHeads,
  setVacantStatus,
  vacantPhotoUrl,
  type VacantHouse,
  type VillageHead,
} from "@/lib/vacant-houses/store";
import { useStaff } from "./staff-context";
import { VacantHouseForm } from "./vacant-house-form";
import { VacantHouseImport, VillageHeadImport } from "./vacant-house-import";
import { VillageHeadList } from "./village-head-list";

const TONE: Record<VacantHouseStatus, PillTone> = {
  new: "neutral",
  contacted: "info",
  visited: "good",
  excluded: "crit",
};

type Tab = "houses" | "heads";
type Mode =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "import" }
  | { kind: "edit"; house: VacantHouse };

const selectClass =
  "h-12 rounded-lg border border-line-2 bg-surface px-3 text-base";

const NO_VILLAGE = "__none__";

function today() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

export function downloadCsv(csv: string, filename: string) {
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// 빈집 목록 (12/1, PM 요청). 관리자만 — 이장님 연락처가 있어 보안 규칙도 관리자만 읽게 막는다
export function VacantHouseAdmin() {
  const { user, name, permissions } = useStaff();
  const isAdmin = permissions.role === "admin";
  const [houses, setHouses] = useState<VacantHouse[] | null>(null);
  const [heads, setHeads] = useState<VillageHead[] | null>(null);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<Tab>("houses");
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [headImport, setHeadImport] = useState(false);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<VacantHouseStatus | "all">("all");
  const [village, setVillage] = useState("all");
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [h, v] = await Promise.all([
        listVacantHouses(),
        listVillageHeads(),
      ]);
      setHouses(h);
      setHeads(v);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    Promise.all([listVacantHouses(), listVillageHeads()]).then(
      ([h, v]) => {
        if (cancelled) return;
        setHouses(h);
        setHeads(v);
      },
      () => !cancelled && setError(true),
    );
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  const headMap = useMemo(
    () => new Map((heads ?? []).map((h) => [h.unit, h])),
    [heads],
  );
  const countByUnit = useMemo(() => {
    const m = new Map<string, number>();
    for (const h of houses ?? [])
      if (h.village) m.set(h.village, (m.get(h.village) ?? 0) + 1);
    return m;
  }, [houses]);
  const villages = useMemo(
    () =>
      [...countByUnit.keys()].sort((a, b) =>
        a.localeCompare(b, "ko", { numeric: true }),
      ),
    [countByUnit],
  );
  const sorted = useMemo(
    () =>
      [...(houses ?? [])].sort((a, b) =>
        (a.manageNo ?? a.address).localeCompare(b.manageNo ?? b.address, "ko", {
          numeric: true,
        }),
      ),
    [houses],
  );
  const shown = sorted.filter(
    (h) =>
      (status === "all" || h.status === status) &&
      (village === "all" ||
        (village === NO_VILLAGE ? !h.village : h.village === village)) &&
      matchesQuery(h, h.village ? (headMap.get(h.village) ?? null) : null, q),
  );

  if (!isAdmin)
    return (
      <p role="alert" className="text-base">
        빈집 목록은 관리자만 볼 수 있습니다.
      </p>
    );

  async function remove(h: VacantHouse) {
    if (
      !window.confirm(
        `'${h.address}'을(를) 목록에서 지울까요? 사진도 함께 지워지고 되돌릴 수 없습니다.`,
      )
    )
      return;
    try {
      await deleteVacantHouse(h);
      setNotice(`'${h.address}'을(를) 지웠습니다.`);
      await reload();
    } catch {
      setNotice("지우지 못했습니다.");
    }
  }

  async function changeStatus(h: VacantHouse, s: VacantHouseStatus) {
    try {
      await setVacantStatus(h, s, user, name);
      setHouses(
        (xs) => xs?.map((x) => (x.id === h.id ? { ...x, status: s } : x)) ?? xs,
      );
    } catch {
      setNotice("상태를 바꾸지 못했습니다.");
    }
  }

  const done = (msg: string) => {
    setMode({ kind: "list" });
    setHeadImport(false);
    setNotice(msg);
    void reload();
  };
  const open = (m: Mode) => {
    setNotice(null);
    setMode(m);
  };
  const busy = mode.kind !== "list" || headImport;

  const linked = (houses ?? []).filter(
    (h) => h.village && headMap.has(h.village),
  ).length;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">빈집 목록</h1>
      <p className="text-base text-ink-2">
        따로 모은 빈집과 영농회(마을)별 담당 이장님 연락처를 모아 둡니다. 빈집은
        &lsquo;영농회&rsquo;로 이장님과 이어집니다. 이장님 성함·연락처가 들어
        있어 <b>관리자만</b> 볼 수 있고, 연락처는 빈집 상담·현장 확인 연락에만
        씁니다.
      </p>

      <div role="tablist" aria-label="빈집 목록 보기" className="flex gap-2">
        {(
          [
            ["houses", `빈집 ${houses ? houses.length : ""}`],
            ["heads", `이장님 연락처 ${heads ? heads.length : ""}`],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            disabled={busy}
            onClick={() => setTab(t)}
            className={`h-12 rounded-lg border px-4 text-base disabled:opacity-40 ${
              tab === t
                ? "border-accent bg-accent-soft font-semibold text-accent"
                : "border-line-2 bg-surface text-ink-2"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <Notice tone="info" role="status">
          {notice}
        </Notice>
      )}

      {error ? (
        <p role="alert" className="text-base">
          불러오지 못했습니다. 2단계 인증으로 로그인했는지 확인해 주세요.
        </p>
      ) : !houses || !heads ? (
        <p className="text-base">불러오는 중…</p>
      ) : tab === "heads" ? (
        headImport ? (
          <VillageHeadImport
            heads={heads}
            onDone={done}
            onCancel={() => setHeadImport(false)}
          />
        ) : (
          <VillageHeadList
            heads={heads}
            countByUnit={countByUnit}
            onChanged={(msg) => {
              setNotice(msg);
              void reload();
            }}
            onImport={() => {
              setNotice(null);
              setHeadImport(true);
            }}
            onDownload={() =>
              downloadCsv(
                headsCsv(heads, (u) => countByUnit.get(u) ?? 0),
                `이장님연락처_${today()}.csv`,
              )
            }
            onShowHouses={(unit) => {
              setVillage(unit);
              setStatus("all");
              setQ("");
              setTab("houses");
            }}
          />
        )
      ) : (
        <>
          {mode.kind === "add" && (
            <VacantHouseForm
              house={null}
              heads={heads}
              onDone={() => done("추가했습니다.")}
              onCancel={() => setMode({ kind: "list" })}
            />
          )}
          {mode.kind === "edit" && (
            <VacantHouseForm
              key={mode.house.id}
              house={mode.house}
              heads={heads}
              onDone={() => done("저장했습니다.")}
              onCancel={() => setMode({ kind: "list" })}
            />
          )}
          {mode.kind === "import" && (
            <VacantHouseImport
              houses={houses}
              heads={heads}
              onDone={done}
              onCancel={() => setMode({ kind: "list" })}
            />
          )}

          {mode.kind === "list" && (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => open({ kind: "add" })}>
                빈집 추가
              </Button>
              <Button onClick={() => open({ kind: "import" })}>
                엑셀에서 한꺼번에 올리기
              </Button>
              <Button
                onClick={() =>
                  downloadCsv(
                    housesCsv(
                      shown.map((h) => ({
                        ...h,
                        photoName: h.photo?.name ?? null,
                      })),
                      headMap,
                    ),
                    `빈집목록_${today()}.csv`,
                  )
                }
                disabled={shown.length === 0}
              >
                보이는 목록 CSV로 내려받기
              </Button>
            </div>
          )}

          {houses.length === 0 ? (
            <p className="text-base text-ink-2">
              아직 등록된 빈집이 없습니다. 이장님 연락처를 먼저 올리면(이장님
              연락처 탭) 빈집을 올릴 때 바로 이어집니다.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <input
                  className="h-12 min-w-0 flex-1 rounded-lg border border-line-2 bg-surface px-3 text-base"
                  placeholder="주소·관리번호·영농회·이장님 성함·연락처·메모로 찾기"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  aria-label="빈집 찾기"
                />
                <select
                  className={selectClass}
                  value={village}
                  onChange={(e) => setVillage(e.target.value)}
                  aria-label="영농회"
                >
                  <option value="all">모든 영농회</option>
                  {villages.map((v) => (
                    <option key={v} value={v}>
                      {v} ({countByUnit.get(v)})
                    </option>
                  ))}
                  <option value={NO_VILLAGE}>영농회 모름</option>
                </select>
                <select
                  className={selectClass}
                  value={status}
                  onChange={(e) =>
                    setStatus(e.target.value as VacantHouseStatus | "all")
                  }
                  aria-label="상태"
                >
                  <option value="all">모든 상태</option>
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-base">
                {shown.length === houses.length
                  ? `모두 ${houses.length}건`
                  : `${houses.length}건 중 ${shown.length}건`}
                {" · 이장님과 이어진 빈집 "}
                {linked}건{" · "}
                {STATUSES.map(
                  (s) =>
                    `${STATUS_LABELS[s]} ${houses.filter((h) => h.status === s).length}`,
                ).join(" · ")}
              </p>
              <ul className="grid gap-3 md:grid-cols-2">
                {shown.map((h) => {
                  const head = h.village ? headMap.get(h.village) : undefined;
                  return (
                    <li key={h.id}>
                      <Card className="h-full">
                        <div className="flex gap-3">
                          <Thumb house={h} />
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            {h.manageNo && (
                              <p className="text-xs text-muted">{h.manageNo}</p>
                            )}
                            <p className="text-base font-semibold break-keep">
                              {h.address}
                            </p>
                            {h.addressRoad && h.addressRoad !== h.address && (
                              <p className="text-sm text-ink-2">
                                {h.addressRoad}
                              </p>
                            )}
                            <p className="flex flex-wrap items-center gap-2 text-sm">
                              {(h.ri || h.village) && (
                                <span>
                                  {[h.ri, h.village]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              )}
                              <Pill tone={TONE[h.status]}>
                                {STATUS_LABELS[h.status]}
                              </Pill>
                            </p>
                            <p className="text-base">
                              {head ? (
                                <>
                                  이장 {head.name ?? "—"}
                                  {head.phone && (
                                    <>
                                      {" · "}
                                      <a
                                        className="text-accent underline"
                                        href={`tel:${head.phone.replace(/[^\d+]/g, "")}`}
                                      >
                                        {head.phone}
                                      </a>
                                    </>
                                  )}
                                </>
                              ) : (
                                <span className="text-sm text-muted">
                                  {h.village
                                    ? "이 영농회 이장님 연락처 없음"
                                    : "영농회 모름"}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>
                        {h.memo && (
                          <p className="text-sm whitespace-pre-wrap text-ink-2">
                            {h.memo}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            className="h-10 rounded-lg border border-line-2 bg-surface px-2 text-sm"
                            value={h.status}
                            onChange={(e) =>
                              void changeStatus(
                                h,
                                e.target.value as VacantHouseStatus,
                              )
                            }
                            aria-label={`${h.address} 상태`}
                            disabled={busy}
                          >
                            {STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {STATUS_LABELS[s]}
                              </option>
                            ))}
                          </select>
                          <Button
                            size="sm"
                            onClick={() => {
                              open({ kind: "edit", house: h });
                              // 동작 줄이기를 켠 기기에서는 바로 이동한다
                              window.scrollTo({
                                top: 0,
                                behavior: window.matchMedia(
                                  "(prefers-reduced-motion: reduce)",
                                ).matches
                                  ? "auto"
                                  : "smooth",
                              });
                            }}
                            disabled={busy}
                          >
                            고치기
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => void remove(h)}
                            disabled={busy}
                          >
                            지우기
                          </Button>
                          {h.link && (
                            <a
                              href={h.link}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="text-sm text-accent underline"
                            >
                              위치 보기
                            </a>
                          )}
                          {h.updatedAt && (
                            <span className="text-xs text-muted">
                              {h.updatedAt.toLocaleDateString("ko-KR")}{" "}
                              {h.updatedByName ?? ""}
                            </span>
                          )}
                        </div>
                      </Card>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

// 대표 사진 작게. 누르면 새 창에서 크게
function Thumb({ house }: { house: VacantHouse }) {
  const [url, setUrl] = useState<string | null>(null);
  const path = house.photo?.path;
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    vacantPhotoUrl(path).then(
      (u) => !cancelled && setUrl(u),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [path]);
  if (!path)
    return (
      <div className="grid size-24 flex-none place-items-center rounded-md bg-surface-2 text-xs text-muted">
        사진 없음
      </div>
    );
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="flex-none">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={`${house.address} 대표 사진`}
        className="size-24 rounded-md object-cover"
      />
    </a>
  ) : (
    <div className="size-24 flex-none rounded-md bg-surface-2" />
  );
}
