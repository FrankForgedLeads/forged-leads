import { formatCurrency } from "../format.js";
import { buildLetterParagraphs, isClientFacingTemplate } from "./templates.js";
import { VAULT_DISCLAIMER } from "../disclaimer.js";
import { loadEmbeddableLogo } from "../pdfLogo.js";

const MARGIN = 54; // 0.75in
const PAGE_WIDTH = 612; // US Letter, pt
const PAGE_HEIGHT = 792;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FOOTER_FONT_SIZE = 7.5;
const FOOTER_LINE_HEIGHT = 10;
const FOOTER_BOTTOM_PAD = 12; // clearance below "Page X of Y" and the physical page edge
const CONTENT_FOOTER_GAP = 8; // clearance between the last body line and the first footer line
// Photo Evidence (vault-photos): print size for an embedded photo — "a
// reasonable print size (not full page)" per the product spec. ~2.5in wide.
const PHOTO_PRINT_WIDTH = 180;

/**
 * Builds the letter PDF and returns the jsPDF document. Caller decides
 * whether to .save() (triggers a browser download) or pull a blob/data URI
 * for something else.
 *
 * jsPDF (~1MB with its optional html2canvas dependency) is dynamically
 * imported here so it only loads for someone actually exporting a letter,
 * not bundled into every visitor's initial page load.
 *
 * photosByClaimItemId (Photo Evidence / vault-photos): { [claimItemId]:
 * embeddablePhoto[] }, already resolved to real pixel data via
 * lib/letters/photoEmbed.js's loadPhotosForPdf() *before* calling this —
 * this function only draws, it never fetches. Each itemRows entry needs a
 * matching `claimItemId` for its photos to be found; omit the whole param
 * (or leave an item's id unmatched) and that item simply prints with no
 * photos, same as before this feature existed.
 *
 * logoPath: the signed-in user's profiles.logo_path, if set (same field
 * the Remodel estimate PDF embeds) — this letter is sent to a carrier/
 * adjuster on the CONTRACTOR's own letterhead, never Beeyond Vault's, so
 * a missing logo just means no image, not a fallback brand mark.
 */
