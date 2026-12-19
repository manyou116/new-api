import { formatNumber } from '@/lib/format'

export function formatOutputSpeed(tokensPerSecond: number, locale: string): string {
  return `${formatNumber(tokensPerSecond, locale, { maximumFractionDigits: 2 })} token/s`
}

/** Match Sub2API's first-token thresholds, expressed here in seconds. */
export function latencyBand(
  seconds: number | undefined,
): 'good' | 'warn' | 'slow' | 'critical' | undefined {
  if (seconds === undefined) return undefined
  if (seconds < 10) return 'good'
  if (seconds < 30) return 'warn'
  if (seconds < 60) return 'slow'
  return 'critical'
}
