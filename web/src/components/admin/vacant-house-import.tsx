"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button, Card, CardHead, Notice, Pill } from "@/components/ui";
import {
  HEAD_COLUMN_LABELS,
  HOUSE_COLUMN_LABELS,
  matchPhotos,
  parseHeadTable,
  parseHouseTable,
} from "@/lib/vacant-houses/model";
import {
  createVacantHouse,
  saveVillageHead,
  type VacantHouse,
  type VillageHead,
} from "@/lib/vacant-houses/store";
import { useStaff } from "./staff-context";

// 엑셀에서 한꺼번에 올리기 (12/1). 엑셀 표를 복사해 붙여 넣거나 CSV 파일을 고른다.
// 위쪽 제목·설명 줄을 같이 복사해도 머리글 줄을 찾아 읽는다.

const textareaClass =
  "min-h-40 w-full rounded-lg border border-line-2 bg-surface p-3 font-mono text-sm";

async function readCsv(f: File) {
  // 엑셀 'CSV UTF-8' 저장본. 옛 'CSV'(EUC-KR)로 저장한 파일도 읽는다
  const buf = await f.arrayBuffer();
  const s = new TextDecoder("utf-8").decode(buf);
  return s.includes("�") ? new TextDecoder("euc-kr").decode(buf) : s;
}

function PasteBox({
  text,
  setText,
  busy,
  placeholder,
  children,
}: {
  text: string;
  setText: (s: string) => void;
  busy: boolean;
  placeholder: string;
  children?: ReactNode;
}) {
  return (
    <>
      <textarea
        className={textareaClass}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        disabled={busy}
        aria-label="엑셀 표 붙여 넣기"
      />
      <div className="flex flex-wrap gap-4 text-base">
        <label className="flex flex-col gap-1">
          <span className="font-semibold">또는 CSV 파일</span>
          <input
            type="file"
            accept=".csv,.tsv,.txt,text/csv"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void readCsv(f).then(setText);
            }}
          />
        </label>
        {children}
      </div>
    </>
  );
}

function ColumnMap<C extends string>({
  headers,
  columns,
  labels,
}: {
  headers: string[];
  columns: (C | null)[];
  labels: Record<C, string>;
}) {
  return (
    <p className="text-base">
      알아본 칸:{" "}
      {headers.map((h, i) => {
        const c = columns[i];
        return (
          <span key={i} className="mr-3 inline-block">
            {h || "(빈 머리글)"} →{" "}
            {c ? (
              <b>{labels[c]}</b>
            ) : (
              <span className="text-ink-2">쓰지 않음</span>
            )}
          </span>
        );
      })}
    </p>
  );
}

function useRunner() {
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const busy = progress !== null && progress.done < progress.total;
  async function run<T>(
    items: T[],
    save: (t: T) => Promise<void>,
    label: (t: T) => string,
  ) {
    const fails: string[] = [];
    setFailed([]);
    setProgress({ done: 0, total: items.length });
    let ok = 0;
    for (const [i, t] of items.entries()) {
      try {
        await save(t);
        ok++;
      } catch (e) {
        fails.push(
          `${label(t)}: ${e instanceof Error ? e.message : "저장 실패"}`,
        );
      }
      setProgress({ done: i + 1, total: items.length });
    }
    setFailed(fails);
    return { ok, fails: fails.length };
  }
  const status = (
    <>
      {progress && (
        <p className="text-base" role="status">
          {progress.done} / {progress.total}건 저장
          {busy ? " 중…" : "했습니다."}
        </p>
      )}
      {failed.length > 0 && (
        <Notice tone="crit" role="alert" title="저장하지 못한 줄">
          {failed.map((f) => (
            <p key={f}>{f}</p>
          ))}
          <p>
            저장된 줄은 목록에 들어갔습니다. 같은 표를 다시 올리면 이미 들어간
            줄은 빠지고 실패한 줄만 올라갑니다.
          </p>
        </Notice>
      )}
    </>
  );
  return { run, busy, failed: failed.length > 0, status };
}

// 빈집 표 -----------------------------------------------------------------

