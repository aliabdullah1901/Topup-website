import type { ProfitMarginMode } from '../types/portal';

export interface LivePricingInput {
  apiCostUsd: number | null | undefined;
  usdToPkrRate: number;
  targetProfitMinPkr: number;
  targetProfitMaxPkr: number;
  profitMarginMode: ProfitMarginMode;
  profitMarginValue: number | null | undefined;
  roundingStep: 1 | 5 | 10;
  salePricePkr: number | null | undefined;
}

export interface LivePricingResult {
  hasCost: boolean;
  convertedCostPkr: number | null;
  globalMinPkr: number | null;
  globalMidPkr: number | null;
  globalMaxPkr: number | null;
  targetSuggestedPkr: number | null;
  netProfitPkr: number | null;
  marginPercent: number | null;
  health: 'none' | 'negative' | 'low' | 'healthy';
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function roundUpToStep(value: number, step: 1 | 5 | 10): number {
  const safeStep = step === 5 || step === 10 ? step : 1;
  return Math.ceil(value / safeStep) * safeStep;
}

export function computeLivePricingPreview(input: LivePricingInput): LivePricingResult {
  const costUsd = typeof input.apiCostUsd === 'number' && Number.isFinite(input.apiCostUsd) && input.apiCostUsd > 0
    ? input.apiCostUsd
    : null;
  const rate = Number.isFinite(input.usdToPkrRate) && input.usdToPkrRate > 0 ? input.usdToPkrRate : 292;
  const minProfit = Number.isFinite(input.targetProfitMinPkr) && input.targetProfitMinPkr >= 0 ? input.targetProfitMinPkr : 20;
  const maxProfit =
    Number.isFinite(input.targetProfitMaxPkr) && input.targetProfitMaxPkr >= minProfit
      ? input.targetProfitMaxPkr
      : Math.max(minProfit, 30);
  const step: 1 | 5 | 10 = input.roundingStep === 5 || input.roundingStep === 10 ? input.roundingStep : 1;

  if (costUsd === null) {
    return {
      hasCost: false,
      convertedCostPkr: null,
      globalMinPkr: null,
      globalMidPkr: null,
      globalMaxPkr: null,
      targetSuggestedPkr: null,
      netProfitPkr: null,
      marginPercent: null,
      health: 'none',
    };
  }

  const convertedCostPkr = round2(costUsd * rate);
  const globalMinPkr = roundUpToStep(convertedCostPkr + minProfit, step);
  const globalMaxPkr = roundUpToStep(convertedCostPkr + maxProfit, step);
  const globalMidPkr = roundUpToStep(convertedCostPkr + (minProfit + maxProfit) / 2, step);

  let targetSuggestedPkr: number = globalMidPkr;
  const marginVal =
    typeof input.profitMarginValue === 'number' && Number.isFinite(input.profitMarginValue) && input.profitMarginValue >= 0
      ? input.profitMarginValue
      : null;

  if (input.profitMarginMode === 'FIXED_PKR' && marginVal !== null) {
    targetSuggestedPkr = roundUpToStep(convertedCostPkr + marginVal, step);
  } else if (input.profitMarginMode === 'PERCENT' && marginVal !== null) {
    targetSuggestedPkr = roundUpToStep(convertedCostPkr * (1 + marginVal / 100), step);
  }

  const sale =
    typeof input.salePricePkr === 'number' && Number.isFinite(input.salePricePkr) && input.salePricePkr > 0
      ? input.salePricePkr
      : null;

  if (sale === null) {
    return {
      hasCost: true,
      convertedCostPkr,
      globalMinPkr,
      globalMidPkr,
      globalMaxPkr,
      targetSuggestedPkr,
      netProfitPkr: null,
      marginPercent: null,
      health: 'none',
    };
  }

  const netProfitPkr = round2(sale - convertedCostPkr);
  const marginPercent = convertedCostPkr > 0 ? round2((netProfitPkr / convertedCostPkr) * 100) : null;
  const health: LivePricingResult['health'] =
    netProfitPkr < 0 ? 'negative' : netProfitPkr < minProfit ? 'low' : 'healthy';

  return {
    hasCost: true,
    convertedCostPkr,
    globalMinPkr,
    globalMidPkr,
    globalMaxPkr,
    targetSuggestedPkr,
    netProfitPkr,
    marginPercent,
    health,
  };
}
