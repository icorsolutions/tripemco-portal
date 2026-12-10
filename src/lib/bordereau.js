// src/lib/bordereau.js
// Generates the monthly Tripemco/Sovereign bordereau (Phase 1: portal-issued NEW + REN only).
// Uses flat queries (one per table) to avoid Supabase nested-join RLS issues.
import * as XLSX from 'xlsx'
import { supabase } from './supabase'
import { getProgramConfig } from './programConfig'
import { parseLocalDate } from './dates'

const COLUMN_HEADERS = [
  'Policy No.', 'Certifcate No.', 'Prior SOV Renewal Policy No.', 'Transaction Type',
  'Amendment Reason', 'Named Insured', 'Policy Effective Date', 'Policy Expiry Date',
  'Transaction Date', 'Mailing Suite #', 'Mailing Street #', 'Mailing Street Name',
  'Mailing City', 'Mailing Prov', 'Mailing Postal', 'Mailing Country', 'Sovereign IBC CODE',
  'Commission',
  'CGL Limit', 'CGL Deductible', 'CGL Premium', 'SOV Liability Participation',
  'Total Liability Premium', 'SOV Total Liability Premium',
  'E&O Per Claim Limit', 'E&O Claim Limit', 'E&O Deductible', 'E&O Premium',
  'Mediation Premium', 'Third Party Premium', 'SOV Professional Participation',
  'Total Professional Premium', 'SOV Total Professional Premium',
  'Privacy Breach Liability Limit', 'Privacy Breach Liability Premium',
  'Privacy Breach Expense Limit', 'Privacy Breach Expense Premium',
  'Network security Liability Limit', 'Network Security Liability Premium',
  'Digital Assets Limit', 'Digital Assest Premium',
  'E-Media Limit', 'E-Media Premium',
  'CyberExtortion Limit', 'CyberExtortion Premium',
  'Cyber Business Interruption Limit', 'Cyber Business Interruption Premium',
  'SOV Cyber Participation', 'Total Cyber Premium', 'SOV Total Cyber Premium',
  'Total Gross Policy Premium', 'SOV Total (Gross) Policy Premium', 'Total Net Policy Premium',
]

