import type { OrcaWorkerApi } from 'orca/worker'
import type { RelayCard } from './protocol'
import { relayPresets } from './relay-presets'
import { RelayQueryError, type RelayPreset } from './relay-presets/shared'

interface Site {
  preset: RelayPreset
  key: string
  card: RelayCard | null
  pending: Promise<void>
}

export function registerRelayQuotas(orca: OrcaWorkerApi) {
  const sites = new Map<string, Site>(relayPresets.map(preset => [preset.info.id, {
    preset,
    key: `quietUsage.relay.${preset.info.id}`,
    card: null,
    pending: Promise.resolve()
  }]))

  // Keep saves, removals and refreshes in order for each site's credential.
  function run<T>(site: Site, operation: () => Promise<T>): Promise<T> {
    const next = site.pending.then(operation)
    site.pending = next.then(() => {}, () => {})
    return next
  }

  function update(site: Site, configured: boolean, result: Partial<Pick<RelayCard, 'checkedAt' | 'sections' | 'issue'>> = {}): RelayCard {
    const card = { ...site.preset.info, configured, checkedAt: null, sections: [], issue: null, ...result }
    site.card = card
    try { orca.panels.post('relay.updated', card) } catch {}
    return card
  }

  async function read(site: Site): Promise<RelayCard> {
    if (site.card) return site.card
    return run(site, async () => {
      if (site.card) return site.card
      try {
        return update(site, Boolean(await orca.secrets.get(site.key)))
      } catch {
        return update(site, false, { issue: 'storage' })
      }
    })
  }

  function refresh(site: Site): Promise<RelayCard> {
    return run(site, async () => {
      let credential: string | null
      try {
        credential = await orca.secrets.get(site.key)
      } catch {
        return update(site, Boolean(site.card?.configured), { issue: 'storage' })
      }
      if (!credential) return update(site, false)
      try {
        const sections = await site.preset.query(credential)
        return update(site, true, { checkedAt: Date.now(), sections })
      } catch (error) {
        return update(site, true, { issue: error instanceof RelayQueryError ? error.issue : 'response' })
      }
    })
  }

  orca.panels.handle('relay.list', () => Promise.all(Array.from(sites.values(), read)))
  orca.panels.handle('relay.refresh', async input => {
    const site = sites.get(input?.id)
    return site ? refresh(site) : null
  })
  orca.panels.handle('relay.save', async input => {
    const site = sites.get(input?.id)
    if (!site) return { error: 'preset' } as const
    const credential = typeof input.credential === 'string' ? input.credential.trim() : ''
    if (!credential || credential.length > 4096 || /[^!-~]/.test(credential)) {
      return { error: 'credential' } as const
    }
    return run(site, async () => {
      try {
        const { status } = await orca.host.call('secrets.protection', {})
        if (status !== 'os-keyring') return { error: 'protection' } as const
        await orca.secrets.set(site.key, credential)
      } catch {
        return { error: 'storage' } as const
      }
      return { card: update(site, true) }
    })
  })
  orca.panels.handle('relay.remove', async input => {
    const site = sites.get(input?.id)
    if (!site) return { error: 'preset' } as const
    return run(site, async () => {
      try {
        await orca.secrets.delete(site.key)
      } catch {
        return { error: 'storage' } as const
      }
      return { card: update(site, false) }
    })
  })

  return () => Promise.all(Array.from(sites.values(), refresh))
}
