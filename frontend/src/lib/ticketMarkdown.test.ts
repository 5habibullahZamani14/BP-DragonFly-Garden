import { describe, expect, it } from "vitest";
import {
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

  it("does not allow remote image URLs to become printable images", () => {
    expect(() => formatTicketMarkdown("![Remote](https://example.com/logo.png)"))
      .toThrow(/Remote image links are not supported/);
  });
});
