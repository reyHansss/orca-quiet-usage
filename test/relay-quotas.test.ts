import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { cheese } from '../src/relay-presets/cheese'
import { krill } from '../src/relay-presets/krill'
import { registerRelayQuotas } from '../src/relay-quotas'

const fixture = () => `synthetic-${randomUUID()}`

test('Cheese reads the 7-day ledger for every seat and separates pending balances', async t => {
  const credential = fixture()
  const window = {
    source: 'window_ledger', status: 'current', remaining_usd: '6.12500000', total_usd: '20.00000000',
    valid_until: '2037-06-03T03:00:00.2502Z', resets_at: '2037-06-03T03:00:00Z'
  }
  const body = {
    schema_version: 1, status: 'ok', as_of: '2037-06-03T03:00:00.250100Z',
    seats: [
      { seat_no: 1, windows: { '5h': { remaining_usd: '19.00' }, '7d': window } },
      { seat_no: 2, windows: { '7d': { ...window, valid_until: '2037-06-03T03:00:00.2501Z' } } },
      { seat_no: 3, windows: { '7d': { source: 'seat_config', status: 'pending_refresh', total_usd: '8.00' } } },
      { seat_no: 4, windows: { '7d': { ...window, remaining_usd: '-1.125341' } } }
    ]
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://app.cheesesai.com/v1/sub2api/balance')
    assert.equal(init.method, 'GET')
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${credential}`)
    return Response.json(body)
  })
  const [section] = await cheese.query(credential)
  assert.deepEqual(section.countLabel, { zh: '4 个席位', en: '4 seats' })
  assert.deepEqual(section.entries?.map(({ amounts: [{ remaining, total, used }] }) => [remaining, total, used]), [
    [6.125, 20, 13.875],
    [6.125, 20, 13.875],
    [null, 8, null],
    [-1.125341, 20, 20 + 1.125341]
  ])
  assert.deepEqual(section.entries?.map(entry => entry.status), [
    { zh: '当前账本', en: 'Current ledger' },
    { zh: '待刷新 · 上次账本', en: 'Refresh pending · Previous ledger' },
    { zh: '待刷新', en: 'Refresh pending' },
    { zh: '当前账本', en: 'Current ledger' }
  ])
  assert.equal(section.entries?.[3].resetsAt, Date.parse(window.resets_at))
  body.seats = body.seats.slice(0, 1)
  assert.equal((await cheese.query(credential))[0].countLabel?.en, '1 seat')
  body.seats = []
  body.status = 'no_active_seats'
  const [empty] = await cheese.query(credential)
  assert.deepEqual(empty.entries, [])
  assert.equal(empty.countLabel?.en, '0 seats')
})

test('Krill keeps balance, repeated plans, inactive plans, and unknown or zero amounts', async t => {
  const credential = fixture()
  const network = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://www.krill-code.com/api/subscription')
    assert.equal(init.method, 'GET')
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${credential}`)
    return Response.json({ code: 0, data: {
      credit_balance_usd: '-0.75',
      subscriptions: [
        { plan: { name: 'Standard week' }, status: 'active', quota: { remaining_usd: '13.25' } },
        { plan: { name: 'Standard week' }, status: 'frozen', quota: { remaining_usd: 0 } },
        { plan: { name: `Echo ${credential}` }, status: 'expired', quota: {} },
        { plan: { name: 'Credits' }, status: 'active', quota: { remaining_credits: 7, limit_credits: 12 } },
        { plan: { name: 'Window' }, status: 'active', quota: { daily_limit_usd: 10, used_usd: 4.5 } }
      ]
    } })
  })
  const [balance, subscriptions] = await krill.query(credential)
  assert.equal(balance.entries?.[0].amounts[0].remaining, -0.75)
  assert.deepEqual(subscriptions.countLabel, { zh: '5 个套餐', en: '5 subscriptions' })
  assert.deepEqual(subscriptions.entries?.map(entry => entry.amounts[0].remaining), [13.25, 0, null, 7, 5.5])
  assert.deepEqual(subscriptions.entries?.slice(0, 2).map(entry => entry.label), ['Standard week', 'Standard week'])
  assert.equal(subscriptions.entries?.[1].status && (subscriptions.entries[1].status as { en: string }).en, 'Frozen')
  assert.equal(JSON.stringify(subscriptions).includes(credential), false)
  assert.equal(network.mock.callCount(), 1)
})

