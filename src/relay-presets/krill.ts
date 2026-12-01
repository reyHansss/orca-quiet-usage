import { amount, label, record, requestJson, responseLabel, RelayQueryError, type RelayAmount, type RelayPreset, type RelaySection } from './shared'

const url = 'https://www.krill-code.com/api/subscription'
const unit = 'USD'
const statuses = {
  active: label('使用中', 'Active'),
  expired: label('已过期', 'Expired'),
  frozen: label('已冻结', 'Frozen')
}

function timestamp(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d[T ]/.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

function dollarQuota(left: unknown, limit: unknown, used: unknown): RelayAmount | null {
  const total = amount(limit)
  const spent = amount(used)
  const remaining = amount(left) ?? (total !== null && total > 0 && spent !== null ? amount(total - spent) : null)
  return remaining === null && total === null ? null : { remaining, total, unit }
}

function parse(payload: unknown, credential: string): RelaySection[] {
  const body = record(payload)
  if (!body) throw new RelayQueryError('response')
  if (body.code === 401 || body.code === '401' || body.code === 403 || body.code === '403') {
    throw new RelayQueryError('auth')
  }
  if ((Object.hasOwn(body, 'success') && body.success !== true) ||
      (Object.hasOwn(body, 'code') && body.code !== 0 && body.code !== '0')) {
    throw new RelayQueryError('http')
  }
  const data = record(body.data)
  if (!data) throw new RelayQueryError('response')

  const plans = Array.isArray(data.subscriptions) ? data.subscriptions.map((value: unknown, index) => {
    const subscription = record(value)
    const plan = record(subscription?.plan)
    const quota = record(subscription?.quota)
    const name = responseLabel(plan?.name, credential)
    const status = responseLabel(subscription?.status, credential)
    const billing = plan?.billing_type
    const weekly = billing === 'usd_weekly'
    const monthly = billing === 'usd_monthly'
    const daily = billing === 'usd_daily'
    const requestCount = billing === 'request_count'
    // Krill's dashboard labels the separate plan total as monthly on multi-week USD plans.
    const multiWeek = weekly && (amount(plan?.duration_days) ?? 0) >= 14
    const monthLabel = label('月额度', 'Monthly quota')
    const creditRemaining = amount(quota?.remaining_credits)
    const creditLimit = amount(quota?.limit_credits)
    const amounts: RelayAmount[] = []
    if (creditRemaining !== null || creditLimit !== null) {
      amounts.push({ remaining: creditRemaining, total: creditLimit, unit: 'credits' })
    }

    const window = dollarQuota(
      quota?.remaining_usd,
      requestCount ? null : quota?.daily_limit_usd,
      requestCount ? null : quota?.used_usd
    )
    const planTotal = dollarQuota(
      subscription?.total_remaining_usd, subscription?.total_limit_usd,
      requestCount ? null : subscription?.total_used_usd
    )
    let primary = window
    if (daily && (planTotal?.remaining != null || !window)) primary = planTotal
    if (monthly && window?.remaining == null) primary = planTotal ?? window
    if (primary) {
      amounts.push({
        ...primary,
        label: weekly ? label('本周额度', 'Weekly quota')
          : monthly ? monthLabel : daily ? label('当日额度', 'Daily quota') : undefined,
        startsAt: weekly ? timestamp(quota?.window_start_at) : null,
        resetsAt: primary === window ? timestamp(quota?.window_reset_at) : null
      })
    }
    if (planTotal && (multiWeek || (!daily && !monthly && window?.remaining == null))) {
      amounts.push({ ...planTotal, label: multiWeek ? monthLabel : label('套餐总额度', 'Plan total quota') })
    }
    if (!amounts.length) amounts.push({ remaining: null, unit })
    return {
      label: name || label(`套餐 ${index + 1}`, `Plan ${index + 1}`),
      status: Object.hasOwn(statuses, status) ? statuses[status as keyof typeof statuses]
        : status || undefined,
      expiresAt: timestamp(subscription?.subscription_end_at),
      amounts
    }
  }) : null

  const count = plans?.length
  return [
    { label: label('账户余额', 'Account balance'), entries: [{ amounts: [{ remaining: amount(data.credit_balance_usd), unit }] }] },
    {
      label: label('套餐', 'Subscriptions'),
      emptyLabel: label('暂无套餐', 'No subscriptions'),
      countLabel: count === undefined ? undefined : label(`${count} 个套餐`, `${count} subscription${count === 1 ? '' : 's'}`),
      entries: plans
    }
  ]
}

export const krill: RelayPreset = {
  info: { id: 'krill', name: 'Krill', credentialLabel: label('Krill 账户登录令牌（krill_jwt）', 'Krill account login token (krill_jwt)') },
  async query(credential) {
    // The account snapshot includes the entire subscriptions array and has no page parameters.
    return parse(await requestJson(url, credential), credential)
  }
}
