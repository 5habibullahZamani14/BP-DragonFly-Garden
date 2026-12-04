const sharp = require("sharp");

const MAX_TICKET_LENGTH = 80_000;
const MAX_TEXT_LENGTH = 4000;
const MAX_IMAGE_DATA_LENGTH = 72_000;
const MAX_IMAGES = 4;
const IMAGE_MARKDOWN = /!\[([^\]]*)\]\(([^)\r\n]+)\)/g;
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

const hasMarkdown = (source) =>
  /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|>\s)|(^|\n)\s*```|(^|[^`])`[^`\n]+`([^`]|$)|\*\*.+?\*\*|__.+?__|(^|[^*])\*[^*\n]+\*([^*]|$)|(^|[^_])_[^_\n]+_([^_]|$)|~~.+?~~|(^|\n)\s*(?:\*{3,}|-{3,}|_{3,})\s*(?:\n|$)|!\[[^\]]*\]\(|(?<!!)\[[^\]]+\]\([^)]+\)/m.test(source);

const stripInlineMarkdown = (source) =>
  source
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_match, a, b) => a || b || "")
    .replace(/\*([^*]+)\*|_([^_]+)_/g, (_match, a, b) => a || b || "")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1");

const inspectCustomTicket = (source) => {
  if (typeof source !== "string" || !source.trim()) {
    throw new Error("Custom ticket content must not be empty.");
  }
  if (source.length > MAX_TICKET_LENGTH) {
    throw new Error("Custom ticket content exceeds the 80 KB limit.");
  }
  if (source.includes("\0")) {
    throw new Error("Custom ticket content cannot contain null characters.");
  }

  const imageMatches = [];
  const withImageMarkers = source.replace(IMAGE_MARKDOWN, (imageMarkdown, altText, url) => {
    const match = url.match(IMAGE_DATA_URL);
    if (!match) {
      throw new Error("Ticket images must be embedded PNG, JPEG, or WebP data. Remote image links are not supported.");
    }
    if (url.length > MAX_IMAGE_DATA_LENGTH) {
      throw new Error("Each ticket image must be no larger than 256 KB.");
    }
    if (imageMatches.length >= MAX_IMAGES) {
      throw new Error(`A custom ticket can contain no more than ${MAX_IMAGES} images.`);
    }
    const imageBuffer = Buffer.from(match[2], "base64");
    if (!imageBuffer.length || imageBuffer.toString("base64") !== match[2]) {
      throw new Error("A ticket image contains invalid base64 data.");
    }
    imageMatches.push(imageBuffer);
    return `\n[IMAGE:${imageMatches.length - 1}]\n`;
  });

  const printableText = source.replace(IMAGE_MARKDOWN, "[image]");
  if (printableText.length > MAX_TEXT_LENGTH) {
    throw new Error("Custom ticket text must be no longer than 4,000 characters, excluding images.");
  }

  return {
    source: withImageMarkers,
    imageBuffers: imageMatches,
    hasMarkdown: hasMarkdown(source),
  };
};

const validateCustomTicket = (source) => {
  inspectCustomTicket(source);
};

const formatCustomTicket = async (source) => {
  const inspected = inspectCustomTicket(source);
  if (!inspected.hasMarkdown) {
    return { ticket: source, images: [], hasMarkdown: false };
  }

  let inCodeBlock = false;
  const ticket = inspected.source.split(/\r?\n/).map((sourceLine) => {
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
    const text = stripInlineMarkdown(sourceLine);
    return bold ? `[BOLD]${text}` : italic ? `[ITALIC]${text}` : text;
  }).join("\n");

  const images = await Promise.all(inspected.imageBuffers.map(async (imageBuffer) => {
    const image = sharp(imageBuffer, { limitInputPixels: 16_777_216 });
    const metadata = await image.metadata();
    if (!["png", "jpeg", "webp"].includes(metadata.format) ||
      !metadata.width || !metadata.height ||
      metadata.width > 8192 || metadata.height > 8192) {
      throw new Error("Ticket images must be valid PNG, JPEG, or WebP files no larger than 8,192 pixels per side.");
    }
    return image
      .rotate()
      .resize({ width: 512, height: 2048, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .greyscale()
      .threshold(150)
      .png()
      .toBuffer();
  }));

  return { ticket, images, hasMarkdown: true };
};

module.exports = { formatCustomTicket, validateCustomTicket };
