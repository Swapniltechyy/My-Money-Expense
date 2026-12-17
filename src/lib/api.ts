import { getToken } from './auth'
import type { AppData } from '../types'

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''

function apiUrl(path: string): string {
  return `${API_BASE}${path}`
}

/**
 * Fetch full user data from the PostgreSQL backend.
 * Returns null if not logged in or request fails.
 */
export async function fetchUserData(): Promise<AppData | null> {
  const token = getToken()
  if (!token) return null

  try {
    const res = await fetch(apiUrl('/api/data'), {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })
    if (!res.ok) return null
    return (await res.json()) as AppData
  } catch (err) {
    console.error('Failed to fetch user data from server:', err)
    return null
  }
}

/**
 * Save full user data snapshot to the PostgreSQL backend.
 * Returns true on success.
 */
export async function syncUserData(data: AppData): Promise<boolean> {
  const token = getToken()
  if (!token) return false

  try {
    const res = await fetch(apiUrl('/api/data'), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(data),
    })
    if (!res.ok) return false
    const body = (await res.json().catch(() => null)) as { ok?: boolean } | null
    return body?.ok ?? true
  } catch (err) {
    console.error('Failed to sync user data with server:', err)
    return false
  }
}

/**
 * Check backend API health status.
 */
export async function checkApiHealth(): Promise<boolean> {
  try {
    const res = await fetch(apiUrl('/api/health'))
    if (!res.ok) return false
    const body = (await res.json()) as { status?: string }
    return body.status === 'ok'
  } catch {
    return false
  }
}
