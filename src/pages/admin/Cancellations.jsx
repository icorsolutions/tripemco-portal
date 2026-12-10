import { useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { supabase } from '../../lib/supabase'
import Layout from '../../components/Layout'

export default function AdminCancellations() {
  const { user: me } = useAuth()
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [reviewing, setReviewing] = useState(null)
  const [processing, setProcessing] = useState(false)
  const [reviewRefund, setReviewRefund] = useState('')
  const [reviewNotes, setReviewNotes] = useState('')

  useEffect(() => { load() }, [])

  async function load() {
    try {
      setLoading(true)
      const { data, error: e } = await supabase
        .from('cancellation_transactions')
        .select('*, policies(policy_number, total_premium, effective_date, expiry_date, status), applications(firm_id, firms(firm_name))')
        .order('requested_at', { ascending: false })
      if (e) throw e
      setRows(data || [])
    } catch (e) {
      setError(e.message || 'Load failed')
    } finally {
      setLoading(false)
    }
  }

  function startReview(row) {
    setReviewing(row.id)
    setReviewRefund(String(row.total_refund || 0))
    setReviewNotes('')
    setError('')
    setSuccess('')
  }

  async function approve(row) {
    if (!reviewRefund || isNaN(parseFloat(reviewRefund))) { setError('Enter a valid refund amount'); return }
    const refundAmt = parseFloat(reviewRefund)
    if (!window.confirm('Approve cancellation and refund $' + refundAmt.toLocaleString() + ' to the card on file?\n\nThis will mark the policy as cancelled.')) return

    setProcessing(true); setError('')
    try {
      const { data: pays } = await supabase.from('payments')
        .select('*')
        .eq('policy_id', row.policy_id)
        .eq('payment_provider', 'elavon')
        .eq('status', 'succeeded')
        .order('paid_at', { ascending: false })
        .limit(1)
      if (!pays || pays.length === 0) throw new Error('No prior successful Elavon payment found for this policy')
      const parentPayment = pays[0]
      const sessionId = parentPayment.transaction_id
      if (!sessionId) throw new Error('Prior payment has no session reference')

      const r = await fetch('/api/refund-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, amount: refundAmt, reason: 'Policy cancellation: ' + (row.reason || '') })
      })
      if (!r.ok) {
        const e = await r.json().catch(() => ({}))
        throw new Error(e.error || ('Refund failed (HTTP ' + r.status + ')'))
      }
      const refundRes = await r.json()

      const { data: payRow, error: payErr } = await supabase.from('payments').insert({
        application_id: row.application_id,
        policy_id: row.policy_id,
        amount: -refundAmt,
        currency: 'CAD',
        payment_provider: 'elavon',
        provider_payment_id: refundRes.refundId || parentPayment.provider_payment_id,
        status: 'refunded',
        payment_method: 'credit_card',
        transaction_id: sessionId,
        paid_at: new Date().toISOString()
      }).select().single()
      if (payErr) throw payErr

      const { error: upErr } = await supabase.from('cancellation_transactions').update({
        status: 'completed',
        reviewed_by: me?.id || null,
        reviewed_at: new Date().toISOString(),
        review_notes: reviewNotes || null,
        total_refund: refundAmt,
        payment_id: payRow.id
      }).eq('id', row.id)
      if (upErr) throw upErr

      await supabase.from('policies').update({
        status: 'cancelled',
        cancellation_date: row.effective_date,
        return_premium: refundAmt
      }).eq('id', row.policy_id)

      await supabase.from('applications').update({ status: 'cancelled' }).eq('id', row.application_id)

      setSuccess('Cancellation approved and refund processed')
      setReviewing(null)
      setProcessing(false)
      await load()
      setTimeout(() => setSuccess(''), 4000)
    } catch (e) {
      console.error('Approve failed:', e)
      setError(e.message || 'Approve failed')
      setProcessing(false)
    }
  }

  async function reject(row) {
    if (!reviewNotes.trim()) { setError('Please enter rejection notes explaining why'); return }
    if (!window.confirm('Reject this cancellation request? The policy will remain active.')) return

    setProcessing(true); setError('')
    try {
      const { error: upErr } = await supabase.from('cancellation_transactions').update({
        status: 'rejected',
        reviewed_by: me?.id || null,
        reviewed_at: new Date().toISOString(),
        review_notes: reviewNotes
      }).eq('id', row.id)
      if (upErr) throw upErr

      setSuccess('Cancellation rejected')
      setReviewing(null)
      setProcessing(false)
      await load()
      setTimeout(() => setSuccess(''), 4000)
    } catch (e) {
      setError(e.message || 'Reject failed')
      setProcessing(false)
    }
  }

  function statusBadge(s) {
    const map = { pending_review: 'var(--amber)', approved: '#1a56c4', completed: 'var(--green2)', rejected: 'var(--red)' }
    const color = map[s] || 'var(--text2)'
    return <span style={{ display: 'inline-flex', padding: '2px 10px', borderRadius: 99, fontSize: 12, fontWeight: 500, background: color + '18', color: color, border: '1px solid ' + color + '30', textTransform: 'capitalize' }}>{(s || '').replace(/_/g, ' ')}</span>
  }

  const pending = rows.filter(r => r.status === 'pending_review')
  const history = rows.filter(r => r.status !== 'pending_review')

  return (
    <Layout>
      <div className="ph">
        <div>
          <h1 className="ph-title">Cancellation Requests</h1>
          <p className="ph-sub">Review customer-requested policy cancellations. Approving processes a refund via Elavon.</p>
        </div>
      </div>

      {error && <div className="alert alert-danger" style={{ marginBottom: '1rem' }}>{error}</div>}
      {success && <div className="alert alert-success" style={{ marginBottom: '1rem' }}>{success}</div>}

      {loading ? (
        <div className="loading" style={{ minHeight: 200 }}><span className="spinner" /></div>
      ) : (
        <>
          <h3 style={{ fontFamily: 'Cormorant Garamond', fontSize: 18, fontWeight: 500, color: 'var(--navy)', margin: '1rem 0 0.5rem' }}>Pending Review ({pending.length})</h3>
          {pending.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text2)' }}>No cancellation requests pending.</p>
          ) : (
            <div className="tbl-wrap">
              <table>
                <thead><tr><th>Firm</th><th>Policy</th><th>Requested</th><th>Effective</th><th>Reason</th><th>Est. Refund</th><th></th></tr></thead>
                <tbody>
                  {pending.map(row => (
                    <>
                      <tr key={row.id}>
                        <td style={{ fontWeight: 500 }}>{row.applications?.firms?.firm_name || '—'}</td>
                        <td style={{ fontFamily: 'monospace', fontSize: 13 }}>{row.policies?.policy_number || '—'}</td>
                        <td style={{ fontSize: 13 }}>{new Date(row.requested_at).toLocaleDateString('en-CA')}</td>
                        <td style={{ fontSize: 13 }}>{row.effective_date ? new Date(row.effective_date + 'T12:00:00').toLocaleDateString('en-CA') : '—'}</td>
                        <td style={{ fontSize: 13 }}>{row.reason || '—'}</td>
                        <td style={{ fontSize: 13 }}>${Number(row.total_refund || 0).toLocaleString()}</td>
                        <td><button type="button" className="btn btn-ghost btn-sm" onClick={() => reviewing === row.id ? setReviewing(null) : startReview(row)}>{reviewing === row.id ? 'Close' : 'Review'}</button></td>
                      </tr>
                      {reviewing === row.id && (
                        <tr key={row.id + '-review'}>
                          <td colSpan={7} style={{ background: 'rgba(26,39,68,0.03)', padding: '1rem' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1rem' }}>
                              <div>
                                <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 4 }}>Customer notes</div>
                                <div style={{ fontSize: 13, background: 'white', padding: 8, borderRadius: 4, border: '1px solid var(--border)', minHeight: 60 }}>{row.customer_notes || <em style={{ color: 'var(--text3)' }}>None</em>}</div>
                              </div>
                              <div>
                                <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 4 }}>Original policy details</div>
                                <div style={{ fontSize: 13 }}>
                                  Annual premium: ${Number(row.policies?.total_premium || 0).toLocaleString()}<br />
                                  Effective: {row.policies?.effective_date ? new Date(row.policies.effective_date + 'T12:00:00').toLocaleDateString('en-CA') : '—'}<br />
                                  Expiry: {row.policies?.expiry_date ? new Date(row.policies.expiry_date + 'T12:00:00').toLocaleDateString('en-CA') : '—'}<br />
                                  Pro-rata (ref): ${Number(row.pro_rata_refund || 0).toLocaleString()} · Short-rate: ${Number(row.short_rate_refund || 0).toLocaleString()}
                                </div>
                              </div>
                            </div>
                            <div className="fg" style={{ marginBottom: 12 }}>
                              <label className="fl req">Refund amount to process (CAD)</label>
                              <input type="number" step="0.01" min="0" value={reviewRefund} onChange={e => setReviewRefund(e.target.value)} />
                            </div>
                            <div className="fg" style={{ marginBottom: 12 }}>
                              <label className="fl">Review notes (optional for approval, required for rejection)</label>
                              <textarea rows="2" value={reviewNotes} onChange={e => setReviewNotes(e.target.value)} placeholder="Internal notes about this decision" />
                            </div>
                            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => reject(row)} disabled={processing}>{processing ? '...' : 'Reject'}</button>
                              <button type="button" className="btn btn-primary btn-sm" onClick={() => approve(row)} disabled={processing}>{processing ? 'Processing...' : 'Approve and refund $' + (parseFloat(reviewRefund) || 0).toLocaleString()}</button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3 style={{ fontFamily: 'Cormorant Garamond', fontSize: 18, fontWeight: 500, color: 'var(--navy)', margin: '2rem 0 0.5rem' }}>History</h3>
          {history.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text2)' }}>No completed or rejected cancellations.</p>
          ) : (
            <div className="tbl-wrap">
              <table>
                <thead><tr><th>Firm</th><th>Policy</th><th>Status</th><th>Requested</th><th>Reviewed</th><th>Refund</th><th>Notes</th></tr></thead>
                <tbody>
                  {history.map(row => (
                    <tr key={row.id}>
                      <td style={{ fontWeight: 500 }}>{row.applications?.firms?.firm_name || '—'}</td>
                      <td style={{ fontFamily: 'monospace', fontSize: 13 }}>{row.policies?.policy_number || '—'}</td>
                      <td>{statusBadge(row.status)}</td>
                      <td style={{ fontSize: 13 }}>{new Date(row.requested_at).toLocaleDateString('en-CA')}</td>
                      <td style={{ fontSize: 13 }}>{row.reviewed_at ? new Date(row.reviewed_at).toLocaleDateString('en-CA') : '—'}</td>
                      <td style={{ fontSize: 13 }}>${Number(row.total_refund || 0).toLocaleString()}</td>
                      <td style={{ fontSize: 12, color: 'var(--text2)' }}>{row.review_notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Layout>
  )
}