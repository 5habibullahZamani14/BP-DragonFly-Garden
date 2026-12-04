const assert = require("node:assert/strict");
const test = require("node:test");
const sharp = require("sharp");
const { formatCustomTicket, validateCustomTicket } = require("./customTicket");

test("custom markdown renders common formatting as ticket tags", async () => {
  const formatted = await formatCustomTicket(
    "# Welcome\n\n**Bold line**\n*Italic line*\n- First item\n> Centered note\n---\n| Item | Qty |\n| --- | --- |\n| Tea | 2 |\n```text\nserve tea\n```\n[Menu](mailto:hello@example.com)",
  );

  assert.equal(formatted.hasMarkdown, true);
  assert.deepEqual(formatted.images, []);
  assert.match(formatted.ticket, /^\[BRAND\]Welcome$/m);
  assert.match(formatted.ticket, /^\[BOLD\]Bold line$/m);
  assert.match(formatted.ticket, /^\[ITALIC\]Italic line$/m);
  assert.match(formatted.ticket, /^- First item$/m);
  assert.match(formatted.ticket, /^\[CENTER\]Centered note$/m);
  assert.match(formatted.ticket, /^\[THIN_RULE\]$/m);
  assert.match(formatted.ticket, /Item \| Qty/);
  assert.match(formatted.ticket, /Tea \| 2/);
  assert.match(formatted.ticket, /  serve tea/);
  assert.match(formatted.ticket, /Menu \(mailto:hello@example\.com\)/);
});

test("plain custom ticket text remains unchanged", async () => {
  const source = "Printer test\nThank you";
  assert.deepEqual(await formatCustomTicket(source), {
    ticket: source,
    images: [],
    hasMarkdown: false,
  });
});

test("embedded images are validated, resized, and converted to monochrome PNG", async () => {
  const png = await sharp({
    create: {
      width: 8,
      height: 4,
      channels: 3,
      background: { r: 12, g: 96, b: 220 },
    },
  }).png().toBuffer();
  const source = `Title\n\n![Logo](data:image/png;base64,${png.toString("base64")})`;
  validateCustomTicket(source);

  const formatted = await formatCustomTicket(source);
  assert.match(formatted.ticket, /^\[IMAGE:0\]$/m);
  assert.equal(formatted.images.length, 1);
  const metadata = await sharp(formatted.images[0]).metadata();
  assert.equal(metadata.format, "png");
  assert.ok(metadata.width <= 512);
  assert.ok(metadata.height <= 2048);
  const { data, info } = await sharp(formatted.images[0])
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(info.channels, 3);
  for (let index = 0; index < data.length; index += 3) {
    assert.equal(data[index], data[index + 1]);
    assert.equal(data[index], data[index + 2]);
    assert.ok(data[index] === 0 || data[index] === 255);
  }
});

test("custom ticket validation rejects remote images and oversized text", () => {
  assert.throws(
    () => validateCustomTicket("![Remote](https://example.com/logo.png)"),
    /embedded PNG, JPEG, or WebP data/,
  );
  assert.throws(
    () => validateCustomTicket("x".repeat(4001)),
    /4,000 characters/,
  );
});
