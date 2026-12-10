import { useState, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { prorateDaily, validateEndorsementDate } from '../lib/prorate'
import { paralegalCountPremiumDelta } from '../lib/underwriting'
import { todayInputValue } from '../lib/dates'

export default function ParalegalsList({ application, policy, onChanged }) {
  const [removing, setRemoving] = useState(null)
  const [effDate, setEffDate] = useState(todayInputValue())
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState('')

  const paralegals = (application.application_paralegals || []).map(ap => ap.paralegals).filter(Boolean)
  const currentCount = paralegals.length
  const newCount = Math.max(0, currentCount - 1)
  const firm = application.firms || {}

  const targetParalegal = paralegals.find(p => p.id === removing)
  const isOPA = firm.is_opa_member || paralegals.some(p => p?.is_opa_member)
  const effectiveRate = 'experienced_or_renewal'

  const annualDelta = useMemo(() => {
    if (!removing) return 0
    return paralegalCountPremiumDelta(isOPA, effectiveRate, currentCount, newCount)
  }, [removing, isOPA, effectiveRate, currentCount, newCount])

  const policyEff = policy?.effective_date
  const policyExp = policy?.expiry_date

  const refundAmount = useMemo(() => {
    if (!removing || !effDate || !policyEff || !policyExp) return 0
    const absDelta = Math.abs(annualDelta)
    return prorateDaily(absDelta, effDate, policyEff, policyExp)
  }, [removing, annualDelta, effDate, policyEff, policyExp])

  const taxRefund = Math.round(refundAmount * 0.08 * 100) / 100
  const totalRefund = Math.round((refundAmount + taxRefund) * 100) / 100

  const dateCheck = validateEndorsementDate(effDate)
  const canConfirm = dateCheck.valid && currentCount > 1 && !processing && totalRefund > 0

  async function confirmRemove() {
    if (!canConfirm || !targetParalegal) return
    setProcessing(true); setError('')
    try {
      const { data: pays } = await supabase
        .from('payments')
        .select('*')
        .eq('policy_id', policy.id)
        .eq('payment_provider', 'elavon')
        .eq('status', 'succeeded')
        .order('paid_at', { ascending: false })
        .limit(1)

      if (!pays || pays.length === 0) throw new Error('No prior successful payment found to refund against')
      const parentPayment = pays[0]
      const sessionId = parentPayment.transaction_id
      if (!sessionId) throw new Error('Prior payment has no session reference')

      const r = await fetch('/api/refund-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionId, amount: totalRefund, reason: 'Remove paralegal ' + targetParalegal.full_name })
      })
      if (!r.ok) {
        const e = await r.json().catch(() => ({}))
        throw new Error(e.error || ('Refund failed (HTTP ' + r.status + ')'))
      }
      const refundRes = await r.json()

      const { error: delErr } = await supabase
        .from('application_paralegals')
        .delete()
        .eq('application_id', application.id)
        .eq('paralegal_id', targetParalegal.id)
      if (delErr) throw delErr

      const { data: payRow, error: payErr } = await supabase.from('payments').insert({
        application_id: application.id,
        policy_id: policy.id,
        amount: -totalRefund,
        currency: 'CAD',
        payment_provider: 'elavon',
        provider_payment_id: refundRes.refundId || parentPayment.provider_payment_id,
        status: 'refunded',
        payment_method: 'credit_card',
        transaction_id: sessionId,
        paid_at: new Date().toISOString()
      }).select().single()
      if (payErr) throw payErr

      await supabase.from('endorsement_transactions').insert({
        policy_id: policy.id,
        application_id: application.id,
        endorsement_type: 'remove_paralegal',
        paralegal_id: targetParalegal.id,
        paralegal_count_before: currentCount,
        paralegal_count_after: newCount,
        effective_date: effDate,
        transaction_date: new Date().toISOString(),
        annual_premium_delta: -Math.abs(annualDelta),
        prorated_amount: -refundAmount,
        tax_amount: -taxRefund,
        total_amount: -totalRefund,
        status: 'completed',
        payment_id: payRow.id,
        notes: 'Removed ' + targetParalegal.full_name
      })

      setRemoving(null)
      setProcessing(false)
      if (onChanged) onChanged()
    } catch (e) {
      console.error('Remove failed:', e)
      setError(e.message || 'Remove failed')
      setProcessing(false)
    }
  }

  if (paralegals.length === 0) {
    return <p style={{ fontSize: 13, color: 'var(--text2)' }}>No paralegals on record.</p>
  }

  return (
    <div>
      {paralegals.map((p, i, arr) => (
        <div key={p.id}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: (i < arr.length - 1 && removing !== p.id) ? '1px solid var(--border)' : 'none' }}>
            <div>
              <div style={{ fontWeight: 500, fontSize: 14 }}>{p.full_name}</div>
              <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 2 }}>
                LSO #{p.lso_license_number || '-'}
                {p.years_experience ? ' - ' + p.years_experience + ' yr exp' : ''}
                {p.is_opa_member ? ' - OPA member' : ''}
              </div>
            </div>
            {currentCount > 1 && policy && removing !== p.id && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setRemoving(p.id); setEffDate(todayInputValue()); setError('') }}>Remove</button>
            )}
          </div>

          {removing === p.id && (
            <div style={{ background: 'rgba(200,50,50,0.04)', border: '1px solid rgba(200,50,50,0.2)', borderRadius: 'var(--r)', padding: '1rem', marginTop: 4, marginBottom: 8 }}>
              <h5 style={{ fontSize: 14, fontWeight: 500, color: 'var(--navy)', marginBottom: 8 }}>Remove {p.full_name} from this policy?</h5>
              <p style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 12 }}>You will receive a prorated refund to the card on file for the remaining days on the policy.</p>

              {error && <div className="alert alert-danger" style={{ marginBottom: 12 }}>{error}</div>}

              <div className="fg" style={{ marginBottom: 12 }}>
                <label className="fl req">Effective date of removal</label>
                <input type="date" value={effDate} onChange={e => setEffDate(e.target.value)} />
                {!dateCheck.valid && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 4 }}>{dateCheck.error}</div>}
              </div>

              <div style={{ background: 'white', border: '1px solid var(--border)', borderRadius: 'var(--r)', padding: '0.75rem', marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '2px 0' }}>
                  <span>Annual decrease ({currentCount} to {newCount} paralegals)</span>
                  <span>-${Math.abs(annualDelta).toLocaleString()}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '2px 0' }}>
                  <span>Prorated to remaining days</span>
                  <span>-${refundAmount.toLocaleString()}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '2px 0' }}>
                  <span>Tax refund (8% RST)</span>
                  <span>-${taxRefund.toLocaleString()}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 500, padding: '6px 0 0', marginTop: 4, borderTop: '1px solid var(--border)', color: 'var(--navy)' }}>
                  <span>Total refund to card</span>
                  <span>${totalRefund.toLocaleString()}</span>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setRemoving(null); setError('') }} disabled={processing}>Cancel</button>
                <button type="button" className="btn btn-primary btn-sm" onClick={confirmRemove} disabled={!canConfirm}>
                  {processing ? 'Processing...' : 'Confirm and refund $' + totalRefund.toLocaleString()}
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}