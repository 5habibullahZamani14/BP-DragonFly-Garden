export const MAX_TICKET_SOURCE_LENGTH = 80_000;
const MAX_IMAGE_DATA_LENGTH = 72_000;
const MAX_TICKET_IMAGES = 4;
const IMAGE_MARKDOWN = /!\[([^\]]*)\]\(([^)\r\n]+)\)/g;
const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export type FormattedTicketMarkdown = {
  ticket: string;
  images: string[];
  hasMarkdown: boolean;
};

export const isTicketImageDataUrl = (value: string): boolean =>
  value.length <= MAX_IMAGE_DATA_LENGTH && IMAGE_DATA_URL.test(value);

export const ticketTextLength = (source: string): number =>
  source.replace(IMAGE_MARKDOWN, "[image]").length;

export const hasTicketMarkdown = (source: string): boolean =>
  /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|>\s)|(^|\n)\s*```|(^|[^`])`[^`\n]+`([^`]|$)|\*\*.+?\*\*|__.+?__|(^|[^*])\*[^*\n]+\*([^*]|$)|(^|[^_])_[^_\n]+_([^_]|$)|~~.+?~~|(^|\n)\s*(?:\*{3,}|-{3,}|_{3,})\s*(?:\n|$)|!\[[^\]]*\]\(|(?<!!)\[[^\]]+\]\([^)]+\)/m.test(source);

const stripInlineMarkdown = (source: string): string =>
  source
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_match, a: string | undefined, b: string | undefined) => a || b || "")
    .replace(/\*([^*]+)\*|_([^_]+)_/g, (_match, a: string | undefined, b: string | undefined) => a || b || "")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1");

export const formatTicketMarkdown = (source: string): FormattedTicketMarkdown => {
  if (source.length > MAX_TICKET_SOURCE_LENGTH) {
    throw new Error("Custom ticket content exceeds the 80 KB limit.");
  }

  const images: string[] = [];
  const withImageMarkers = source.replace(IMAGE_MARKDOWN, (_imageMarkdown, _altText: string, url: string) => {
    if (!isTicketImageDataUrl(url)) {
      throw new Error("Ticket images must be embedded PNG, JPEG, or WebP data. Remote image links are not supported.");
    }
    if (images.length >= MAX_TICKET_IMAGES) {
      throw new Error(`A custom ticket can contain no more than ${MAX_TICKET_IMAGES} images.`);
    }
    images.push(url);
    return `\n[IMAGE:${images.length - 1}]\n`;
  });

  const hasMarkdown = hasTicketMarkdown(source);
  if (!hasMarkdown) return { ticket: source, images, hasMarkdown: false };

  let inCodeBlock = false;
  const ticket = withImageMarkers.split(/\r?\n/).map((sourceLine) => {
    if (/^\[IMAGE:\d+\]$/.test(sourceLine)) return sourceLine;
    if (/^\s*```/.test(sourceLine)) {
      inCodeBlock = !inCodeBlock;
      return "";
    }
    if (inCodeBlock) return sourceLine ? `  ${sourceLine}` : "";

    const heading = sourceLine.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
    if (heading) {
      return `${heading[1].length === 1 ? "[BRAND]" : "[BOLD]"}${stripInlineMarkdown(heading[2])}`;
    }
    if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(sourceLine)) return "[THIN_RULE]";
    if (/^\s{0,3}>\s?/.test(sourceLine)) {
      return `[CENTER]${stripInlineMarkdown(sourceLine.replace(/^\s{0,3}>\s?/, ""))}`;
    }
    if (/^\s*\|?[\s:|-]+\|?\s*$/.test(sourceLine) && sourceLine.includes("-")) return "";
    if (sourceLine.includes("|")) {
      return sourceLine
        .replace(/^\s*\||\|\s*$/g, "")
        .split("|")
        .map((cell) => stripInlineMarkdown(cell.trim()))
        .join(" | ");
    }

    const unorderedItem = sourceLine.match(/^(\s*)[-*+]\s+(.+)$/);
    if (unorderedItem) {
      return `${unorderedItem[1]}- ${stripInlineMarkdown(unorderedItem[2])}`;
    }

    const bold = /(\*\*.+?\*\*|__.+?__)/.test(sourceLine);
    const italic = !bold && /(^|[^*])\*[^*\n]+\*([^*]|$)|(^|[^_])_[^_\n]+_([^_]|$)/.test(sourceLine);
    const text = stripInlineMarkdown(sourceLine.replace(/!\[[^\]]*\]\([^)]+\)/g, ""));
    return bold ? `[BOLD]${text}` : italic ? `[ITALIC]${text}` : text;
  }).join("\n");

  return { ticket, images, hasMarkdown };
};

export const insertTicketImageAtSelection = (
  element: HTMLElement,
  markdown: string,
  currentText: string,
): string => {
  const selection = window.getSelection();
  let offset = currentText.length;
  if (selection?.rangeCount && element.contains(selection.anchorNode)) {
    const range = selection.getRangeAt(0).cloneRange();
    range.selectNodeContents(element);
    range.setEnd(selection.anchorNode as Node, selection.anchorOffset);
    offset = range.toString().length;
  }

  const before = currentText.slice(0, offset);
  const after = currentText.slice(offset);
  const separatorBefore = before && !before.endsWith("\n") ? "\n" : "";
  const separatorAfter = after && !after.startsWith("\n") ? "\n" : "";
  const insertion = `${separatorBefore}${markdown}${separatorAfter}`;
  const nextText = `${before}${insertion}${after}`;

  element.textContent = nextText;
  element.focus();
  const textNode = element.firstChild;
  if (textNode) {
    const caret = Math.min(before.length + insertion.length, textNode.textContent?.length || 0);
    const range = document.createRange();
    range.setStart(textNode, caret);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  return nextText;
};