test('Krill distinguishes empty lists, missing fields, and a failed response', async t => {
  let body: unknown = { data: { credit_balance_usd: 0, subscriptions: [] } }
  t.mock.method(globalThis, 'fetch', async () => Response.json(body))
  const credential = fixture()
  const [, empty] = await krill.query(credential)
  assert.deepEqual(empty.entries, [])
  assert.equal(empty.countLabel?.en, '0 subscriptions')
  body = { data: { credit_balance_usd: 5 } }
  const [balanceOnly, missingPlans] = await krill.query(credential)
  assert.equal(balanceOnly.entries?.[0].amounts[0].remaining, 5)
  assert.equal(missingPlans.entries, null)
  assert.equal(missingPlans.countLabel, undefined)
  body = { data: { subscriptions: [{ status: 'active', quota: { remaining_usd: 4 } }] } }
  const [missingBalance, plansOnly] = await krill.query(credential)
  assert.equal(missingBalance.entries?.[0].amounts[0].remaining, null)
  assert.equal(plansOnly.entries?.[0].amounts[0].remaining, 4)
  assert.equal(plansOnly.countLabel?.en, '1 subscription')
  body = { success: false, code: 401, message: credential }
  await assert.rejects(krill.query(credential), { message: 'auth' })
})

test('Krill separates weekly and monthly quota fields and retains partial plans', async t => {
  const start = '2041-09-01T00:00:00+08:00'
  const end = '2041-09-08T00:00:00+08:00'
  const expiry = '2041-09-30T10:00:00+08:00'
  const weekly = { billing_type: 'usd_weekly' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { subscriptions: [
    {
      plan: { name: 'Example monthly pass', ...weekly, duration_days: 30 },
      status: 'active', subscription_end_at: expiry,
      quota: { remaining_usd: '31.345678', daily_limit_usd: 50, window_start_at: start, window_reset_at: end },
      total_remaining_usd: '93.347891', total_limit_usd: 125
    },
    {
      plan: { name: 'Example weekly pass', ...weekly, duration_days: 7 },
      subscription_end_at: expiry,
      quota: { daily_limit_usd: 25, used_usd: 4.125 }, total_remaining_usd: 20.875, total_limit_usd: 25
    },
    {
      plan: { ...weekly, duration_days: 30 }, subscription_end_at: 'unavailable',
      quota: { daily_limit_usd: 50 }, total_remaining_usd: 60, total_limit_usd: 125
    },
    { plan: { ...weekly, duration_days: 30 }, quota: { remaining_usd: 0 } },
    { plan: { billing_type: 'usd_monthly' }, quota: { daily_limit_usd: 100, used_usd: 3 } },
    { plan: { billing_type: 'usd_daily' }, total_limit_usd: 12, total_used_usd: 3 },
    { plan: { name: 'Example unclassified' }, quota: { remaining_usd: 2 } }
  ] } }))
  const [, subscriptions] = await krill.query(fixture())
  const [multiWeek, singleWeek, missingRemaining, missingMonthly, monthly, daily, unclassified] = subscriptions.entries!
  const quotas = (entry: typeof multiWeek) => entry.amounts.map(q => [q.label?.en, q.remaining, q.total])
  assert.deepEqual(quotas(multiWeek), [['Weekly quota', 31.345678, 50], ['Monthly quota', 93.347891, 125]])
  assert.equal(multiWeek.expiresAt, Date.parse(expiry))
  assert.equal(multiWeek.amounts[0].startsAt, Date.parse(start))
  assert.equal(multiWeek.amounts[0].resetsAt, Date.parse(end))
  assert.deepEqual(quotas(singleWeek), [['Weekly quota', 20.875, 25]])
  assert.equal(singleWeek.expiresAt, Date.parse(expiry))
  assert.equal(singleWeek.status, undefined)
  assert.equal(missingRemaining.expiresAt, null)
  assert.deepEqual(quotas(missingRemaining), [['Weekly quota', null, 50], ['Monthly quota', 60, 125]])
  assert.deepEqual(quotas(missingMonthly), [['Weekly quota', 0, null]])
  assert.deepEqual(quotas(monthly), [['Monthly quota', 97, 100]])
  assert.deepEqual(quotas(daily), [['Daily quota', 9, 12]])
  assert.deepEqual(quotas(unclassified), [[undefined, 2, null]])
})

