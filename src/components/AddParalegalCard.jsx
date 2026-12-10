import { useState, useMemo, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { paralegalCountPremiumDelta } from '../lib/underwriting'
import { prorateDaily, validateEndorsementDate, daysBetween } from '../lib/prorate'
import { todayInputValue } from '../lib/dates'

const PK = 'pk_h9w3pwbpyrvddfhmdm498bxtfgq9'
const SCRIPT = 'https://uat.hpp.converge.eu.elavonaws.com/client/library.js'

export default function AddParalegalCard({ application, policy, onAdded }) {
  const [open, setOpen] = useState(false)
  const [p, setP] = useState({
    full_name: '',
    lso_license_number: '',
    title_and_duties: 'Paralegal',
    education: '',
    years_experience: '',
    is_opa_member: null,
    opa_membership_number: '',
    retroactive_date_agreed: null,
  })
  const [effDate, setEffDate] = useState(todayInputValue())
  const [paying, setPaying] = useState(false)
  const [error, setError] = useState('')
  const [scriptReady, setScriptReady] = useState(false)

  useEffect(() => {
    if (document.querySelector('script[src="' + SCRIPT + '"]')) { setScriptReady(true); return }
    const s = document.createElement('script')
    s.src = SCRIPT
    s.onload = () => setScriptReady(true)
    s.onerror = () => setError('Failed to load payment form.')
    document.head.appendChild(s)
  }, [])

  const firm = application.firms || {}
  const existing = (application.application_paralegals || []).map(ap => ap.paralegals).filter(Boolean)
  const currentCount = existing.length
  const newCount = currentCount + 1
  const isOPA = firm.is_opa_member || existing.some(e => e?.is_opa_member) || p.is_opa_member === true
  const effectiveRate = 'experienced_or_renewal'

  const annualDelta = useMemo(() => paralegalCountPremiumDelta(isOPA, effectiveRate, currentCount, newCount), [isOPA, effectiveRate, currentCount, newCount])

  const policyEff = policy?.effective_date
  const policyExp = policy?.expiry_date
  const proratedAmount = useMemo(() => {
    if (!effDate || !policyExp || !policyEff) return 0
    return prorateDaily(annualDelta, effDate, policyEff, policyExp)
  }, [annualDelta, effDate, policyEff, policyExp])

  const tax = Math.round(proratedAmount * 0.08 * 100) / 100
  const total = Math.round((proratedAmount + tax) * 100) / 100

  const dateCheck = validateEndorsementDate(effDate)
  const formValid = p.full_name && p.lso_license_number && p.years_experience !== '' && p.is_opa_member !== null && p.retroactive_date_agreed === true && dateCheck.valid

  function setField(k, v) { setP(prev => ({ ...prev, [k]: v })) }

  async function pay() {
    if (!formValid) return
    setPaying(true); setError('')
    try {
      const r = await fetch('/api/create-payment-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: total, applicationId: application.id, firmName: application.firms?.firm_name, originUrl: window.location.origin })
      })
      if (!r.ok) { const e = await r.json(); throw new Error(e.error || 'Session failed') }
      const res = await r.json()
      const sid = res.sessionId
      const oid = res.orderId
      const lb = new window.ElavonLightbox({
        sessionId: sid,
        publicKey: PK,
        onReady: (e) => {
          if (e) { setError('Payment form error: ' + JSON.stringify(e)); setPaying(false) }
          else { lb.show() }
        },
        messageHandler: async (msg, def) => {
          console.log('Elavon endorsement message:', JSON.stringify(msg))
          if (msg.type === 'handleTransaction' || msg.type === 'transactionCreated') {
            try {
              const { data: newP, error: pErr } = await supabase.from('paralegals').insert({
                firm_id: application.firm_id,
                full_name: p.full_name,
                lso_license_number: p.lso_license_number,
                title_and_duties: p.title_and_duties,
                education: p.education,
                years_experience: parseInt(p.years_experience) || 0,
                is_opa_member: p.is_opa_member === true,
                opa_membership_number: p.opa_membership_number || null,
                retroactive_date_agreed: p.retroactive_date_agreed === true,
              }).select().single()
              if (pErr) throw pErr

              const { error: linkErr } = await supabase.from('application_paralegals').insert({ application_id: application.id, paralegal_id: newP.id })
              if (linkErr) throw linkErr

              const { data: payRow, error: payErr } = await supabase.from('payments').insert({
                application_id: application.id,
                policy_id: policy.id,
                amount: total,
                currency: 'CAD',
                payment_provider: 'elavon',
                provider_payment_id: oid,
                status: 'succeeded',
                payment_method: 'credit_card',
                transaction_id: msg.sessionId,
                paid_at: new Date().toISOString()
              }).select().single()
              if (payErr) throw payErr

              await supabase.from('endorsement_transactions').insert({
                policy_id: policy.id,
                application_id: application.id,
                endorsement_type: 'add_paralegal',
                paralegal_id: newP.id,
                paralegal_count_before: currentCount,
                paralegal_count_after: newCount,
                effective_date: effDate,
                transaction_date: new Date().toISOString(),
                annual_premium_delta: annualDelta,
                prorated_amount: proratedAmount,
                tax_amount: tax,
                total_amount: total,
                status: 'completed',
                payment_id: payRow.id
              })

              if (onAdded) onAdded()
              setOpen(false)
              setPaying(false)
            } catch (e) {
              console.error('Endorsement save failed:', e)
              setError('Payment succeeded but saving failed. Contact support. (' + (e.message || e) + ')')
              setPaying(false)
            }
          }
          def()
        }
      })
    } catch (e) {
      setError(e.message || 'Payment failed')
      setPaying(false)
    }
  }

  if (!open) {
    return (
      <div style={{ marginTop: '1rem' }}>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}>+ Add a paralegal to this policy</button>
      </div>
    )
  }

  const daysRem = Math.max(0, daysBetween(effDate, policyExp))
  const daysTotal = Math.max(1, daysBetween(policyEff, policyExp))

  return (
    <div className="card" style={{ marginTop: '1rem', borderColor: 'var(--navy2)' }}>
      <h4 style={{ fontFamily: 'Cormorant Garamond', fontSize: 18, fontWeight: 500, color: 'var(--navy)', marginBottom: '0.5rem' }}>Add a Paralegal</h4>
      <p style={{ fontSize: 12, color: 'var(--text2)', marginBottom: '1rem' }}>Adding a paralegal mid-term increases your premium prorated to the remaining days on the policy. The exact amount is shown below before payment.</p>

      {error && <div className="alert alert-danger" style={{ marginBottom: '1rem' }}>{error}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div className="fg">
          <label className="fl req">Full name</label>
          <input type="text" value={p.full_name} onChange={e => setField('full_name', e.target.value)} />
        </div>
        <div className="fg">
          <label className="fl req">LSO license number</label>
          <input type="text" value={p.lso_license_number} onChange={e => setField('lso_license_number', e.target.value)} placeholder="P01234" />
        </div>
        <div className="fg">
          <label className="fl req">Years of experience</label>
          <input type="number" min="0" value={p.years_experience} onChange={e => setField('years_experience', e.target.value)} />
        </div>
        <div className="fg">
          <label className="fl">Title and duties</label>
          <input type="text" value={p.title_and_duties} onChange={e => setField('title_and_duties', e.target.value)} />
        </div>
        <div className="fg">
          <label className="fl">Highest level of education</label>
          <input type="text" value={p.education} onChange={e => setField('education', e.target.value)} placeholder="e.g. Paralegal Diploma" />
        </div>
        <div className="fg">
          <label className="fl req">Effective date</label>
          <input type="date" value={effDate} onChange={e => setEffDate(e.target.value)} />
          {!dateCheck.valid && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 4 }}>{dateCheck.error}</div>}
        </div>
      </div>

      <div className="fg" style={{ marginTop: 12 }}>
        <label className="fl req">Is this paralegal an OPA member?</label>
        <div className="yn">
          <button type="button" className={'yn-btn ' + (p.is_opa_member === true ? 'yes' : '')} onClick={() => setField('is_opa_member', p.is_opa_member === true ? null : true)}>Yes</button>
          <button type="button" className={'yn-btn ' + (p.is_opa_member === false ? 'no' : '')} onClick={() => setField('is_opa_member', p.is_opa_member === false ? null : false)}>No</button>
        </div>
      </div>

      {p.is_opa_member === true && (
        <div className="fg">
          <label className="fl">OPA membership number</label>
          <input type="text" value={p.opa_membership_number} onChange={e => setField('opa_membership_number', e.target.value)} />
        </div>
      )}

      <div style={{ background: 'var(--bl)', border: '1px solid #b8ccf5', borderRadius: 'var(--r)', padding: '0.75rem', marginTop: 12, marginBottom: 12 }}>
        <p style={{ fontSize: 12, color: 'var(--blue)', lineHeight: 1.6 }}><strong>Retroactive Date:</strong> The Retroactive Date is the inception date of the Insured first claims-made professional liability policy. In the event of a claim, proof of continuous coverage must be produced.</p>
      </div>

      <div className="fg">
        <label className="fl req">I have read and understand the Retroactive Date clause</label>
        <div className="yn">
          <button type="button" className={'yn-btn ' + (p.retroactive_date_agreed === true ? 'yes' : '')} onClick={() => setField('retroactive_date_agreed', p.retroactive_date_agreed === true ? null : true)}>Yes</button>
          <button type="button" className={'yn-btn ' + (p.retroactive_date_agreed === false ? 'no' : '')} onClick={() => setField('retroactive_date_agreed', p.retroactive_date_agreed === false ? null : false)}>No</button>
        </div>
      </div>

      <div style={{ background: 'rgba(26,39,68,0.04)', border: '1px solid rgba(26,39,68,0.15)', borderRadius: 'var(--r)', padding: '1rem', marginTop: 16 }}>
        <h5 style={{ fontFamily: 'Cormorant Garamond', fontSize: 15, fontWeight: 500, color: 'var(--navy)', marginBottom: 8 }}>Premium Preview</h5>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '4px 0' }}>
          <span>Annual increase ({currentCount} to {newCount} paralegals)</span>
          <span>${annualDelta.toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '4px 0' }}>
          <span>Prorated ({daysRem} of {daysTotal} days remaining)</span>
          <span>${proratedAmount.toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '4px 0' }}>
          <span>Ontario Provincial Tax (8% RST)</span>
          <span>+${tax.toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, fontWeight: 500, padding: '8px 0 0', marginTop: 4, borderTop: '1px solid var(--border)', color: 'var(--navy)' }}>
          <span>Total due now</span>
          <span>${total.toLocaleString()}</span>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 16 }}>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={paying}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={!formValid || paying || !scriptReady} onClick={pay}>
          {paying ? 'Processing...' : !scriptReady ? 'Loading payment...' : 'Pay $' + total.toLocaleString() + ' and add'}
        </button>
      </div>
    </div>
  )
}