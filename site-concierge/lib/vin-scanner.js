/**
 * Zero-CDN client-side VIN extraction from pasted text/URLs and uploaded images.
 * Uses browser-native BarcodeDetector (code_39, qr_code, pdf417) when available.
 */

import { ClaimDiffEngine } from "./claim-diff.js";

export class VinScanner {
  /**
   * Extract candidate 17-character VINs from free text or URLs, preferring
   * ISO 3779 check-digit-valid VINs first.
   *
   * @param {string} text
   * @returns {{ found: boolean, vin: string|null, candidates: string[] }}
   */
  static extractFromText(text) {
    const raw = String(text || "").toUpperCase();
    const matches = Array.from(new Set(raw.match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) || []));
    const valid = matches.find((m) => ClaimDiffEngine.validateVin(m).valid);
    return {
      found: matches.length > 0,
      vin: valid || matches[0] || null,
      candidates: matches,
    };
  }

  /**
   * Scan an uploaded image File (PC/mobile photo) for a VIN barcode using
   * the browser's native BarcodeDetector API (zero external scripts/WASM).
   *
   * @param {File} file
   * @returns {Promise<{ ok: boolean, vin?: string, format?: string, reason?: string }>}
   */
  static async scanImageFile(file) {
    if (!file) {
      return { ok: false, reason: "Select an image file first." };
    }
    if (typeof BarcodeDetector === "undefined" || typeof createImageBitmap === "undefined") {
      return {
        ok: false,
        reason:
          "This browser does not expose native BarcodeDetector for image barcodes. Paste the 17-character VIN or listing snippet into the bar above instead.",
      };
    }

    try {
      const detector = new BarcodeDetector({ formats: ["code_39", "qr_code", "pdf417", "code_128"] });
      const bitmap = await createImageBitmap(file);
      const barcodes = await detector.detect(bitmap);
      if (typeof bitmap.close === "function") bitmap.close();

      for (const code of barcodes) {
        const extracted = VinScanner.extractFromText(code.rawValue || "");
        if (extracted.vin) {
          return { ok: true, vin: extracted.vin, format: code.format || "barcode" };
        }
      }
      return {
        ok: false,
        reason:
          "No readable 17-character VIN barcode found in that image. Try a sharper barcode photo or paste the VIN text directly.",
      };
    } catch (error) {
      return {
        ok: false,
        reason: `Could not scan image: ${error.message}`,
      };
    }
  }
}

