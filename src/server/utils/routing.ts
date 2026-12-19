export const PROVIDERS = ['RAGNER', 'TH_GAMER', 'GORIB'] as const;
export type ProviderCode = (typeof PROVIDERS)[number];

export const ROUTING_MODES = [
  'AUTO_BEST_PRICE',
  'AUTO_PROVIDER',
  'FALLBACK_CHAIN',
  'RAGNER_QUEUE',
  'TH_GAMER_QUEUE',
  'PRICE_CHECK_DEFAULT_RAGNER',
  'MANUAL_DASHBOARD',
] as const;

export type RoutingMode = (typeof ROUTING_MODES)[number];

export const CATEGORY_MODES = ['AUTO', 'MANUAL', 'MIXED'] as const;
export type CategoryMode = (typeof CATEGORY_MODES)[number];

/**
 * Server-side package routing rule enforcement:
 * Supports explicit AUTO_BEST_PRICE, AUTO_PROVIDER, FALLBACK_CHAIN,
 * legacy queue names (RAGNER_QUEUE, TH_GAMER_QUEUE, PRICE_CHECK_DEFAULT_RAGNER),
 * and MANUAL_DASHBOARD.
 */
export function resolvePackageRouting(nameOrSlug: string, explicitMode?: RoutingMode): RoutingMode {
  if (explicitMode && ROUTING_MODES.includes(explicitMode)) {
    return explicitMode;
  }

  const normalized = nameOrSlug.toLowerCase();

  if (
    normalized.includes('manual') ||
    normalized.includes('380+') ||
    normalized.includes('780+') ||
    normalized.includes('offer')
  ) {
    return 'MANUAL_DASHBOARD';
  }

  if (normalized.includes('60 uc') || normalized === '60-uc' || normalized.includes('60_uc')) {
    return 'PRICE_CHECK_DEFAULT_RAGNER';
  }

  if (
    normalized.includes('prime') ||
    normalized.includes('growth pack') ||
    normalized.includes('growth-pack')
  ) {
    return 'RAGNER_QUEUE';
  }

  if (
    normalized.includes('325') ||
    normalized.includes('660') ||
    normalized.includes('1800') ||
    normalized.includes('3850')
  ) {
    return 'TH_GAMER_QUEUE';
  }

  return 'MANUAL_DASHBOARD';
}

export function getInitialOrderStatusForApprovedPayment(routingMode: RoutingMode): 'QUEUED' | 'MANUAL_PROCESSING' {
  if (routingMode === 'MANUAL_DASHBOARD') {
    return 'MANUAL_PROCESSING';
  }
  return 'QUEUED';
}
