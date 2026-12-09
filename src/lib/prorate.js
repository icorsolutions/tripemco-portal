// src/lib/prorate.js
// Premium prorating helpers for endorsements (daily) and cancellations (short-rate).
import { parseLocalDate } from './dates'

export function daysBetween(fromDateStr, toDateStr) {
  const from = parseLocalDate(fromDateStr)
  const to = parseLocalDate(toDateStr)
  if (!from || !to) return 0
  return Math.round((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24))
}

export function prorateDaily(annualAmount, effectiveDateStr, policyEffectiveStr, policyExpiryStr) {
  const totalDays = daysBetween(policyEffectiveStr, policyExpiryStr)
  if (totalDays <= 0) return 0
  const remainingDays = Math.max(0, daysBetween(effectiveDateStr, policyExpiryStr))
  return Math.round((annualAmount * remainingDays / totalDays) * 100) / 100
}

// Given elapsed days into the policy, returns the earned-premium fraction (0..1)
// using a short-rate table of {days, earned} tier boundaries.
// Linearly interpolates between tiers. Before day 0 = 0 earned, after last tier = last.earned.
export function earnedFromTable(elapsedDays, table) {
  if (!Array.isArray(table) || table.length === 0) return 0
  const sorted = [...table].sort((a, b) => a.days - b.days)
  if (elapsedDays <= 0) return 0
  const last = sorted[sorted.length - 1]
  if (elapsedDays >= last.days) return last.earned
  let lower = { days: 0, earned: 0 }
  for (const upper of sorted) {
    if (elapsedDays <= upper.days) {
      const spanDays = upper.days - lower.days
      if (spanDays <= 0) return upper.earned
      const progress = (elapsedDays - lower.days) / spanDays
      return lower.earned + (upper.earned - lower.earned) * progress
    }
    lower = upper
  }
  return last.earned
}

// shortRateRefund(amount, cancelDate, policyEff, policyExp, tableOrFactor)
// If tableOrFactor is an array of {days, earned}, uses the classic short-rate table.
//   Refund = amount * (1 - earnedFraction)
// If tableOrFactor is a number, uses legacy flat-factor against pro-rata.
//   Refund = amount * (remainingDays / totalDays) * factor
export function shortRateRefund(annualAmount, cancelDateStr, policyEffectiveStr, policyExpiryStr, tableOrFactor = 0.9) {
  const totalDays = daysBetween(policyEffectiveStr, policyExpiryStr)
  if (totalDays <= 0) return 0
  const elapsedDays = Math.max(0, daysBetween(policyEffectiveStr, cancelDateStr))

  if (Array.isArray(tableOrFactor) && tableOrFactor.length > 0) {
    const earnedFraction = earnedFromTable(elapsedDays, tableOrFactor)
    const refund = annualAmount * (1 - earnedFraction)
    return Math.round(Math.max(0, refund) * 100) / 100
  }

  const factor = typeof tableOrFactor === 'number' ? tableOrFactor : 0.9
  const remainingDays = Math.max(0, totalDays - elapsedDays)
  const proRataAmount = annualAmount * remainingDays / totalDays
  return Math.round(proRataAmount * factor * 100) / 100
}

export function validateEndorsementDate(effectiveDateStr) {
  const eff = parseLocalDate(effectiveDateStr)
  if (!eff) return { valid: false, error: 'Invalid date' }
  const today = new Date()
  today.setHours(12, 0, 0, 0)
  const minDate = new Date(today); minDate.setDate(minDate.getDate() - 90)
  const maxDate = new Date(today); maxDate.setDate(maxDate.getDate() + 30)
  if (eff < minDate) return { valid: false, error: 'Effective date cannot be more than 90 days in the past' }
  if (eff > maxDate) return { valid: false, error: 'Effective date cannot be more than 30 days in the future' }
  return { valid: true }
}