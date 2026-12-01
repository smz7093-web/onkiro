"use client";

import { useEffect, useMemo, useState } from "react";
import { Button, Card, CardHead, Notice } from "@/components/ui";
import {
  AddressSearchUnavailable,
  searchAddress,
  type AddressCandidate,
} from "@/lib/diagnosis/address";
import {
  emptyInput,
  LIMITS,
  STATUS_LABELS,
  STATUSES,
  toInput,
  unitKey,
  validateInput,
  type VacantHouseInput,
  type VacantHouseStatus,
} from "@/lib/vacant-houses/model";
import {
  createVacantHouse,
  updateVacantHouse,
  vacantPhotoUrl,
  type VacantHouse,
  type VillageHead,
} from "@/lib/vacant-houses/store";
import { useStaff } from "./staff-context";

export const fieldClass =
  "h-12 w-full rounded-lg border border-line-2 bg-surface px-3 text-base";

// 빈집 한 건 입력·수정 (12/1). house가 없으면 새로 만든다
export function VacantHouseForm({
  house,
  heads,
  onDone,
  onCancel,
}: {
  house: VacantHouse | null;
  heads: VillageHead[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const { user, name } = useStaff();
  const [v, setV] = useState<VacantHouseInput>(() =>
    house ? toInput(house) : emptyInput(),
  );
  const [newPhoto, setNewPhoto] = useState<File | null>(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [candidates, setCandidates] = useState<AddressCandidate[] | null>(null);
  const [searchNote, setSearchNote] = useState<string | null>(null);

  const set = <K extends keyof VacantHouseInput>(
    k: K,
    value: VacantHouseInput[K],
  ) => setV((x) => ({ ...x, [k]: value }));
  const text = (s: string) => (s.trim() ? s : null);
  const head = v.village
    ? heads.find((h) => h.unit === unitKey(v.village ?? ""))
    : undefined;

  // 사진 미리보기: 새로 고른 사진 > 저장된 사진
  const newUrl = useMemo(
    () => (newPhoto ? URL.createObjectURL(newPhoto) : null),
    [newPhoto],
  );
  useEffect(
    () => () => {
      if (newUrl) URL.revokeObjectURL(newUrl);
    },
    [newUrl],
  );
  const savedPath = house?.photo?.path;
  useEffect(() => {
    if (!savedPath) return;
    let cancelled = false;
    vacantPhotoUrl(savedPath).then(
      (u) => !cancelled && setSavedUrl(u),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [savedPath]);
  const preview = newUrl ?? (removePhoto || !savedPath ? null : savedUrl);

  async function findAddress() {
    setSearchNote(null);
    setCandidates(null);
    try {
      const { candidates } = await searchAddress(v.address);
      setCandidates(candidates);
      if (candidates.length === 0)
        setSearchNote(
          "찾은 주소가 없습니다. 적은 주소 그대로 저장해도 됩니다.",
        );
    } catch (e) {
      setSearchNote(
        e instanceof AddressSearchUnavailable
          ? `주소 검색을 쓸 수 없습니다. 적은 주소 그대로 저장해도 됩니다. (사유: ${e.message})`
          : "주소 검색에 실패했습니다.",
      );
    }
  }

  function pick(c: AddressCandidate) {
    setV((x) => ({
      ...x,
      addressRoad: c.addressRoad || null,
      addressJibun: c.addressJibun,
      pnu: c.pnu,
      lat: c.lat,
      lng: c.lng,
    }));
    setCandidates(null);
    setSearchNote("주소를 확인했습니다.");
  }

  async function save() {
    const input: VacantHouseInput = {
      ...v,
      address: v.address.replace(/\s+/g, " ").trim(),
      village: v.village ? unitKey(v.village) || null : null,
      link: v.link?.trim() || null,
    };
    const errs = validateInput(input);
    setErrors(errs);
    if (errs.length) return;
    setBusy(true);
    try {
      if (house)
        await updateVacantHouse(
          house,
          input,
          { newPhoto, removePhoto },
          user,
          name,
        );
      else await createVacantHouse(input, newPhoto, user, name);
      onDone();
    } catch (e) {
      setErrors([
        `저장하지 못했습니다. ${e instanceof Error ? e.message : ""}`.trim(),
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card variant="highlight">
      <CardHead title={house ? "빈집 고치기" : "빈집 추가"} />
      <label className="flex flex-col gap-1 text-base">
        <span className="font-semibold">주소 (필수)</span>
        <div className="flex flex-wrap gap-2">
          <input
            className={`${fieldClass} min-w-0 flex-1`}
            value={v.address}
            maxLength={LIMITS.address}
            placeholder="예: 홍성군 홍성읍 월계천길 200"
            onChange={(e) =>
              setV((x) => ({
                ...x,
                address: e.target.value,
                // 주소를 고치면 확인한 주소는 지운다
                addressRoad: null,
                addressJibun: null,
                pnu: null,
                lat: null,
                lng: null,
              }))
            }
          />
          <Button onClick={findAddress} disabled={v.address.trim().length < 2}>
            주소 확인
          </Button>
        </div>
      </label>
      {(v.addressRoad || v.addressJibun) && (
        <p className="text-sm text-ink-2">
          확인한 주소: {v.addressRoad}
          {v.addressJibun ? ` (지번 ${v.addressJibun})` : ""}
        </p>
      )}
      {searchNote && <p className="text-sm text-ink-2">{searchNote}</p>}
      {candidates && candidates.length > 0 && (
        <ul className="flex flex-col rounded-lg border border-line">
          {candidates.slice(0, 8).map((c, i) => (
            <li key={i} className="border-b border-line last:border-0">
              <button
                type="button"
                className="min-h-12 w-full px-3 py-2 text-left text-base hover:bg-surface-2"
                onClick={() => pick(c)}
              >
                {c.addressRoad}
                {c.addressJibun && (
                  <span className="block text-sm text-ink-2">
                    지번 {c.addressJibun}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-base">
          <span className="font-semibold">관리번호</span>
          <input
            className={fieldClass}
            value={v.manageNo ?? ""}
            maxLength={LIMITS.manageNo}
            placeholder="예: 홍성군-3"
            onChange={(e) => set("manageNo", text(e.target.value))}
          />
        </label>
        <label className="flex flex-col gap-1 text-base">
          <span className="font-semibold">법정리</span>
          <input
            className={fieldClass}
            value={v.ri ?? ""}
            maxLength={LIMITS.ri}
            placeholder="예: 오관리"
            onChange={(e) => set("ri", text(e.target.value))}
          />
        </label>
        <label className="flex flex-col gap-1 text-base">
          <span className="font-semibold">영농회(마을)</span>
          <input
            className={fieldClass}
            value={v.village ?? ""}
            maxLength={LIMITS.village}
            list="village-units"
            placeholder="예: 오관4구"
            onChange={(e) => set("village", text(e.target.value))}
          />
          <datalist id="village-units">
            {heads.map((h) => (
              <option key={h.unit} value={h.unit} />
            ))}
          </datalist>
        </label>
      </div>
      {v.village && (
        <p className="text-sm text-ink-2">
          {head
            ? `담당 이장님: ${head.name ?? "성함 없음"}${head.phone ? ` · ${head.phone}` : ""}`
            : "이 영농회는 이장님 연락처에 없습니다. '이장님 연락처' 탭에서 추가할 수 있습니다."}
        </p>
      )}

      <label className="flex flex-col gap-1 text-base">
        <span className="font-semibold">상태</span>
        <select
          className={fieldClass}
          value={v.status}
          onChange={(e) => set("status", e.target.value as VacantHouseStatus)}
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-base">
        <span className="font-semibold">메모</span>
        <textarea
          className="min-h-24 w-full rounded-lg border border-line-2 bg-surface p-3 text-base"
          value={v.memo ?? ""}
          maxLength={LIMITS.memo}
          placeholder="집 상태, 소유자 사정, 방문 기록 등"
          onChange={(e) => set("memo", text(e.target.value))}
        />
      </label>

      <label className="flex flex-col gap-1 text-base">
        <span className="font-semibold">위치 링크</span>
        <input
          className={fieldClass}
          value={v.link ?? ""}
          maxLength={LIMITS.link}
          inputMode="url"
          placeholder="https://… (지도·위치 확인 페이지)"
          onChange={(e) => set("link", text(e.target.value))}
        />
      </label>

      <div className="flex flex-col gap-2 text-base">
        <span className="font-semibold">대표 사진</span>
        {preview && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={preview}
            alt="대표 사진 미리보기"
            className="max-h-64 w-fit max-w-full rounded-lg border border-line object-contain"
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="file"
            accept="image/*"
            className="text-base"
            onChange={(e) => {
              setNewPhoto(e.target.files?.[0] ?? null);
              setRemovePhoto(false);
            }}
          />
          {house?.photo && !newPhoto && !removePhoto && (
            <Button
              size="sm"
              variant="danger"
              onClick={() => setRemovePhoto(true)}
            >
              사진 지우기
            </Button>
          )}
        </div>
        <p className="text-sm text-ink-2">
          긴 변 1600px로 줄이고 위치정보(GPS)를 지운 뒤 저장합니다.
        </p>
      </div>

      {errors.length > 0 && (
        <Notice tone="crit" role="alert">
          {errors.map((e) => (
            <p key={e}>{e}</p>
          ))}
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={save} disabled={busy}>
          {busy ? "저장 중…" : "저장"}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          취소
        </Button>
      </div>
    </Card>
  );
}
