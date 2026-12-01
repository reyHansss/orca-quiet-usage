import { amount, label, record, requestJson, responseLabel, RelayQueryError, type RelayEntry, type RelayPreset, type RelaySection } from './shared'

const url = 'https://app.cheesesai.com/v1/sub2api/balance'
const unit = 'USD'

function utc(value: unknown): { time: number; order: string } | null {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return null
  const date = new Date(value)
  const seconds = value.slice(0, 19)
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 19) !== seconds) return null
  // Keep the full fractional precision for comparing ledger times.
  return { time: +date, order: seconds + value.slice(20, -1).replace(/0+$/, '') }
}

function parse(payload: unknown, credential: string): RelaySection[] {
  const body = record(payload)
  const seats = body?.seats
  const asOf = utc(body?.as_of)
  if (body?.schema_version !== 1 || !Array.isArray(seats) || !asOf ||
      body.status !== (seats.length ? 'ok' : 'no_active_seats')) {
    throw new RelayQueryError('response')
  }

  const entries = seats.map<RelayEntry>((value: unknown, index) => {
    const seat = record(value)
    const contract = responseLabel(seat?.contract_id, credential)
    const id = responseLabel(seat?.seat_id, credential)
    const seatNo = typeof seat?.seat_no === 'number' && seat.seat_no > 0 && Number.isSafeInteger(seat.seat_no)
      ? seat.seat_no : index + 1
    const seatLabel = label(`席位 ${seatNo}`, `Seat ${seatNo}`)
    if (contract && id && /^\d+$/.test(contract) && /^\d+$/.test(id)) {
      seatLabel.zh += `（租约 ${contract} · ID ${id}）`
      seatLabel.en += ` (contract ${contract} · ID ${id})`
    }

    const window = record(record(seat?.windows)?.['7d'])
    const ledger = window?.source === 'window_ledger'
    const pending = window?.status === 'pending_refresh'
    const validUntil = utc(window?.valid_until)
    const current = ledger && window?.status === 'current' && validUntil && asOf.order < validUntil.order
    const oldLedger = ledger && (pending || (window?.status === 'current' && validUntil && !current))
    const status = current ? label('当前账本', 'Current ledger')
      : oldLedger ? label('待刷新 · 上次账本', 'Refresh pending · Previous ledger')
      : pending ? label('待刷新', 'Refresh pending')
      : window?.status === 'disabled' ? label('已停用', 'Disabled')
      : label('状态未知', 'Status unavailable')
    const reset = utc(window?.resets_at)
    const remaining = current || oldLedger ? amount(window?.remaining_usd) : null
    const total = amount(window?.total_usd)
    return {
      label: seatLabel,
      status,
      amounts: [{
        label: label('7 天额度', '7-day quota'),
        remaining,
        total,
        used: remaining !== null && total !== null && total > 0 && remaining <= total
          ? amount(total - remaining) : null,
        unit
      }],
      resetsAt: reset?.time ?? null
    }
  })
  const count = entries.length
  return [{
    label: label('7 天席位余额', '7-day seat balances'),
    emptyLabel: label('暂无有效席位', 'No active seats'),
    countLabel: label(`${count} 个席位`, `${count} seat${count === 1 ? '' : 's'}`),
    entries
  }]
}

export const cheese: RelayPreset = {
  info: { id: 'cheese', name: 'Cheese', credentialLabel: label('Cheese 模型 API Key', 'Cheese model API key') },
  async query(credential) {
    return parse(await requestJson(url, credential), credential)
  }
}