test('relay requests stop at redirects and report timeouts without request details', async t => {
  const credential = fixture()
  const network = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    if (init.signal?.aborted) throw new Error(credential)
    return new Response(null, { status: 302, headers: { Location: 'https://example.invalid' } })
  })
  await assert.rejects(cheese.query(credential), { message: 'redirect' })
  assert.equal(network.mock.callCount(), 1)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 10_000)
    return AbortSignal.abort()
  })
  await assert.rejects(krill.query(credential), { message: 'timeout' })
})

test('relay worker requires encryption and keeps credentials out of receipts and posts', async t => {
  const handlers = new Map<string, (input?: unknown) => Promise<any>>()
  const vault = new Map<string, string>()
  const posts: unknown[] = []
  let protection = 'unavailable'
  let failDelete = false
  const credential = fixture()
  const replacement = fixture()
  const orca = {
    panels: {
      handle: (name: string, handler: (input?: unknown) => Promise<any>) => handlers.set(name, handler),
      post: (_name: string, payload: unknown) => posts.push(payload)
    },
    host: { call: async () => ({ status: protection }) },
    secrets: {
      get: async (key: string) => vault.get(key) ?? null,
      set: async (key: string, value: string) => { vault.set(key, value) },
      delete: async (key: string) => {
        if (failDelete) throw new Error(credential)
        vault.delete(key)
      }
    }
  } as unknown as OrcaWorkerApi
  registerRelayQuotas(orca)
  const list = () => handlers.get('relay.list')!()
  const save = (value: string) => handlers.get('relay.save')!({ id: 'krill', credential: value })
  const remove = () => handlers.get('relay.remove')!({ id: 'krill' })
  assert.equal((await list()).every((site: { configured: boolean }) => !site.configured), true)
  assert.deepEqual(await save(credential), { error: 'protection' })
  assert.equal(vault.size, 0)
  protection = 'os-keyring'
  const saved = await save(credential)
  assert.equal(saved.card.configured, true)
  assert.equal([...vault.values()][0], credential)
  assert.equal((await save(replacement)).card.configured, true)
  const network = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://www.krill-code.com/api/subscription')
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${replacement}`)
    return Response.json({ data: { credit_balance_usd: 3, subscriptions: [] } })
  })
  failDelete = true
  assert.deepEqual(await remove(), { error: 'storage' })
  assert.equal((await list())[1].configured, true)
  failDelete = false
  const [refreshed, removed] = await Promise.all([
    handlers.get('relay.refresh')!({ id: 'krill', url: 'https://example.invalid' }),
    remove()
  ])
  assert.equal(network.mock.callCount(), 1)
  assert.equal(refreshed.sections[0].entries[0].amounts[0].remaining, 3)
  assert.equal(removed.card.configured, false)
  assert.equal(vault.size, 0)
  const rendered = JSON.stringify([saved, refreshed, removed, posts, await list()])
  assert.equal(rendered.includes(credential) || rendered.includes(replacement), false)
})