export async function generateLetterPdf({
  templateKey,
  fields,
  itemRows,
  photosByClaimItemId = {},
  logoPath = null,
}) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const logo = await loadEmbeddableLogo(logoPath);
  let y = MARGIN;

  // Footer height depends on how many lines the disclaimer wraps to at this
  // page width, so it's measured once up front and the footer's start
  // position is anchored to the bottom of the page and computed from that
  // line count — a fixed start position would push a taller footer (if the
  // disclaimer's text grows) past the physical page edge instead.
  doc.setFont("helvetica", "normal");
  doc.setFontSize(FOOTER_FONT_SIZE);
  const footerLines = doc.splitTextToSize(VAULT_DISCLAIMER, CONTENT_WIDTH);
  const footerStartY =
    PAGE_HEIGHT - FOOTER_BOTTOM_PAD - footerLines.length * FOOTER_LINE_HEIGHT;
  const contentCutoff = footerStartY - CONTENT_FOOTER_GAP;

  function ensureSpace(needed) {
    if (y + needed > contentCutoff) {
      doc.addPage();
      y = MARGIN;
    }
  }

  function paragraph(text, { size = 10.5, gapBefore = 10, lineHeight = 14, bold = false } = {}) {
    if (!text) return;
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(size);
    const lines = doc.splitTextToSize(text, CONTENT_WIDTH);
    ensureSpace(gapBefore + lines.length * lineHeight);
    y += gapBefore;
    for (const line of lines) {
      doc.text(line, MARGIN, y);
      y += lineHeight;
    }
  }

  // --- Logo (if any, top-left) + company block + date (top-right) --------
  const headerLeft = logo ? MARGIN + logo.width + 14 : MARGIN;
  const headerTop = y;
  if (logo) {
    doc.addImage(logo.dataUrl, "PNG", MARGIN, y, logo.width, logo.height);
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text(fields.companyName || "Your Company", headerLeft, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text(fields.letterDate || "", PAGE_WIDTH - MARGIN, y, { align: "right" });
  y += 16;

  const companyLines = [fields.contactName, fields.contactPhone, fields.contactEmail].filter(
    Boolean,
  );
  doc.setFontSize(10);
  for (const line of companyLines) {
    doc.text(line, headerLeft, y);
    y += 13;
  }
  y = Math.max(y, headerTop + (logo?.height || 0) + 14);

  // --- To / Re block --------------------------------------------------------
  // A carrier letter's "To" line is the carrier + adjuster; a client
  // proposal's is just the client's own name — there's no organization or
  // "Attn:" line to a person.
  const clientFacing = isClientFacingTemplate(templateKey);
  paragraph(
    clientFacing
      ? fields.insuredName || ""
      : [fields.carrier, fields.adjusterName ? `Attn: ${fields.adjusterName}` : null].filter(Boolean).join("\n"),
    { gapBefore: 18, bold: true },
  );

  const reParts = clientFacing
    ? [fields.propertyAddress ? `Property: ${fields.propertyAddress}` : null].filter(Boolean)
    : [
        fields.claimNumber ? `Claim #${fields.claimNumber}` : null,
        fields.insuredName ? `Insured: ${fields.insuredName}` : null,
        fields.propertyAddress ? `Property: ${fields.propertyAddress}` : null,
        fields.dateOfLoss ? `Date of Loss: ${fields.dateOfLoss}` : null,
      ].filter(Boolean);
  if (reParts.length) {
    paragraph(`Re: ${reParts.join(" · ")}`, { gapBefore: 10 });
  }

  // --- Salutation + body ------------------------------------------------
  const salutationName = clientFacing ? fields.insuredName : fields.adjusterName;
  paragraph(salutationName ? `Dear ${salutationName},` : "To Whom It May Concern,", {
    gapBefore: 20,
  });

  const { opening, afterItems, closing } = buildLetterParagraphs(templateKey, fields);
  for (const p of opening) paragraph(p, { gapBefore: 14 });

  // --- Itemized list --------------------------------------------------------
  itemRows.forEach((row, i) => {
    const codeLine = [row.code, row.citation].filter(Boolean).join(" · ");
    const title = `${i + 1}. ${row.title}${codeLine ? ` (${codeLine})` : ""}`;
    const amountStr = formatCurrency(row.lineTotal);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    const titleWidth = CONTENT_WIDTH - 80;
    const titleLines = doc.splitTextToSize(title, titleWidth);
    ensureSpace(titleLines.length * 13 + 12 + 12);
    y += 12;
    titleLines.forEach((line, idx) => {
      doc.text(line, MARGIN, y);
      if (idx === 0) doc.text(amountStr, PAGE_WIDTH - MARGIN, y, { align: "right" });
      y += 13;
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(90);
    const detail = `Qty: ${row.quantity} ${row.unit || ""} × ${formatCurrency(row.unitAmount)}/${row.unit || "unit"}${row.note ? ` — ${row.note}` : ""}`;
    const detailLines = doc.splitTextToSize(detail, CONTENT_WIDTH - 14);
    ensureSpace(detailLines.length * 12);
    for (const line of detailLines) {
      doc.text(line, MARGIN + 14, y);
      y += 12;
    }
    doc.setTextColor(0);

    // --- Photo Evidence (vault-photos) — this item's linked photos, right
    // below its own letter language, per the feature's whole point: item,
    // justification, proof, not a checklist and photos as separate things.
    const photos = photosByClaimItemId[row.claimItemId] || [];
    for (const photo of photos) {
      const printWidth = Math.min(PHOTO_PRINT_WIDTH, CONTENT_WIDTH - 14);
      const printHeight = printWidth * (photo.height / photo.width);
      const captionParts = [photo.dateLabel, photo.gpsLabel].filter(Boolean);
      if (photo.caption) captionParts.push(photo.caption);
      const captionText = captionParts.join(" · ");
      const captionLines = captionText ? doc.splitTextToSize(captionText, printWidth) : [];

      ensureSpace(8 + printHeight + 4 + captionLines.length * 10 + 6);
      y += 8;
      doc.addImage(photo.dataUrl, "JPEG", MARGIN + 14, y, printWidth, printHeight);
      y += printHeight + 4;

      doc.setFont("helvetica", "italic");
      doc.setFontSize(8);
      doc.setTextColor(120);
      for (const line of captionLines) {
        doc.text(line, MARGIN + 14, y);
        y += 10;
      }
      doc.setTextColor(0);
      y += 6;
    }
  });

  for (const p of afterItems) paragraph(p, { gapBefore: 16, bold: true });
  if (fields.additionalNote) paragraph(fields.additionalNote, { gapBefore: 14 });
  for (const p of closing) paragraph(p, { gapBefore: 14 });

  // --- Signature ------------------------------------------------------------
  paragraph("Sincerely,", { gapBefore: 24 });
  const sigLines = [fields.contactName, fields.companyName, fields.contactPhone, fields.contactEmail]
    .filter(Boolean)
    .join("\n");
  paragraph(sigLines, { gapBefore: 20 });

  // --- Disclaimer footer on every page --------------------------------------
  // The disclaimer wraps to multiple lines at this width, so the
  // page-number goes on its own line *after* the wrapped text — printing it
  // at the same fixed y as line 1 (an earlier version of this code) made it
  // overlap whichever disclaimer line happened to run long.
  const pageCount = doc.getNumberOfPages();

  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(FOOTER_FONT_SIZE);
    doc.setTextColor(120);
    let fy = footerStartY;
    for (const line of footerLines) {
      doc.text(line, MARGIN, fy);
      fy += FOOTER_LINE_HEIGHT;
    }
    doc.text(`Page ${i} of ${pageCount}`, PAGE_WIDTH - MARGIN, fy, { align: "right" });
    doc.setTextColor(0);
  }

  return doc;
}
