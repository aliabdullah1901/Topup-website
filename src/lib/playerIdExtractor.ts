/**
 * Deterministic, AI-free Player ID Extractor.
 * Strictly preserves exact string digits — never coerces IDs to Number or strips leading zeros.
 * Masks Pakistani phone formats, dates, and labeled metadata (without crossing line breaks)
 * before scanning for Player ID candidates.
 */

export type ExtractDedupeMode = 'UNIQUE' | 'KEEP_DUPLICATES';

export type FlaggedPlayerIdReason = 'LEADING_ZERO' | 'TOO_LONG' | 'TOO_SHORT';

export interface FlaggedPlayerId {
  value: string;
  reason: FlaggedPlayerIdReason;
  note: string;
}

export interface ExtractPlayerIdsResult {
  cleanIds: string[];
  uniqueCleanIds: string[];
  duplicateIds: string[];
  duplicateCount: number;
  flagged: string[];
  flaggedItems: FlaggedPlayerId[];
  maskedCount: number;
  totalMatchedCount: number;
  csv: string;
  uniqueCsv: string;
}

export interface ExtractionPreviewSummary {
  validCount: number;
  uniqueCount: number;
  duplicateCount: number;
  flaggedCount: number;
  maskedCount: number;
  appliedCount: number;
  dedupeMode: ExtractDedupeMode;
  idsToApply: string[];
  csvOutput: string;
  linesOutput: string;
  exceedsLimit: boolean;
}

const MASK_REPLACEMENT = ' ';
const INVISIBLE_FORMAT_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/**
 * Normalizes line endings and removes zero-width copy-paste artifacts
 * without altering any visible characters or numeric digits.
 */
export function normalizeRawTextForExtraction(raw: string): string {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE_FORMAT_CHARS_RE, '');
}

/**
 * Replaces phone numbers, dates, and labeled reference/amount tokens with spaces
 * strictly within the same line (never matching across newlines) so labels like
 * "No UC", "Next Ultimate", or "Ref" never swallow the next line's Player ID.
 */
