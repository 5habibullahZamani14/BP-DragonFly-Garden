export const MAX_TICKET_SOURCE_LENGTH = 120_000;
const MAX_IMAGE_DATA_LENGTH = 110_000;
const MAX_TICKET_IMAGES = 4;
const IMAGE_MARKDOWN = /!\[([^\]]*)\]\(([^)\r\n]+)\)/g;
const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export type FormattedTicketMarkdown = {
  ticket: string;
  images: string[];
  hasMarkdown: boolean;
};

const pngCrcTable = new Uint32Array(256);
for (let value = 0; value < pngCrcTable.length; value += 1) {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  pngCrcTable[value] = crc >>> 0;
}

const writePngUint32 = (bytes: Uint8Array, offset: number, value: number): void => {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
};

const createPngChunk = (type: string, data: Uint8Array): Uint8Array => {
  const typeBytes = new TextEncoder().encode(type);
  const chunk = new Uint8Array(12 + data.length);
  writePngUint32(chunk, 0, data.length);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);

  let crc = 0xffffffff;
  for (let index = 4; index < 8 + data.length; index += 1) {
    crc = pngCrcTable[(crc ^ chunk[index]) & 0xff] ^ (crc >>> 8);
  }
  writePngUint32(chunk, 8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return chunk;
};

export const encodeThermalTicketPng = async (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<string> => {
  const pixelCount = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || pixels.length < pixelCount * 4) {
    throw new Error("Ticket image pixel data is invalid.");
  }
  if (typeof CompressionStream === "undefined") {
    throw new Error("This browser does not support efficient thermal image encoding.");
  }

  const rowBytes = Math.ceil(width / 8);
  const scanlines = new Uint8Array(height * (rowBytes + 1));
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (rowBytes + 1);
    for (let x = 0; x < width; x += 1) {
      const pixelOffset = (y * width + x) * 4;
      if (pixels[pixelOffset] >= 128) {
        scanlines[rowOffset + 1 + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
  }

  const compression = new CompressionStream("deflate");
  const writer = compression.writable.getWriter();
  const compressedPromise = new Response(compression.readable).arrayBuffer();
  await writer.write(scanlines);
  await writer.close();
  const compressed = new Uint8Array(await compressedPromise);

  const header = new Uint8Array(13);
  writePngUint32(header, 0, width);
  writePngUint32(header, 4, height);
  header[8] = 1;
  header[9] = 0;

  const chunks = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    createPngChunk("IHDR", header),
    createPngChunk("IDAT", compressed),
    createPngChunk("IEND", new Uint8Array()),
  ];
  const png = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    png.set(chunk, offset);
    offset += chunk.length;
  }

  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < png.length; index += chunkSize) {
    binary += String.fromCharCode(...png.subarray(index, index + chunkSize));
  }
  return `data:image/png;base64,${btoa(binary)}`;
};

export const ditherTicketImage = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): void => {
  const pixelCount = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || pixels.length < pixelCount * 4) {
    throw new Error("Ticket image pixel data is invalid.");
  }

  const luminance = new Float32Array(pixelCount);
  const grayscale = new Float32Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    const alpha = pixels[offset + 3] / 255;
    grayscale[index] = (
      pixels[offset] * 0.299 +
      pixels[offset + 1] * 0.587 +
      pixels[offset + 2] * 0.114
    ) * alpha + 255 * (1 - alpha);
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      let blur = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const sampleY = Math.max(0, Math.min(height - 1, y + dy));
        const verticalWeight = dy === 0 ? 2 : 1;
        for (let dx = -1; dx <= 1; dx += 1) {
          const sampleX = Math.max(0, Math.min(width - 1, x + dx));
          const horizontalWeight = dx === 0 ? 2 : 1;
          blur += grayscale[sampleY * width + sampleX] * verticalWeight * horizontalWeight;
        }
      }
      const sharpened = Math.max(0, Math.min(255, grayscale[index] + (grayscale[index] - blur / 16) * 0.3));
      luminance[index] = 255 * Math.pow(sharpened / 255, 0.82);
    }
  }

  const spreadError = (index: number, error: number, weight: number) => {
    luminance[index] = Math.max(0, Math.min(255, luminance[index] + error * weight));
  };
  for (let y = 0; y < height; y += 1) {
    const reverse = y % 2 === 1;
    for (let step = 0; step < width; step += 1) {
      const x = reverse ? width - 1 - step : step;
      const index = y * width + x;
      const mono = luminance[index] < 128 ? 0 : 255;
      const error = luminance[index] - mono;
      const offset = index * 4;
      pixels[offset] = mono;
      pixels[offset + 1] = mono;
      pixels[offset + 2] = mono;
      pixels[offset + 3] = 255;

      if (reverse ? x > 0 : x + 1 < width) {
        spreadError(index + (reverse ? -1 : 1), error, 7 / 16);
      }
      if (y + 1 < height) {
        const sameRowDirection = reverse ? 1 : -1;
        const oppositeRowDirection = -sameRowDirection;
        if (x + sameRowDirection >= 0 && x + sameRowDirection < width) {
          spreadError(index + width + sameRowDirection, error, 3 / 16);
        }
        spreadError(index + width, error, 5 / 16);
        if (x + oppositeRowDirection >= 0 && x + oppositeRowDirection < width) {
          spreadError(index + width + oppositeRowDirection, error, 1 / 16);
        }
      }
    }
  }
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
    throw new Error("Custom ticket content exceeds the 120 KB limit.");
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
