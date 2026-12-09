import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../context/AuthContext'
import Layout from '../../components/Layout'

export default function AdminUsers() {
  const { user: me } = useAuth()
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => { load() }, [])

  async function load() {
    try {
      setLoading(true)
      const { data, error: e } = await supabase
        .from('users')
        .select('id, email, full_name, role, created_at, phone')
        .order('created_at', { ascending: false })
      if (e) throw e
      setUsers(data || [])
    } catch (e) {
      setError(e.message || 'Failed to load users')
    } finally {
      setLoading(false)
    }
  }

  async function toggleRole(u) {
    if (u.id === me?.id) {
      setError('You cannot change your own role. Ask another admin to do it.')
      return
    }
    const newRole = u.role === 'admin' ? 'customer' : 'admin'
    const verb = newRole === 'admin' ? 'Grant admin access to' : 'Remove admin access from'
    if (!window.confirm(verb + ' ' + u.email + '?')) return
    try {
      setSaving(u.id)
      setError('')
      setSuccess('')
      const { error: e } = await supabase.from('users').update({ role: newRole }).eq('id', u.id)
      if (e) throw e
      setSuccess(u.email + ' is now ' + (newRole === 'admin' ? 'an admin' : 'a customer') + '.')
      await load()
      setTimeout(() => setSuccess(''), 3000)
    } catch (e) {
      setError(e.message || 'Save failed')
    } finally {
      setSaving('')
    }
  }

  return (
    <Layout>
      <div className="ph">
        <div>
          <h1 className="ph-title">User Management</h1>
          <p className="ph-sub">Grant or revoke admin access. New users sign up through the regular login page, then you grant admin here.</p>
        </div>
      </div>

      {error && <div className="alert alert-danger" style={{ marginBottom: '1rem' }}>{error}</div>}
      {success && <div className="alert alert-success" style={{ marginBottom: '1rem' }}>{success}</div>}

      <div className="card" style={{ marginBottom: '1rem', background: 'rgba(26,39,68,0.04)', borderColor: 'rgba(26,39,68,0.15)' }}>
        <p style={{ fontSize: 13, color: 'var(--text2)', lineHeight: 1.6 }}>
          <strong>To add a new admin:</strong> Ask the person to go to the portal login page and click Sign Up. Once their account is created, come back here and click Make admin next to their email.
        </p>
      </div>

      {loading ? (
        <div className="loading" style={{ minHeight: 200 }}><span className="spinner" /></div>
      ) : (
        <div className="tbl-wrap">
          <table>
            <thead>
              <tr><th>Email</th><th>Name</th><th>Role</th><th>Joined</th><th></th></tr>
            </thead>
            <tbody>
              {users.map(u => (
                <tr key={u.id}>
                  <td style={{ fontWeight: 500 }}>
                    {u.email}
                    {u.id === me?.id && <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--text2)' }}>(you)</span>}
                  </td>
                  <td style={{ fontSize: 13 }}>{u.full_name || '-'}</td>
                  <td>
                    <span style={{ display: 'inline-flex', padding: '2px 10px', borderRadius: 99, fontSize: 12, fontWeight: 500, background: u.role === 'admin' ? 'rgba(26,39,68,0.1)' : 'rgba(0,0,0,0.05)', color: u.role === 'admin' ? 'var(--navy)' : 'var(--text2)', textTransform: 'capitalize' }}>{u.role || 'customer'}</span>
                  </td>
                  <td style={{ fontSize: 13, color: 'var(--text2)' }}>
                    {u.created_at ? new Date(u.created_at).toLocaleDateString('en-CA') : '-'}
                  </td>
                  <td>
                    {u.id !== me?.id && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggleRole(u)} disabled={saving === u.id}>
                        {saving === u.id ? 'Saving...' : (u.role === 'admin' ? 'Remove admin' : 'Make admin')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Layout>
  )
}