export async function generateBordereau({ fromDate, toDate }) {
  const config = await getProgramConfig()
  const commissionRate = parseFloat(config.commission_rate || '0.225')

  const { data: policies, error: polErr } = await supabase
    .from('policies')
    .select('*')
    .gte('effective_date', fromDate)
    .lte('effective_date', toDate)
    .eq('status', 'active')
    .order('effective_date', { ascending: true })

  if (polErr) throw polErr
  if (!policies || policies.length === 0) {
    throw new Error(`No bound policies found with effective date between ${fromDate} and ${toDate}.`)
  }

  const appIds = policies.map(p => p.application_id).filter(Boolean)

  const { data: apps, error: appErr } = await supabase
    .from('applications').select('*').in('id', appIds)
  if (appErr) throw appErr
  const appsById = new Map((apps || []).map(a => [a.id, a]))

  const firmIds = [...new Set((apps || []).map(a => a.firm_id).filter(Boolean))]
  const { data: firms, error: firmErr } = await supabase
    .from('firms').select('*').in('id', firmIds)
  if (firmErr) throw firmErr
  const firmsById = new Map((firms || []).map(f => [f.id, f]))

  const { data: coverages } = await supabase
    .from('coverages').select('*').in('application_id', appIds)
  const coveragesByAppId = new Map()
  for (const c of coverages || []) {
    if (!coveragesByAppId.has(c.application_id)) coveragesByAppId.set(c.application_id, [])
    coveragesByAppId.get(c.application_id).push(c)
  }

  const { data: quotes, error: qErr } = await supabase
    .from('quotes').select('*').in('application_id', appIds)
  if (qErr) throw qErr
  const quotesByAppId = new Map()
  for (const q of quotes || []) {
    if (!quotesByAppId.has(q.application_id)) quotesByAppId.set(q.application_id, [])
    quotesByAppId.get(q.application_id).push(q)
  }

  console.log('[bordereau] fetched:', {
    policies: policies.length, apps: apps?.length, firms: firms?.length,
    coverages: coverages?.length, quotes: quotes?.length,
  })

  const rows = []
  let totalPremium = 0
  let totalCommission = 0
  const skipped = []

  for (const policy of policies) {
    const app = appsById.get(policy.application_id)
    if (!app) { skipped.push({ policy: policy.policy_number, reason: 'no app' }); continue }
    const firm = firmsById.get(app.firm_id)
    if (!firm) { skipped.push({ policy: policy.policy_number, reason: 'no firm' }); continue }
    const cov = (coveragesByAppId.get(app.id) || [])[0] || {}
    const quote = (quotesByAppId.get(app.id) || [])[0]
    if (!quote) { skipped.push({ policy: policy.policy_number, reason: 'no quote' }); continue }

    const eoBase = Number(quote.eo_base_premium || 0)
    const familyLaw = Number(quote.family_law_surcharge || 0)
    const mediation = Number(quote.mediation_premium || 0)
    const tpb = Number(quote.third_party_bond_premium || 0)
    const cgl = Number(quote.cgl_premium || 0)
    const privacy = Number(quote.privacy_breach_premium || 0)

    const eoTotal = eoBase + familyLaw
    const profTotal = eoTotal + mediation + tpb
    const cyberTotal = privacy
    const grossTotal = cgl + profTotal + cyberTotal
    const commissionAmount = grossTotal * commissionRate
    const netTotal = +(grossTotal - commissionAmount).toFixed(2)

    totalPremium += grossTotal
    totalCommission += commissionAmount

    const txnType = app.application_type === 'renewal' ? 'REN' : 'NEW'
    const cglLimit = Number(cov.cgl_limit) || 1000000
    const hasCgl = !!cov.wants_cgl || cgl > 0
    const cglLimitStr = hasCgl
      ? `$${cglLimit.toLocaleString()} / $${cglLimit.toLocaleString()}`
      : '$0 / $0'

    rows.push([
      config.master_policy_no || 'MP000005',
      policy.certificate_number || policy.policy_number,
      app.prior_policy_number || '',
      txnType,
      '',
      firm.firm_name,
      parseLocalDate(policy.effective_date),
      parseLocalDate(policy.expiry_date),
      new Date(policy.created_at),
      firm.address_line2 || '',
      '',
      firm.address_line1 || '',
      firm.city || '',
      firm.province || 'ON',
      firm.postal_code || '',
      'Canada',
      config.sovereign_ibc_code || '811030',
      `${(commissionRate * 100).toFixed(1)}%`,
      cglLimitStr, 1000, cgl, '100%', cgl, cgl,
      Number(cov.eo_limit_per_claim || 1000000),
      Number(cov.eo_aggregate_limit || 2000000),
      Number(cov.eo_deductible || 1500),
      eoTotal, mediation, tpb, '100%', profTotal, profTotal,
      Number(cov.privacy_breach_limit || 5000), 0,
      Number(cov.privacy_breach_limit || 5000), privacy,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      1, cyberTotal, cyberTotal,
      grossTotal, grossTotal, netTotal,
    ])
  }


    // Phase F: Endorsement rows (add_paralegal, remove_paralegal)
    const { data: endorsements } = await supabase
      .from('endorsement_transactions')
      .select('*')
      .gte('transaction_date', fromDate)
      .lte('transaction_date', toDate + 'T23:59:59')
      .eq('status', 'completed')

    if (endorsements && endorsements.length > 0) {
      const endPolicyIds = [...new Set(endorsements.map(e => e.policy_id).filter(Boolean))]
      const endParalegalIds = [...new Set(endorsements.map(e => e.paralegal_id).filter(Boolean))]
      const { data: endPolicies } = await supabase.from('policies').select('*').in('id', endPolicyIds)
      const endPoliciesById = new Map((endPolicies || []).map(p => [p.id, p]))
      const endAppIds = [...new Set((endPolicies || []).map(p => p.application_id).filter(Boolean))]
      const { data: endApps } = await supabase.from('applications').select('*').in('id', endAppIds)
      const endAppsById = new Map((endApps || []).map(a => [a.id, a]))
      const endFirmIds = [...new Set((endApps || []).map(a => a.firm_id).filter(Boolean))]
      const { data: endFirms } = await supabase.from('firms').select('*').in('id', endFirmIds)
      const endFirmsById = new Map((endFirms || []).map(f => [f.id, f]))
      const { data: endParalegals } = await supabase.from('paralegals').select('*').in('id', endParalegalIds)
      const endParalegalsById = new Map((endParalegals || []).map(p => [p.id, p]))

      for (const e of endorsements) {
        const policy = endPoliciesById.get(e.policy_id)
        if (!policy) continue
        const app = endAppsById.get(policy.application_id)
        if (!app) continue
        const firm = endFirmsById.get(app.firm_id)
        if (!firm) continue
        const paralegal = endParalegalsById.get(e.paralegal_id)
        const amendReason = e.endorsement_type === 'add_paralegal' ? 'Added ' + (paralegal?.full_name || 'paralegal') : 'Removed ' + (paralegal?.full_name || 'paralegal')
        const grossTotal = Number(e.total_amount || 0)
        const commissionAmount = grossTotal * commissionRate
        const netTotal = +(grossTotal - commissionAmount).toFixed(2)
        const premiumAmt = Number(e.prorated_amount || 0)
        totalPremium += grossTotal
        totalCommission += commissionAmount
        rows.push([
          config.master_policy_no || 'MP000005',
          policy.certificate_number || policy.policy_number,
          '', 'END', amendReason, firm.firm_name,
          parseLocalDate(policy.effective_date),
          parseLocalDate(policy.expiry_date),
          parseLocalDate(e.transaction_date),
          firm.address_line2 || '', '', firm.address_line1 || '',
          firm.city || '', firm.province || 'ON', firm.postal_code || '', 'Canada',
          config.sovereign_ibc_code || '811030',
          (commissionRate * 100).toFixed(1) + '%',
          '$0 / $0', 1000, 0, '100%', 0, 0,
          1000000, 2000000, 1500,
          premiumAmt, 0, 0, '100%', premiumAmt, premiumAmt,
          5000, 0, 5000, 0,
          0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
          1, 0, 0,
          grossTotal, grossTotal, netTotal,
        ])
      }
    }

    // Phase F: Cancellation rows (completed only)
    const { data: cancellations } = await supabase
      .from('cancellation_transactions')
      .select('*')
      .eq('status', 'completed')
      .gte('reviewed_at', fromDate)
      .lte('reviewed_at', toDate + 'T23:59:59')

    if (cancellations && cancellations.length > 0) {
      const canPolicyIds = [...new Set(cancellations.map(c => c.policy_id).filter(Boolean))]
      const { data: canPolicies } = await supabase.from('policies').select('*').in('id', canPolicyIds)
      const canPoliciesById = new Map((canPolicies || []).map(p => [p.id, p]))
      const canAppIds = [...new Set((canPolicies || []).map(p => p.application_id).filter(Boolean))]
      const { data: canApps } = await supabase.from('applications').select('*').in('id', canAppIds)
      const canAppsById = new Map((canApps || []).map(a => [a.id, a]))
      const canFirmIds = [...new Set((canApps || []).map(a => a.firm_id).filter(Boolean))]
      const { data: canFirms } = await supabase.from('firms').select('*').in('id', canFirmIds)
      const canFirmsById = new Map((canFirms || []).map(f => [f.id, f]))

      for (const c of cancellations) {
        const policy = canPoliciesById.get(c.policy_id)
        if (!policy) continue
        const app = canAppsById.get(policy.application_id)
        if (!app) continue
        const firm = canFirmsById.get(app.firm_id)
        if (!firm) continue
        const amendReason = 'Policy cancelled: ' + (c.reason || '')
        const grossTotal = -Number(c.total_refund || 0)
        const commissionAmount = grossTotal * commissionRate
        const netTotal = +(grossTotal - commissionAmount).toFixed(2)
        totalPremium += grossTotal
        totalCommission += commissionAmount
        rows.push([
          config.master_policy_no || 'MP000005',
          policy.certificate_number || policy.policy_number,
          '', 'CAN', amendReason, firm.firm_name,
          parseLocalDate(policy.effective_date),
          parseLocalDate(c.effective_date),
          parseLocalDate(c.reviewed_at),
          firm.address_line2 || '', '', firm.address_line1 || '',
          firm.city || '', firm.province || 'ON', firm.postal_code || '', 'Canada',
          config.sovereign_ibc_code || '811030',
          (commissionRate * 100).toFixed(1) + '%',
          '$0 / $0', 1000, 0, '100%', 0, 0,
          1000000, 2000000, 1500,
          grossTotal, 0, 0, '100%', grossTotal, grossTotal,
          5000, 0, 5000, 0,
          0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
          1, 0, 0,
          grossTotal, grossTotal, netTotal,
        ])
      }
    }

    if (skipped.length > 0) console.warn('[bordereau] skipped policies:', skipped)

  const aoa = []
  aoa.push([config.broker_name || 'Tripemco'])
  aoa.push([config.broker_address || ''])
  aoa.push([])
  aoa.push(['Bordereau Report Summary'])
  aoa.push(['Product', config.product_name || 'Paralegals Errors & Omissions Insurance'])
  aoa.push(['Effective Date From', parseLocalDate(fromDate)])
  aoa.push(['Effective Date To', parseLocalDate(toDate)])
  aoa.push(['Total Premium', totalPremium])
  aoa.push(['Total Commission', +totalCommission.toFixed(2)])
  aoa.push([])

  const sectionRow = new Array(53).fill('')
  sectionRow[18] = 'CGL'
  sectionRow[24] = 'Professional'
  sectionRow[33] = 'Cyber'
  aoa.push(sectionRow)
  aoa.push(COLUMN_HEADERS)
  for (const r of rows) aoa.push(r)

  const totalsRow = new Array(53).fill('')
  totalsRow[0] = 'Totals'
  totalsRow[31] = totalPremium
  totalsRow[32] = totalPremium
  totalsRow[50] = totalPremium
  totalsRow[51] = totalPremium
  totalsRow[52] = +(totalPremium - totalCommission).toFixed(2)
  aoa.push(totalsRow)

  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true })
  ws['!merges'] = [
    { s: { r: 10, c: 18 }, e: { r: 10, c: 23 } },
    { s: { r: 10, c: 24 }, e: { r: 10, c: 32 } },
    { s: { r: 10, c: 33 }, e: { r: 10, c: 49 } },
  ]
  ws['!cols'] = COLUMN_HEADERS.map((h) => ({ wch: Math.max(12, Math.min(28, h.length + 2)) }))

  const wb = XLSX.utils.book_new()
  const today = new Date().toISOString().substring(0, 10)
  XLSX.utils.book_append_sheet(wb, ws, `Bordereau Report-${today}`)

  const filename = `Bordereau_${fromDate}_to_${toDate}_Generated-${today}.xlsx`
  XLSX.writeFile(wb, filename)

  return { rowCount: rows.length, totalPremium, totalCommission, filename, skipped }
}