export function VacantHouseImport({
  houses,
  heads,
  onDone,
  onCancel,
}: {
  houses: VacantHouse[];
  heads: VillageHead[];
  onDone: (msg: string) => void;
  onCancel: () => void;
}) {
  const { user, name } = useStaff();
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [includeDup, setIncludeDup] = useState(false);
  const { run, busy, failed, status } = useRunner();

  const table = useMemo(
    () =>
      text.trim()
        ? parseHouseTable(
            text,
            houses.map((h) => h.address),
          )
        : null,
    [text, houses],
  );
  const matched = useMemo(
    () => (table ? matchPhotos(table.rows, photos) : []),
    [table, photos],
  );
  const units = useMemo(() => new Set(heads.map((h) => h.unit)), [heads]);
  const targets = table
    ? table.rows
        .map((r, i) => ({ r, photo: matched[i] }))
        .filter(
          ({ r }) => r.errors.length === 0 && (includeDup || !r.duplicate),
        )
    : [];
  // 빈집 표에 이장 성함·연락처가 있고, 그 영농회가 아직 없으면 이장님 연락처도 만든다
  const newHeads = new Map<
    string,
    { name: string | null; phone: string | null }
  >();
  for (const { r } of targets)
    if (r.head && r.input.village && !units.has(r.input.village))
      newHeads.set(r.input.village, r.head);
  const wantPhoto = table?.rows.filter((r) => r.photoFile).length ?? 0;
  const gotPhoto = matched.filter(Boolean).length;
  const linked = targets.filter(
    ({ r }) =>
      r.input.village &&
      (units.has(r.input.village) || newHeads.has(r.input.village)),
  ).length;

  async function start() {
    type Job =
      | {
          kind: "head";
          unit: string;
          name: string | null;
          phone: string | null;
        }
      | { kind: "house"; t: (typeof targets)[number] };
    const jobs: Job[] = [
      ...[...newHeads.entries()].map(([unit, x]): Job => ({
        kind: "head",
        unit,
        ...x,
      })),
      ...targets.map((t): Job => ({ kind: "house", t })),
    ];
    const res = await run(
      jobs,
      async (j) => {
        if (j.kind === "head")
          await saveVillageHead(
            {
              unit: j.unit,
              name: j.name,
              phone: j.phone,
              memo: null,
              estimate: null,
            },
            false,
            user,
            name,
          );
        else
          await createVacantHouse(j.t.r.input, j.t.photo ?? null, user, name);
      },
      (j) =>
        j.kind === "head"
          ? `이장님 연락처 ${j.unit}`
          : `${j.t.r.line}번째 줄 (${j.t.r.input.address})`,
    );
    if (res.fails === 0)
      onDone(
        `빈집 ${targets.length}건을 올렸습니다.${newHeads.size ? ` 이장님 연락처 ${newHeads.size}곳도 추가했습니다.` : ""}`,
      );
  }

  return (
    <Card variant="highlight">
      <CardHead title="빈집 표 한꺼번에 올리기" />
      <ol className="list-decimal pl-6 text-base text-ink-2">
        <li>
          엑셀에서 빈집 표를 <b>머리글 줄까지 포함해</b> 복사(Ctrl+C)한 뒤 아래
          칸에 붙여 넣습니다(Ctrl+V). 위쪽 제목·설명 줄이 같이 들어가도 됩니다.
        </li>
        <li>
          <b>주소</b> 칸은 꼭 있어야 하고, 관리번호·법정리·영농회(추정
          영농회)·검토사항(메모)·좌표상태·출처 링크·사진 파일 이름 칸은 있으면
          읽습니다. 이장님은 &lsquo;영농회&rsquo;로 이어집니다.
        </li>
        <li>
          사진은 &lsquo;사진 파일 이름&rsquo; 칸에 적은 이름과 같은 파일을
          한꺼번에 고르면 줄마다 맞춰 붙입니다. 나중에 한 건씩 넣어도 됩니다.
        </li>
      </ol>
      <PasteBox
        text={text}
        setText={setText}
        busy={busy}
        placeholder={
          "관리번호\t원문주소\t법정리\t추정 영농회\t검토사항\n홍성군-3\t홍성군 홍성읍 월계천길 200\t오관리\t오관1구\t"
        }
      >
        <label className="flex flex-col gap-1">
          <span className="font-semibold">사진 (여러 장, 선택)</span>
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={busy}
            onChange={(e) => setPhotos(Array.from(e.target.files ?? []))}
          />
        </label>
      </PasteBox>

      {table &&
        (table.missingRequired ? (
          <Notice tone="crit" role="alert">
            &lsquo;주소&rsquo; 칸을 찾지 못했습니다. 머리글 줄에
            &lsquo;주소&rsquo;(또는 원문주소·소재지)라는 칸이 있는지 확인해
            주세요.
          </Notice>
        ) : (
          <>
            <ColumnMap
              headers={table.headers}
              columns={table.columns}
              labels={HOUSE_COLUMN_LABELS}
            />
            <p className="text-base">
              {table.rows.length}줄 중 <b>{targets.length}건</b>을 올립니다.
              이장님과 이어지는 빈집 {linked}건
              {wantPhoto > 0 &&
                ` · 사진 ${wantPhoto}장 중 ${gotPhoto}장을 찾았습니다`}
              {newHeads.size > 0 &&
                ` · 새 이장님 연락처 ${newHeads.size}곳도 만듭니다`}
              .
            </p>
            {table.rows.some((r) => r.duplicate) && (
              <label className="flex items-center gap-2 text-base">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={includeDup}
                  onChange={(e) => setIncludeDup(e.target.checked)}
                />
                같은 주소가 이미 있거나 표 안에서 겹치는 줄도 올리기
              </label>
            )}
            <div className="max-h-96 overflow-auto rounded-lg border border-line">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-surface-2">
                  <tr>
                    <th className="p-2">줄</th>
                    <th className="p-2">관리번호</th>
                    <th className="p-2">주소</th>
                    <th className="p-2">영농회</th>
                    <th className="p-2">메모</th>
                    <th className="p-2">사진</th>
                    <th className="p-2">확인</th>
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((r, i) => (
                    <tr key={r.line} className="border-t border-line align-top">
                      <td className="p-2">{r.line}</td>
                      <td className="p-2 whitespace-nowrap">
                        {r.input.manageNo}
                      </td>
                      <td className="p-2">{r.input.address}</td>
                      <td className="p-2 whitespace-nowrap">
                        {r.input.village}
                        {r.input.village &&
                          !units.has(r.input.village) &&
                          !newHeads.has(r.input.village) && (
                            <span className="block text-xs text-muted">
                              이장님 연락처 없음
                            </span>
                          )}
                      </td>
                      <td className="p-2">{r.input.memo}</td>
                      <td className="p-2">
                        {r.photoFile
                          ? matched[i]
                            ? "있음"
                            : `없음 (${r.photoFile})`
                          : ""}
                      </td>
                      <td className="p-2">
                        {r.errors.length > 0 ? (
                          <Pill tone="crit">{r.errors.join(", ")}</Pill>
                        ) : r.duplicate === "existing" ? (
                          <Pill tone="warn">이미 있는 주소</Pill>
                        ) : r.duplicate === "inTable" ? (
                          <Pill tone="warn">표 안에서 겹침</Pill>
                        ) : (
                          <Pill tone="good">올림</Pill>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ))}

      {status}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={start}
          disabled={
            busy || !table || table.missingRequired || targets.length === 0
          }
        >
          {targets.length}건 올리기
        </Button>
        <Button
          onClick={() =>
            failed ? onDone("목록을 다시 불러왔습니다.") : onCancel()
          }
          disabled={busy}
        >
          {failed ? "닫고 목록 보기" : "취소"}
        </Button>
      </div>
    </Card>
  );
}

// 이장님 연락처 표 ----------------------------------------------------------

export function VillageHeadImport({
  heads,
  onDone,
  onCancel,
}: {
  heads: VillageHead[];
  onDone: (msg: string) => void;
  onCancel: () => void;
}) {
  const { user, name } = useStaff();
  const [text, setText] = useState("");
  const { run, busy, failed, status } = useRunner();
  const table = useMemo(
    () =>
      text.trim()
        ? parseHeadTable(
            text,
            heads.map((h) => h.unit),
          )
        : null,
    [text, heads],
  );
  const targets = table
    ? table.rows.filter((r) => r.errors.length === 0 && !r.duplicate)
    : [];
  const updates = targets.filter((r) => r.existing).length;

  async function start() {
    const r = await run(
      targets,
      (t) => saveVillageHead(t.input, t.existing, user, name),
      (t) => `${t.line}번째 줄 (${t.input.unit})`,
    );
    if (r.fails === 0) onDone(`이장님 연락처 ${r.ok}곳을 저장했습니다.`);
  }

  return (
    <Card variant="highlight">
      <CardHead title="이장님 연락처 한꺼번에 올리기" />
      <ol className="list-decimal pl-6 text-base text-ink-2">
        <li>
          엑셀에서 연락처 표를 <b>머리글 줄까지 포함해</b> 복사해 붙여 넣습니다.
          위쪽 제목·설명 줄이 같이 들어가도 됩니다.
        </li>
        <li>
          <b>영농회</b>(또는 행정리·마을) 칸은 꼭 있어야 하고,
          성명·전화번호·비고·빈집 수(추정) 칸을 읽습니다. 순위(비고2)는 추정
          빈집 수로 다시 셀 수 있어 쓰지 않습니다. 실제로 등록된 빈집 수는
          목록에서 따로 세어 보여 줍니다.
        </li>
        <li>
          이미 있는 영농회는 성함·연락처·비고·추정 빈집 수를{" "}
          <b>새 값으로 바꿉니다</b>(이장님이 바뀌었을 때, 같은 표를 다시 올릴
          때).
        </li>
      </ol>
      <PasteBox
        text={text}
        setText={setText}
        busy={busy}
        placeholder={
          "영농회\t성명\t전화번호\t비고\n오관4구\t홍길동\t010-0000-0000\t"
        }
      />
      {table &&
        (table.missingRequired ? (
          <Notice tone="crit" role="alert">
            &lsquo;영농회&rsquo; 칸을 찾지 못했습니다. 머리글 줄에
            &lsquo;영농회&rsquo;(또는 행정리·마을)라는 칸이 있는지 확인해
            주세요.
          </Notice>
        ) : (
          <>
            <ColumnMap
              headers={table.headers}
              columns={table.columns}
              labels={HEAD_COLUMN_LABELS}
            />
            <p className="text-base">
              {table.rows.length}줄 중 <b>{targets.length}곳</b>을 저장합니다
              {updates > 0 && ` (이미 있는 ${updates}곳은 새 값으로 바꿈)`}.
            </p>
            <div className="max-h-96 overflow-auto rounded-lg border border-line">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-surface-2">
                  <tr>
                    <th className="p-2">줄</th>
                    <th className="p-2">영농회</th>
                    <th className="p-2">이장 성함</th>
                    <th className="p-2">연락처</th>
                    <th className="p-2">비고</th>
                    <th className="p-2">추정 빈집 수</th>
                    <th className="p-2">확인</th>
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((r) => (
                    <tr key={r.line} className="border-t border-line align-top">
                      <td className="p-2">{r.line}</td>
                      <td className="p-2 whitespace-nowrap">{r.input.unit}</td>
                      <td className="p-2">{r.input.name}</td>
                      <td className="p-2 whitespace-nowrap">{r.input.phone}</td>
                      <td className="p-2">{r.input.memo}</td>
                      <td className="p-2">{r.input.estimate ?? "모름"}</td>
                      <td className="p-2">
                        {r.errors.length > 0 ? (
                          <Pill tone="crit">{r.errors.join(", ")}</Pill>
                        ) : r.duplicate ? (
                          <Pill tone="warn">표 안에서 겹침</Pill>
                        ) : r.existing ? (
                          <Pill tone="info">바꿈</Pill>
                        ) : (
                          <Pill tone="good">새로</Pill>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ))}
      {status}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={start}
          disabled={
            busy || !table || table.missingRequired || targets.length === 0
          }
        >
          {targets.length}곳 저장
        </Button>
        <Button
          onClick={() =>
            failed ? onDone("목록을 다시 불러왔습니다.") : onCancel()
          }
          disabled={busy}
        >
          {failed ? "닫고 목록 보기" : "취소"}
        </Button>
      </div>
    </Card>
  );
}
