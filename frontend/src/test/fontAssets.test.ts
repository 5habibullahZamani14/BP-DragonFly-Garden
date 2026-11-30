import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("self-hosted interface fonts", () => {
  it("uses only local font resources that exist in the public directory", () => {
    const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    const css = readFileSync(resolve(process.cwd(), "src/fonts.css"), "utf8");
    const fontUrls = [...css.matchAll(/url\((\/fonts\/ui\/[^)]+)\)/g)].map((match) => match[1]);

    expect(html).not.toContain("fonts.googleapis.com");
    expect(fontUrls.length).toBeGreaterThan(0);
    expect(css).not.toMatch(/url\(["']?https?:\/\//i);
    expect(fontUrls.every((url) => existsSync(resolve(process.cwd(), `public${url}`)))).toBe(true);
  });
});