function maskNonPlayerDigits(raw: string): { maskedText: string; maskedCount: number } {
  let text = normalizeRawTextForExtraction(raw);
  let maskedCount = 0;

  const replaceAndCount = (pattern: RegExp) => {
    text = text.replace(pattern, () => {
      maskedCount += 1;
      return MASK_REPLACEMENT;
    });
  };

  // 1) Pakistani phone formats (horizontal separators only — never cross newlines)
  replaceAndCount(/(?<!\d)(?:\+92|0092|92)[ \t.-]*3\d{2}[ \t.-]*\d{3}[ \t.-]*\d{4}(?!\d)/g);
  replaceAndCount(/(?<!\d)03\d{2}[ \t.-]*\d{7}(?!\d)/g);
  replaceAndCount(/(?<!\d)03\d{2}[ \t.-]*\d{3}[ \t.-]*\d{4}(?!\d)/g);

  // 2) Currency / UC quantity suffixes first (e.g., "60 UC", "1,800 UC", "2500pkr", "Rs 1200")
  replaceAndCount(/\b\d+(?:[.,]\d+)?[ \t]*(?:rs\.?|pkr|uc|usd|usdt)\b/gi);
  replaceAndCount(/\b(?:rs\.?|pkr|usd|usdt)[ \t]*[:=#-]?[ \t]*\d+(?:[.,]\d+)?\b/gi);

  // 3) Explicit labeled metadata tokens on the SAME line only.
  //    Never let "No UC" or bare "UC" swallow a Player ID on the next line (or after a space).
  replaceAndCount(
    /\b(?:ref|tid|txn|trx|txid|trxid|order|ord|amt|amount|tel|ph|phone|mob|mobile|wa|whatsapp|num)[ \t]*[:=#-]?[ \t]*\d+(?:[.,]\d+)?/gi
  );
  replaceAndCount(/\bno[ \t]*[:=#-][ \t]*\d+(?:[.,]\d+)?/gi);
  replaceAndCount(/\bno[ \t]+\d{1,7}\b/gi);
  replaceAndCount(/\buc[ \t]*[:=#-][ \t]*\d+(?:[.,]\d+)?/gi);

  // 4) Calendar date tokens (YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY)
  replaceAndCount(/(?<!\d)(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]20\d{2})(?!\d)/g);

  return { maskedText: text, maskedCount };
}

function classifyFlaggedToken(token: string): FlaggedPlayerId | null {
  if (token.startsWith('0')) {
    return {
      value: token,
      reason: 'LEADING_ZERO',
      note: 'Starts with 0 — verify before ordering',
    };
  }
  if (token.length > 12) {
    return {
      value: token,
      reason: 'TOO_LONG',
      note: `${token.length} digits (expected 8–12)`,
    };
  }
  if (token.length < 8) {
    return {
      value: token,
      reason: 'TOO_SHORT',
      note: `${token.length} digits (expected 8–12)`,
    };
  }
  return null;
}

export function extractPlayerIds(rawInput: string): ExtractPlayerIdsResult {
  const { maskedText, maskedCount } = maskNonPlayerDigits(rawInput);
  // Match 7–20 consecutive digits not embedded inside a longer numeric run
  const matches = maskedText.match(/(?<!\d)\d{7,20}(?!\d)/g) || [];

  const cleanIds: string[] = [];
  const flagged: string[] = [];
  const flaggedItems: FlaggedPlayerId[] = [];
  const seenClean = new Set<string>();
  const duplicateSeen = new Set<string>();
  const duplicateIds: string[] = [];
  const uniqueCleanIds: string[] = [];
  let duplicateCount = 0;

  for (const token of matches) {
    // Strictly keep exact string digits — zero Number coercion or mutation
    const idStr = token;
    const flaggedEntry = classifyFlaggedToken(idStr);
    if (flaggedEntry) {
      flagged.push(idStr);
      flaggedItems.push(flaggedEntry);
      continue;
    }

    cleanIds.push(idStr);
    if (seenClean.has(idStr)) {
      duplicateCount += 1;
      if (!duplicateSeen.has(idStr)) {
        duplicateSeen.add(idStr);
        duplicateIds.push(idStr);
      }
    } else {
      seenClean.add(idStr);
      uniqueCleanIds.push(idStr);
    }
  }

  return {
    cleanIds,
    uniqueCleanIds,
    duplicateIds,
    duplicateCount,
    flagged,
    flaggedItems,
    maskedCount,
    totalMatchedCount: matches.length,
    csv: cleanIds.join(', '),
    uniqueCsv: uniqueCleanIds.join(', '),
  };
}

export function resolveExtractedIds(
  result: ExtractPlayerIdsResult,
  dedupeMode: ExtractDedupeMode = 'UNIQUE'
): string[] {
  return dedupeMode === 'KEEP_DUPLICATES' ? [...result.cleanIds] : [...result.uniqueCleanIds];
}

export function formatExtractedOutput(
  ids: string[],
  format: 'CSV' | 'LINES' = 'CSV'
): string {
  return format === 'LINES' ? ids.join('\n') : ids.join(', ');
}

export function buildExtractionPreviewSummary(
  result: ExtractPlayerIdsResult,
  dedupeMode: ExtractDedupeMode = 'UNIQUE',
  maxLimit = 100
): ExtractionPreviewSummary {
  const idsToApply = resolveExtractedIds(result, dedupeMode);
  return {
    validCount: result.cleanIds.length,
    uniqueCount: result.uniqueCleanIds.length,
    duplicateCount: result.duplicateCount,
    flaggedCount: result.flaggedItems.length,
    maskedCount: result.maskedCount,
    appliedCount: idsToApply.length,
    dedupeMode,
    idsToApply,
    csvOutput: formatExtractedOutput(idsToApply, 'CSV'),
    linesOutput: formatExtractedOutput(idsToApply, 'LINES'),
    exceedsLimit: idsToApply.length > maxLimit,
  };
}
