export type RelayLabel = { zh: string; en: string }
export type RelayIssue = 'auth' | 'redirect' | 'timeout' | 'network' | 'http' | 'response' | 'storage'

export interface RelayAmount {
  label?: RelayLabel
  remaining: number | null
  total?: number | null
  used?: number | null
  startsAt?: number | null
  resetsAt?: number | null
  unit: 'USD' | 'credits'
}

export interface RelayEntry {
  label?: RelayLabel | string
  status?: RelayLabel | string
  amounts: RelayAmount[]
  resetsAt?: number | null
  expiresAt?: number | null
}

export interface RelaySection {
  label: RelayLabel
  emptyLabel?: RelayLabel
  countLabel?: RelayLabel
  entries: RelayEntry[] | null
}

export interface RelayPresetInfo {
  id: string
  name: string
  credentialLabel: RelayLabel
}

export interface RelayPreset {
  info: RelayPresetInfo
  query(credential: string): Promise<RelaySection[]>
}

export class RelayQueryError extends Error {
  readonly issue: RelayIssue

  constructor(issue: RelayIssue) {
    super(issue)
    this.issue = issue
  }
}

export const label = (zh: string, en: string): RelayLabel => ({ zh, en })

export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function amount(value: unknown): number | null {
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    value = Number(value)
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function responseLabel(value: unknown, credential: string): string {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  return clean.includes(credential) ? '' : clean.slice(0, 160)
}

export async function requestJson(url: `https://${string}`, credential: string): Promise<unknown> {
  const signal = AbortSignal.timeout(10_000)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${credential}`, Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal
    })
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      void response.body?.cancel().catch(() => {})
      throw new RelayQueryError('redirect')
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw new RelayQueryError(response.status === 401 || response.status === 403 ? 'auth' : 'http')
    }
    const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (mediaType !== 'application/json' && !mediaType?.endsWith('+json')) {
      void response.body?.cancel().catch(() => {})
      throw new RelayQueryError('response')
    }
    return await response.json()
  } catch (error) {
    if (error instanceof RelayQueryError) throw error
    if (signal.aborted) throw new RelayQueryError('timeout')
    throw new RelayQueryError(error instanceof SyntaxError ? 'response' : 'network')
  }
}
