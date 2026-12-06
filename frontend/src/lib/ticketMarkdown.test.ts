import { describe, expect, it } from "vitest";
import {
  ditherTicketImage,
  encodeThermalTicketPng,
  formatTicketMarkdown,
  hasTicketMarkdown,
  isTicketImageDataUrl,
  ticketTextLength,
} from "./ticketMarkdown";

describe("ticket markdown formatting", () => {
  it("formats common markdown blocks into thermal-ticket markup", () => {
    const formatted = formatTicketMarkdown(
      "# Welcome\n\n**Bold line**\n*Italic line*\n- First item\n> Centered note\n---\n| Item | Qty |\n| --- | --- |\n| Tea | 2 |\n```text\nserve tea\n```\n[Menu](mailto:hello@example.com)",
    );

    expect(formatted.hasMarkdown).toBe(true);
    expect(formatted.images).toEqual([]);
    expect(formatted.ticket).toContain("[BRAND]Welcome");
    expect(formatted.ticket).toContain("[BOLD]Bold line");
    expect(formatted.ticket).toContain("[ITALIC]Italic line");
    expect(formatted.ticket).toContain("- First item");
    expect(formatted.ticket).toContain("[CENTER]Centered note");
    expect(formatted.ticket).toContain("[THIN_RULE]");
    expect(formatted.ticket).toContain("Item | Qty");
    expect(formatted.ticket).toContain("Tea | 2");
    expect(formatted.ticket).toContain("  serve tea");
    expect(formatted.ticket).toContain("Menu (mailto:hello@example.com)");
  });

  it("keeps plain text unchanged and only opens the markdown preview for markdown", () => {
    const source = "Printer test\nThank you";

    expect(hasTicketMarkdown(source)).toBe(false);
    expect(formatTicketMarkdown(source)).toEqual({
      ticket: source,
      images: [],
      hasMarkdown: false,
    });
  });

  it("turns embedded raster image markdown into a thermal image marker", () => {
    const image = `data:image/png;base64,${"A".repeat(128)}`;
    const formatted = formatTicketMarkdown(`Brand\n\n![Logo](${image})`);

    expect(formatted.hasMarkdown).toBe(true);
    expect(formatted.ticket).toContain("[IMAGE:0]");
    expect(formatted.images).toEqual([image]);
    expect(isTicketImageDataUrl(image)).toBe(true);
    expect(ticketTextLength(`Note\n![Logo](${image})`)).toBe("Note\n[image]".length);
  });

  it("accepts a full-width photo payload without forcing it below printer width", () => {
    const image = `data:image/png;base64,${"A".repeat(96_000)}`;
    const formatted = formatTicketMarkdown(`![Photo](${image})`);

    expect(formatted.images).toEqual([image]);
    expect(isTicketImageDataUrl(image)).toBe(true);
  });

  it("does not allow remote image URLs to become printable images", () => {
    expect(() => formatTicketMarkdown("![Remote](https://example.com/logo.png)"))
      .toThrow(/Remote image links are not supported/);
  });

  it("uses dithered dots to preserve photo shading on monochrome printers", () => {
    const width = 9;
    const height = 16;
    const shades = [0, 32, 64, 96, 128, 160, 192, 224, 255];
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = shades[x];
        pixels[offset + 1] = shades[x];
        pixels[offset + 2] = shades[x];
        pixels[offset + 3] = 255;
      }
    }

    ditherTicketImage(pixels, width, height);

    const blackDotsByColumn = shades.map((_shade, x) => {
      let blackDots = 0;
      for (let y = 0; y < height; y += 1) {
        const offset = (y * width + x) * 4;
        expect(pixels[offset]).toBe(pixels[offset + 1]);
        expect(pixels[offset]).toBe(pixels[offset + 2]);
        expect([0, 255]).toContain(pixels[offset]);
        blackDots += pixels[offset] === 0 ? 1 : 0;
      }
      return blackDots;
    });

    expect(blackDotsByColumn[0]).toBe(height);
    expect(blackDotsByColumn[4]).toBeGreaterThan(0);
    expect(blackDotsByColumn[4]).toBeLessThan(height);
    expect(blackDotsByColumn[1]).toBeGreaterThan(blackDotsByColumn[7]);
    expect(blackDotsByColumn[8]).toBe(0);
  });

  it("encodes the dithered bitmap as a compact one-bit grayscale PNG", async () => {
    const width = 9;
    const height = 2;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let index = 0; index < width * height; index += 1) {
      const shade = index % 2 === 0 ? 0 : 255;
      pixels[index * 4] = shade;
      pixels[index * 4 + 1] = shade;
      pixels[index * 4 + 2] = shade;
      pixels[index * 4 + 3] = 255;
    }

    const dataUrl = await encodeThermalTicketPng(pixels, width, height);
    const png = Uint8Array.from(atob(dataUrl.slice("data:image/png;base64,".length)), (value) => value.charCodeAt(0));

    expect(isTicketImageDataUrl(dataUrl)).toBe(true);
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png[24]).toBe(1);
    expect(png[25]).toBe(0);
  });

  it("encodes larger image buffers while draining the compression stream", async () => {
    const width = 576;
    const height = 598;
    const pixels = new Uint8ClampedArray(width * height * 4);
    let seed = 1;
    for (let index = 0; index < width * height; index += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels[index * 4] = seed >>> 24;
    }

    const dataUrl = await encodeThermalTicketPng(pixels, width, height);

    expect(isTicketImageDataUrl(dataUrl)).toBe(true);
  }, 3000);
});
