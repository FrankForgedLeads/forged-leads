import { getLogoSignedUrl } from "./api/profile.js";

// Caps a header logo at a reasonable mark size, not the page — shared by
// every PDF exporter that embeds the signed-in user's company logo
// (lib/remodel/pdf.js, lib/letters/pdf.js).
export const LOGO_MAX_WIDTH = 120; // pt
export const LOGO_MAX_HEIGHT = 54; // pt

// Turns the user's stored logo into pixel data jsPDF can embed — signed
// URL -> <img> -> canvas re-encode, same technique as
// lib/letters/photoEmbed.js uses for claim photos. Returns null on any
// failure (no logo set, revoked URL, a format the browser can't decode) —
// a missing logo must never block a PDF export.
export async function loadEmbeddableLogo(logoPath) {
  if (!logoPath) return null;
  try {
    const url = await getLogoSignedUrl(logoPath);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = "anonymous";
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load logo"));
      el.src = url;
    });

    const scale = Math.min(1, LOGO_MAX_WIDTH / img.naturalWidth, LOGO_MAX_HEIGHT / img.naturalHeight);
    const width = Math.round(img.naturalWidth * scale);
    const height = Math.round(img.naturalHeight * scale);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(img, 0, 0, width, height);

    return { dataUrl: canvas.toDataURL("image/png"), width, height };
  } catch {
    return null;
  }
}
