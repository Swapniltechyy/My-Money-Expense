import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { signToken } from '../middleware/auth.js'

const mockQuery = vi.fn()
const mockClientQuery = vi.fn()
const mockWithTransaction = vi.fn()

vi.mock('../db.js', () => ({
  query: (...args: any[]) => mockQuery(...args),
  withTransaction: (fn: (client: { query: typeof mockClientQuery }) => Promise<any>) =>
    mockWithTransaction(fn),
}))

import app from '../app.js'

describe('Data API (/api/data)', () => {
  const token = signToken('user-1')

  beforeEach(() => {
    vi.clearAllMocks()
    mockWithTransaction.mockImplementation(async (fn) => fn({ query: mockClientQuery }))
  })

  describe('GET /api/data', () => {
    it('returns 401 when unauthenticated', async () => {
      const res = await request(app).get('/api/data')
      expect(res.status).toBe(401)
    })

    it('returns the full AppData shape mapped from SQL rows', async () => {
      const createdAt = new Date('2026-05-01T10:00:00.000Z')
      mockQuery
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'item-1',
              name: 'Coffee',
              normalized_name: 'coffee',
              category: 'drinks',
              created_at: createdAt,
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'pur-1',
              item_id: 'item-1',
              amount: '120.50',
              date: new Date('2026-05-02T00:00:00.000Z'),
              time: '09:30',
              notes: 'Morning latte',
              quantity: '1',
              created_at: createdAt,
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'per-1',
              amount: '15000',
              amount_history: [12000],
              extra_funds: true,
              carry_over_applied: '500',
              start_date: '2026-05-01',
              end_date: '2026-05-31',
              created_at: createdAt,
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              theme: 'dark',
              carry_over_unused: true,
              notify_budget_warnings: false,
              notify_daily_reminders: true,
              current_period_id: 'per-1',
              hidden_category_ids: ['education'],
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'cat-1',
              name: 'Pets',
              normalized_name: 'pets',
              color: '#ff9900',
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'note-1',
              person_name: 'Bob',
              amount: '250',
              notes: 'Lunch split',
              created_at: createdAt,
            },
          ],
        })

      const res = await request(app)
        .get('/api/data')
        .set('Authorization', `Bearer ${token}`)

      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        version: 1,
        items: [
          {
            id: 'item-1',
            name: 'Coffee',
            normalizedName: 'coffee',
            category: 'drinks',
            createdAt: createdAt.toISOString(),
          },
        ],
        purchases: [
          {
            id: 'pur-1',
            itemId: 'item-1',
            amount: 120.5,
            date: '2026-05-02',
            time: '09:30',
            notes: 'Morning latte',
            quantity: 1,
            createdAt: createdAt.toISOString(),
          },
        ],
        periods: [
          {
            id: 'per-1',
            amount: 15000,
            amountHistory: [12000],
            extraFunds: true,
            carryOverApplied: 500,
            startDate: '2026-05-01',
            endDate: '2026-05-31',
            createdAt: createdAt.toISOString(),
          },
        ],
        currentPeriodId: 'per-1',
        settings: {
          theme: 'dark',
          currencyCode: 'INR',
          currencySymbol: '₹',
          carryOverUnused: true,
          notifyBudgetWarnings: false,
          notifyDailyReminders: true,
        },
        customCategories: [
          {
            id: 'cat-1',
            name: 'Pets',
            normalizedName: 'pets',
            color: '#ff9900',
          },
        ],
        hiddenCategoryIds: ['education'],
        additionalNotes: [
          {
            id: 'note-1',
            personName: 'Bob',
            amount: 250,
            notes: 'Lunch split',
            createdAt: createdAt.toISOString(),
          },
        ],
      })
    })
  })

  describe('PUT /api/data', () => {
    it('returns 401 when unauthenticated', async () => {
      const res = await request(app).put('/api/data').send({ version: 1 })
      expect(res.status).toBe(401)
    })

    it('returns 400 when payload version is invalid', async () => {
      const res = await request(app)
        .put('/api/data')
        .set('Authorization', `Bearer ${token}`)
        .send({ version: 2 })

      expect(res.status).toBe(400)
      expect(res.body.error).toBe('Invalid data format.')
    })

    it('saves user data atomically in a SQL transaction and filters orphan purchases', async () => {
      mockClientQuery.mockResolvedValue({ rows: [] })

      const payload = {
        version: 1,
        currentPeriodId: 'per-1',
        settings: {
          theme: 'light',
          carryOverUnused: false,
          notifyBudgetWarnings: true,
          notifyDailyReminders: false,
        },
        hiddenCategoryIds: ['other'],
        periods: [
          {
            id: 'per-1',
            amount: 10000,
            amountHistory: [],
            extraFunds: false,
            carryOverApplied: 0,
            startDate: '2026-05-01',
            endDate: '2026-05-31',
            createdAt: '2026-05-01T00:00:00.000Z',
          },
        ],
        items: [
          {
            id: 'item-1',
            name: 'Tea',
            normalizedName: 'tea',
            category: 'drinks',
            createdAt: '2026-05-01T00:00:00.000Z',
          },
        ],
        purchases: [
          {
            id: 'pur-1',
            itemId: 'item-1',
            amount: 50,
            date: '2026-05-02',
            time: '10:00',
            notes: '',
            quantity: null,
            createdAt: '2026-05-02T10:00:00.000Z',
          },
          {
            id: 'pur-orphan',
            itemId: 'missing-item',
            amount: 99,
            date: '2026-05-02',
          },
        ],
        customCategories: [],
        additionalNotes: [],
      }

      const res = await request(app)
        .put('/api/data')
        .set('Authorization', `Bearer ${token}`)
        .send(payload)

      expect(res.status).toBe(200)
      expect(res.body).toEqual({ ok: true })

      // 5 deletes + 1 upsert settings + 1 insert periods + 1 insert items + 1 insert purchases = 9 queries
      expect(mockClientQuery).toHaveBeenCalledTimes(9)

      // Verify orphan purchase was filtered out (only pur-1 inserted)
      const purchaseInsertCall = mockClientQuery.mock.calls[8]
      expect(purchaseInsertCall[1][0]).toEqual(['pur-1'])
    })
  })
})
