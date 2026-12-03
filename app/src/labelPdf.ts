import qrcode from "qrcode-generator";

/** Builds a US Letter PDF, packing QR and side/top labels together to use as little paper as possible. */
export interface PdfLabel {
  code: string;
  name: string;
  url: string;
}

export interface LabelCounts {
  /** QR labels per box. */
  qr: number;
  /** Plain code-and-name labels per box. */
  side: number;
}

export interface PlacedLabel {
  kind: "qr" | "side";
  box: number;
  col: number;
  /** Distance from the top of the printable area. */
  y: number;
}

const PAGE_W = 612;
const PAGE_H = 792;
const LABEL_W = 184; // about 2.55 in
const GAP = 8;
const COLS = 3;
const MARGIN_Y = 24; // keeps clear of the unprintable edge on AirPrint printers
const USABLE_H = PAGE_H - MARGIN_Y * 2;
const LEFT = (PAGE_W - (COLS * LABEL_W + (COLS - 1) * GAP)) / 2;

const QR_LABEL_H = 270; // 3.75 in
const QR_BAND_H = 76;
const QR_SIZE = 146; // about 2 in
const QR_GAP = 18;
const SIDE_LABEL_H = 90; // 1.25 in
const SIDE_BAND_H = 58;

// Helvetica-Bold widths for ASCII 32-126, per 1000 units of font size.
const WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
  611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

const n = (value: number) => String(Math.round(value * 100) / 100);
const ascii = (value: string) =>
  value.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").replace(/[^\x20-\x7e]/g, "?").trim();
const escapeText = (value: string) => value.replace(/[\\()]/g, "\\$&");
const textWidth = (value: string, size: number) =>
  [...value].reduce((sum, c) => sum + WIDTHS[c.charCodeAt(0) - 32], 0) * (size / 1000);

function fit(value: string, size: number, max: number): string {
  if (textWidth(value, size) <= max) return value;
  let cut = value;
  while (cut && textWidth(cut + "...", size) > max) cut = cut.slice(0, -1);
  return cut.trimEnd() + "...";
}

/** Wraps a name onto at most two lines. */
function nameLines(name: string, size: number, max: number): string[] {
  const words = ascii(name).split(" ");
  let first = "";
  while (words.length) {
    const next = first ? `${first} ${words[0]}` : words[0];
    if (textWidth(next, size) > max) break;
    first = next;
    words.shift();
  }
  if (!first) return [fit(words.join(" "), size, max)];
  return words.length ? [first, fit(words.join(" "), size, max)] : [first];
}

function centered(value: string, size: number, centerX: number, baseline: number) {
  const x = centerX - textWidth(value, size) / 2;
  return `BT /F1 ${n(size)} Tf ${n(x)} ${n(baseline)} Td (${escapeText(value)}) Tj ET\n`;
}

/** The box code, as large as fits. */
function codeText(code: string, largest: number, centerX: number, baseline: number) {
  const value = ascii(code);
  let size = largest;
  while (size > 14 && textWidth(value, size) > LABEL_W - 16) size -= 1;
  return centered(fit(value, size, LABEL_W - 16), size, centerX, baseline);
}

function frame(left: number, top: number, height: number, band: number) {
  const bottom = top - height;
  return (
    `1 0.796 0.02 rg ${n(left)} ${n(top - band)} ${LABEL_W} ${band} re f\n` +
    `0 g 0 G 1.25 w ${n(left)} ${n(top - band)} m ${n(left + LABEL_W)} ${n(top - band)} l S\n` +
    `${n(left)} ${n(bottom)} ${LABEL_W} ${height} re S\n`
  );
}

function drawQrLabel(label: PdfLabel, left: number, top: number): string {
  const centerX = left + LABEL_W / 2;
  const qr = qrcode(0, "M");
  qr.addData(label.url);
  qr.make();
  const count = qr.getModuleCount();
  const cell = QR_SIZE / count;
  const qrLeft = centerX - QR_SIZE / 2;
  const qrTop = top - QR_BAND_H - QR_GAP;
  let out = "0 g\n";
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (!qr.isDark(row, col)) continue;
      const start = col;
      while (col + 1 < count && qr.isDark(row, col + 1)) col++;
      out += `${n(qrLeft + start * cell)} ${n(qrTop - (row + 1) * cell)} ${n((col - start + 1) * cell)} ${n(cell)} re\n`;
    }
  }
  out += "f\n" + frame(left, top, QR_LABEL_H, QR_BAND_H);
  out += codeText(label.code, 36, centerX, top - 37);
  const lines = nameLines(label.name, 13, LABEL_W - 14);
  const first = lines.length > 1 ? top - 54 : top - 60;
  lines.forEach((line, i) => (out += centered(line, 13, centerX, first - i * 15)));
  return out;
}

function drawSideLabel(label: PdfLabel, left: number, top: number): string {
  const centerX = left + LABEL_W / 2;
  let out = frame(left, top, SIDE_LABEL_H, SIDE_BAND_H);
  out += codeText(label.code, 46, centerX, top - 45);
  const lines = nameLines(label.name, 12, LABEL_W - 12);
  const first = lines.length > 1 ? top - SIDE_BAND_H - 13 : top - SIDE_BAND_H - 20;
  lines.forEach((line, i) => (out += centered(line, 12, centerX, first - i * 13)));
  return out;
}

/** Places tall QR labels first, then fills every remaining gap with side labels. */
export function packLabels(boxes: number, counts: LabelCounts): PlacedLabel[][] {
  const pages: { used: number[]; labels: PlacedLabel[] }[] = [];
  const place = (kind: PlacedLabel["kind"], box: number) => {
    const height = kind === "qr" ? QR_LABEL_H : SIDE_LABEL_H;
    for (const page of pages) {
      for (let col = 0; col < COLS; col++) {
        const y = page.used[col] ? page.used[col] + GAP : 0;
        if (y + height > USABLE_H) continue;
        page.used[col] = y + height;
        page.labels.push({ kind, box, col, y });
        return;
      }
    }
    pages.push({ used: [height, 0, 0], labels: [{ kind, box, col: 0, y: 0 }] });
  };
  for (let box = 0; box < boxes; box++) for (let i = 0; i < counts.qr; i++) place("qr", box);
  for (let box = 0; box < boxes; box++) for (let i = 0; i < counts.side; i++) place("side", box);
  return pages.map((page) => page.labels);
}

export const pageCount = (boxes: number, counts: LabelCounts) => packLabels(boxes, counts).length;

export function buildLabelPdf(boxes: PdfLabel[], counts: LabelCounts): Uint8Array {
  const pages = packLabels(boxes.length, counts).map((labels) =>
    labels
      .map(({ kind, box, col, y }) => {
        const left = LEFT + col * (LABEL_W + GAP);
        const top = PAGE_H - MARGIN_Y - y;
        return kind === "qr" ? drawQrLabel(boxes[box], left, top) : drawSideLabel(boxes[box], left, top);
      })
      .join(""),
  );

  const objects: string[] = [];
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  pages.forEach((content, i) => {
    const pageId = 4 + i * 2;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  });

  // Everything above is ASCII, so string offsets equal byte offsets.
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
