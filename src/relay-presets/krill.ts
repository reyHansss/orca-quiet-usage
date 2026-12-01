import { amount, label, record, requestJson, responseLabel, RelayQueryError, type RelayAmount, type RelayPreset, type RelaySection } from './shared'

const url = 'https://www.krill-code.com/api/subscription'
const unit = 'USD'
const statuses = {
  active: label('使用中', 'Active'),
  expired: label('已过期', 'Expired'),
  frozen: label('已冻结', 'Frozen')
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
    const creditRemaining = amount(quota?.remaining_credits)
    const creditLimit = amount(quota?.limit_credits)
    const usdRemaining = amount(quota?.remaining_usd)
    const totalRemaining = amount(subscription?.total_remaining_usd)
    const amounts: RelayAmount[] = []
    if (creditRemaining !== null || creditLimit !== null) {
      amounts.push({ remaining: creditRemaining, total: creditLimit, unit: 'credits' })
    }
    if (usdRemaining !== null) amounts.push({ remaining: usdRemaining, unit })
    if (usdRemaining === null && totalRemaining !== null) {
      amounts.push({
        label: label('套餐总余量', 'Plan total remaining'),
        remaining: totalRemaining, total: amount(subscription?.total_limit_usd), unit
      })
    }
    if (!amounts.length && plan?.billing_type !== 'request_count') {
      const daily = plan?.billing_type === 'usd_daily'
      const limit = amount(daily ? subscription?.total_limit_usd : quota?.daily_limit_usd)
      const used = amount(daily ? subscription?.total_used_usd : quota?.used_usd)
      if (limit !== null && limit > 0 && used !== null) {
        amounts.push({ remaining: amount(limit - used), total: limit, unit })
      }
    }
    if (!amounts.length) amounts.push({ remaining: null, unit })
    return {
      label: name || label(`套餐 ${index + 1}`, `Plan ${index + 1}`),
      status: Object.hasOwn(statuses, status) ? statuses[status as keyof typeof statuses]
        : status || label('状态未知', 'Status unavailable'),
      amounts
    }
  }) : null

  return [
    { label: label('账户余额', 'Account balance'), entries: [{ amounts: [{ remaining: amount(data.credit_balance_usd), unit }] }] },
    { label: label('套餐', 'Subscriptions'), emptyLabel: label('暂无套餐', 'No subscriptions'), entries: plans }
  ]
}

export const krill: RelayPreset = {
  info: { id: 'krill', name: 'Krill', credentialLabel: label('Krill 账户登录令牌（krill_jwt）', 'Krill account login token (krill_jwt)') },
  async query(credential) {
    // The account snapshot includes the entire subscriptions array and has no page parameters.
    return parse(await requestJson(url, credential), credential)
  }
}
