// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sourceUrl } from "../../../sourceUrl";

const root = resolve(process.cwd(), "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

describe("community licensing", () => {
  it("ships the root AGPL text in the frontend and keeps package metadata in sync", () => {
    const license = read("LICENSE");
    expect(license).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(license).toContain("13. Remote Network Interaction");
    expect(read("frontend/public/AGPL-3.0-only.txt")).toBe(license);
    for (const folder of ["", "frontend/", "backend/"]) {
      expect(JSON.parse(read(folder + "package.json")).license).toBe("AGPL-3.0-only");
      expect(JSON.parse(read(folder + "package-lock.json")).packages[""].license).toBe("AGPL-3.0-only");
    }
  });

  it("keeps the license and source link available in each language", () => {
    for (const language of ["zh-CN", "zh-TW", "en", "ja", "ko"]) {
      const { about } = JSON.parse(read("frontend/src/i18n/locales/" + language + "/settings.json"));
      expect(about.license).toBe("AGPLv3");
      expect(about.sourceCode).toBeTruthy();
    }
  });
});

describe("source URL for a build without Git", () => {
  const archive = resolve(root, "frontend/public");
  const revision = "a".repeat(40);
  const repository = "https://github.com/cropflre/nowen-note";

  it("pins a Docker revision and never treats arbitrary input as a commit", () => {
    expect(sourceUrl(archive, { VCS_REF: revision })).toBe(repository + "/tree/" + revision);
    expect(sourceUrl(archive, { VCS_REF: "main" })).toBe(repository);
    expect(sourceUrl(archive, {})).toBe(repository);
  });

  it("prefers the operator's source over the upstream revision and rejects unsafe URLs", () => {
    const url = "https://example.org/sources/release.tar.gz";
    expect(sourceUrl(archive, { NOWEN_SOURCE_URL: url, VCS_REF: revision })).toBe(url);
    for (const unsafe of ["javascript:void(0)", "https://user:pass@example.org/", "not a URL"]) {
      expect(() => sourceUrl(archive, { NOWEN_SOURCE_URL: unsafe })).toThrow();
    }
  });
});
