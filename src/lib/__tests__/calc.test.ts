import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dashboardMetrics } from '../calc'
import type { AppData } from '../../types'

function makeData(purchases: Array<{ date: string; amount: number }>): AppData {
  return {
    version: 1,
    currentPeriodId: 'p1',
    periods: [
      {
        id: 'p1',
        amount: 6000,
        amountHistory: [],
        extraFunds: false,
        carryOverApplied: 0,
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        createdAt: '2026-04-01T00:00:00.000Z',
      },
    ],
    items: [
      {
        id: 'item1',
        name: 'Coffee',
        normalizedName: 'coffee',
        category: 'drinks',
        createdAt: '2026-04-01T00:00:00.000Z',
      },
    ],
    purchases: purchases.map((p, idx) => ({
      id: `pur-${idx}`,
      itemId: 'item1',
      amount: p.amount,
      date: p.date,
      time: '10:00',
      notes: '',
      quantity: null,
      createdAt: `${p.date}T10:00:00.000Z`,
    })),
    customCategories: [],
    notes: [],
    settings: {
      theme: 'light',
      carryOverEnabled: false,
      notifyBudgetWarnings: true,
      notifyDailyReminders: true,
    },
  }
}

describe('dashboardMetrics daily remaining & safeDaily', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 3, 1, 12, 0, 0)) // 2026-04-01 -> 30 days left
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows full daily allowance when nothing is spent today', () => {
    const m = dashboardMetrics(makeData([]))
    expect(m.daysLeft).toBe(30)
    expect(m.dailyBudgetToday).toBe(200)
    expect(m.todayRemaining).toBe(200)
    expect(m.safeDaily).toBe(200)
  })

  it('shows remaining amount today and keeps safeDaily at 200 when spending 190 out of 200', () => {
    const m = dashboardMetrics(makeData([{ date: '2026-04-01', amount: 190 }]))
    expect(m.spentToday).toBe(190)
    expect(m.todayRemaining).toBe(10)
    expect(m.safeDaily).toBe(200)
  })

  it('recalculates safeDaily for remaining days (198.28) when today spend crosses 200 (e.g. 250)', () => {
    const m = dashboardMetrics(makeData([{ date: '2026-04-01', amount: 250 }]))
    expect(m.spentToday).toBe(250)
    expect(m.todayRemaining).toBe(-50)
    expect(m.remaining).toBe(5750)
    expect(m.safeDaily).toBeCloseTo(5750 / 29, 4) // ~198.28
  })

  it('accounts for prior days spending when computing today allowance and tomorrow safeDaily', () => {
    vi.setSystemTime(new Date(2026, 3, 2, 12, 0, 0)) // 2026-04-02 -> 29 days left
    const m = dashboardMetrics(
      makeData([
        { date: '2026-04-01', amount: 300 },
        { date: '2026-04-02', amount: 250 },
      ]),
    )
    expect(m.daysLeft).toBe(29)
    expect(m.dailyBudgetToday).toBeCloseTo(5700 / 29, 4)
    expect(m.todayRemaining).toBeCloseTo(5700 / 29 - 250, 4)
    expect(m.safeDaily).toBeCloseTo(5450 / 28, 4)
  })
})
