"use client";

import { useState } from "react";
import { Button, Card, CardHead, Notice } from "@/components/ui";
import {
  LIMITS,
  normalizePhone,
  parseCount,
  unitKey,
  validateHead,
  type VillageHeadInput,
} from "@/lib/vacant-houses/model";
import {
  deleteVillageHead,
  saveVillageHead,
  type VillageHead,
} from "@/lib/vacant-houses/store";
import { useStaff } from "./staff-context";
import { fieldClass } from "./vacant-house-form";

// 영농회(마을)별 담당 이장님 연락처 (12/1). 빈집은 영농회 이름으로 이어진다
export function VillageHeadList({
  heads,
  countByUnit,
  onChanged,
  onImport,
  onDownload,
  onShowHouses,
}: {
  heads: VillageHead[];
  countByUnit: Map<string, number>;
  onChanged: (msg: string) => void;
  onImport: () => void;
  onDownload: () => void;
  onShowHouses: (unit: string) => void;
}) {
  // null = 목록만, "new" = 새로 추가, 그 밖 = 고치는 영농회
  const [editing, setEditing] = useState<string | null>(null);
  const [q, setQ] = useState("");
  // 원본 엑셀처럼 추정 빈집이 많은 순(같으면 영농회 이름 순)으로 볼 수 있다
  const [sort, setSort] = useState<"unit" | "estimate">("unit");
  const k = q.replace(/[\s-]/g, "");
  const shown = heads
    .filter(
      (h) =>
        !k ||
        [h.unit, h.name, h.phone, h.memo]
          .filter((x): x is string => !!x)
          .some((x) => x.replace(/[\s-]/g, "").includes(k)),
    )
    .sort((a, b) =>
      sort === "estimate"
        ? (b.estimate ?? -1) - (a.estimate ?? -1) ||
          a.unit.localeCompare(b.unit, "ko", { numeric: true })
        : 0,
    );
  const estimateTotal = heads.reduce((n, h) => n + (h.estimate ?? 0), 0);
  const unknown = heads.filter((h) => h.estimate === null).length;

  async function remove(h: VillageHead) {
    const n = countByUnit.get(h.unit) ?? 0;
    if (
      !window.confirm(
        `${h.unit} 이장님 연락처를 지울까요?${n ? ` 이 영농회 빈집 ${n}건은 그대로 남고 '이장님 연락처 없음'으로 보입니다.` : ""}`,
      )
    )
      return;
    try {
      await deleteVillageHead(h.unit);
      onChanged(`${h.unit} 이장님 연락처를 지웠습니다.`);
    } catch {
      onChanged("지우지 못했습니다.");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {editing === "new" && (
        <HeadForm
          head={null}
          units={heads.map((h) => h.unit)}
          onDone={(msg) => {
            setEditing(null);
            onChanged(msg);
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      {editing === null && (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => setEditing("new")}>
            이장님 추가
          </Button>
          <Button onClick={onImport}>엑셀에서 한꺼번에 올리기</Button>
          <Button onClick={onDownload} disabled={heads.length === 0}>
            CSV로 내려받기
          </Button>
        </div>
      )}
      {heads.length === 0 ? (
        <p className="text-base text-ink-2">
          아직 이장님 연락처가 없습니다. 엑셀의 &lsquo;이장님 전화번호&rsquo;
          표를 복사해 &lsquo;엑셀에서 한꺼번에 올리기&rsquo;로 넣으세요.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <input
              className={`${fieldClass} min-w-0 flex-1`}
              placeholder="영농회·성함·연락처·비고로 찾기"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="이장님 찾기"
            />
            <select
              className="h-12 rounded-lg border border-line-2 bg-surface px-3 text-base"
              value={sort}
              onChange={(e) => setSort(e.target.value as "unit" | "estimate")}
              aria-label="정렬"
            >
              <option value="unit">영농회 이름 순</option>
              <option value="estimate">추정 빈집 많은 순</option>
            </select>
          </div>
          <p className="text-base">
            {heads.length}곳 · 추정 빈집 합계 {estimateTotal}채
            {unknown > 0 && ` (추정 모름 ${unknown}곳)`}
          </p>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-left text-base">
              <thead className="bg-surface-2 text-sm">
                <tr>
                  <th className="p-2">영농회</th>
                  <th className="p-2">이장 성함</th>
                  <th className="p-2">연락처</th>
                  <th className="p-2">비고</th>
                  <th className="p-2">추정 빈집 수</th>
                  <th className="p-2">등록된 빈집</th>
                  <th className="p-2">
                    <span className="sr-only">동작</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((h) =>
                  editing === h.unit ? (
                    <tr key={h.unit} className="border-t border-line">
                      <td colSpan={7} className="p-2">
                        <HeadForm
                          head={h}
                          units={heads.map((x) => x.unit)}
                          onDone={(msg) => {
                            setEditing(null);
                            onChanged(msg);
                          }}
                          onCancel={() => setEditing(null)}
                        />
                      </td>
                    </tr>
                  ) : (
                    <tr key={h.unit} className="border-t border-line align-top">
                      <td className="p-2 font-semibold whitespace-nowrap">
                        {h.unit}
                      </td>
                      <td className="p-2 whitespace-nowrap">{h.name}</td>
                      <td className="p-2 whitespace-nowrap">
                        {h.phone && (
                          <a
                            className="text-accent underline"
                            href={`tel:${h.phone.replace(/[^\d+]/g, "")}`}
                          >
                            {h.phone}
                          </a>
                        )}
                      </td>
                      <td className="p-2 text-sm text-ink-2">{h.memo}</td>
                      <td className="p-2 whitespace-nowrap">
                        {h.estimate === null ? (
                          <span className="text-ink-2">모름</span>
                        ) : (
                          `${h.estimate}채`
                        )}
                      </td>
                      <td className="p-2 whitespace-nowrap">
                        {countByUnit.get(h.unit) ? (
                          <button
                            type="button"
                            className="text-accent underline"
                            onClick={() => onShowHouses(h.unit)}
                          >
                            {countByUnit.get(h.unit)}건 보기
                          </button>
                        ) : (
                          <span className="text-ink-2">0</span>
                        )}
                      </td>
                      <td className="p-2">
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            onClick={() => setEditing(h.unit)}
                            disabled={editing !== null}
                          >
                            고치기
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => void remove(h)}
                            disabled={editing !== null}
                          >
                            지우기
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function HeadForm({
  head,
  units,
  onDone,
  onCancel,
}: {
  head: VillageHead | null;
  units: string[];
  onDone: (msg: string) => void;
  onCancel: () => void;
}) {
  const { user, name } = useStaff();
  const [v, setV] = useState<VillageHeadInput>(
    head
      ? {
          unit: head.unit,
          name: head.name,
          phone: head.phone,
          memo: head.memo,
          estimate: head.estimate,
        }
      : { unit: "", name: null, phone: null, memo: null, estimate: null },
  );
  const [estimate, setEstimate] = useState(
    head?.estimate === null || head?.estimate === undefined
      ? ""
      : String(head.estimate),
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const text = (s: string) => (s.trim() ? s : null);

  async function save() {
    const input: VillageHeadInput = {
      unit: head ? head.unit : unitKey(v.unit),
      name: v.name?.trim() || null,
      phone: normalizePhone(v.phone),
      memo: v.memo?.trim() || null,
      estimate: parseCount(estimate),
    };
    const errs = validateHead(input);
    if (estimate.trim() && input.estimate === null)
      errs.push("추정 빈집 수는 숫자로 적거나 비워 두세요(모름)");
    if (!head && units.includes(input.unit))
      errs.push(
        `${input.unit}은(는) 이미 있습니다. 목록에서 고치기를 누르세요`,
      );
    setErrors(errs);
    if (errs.length) return;
    setBusy(true);
    try {
      await saveVillageHead(input, !!head, user, name);
      onDone(`${input.unit} 이장님 연락처를 저장했습니다.`);
    } catch (e) {
      setErrors([
        `저장하지 못했습니다. ${e instanceof Error ? e.message : ""}`.trim(),
      ]);
      setBusy(false);
    }
  }

  return (
    <Card variant="highlight">
      <CardHead title={head ? `${head.unit} 이장님 고치기` : "이장님 추가"} />
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-base">
          <span className="font-semibold">영농회(마을)</span>
          <input
            className={fieldClass}
            value={v.unit}
            maxLength={LIMITS.village}
            placeholder="예: 오관4구"
            disabled={!!head}
            onChange={(e) => setV((x) => ({ ...x, unit: e.target.value }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-base">
          <span className="font-semibold">이장 성함</span>
          <input
            className={fieldClass}
            value={v.name ?? ""}
            maxLength={LIMITS.headName}
            onChange={(e) =>
              setV((x) => ({ ...x, name: text(e.target.value) }))
            }
          />
        </label>
        <label className="flex flex-col gap-1 text-base">
          <span className="font-semibold">연락처</span>
          <input
            className={fieldClass}
            value={v.phone ?? ""}
            maxLength={LIMITS.phone}
            inputMode="tel"
            placeholder="010-0000-0000"
            onChange={(e) =>
              setV((x) => ({ ...x, phone: text(e.target.value) }))
            }
          />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-base sm:max-w-xs">
        <span className="font-semibold">추정 빈집 수</span>
        <input
          className={fieldClass}
          value={estimate}
          inputMode="numeric"
          maxLength={6}
          placeholder="모르면 비워 두기"
          onChange={(e) => setEstimate(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-base">
        <span className="font-semibold">비고</span>
        <input
          className={fieldClass}
          value={v.memo ?? ""}
          maxLength={LIMITS.memo}
          placeholder="예: 홍성도서관 맞은편"
          onChange={(e) => setV((x) => ({ ...x, memo: text(e.target.value) }))}
        />
      </label>
      {head && (
        <p className="text-sm text-ink-2">
          영농회 이름은 빈집과 잇는 열쇠라 바꿀 수 없습니다. 이름이 틀렸으면
          지우고 새로 추가한 뒤, 빈집의 영농회도 고쳐 주세요.
        </p>
      )}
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
