import { describe, it, expect } from "vitest";
import { LETTER_TEMPLATES, isClientFacingTemplate, buildLetterParagraphs } from "../templates.js";

describe("isClientFacingTemplate", () => {
  it("is true only for the proposal template", () => {
    expect(isClientFacingTemplate("proposal")).toBe(true);
    for (const t of LETTER_TEMPLATES) {
      if (t.key !== "proposal") expect(isClientFacingTemplate(t.key)).toBe(false);
    }
  });
});

describe("buildLetterParagraphs", () => {
  const baseFields = {
    total: 1250,
    contactPhone: "555-123-4567",
    contactEmail: "me@example.com",
  };

  it("every template key in LETTER_TEMPLATES produces non-empty opening/afterItems/closing", () => {
    for (const t of LETTER_TEMPLATES) {
      const { opening, afterItems, closing } = buildLetterParagraphs(t.key, baseFields);
      expect(opening.length).toBeGreaterThan(0);
      expect(afterItems.length).toBeGreaterThan(0);
      expect(closing.length).toBeGreaterThan(0);
    }
  });

  it("the proposal template never argues coverage or carrier-style reconciliation language", () => {
    const { opening, afterItems, closing } = buildLetterParagraphs("proposal", baseFields);
    const allText = [...opening, ...afterItems, ...closing].join(" ").toLowerCase();
    expect(allText).not.toMatch(/reconcile|carrier|adjuster|insured is owed/);
  });

  it("the proposal template's closing invites the client to schedule the work, not an adjuster to respond", () => {
    const { closing } = buildLetterParagraphs("proposal", baseFields);
    expect(closing.join(" ")).toMatch(/schedule/i);
  });

  it("carrier templates (e.g. response_to_partial_approval) still use the reconcile-with-your-estimate framing", () => {
    const { closing } = buildLetterParagraphs("response_to_partial_approval", baseFields);
    expect(closing.join(" ")).toMatch(/reconcile/i);
  });

  it("falls back to a generic contact line when no phone/email is given", () => {
    const { closing } = buildLetterParagraphs("proposal", { total: 500 });
    expect(closing[0]).toMatch(/please contact us/i);
  });
});
