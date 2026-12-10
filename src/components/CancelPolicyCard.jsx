import { useState, useMemo, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { shortRateRefund, validateEndorsementDate, daysBetween, prorateDaily } from '../lib/prorate'
import { getProgramConfig } from '../lib/programConfig'
import { todayInputValue } from '../lib/dates'

export default function CancelPolicyCard({ application, policy, onChanged }) {
  const [open, setOpen] = useState(false)
  const [effDate, setEffDate] = useState(todayInputValue())
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [shortRateTable, setShortRateTable] = useState(null)
  const [existingRequest, setExistingRequest] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    getProgramConfig().then(cfg => {
      try {
        const raw = cfg.short_rate_table
        const t = typeof raw === 'string' ? JSON.parse(raw) : raw
        setShortRateTable(t)
      } catch (e) {
        console.error('Failed to parse short_rate_table:', e)
      }
    })
  }, [])

  useEffect(() => {
    if (!policy?.id) { setLoading(false); return }
    supabase.from('cancellation_transactions')
      .select('*')
      .eq('policy_id', policy.id)
      .in('status', ['pending_review', 'approved'])
      .order('requested_at', { ascending: false })
      .limit(1)
      .then(({ data }) => {
        if (data && data.length > 0) setExistingRequest(data[0])
        setLoading(false)
      })
  }, [policy?.id])

  const totalPremium = Number(policy?.total_premium) || Number(application.quotes?.[0]?.total_premium) || 0
  const policyEff = policy?.effective_date
  const policyExp = policy?.expiry_date

  const proRataRefund = useMemo(() => {
    if (!effDate || !policyEff || !policyExp) return 0
    return prorateDaily(totalPremium, effDate, policyEff, policyExp)
  }, [effDate, policyEff, policyExp, totalPremium])

  const shortRateAmount = useMemo(() => {
    if (!effDate || !policyEff || !policyExp || !shortRateTable) return 0
    return shortRateRefund(totalPremium, effDate, policyEff, policyExp, shortRateTable)
  }, [effDate, policyEff, policyExp, totalPremium, shortRateTable])

  const elapsedDays = Math.max(0, daysBetween(policyEff, effDate))
  const totalDays = Math.max(1, daysBetween(policyEff, policyExp))
  const earnedPct = totalDays > 0 ? Math.round((1 - shortRateAmount / totalPremium) * 1000) / 10 : 0

  const dateCheck = validateEndorsementDate(effDate)
  const canSubmit = dateCheck.valid && reason.trim().length > 0 && !submitting

  async function submit() {
    if (!canSubmit) return
    if (!window.confirm('Submit cancellation request for policy ' + (policy?.policy_number || '') + '?\n\nA Tripemco broker will review your request and contact you to confirm the refund amount. The policy remains active until the request is approved.')) return
    setSubmitting(true); setError('')
    try {
      const { data: userRes } = await supabase.auth.getUser()
      const { data: newReq, error: insErr } = await supabase.from('cancellation_transactions').insert({
        policy_id: policy.id,
        application_id: application.id,
        requested_at: new Date().toISOString(),
        effective_date: effDate,
        reason: reason,
        customer_notes: notes || null,
        status: 'pending_review',
        pro_rata_refund: proRataRefund,
        short_rate_refund: shortRateAmount,
        tax_refund: 0,
        total_refund: shortRateAmount,
        requested_by: userRes?.user?.id || null
      }).select().single()
      if (insErr) throw insErr

      setOpen(false)
      setExistingRequest(newReq)
      if (onChanged) onChanged()
    } catch (e) {
      setError(e.message || 'Submission failed')
      setSubmitting(false)
    }
  }

  if (loading) return null

  if (existingRequest) {
    const statusLabel = existingRequest.status === 'pending_review' ? 'Awaiting Tripemco Review' : existingRequest.status === 'approved' ? 'Approved — Processing Refund' : existingRequest.status
    return (
      <div className="card" style={{ marginTop: '1rem', borderColor: 'var(--amber)', background: 'rgba(200,150,50,0.04)' }}>
        <h4 style={{ fontFamily: 'Cormorant Garamond', fontSize: 18, fontWeight: 500, color: 'var(--navy)', marginBottom: '0.5rem' }}>Cancellation Request — {statusLabel}</h4>
        <p style={{ fontSize: 13, color: 'var(--text2)', marginBottom: '0.5rem' }}>Requested {new Date(existingRequest.requested_at).toLocaleDateString('en-CA')}, effective {new Date(existingRequest.effective_date + 'T12:00:00').toLocaleDateString('en-CA')}. Estimated refund ${Number(existingRequest.total_refund || 0).toLocaleString()}.</p>
        <p style={{ fontSize: 12, color: 'var(--text2)' }}>A Tripemco broker will contact you shortly. Questions? Call <strong>(800) 461-5083</strong>.</p>
      </div>
    )
  }

  if (!open) {
    return (
      <div style={{ marginTop: '1rem', textAlign: 'center' }}>
        <button type="button" className="btn btn-ghost" style={{ fontSize: 12, color: 'var(--text2)' }} onClick={() => setOpen(true)}>Need to cancel this policy?</button>
      </div>
    )
  }

  return (
    <div className="card" style={{ marginTop: '1rem', borderColor: 'rgba(200,50,50,0.3)' }}>
      <h4 style={{ fontFamily: 'Cormorant Garamond', fontSize: 18, fontWeight: 500, color: 'var(--navy)', marginBottom: '0.5rem' }}>Request Policy Cancellation</h4>
      <p style={{ fontSize: 12, color: 'var(--text2)', marginBottom: '1rem' }}>Cancellations are reviewed by a Tripemco broker before they take effect. Short-rate cancellation fees apply per the Sovereign General policy terms.</p>

      {error && <div className="alert alert-danger" style={{ marginBottom: '1rem' }}>{error}</div>}

      <div className="fg">
        <label className="fl req">Reason for cancellation</label>
        <select value={reason} onChange={e => setReason(e.target.value)}>
          <option value="">Select a reason...</option>
          <option value="Closing business">Closing business</option>
          <option value="Changed insurer">Changed insurer</option>
          <option value="No longer needed">No longer needed</option>
          <option value="Cost concerns">Cost concerns</option>
          <option value="Other">Other</option>
        </select>
      </div>

      <div className="fg">
        <label className="fl">Additional notes (optional)</label>
        <textarea rows="3" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Any context for the broker reviewing your request" />
      </div>

      <div className="fg">
        <label className="fl req">Effective cancellation date</label>
        <input type="date" value={effDate} onChange={e => setEffDate(e.target.value)} />
        {!dateCheck.valid && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 4 }}>{dateCheck.error}</div>}
      </div>

      <div style={{ background: 'rgba(26,39,68,0.04)', border: '1px solid rgba(26,39,68,0.15)', borderRadius: 'var(--r)', padding: '1rem', marginTop: 16 }}>
        <h5 style={{ fontFamily: 'Cormorant Garamond', fontSize: 15, fontWeight: 500, color: 'var(--navy)', marginBottom: 8 }}>Estimated Refund (not final)</h5>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '4px 0' }}>
          <span>Days elapsed on policy</span>
          <span>{elapsedDays} of {totalDays}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '4px 0' }}>
          <span>Annual premium paid</span>
          <span>${totalPremium.toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '4px 0', color: 'var(--text2)' }}>
          <span>Pro-rata refund (reference only)</span>
          <span>${proRataRefund.toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '4px 0', color: 'var(--text2)' }}>
          <span>Earned premium (short-rate, {earnedPct}%)</span>
          <span>-${(totalPremium - shortRateAmount).toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, fontWeight: 500, padding: '8px 0 0', marginTop: 4, borderTop: '1px solid var(--border)', color: 'var(--navy)' }}>
          <span>Estimated refund to card</span>
          <span>${shortRateAmount.toLocaleString()}</span>
        </div>
        <p style={{ fontSize: 11, color: 'var(--text2)', marginTop: 8, fontStyle: 'italic' }}>Final refund amount is confirmed by the Tripemco broker at review.</p>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 16 }}>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={submitting}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={submit} disabled={!canSubmit}>
          {submitting ? 'Submitting...' : 'Submit cancellation request'}
        </button>
      </div>
    </div>
  )
}