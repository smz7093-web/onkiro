import { describe, expect, it } from "vitest";
import {
  DEFAULT_SOCIAL_VALUE,
  isPhotoUrl,
  isPressUrl,
  readSocialValue,
  validateSocialValue,
  youtubeId,
} from "./social-value";

describe("사회적 가치 페이지 문구 (11/26)", () => {
  it("저장한 적이 없으면 초안이고 꺼져 있다", () => {
    const v = readSocialValue(undefined);
    expect(v.enabled).toBe(false);
    expect(v.items.length).toBeGreaterThan(0);
    expect(validateSocialValue(v)).toEqual([]);
  });

  it("켜기는 true일 때만, 빈 사업은 뺀다", () => {
    const v = readSocialValue({
      enabled: "yes",
      mission: "미션",
      items: [
        { title: "a", body: "b" },
        { title: "", body: "" },
      ],
    });
    expect(v.enabled).toBe(false);
    expect(v.items).toEqual([{ title: "a", body: "b" }]);
  });

  it("미션은 필수, '사회적기업 인증' 표현은 막는다", () => {
    expect(
      validateSocialValue({ ...DEFAULT_SOCIAL_VALUE, mission: " " }),
    ).toContain("미션 문구를 입력하세요.");
    expect(
      validateSocialValue({
        ...DEFAULT_SOCIAL_VALUE,
        designation: "사회적기업 인증을 받았습니다",
      }).join(" "),
    ).toContain("인증");
    expect(
      validateSocialValue({
        ...DEFAULT_SOCIAL_VALUE,
        designation: "2026년 11월 18일 예비사회적기업 지정",
      }),
    ).toEqual([]);
  });

  it("예전에 저장한 문서에 새 칸이 없으면 기본값을 쓴다", () => {
    const v = readSocialValue({ enabled: true, mission: "m", items: [] });
    expect(v.vision).toBe(DEFAULT_SOCIAL_VALUE.vision);
    expect(v.goals).toEqual(DEFAULT_SOCIAL_VALUE.goals);
    expect(v.activities.length).toBeGreaterThan(0);
    expect(v.items).toEqual([]);
  });

  it("사진 주소는 사이트 경로나 https만 받는다", () => {
    expect(isPhotoUrl("/social/education-1.jpg")).toBe(true);
    expect(isPhotoUrl("https://example.com/a.jpg")).toBe(true);
    expect(isPhotoUrl("javascript:alert(1)")).toBe(false);
    expect(isPhotoUrl("http://example.com/a.jpg")).toBe(false);
    const bad = structuredClone(DEFAULT_SOCIAL_VALUE);
    bad.activities[0].photos[0].url = "javascript:alert(1)";
    expect(validateSocialValue(bad).join(" ")).toContain("사진 1");
  });

  it("기본 사진 파일이 public/social에 있다", async () => {
    const { existsSync } = await import("node:fs");
    for (const a of DEFAULT_SOCIAL_VALUE.activities)
      for (const p of a.photos)
        expect(existsSync(`public${p.url}`), p.url).toBe(true);
  });

  it("언론 보도 (12/1): 예전 문서엔 기본 2건, 저장값은 https·제목 있는 것만", () => {
    expect(readSocialValue({ mission: "m" }).press).toEqual(
      DEFAULT_SOCIAL_VALUE.press,
    );
    expect(DEFAULT_SOCIAL_VALUE.press).toHaveLength(2);
    const v = readSocialValue({
      mission: "m",
      press: [
        { title: "a", outlet: "o", date: "d", url: "https://x.kr/1" },
        { title: "", url: "https://x.kr/2" },
        { title: "b", url: "javascript:alert(1)" },
      ],
    });
    expect(v.press).toEqual([
      { title: "a", outlet: "o", date: "d", url: "https://x.kr/1" },
    ]);
    expect(isPressUrl("http://x.kr")).toBe(false);
    expect(
      validateSocialValue({
        ...DEFAULT_SOCIAL_VALUE,
        press: [{ title: "", outlet: "", date: "", url: "x" }],
      }),
    ).toEqual([
      "1번 보도: 제목을 입력하세요.",
      "1번 보도: 주소는 https://로 시작해야 합니다.",
    ]);
  });

  it("유튜브 주소에서 영상 id를 찾는다 (아니면 null)", () => {
    const id = "1EMYI1eeUjM";
    expect(youtubeId(`https://www.youtube.com/watch?v=${id}`)).toBe(id);
    expect(youtubeId(`https://m.youtube.com/watch?v=${id}&t=30s`)).toBe(id);
    expect(youtubeId(`https://youtu.be/${id}?si=abc`)).toBe(id);
    expect(youtubeId(`https://www.youtube.com/shorts/${id}`)).toBe(id);
    expect(youtubeId(`https://www.youtube.com/embed/${id}`)).toBe(id);
    expect(youtubeId("https://tjmbc.co.kr/NewsArticle/876003")).toBeNull();
    expect(youtubeId("https://www.youtube.com/watch?v=short")).toBeNull();
    expect(youtubeId(`https://evil.com/watch?v=${id}`)).toBeNull();
    expect(youtubeId("not a url")).toBeNull();
  });
});
