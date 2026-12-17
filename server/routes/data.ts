import { Router } from 'express'
import { query, withTransaction } from '../db.js'
import { requireAuth, type AuthRequest } from '../middleware/auth.js'

const router = Router()

function toDateString(d: unknown): string {
  if (!d) return ''
  if (d instanceof Date) {
    return d.toISOString().split('T')[0]
  }
  return String(d).split('T')[0]
}

function toIsoString(d: unknown): string {
  if (!d) return new Date().toISOString()
  if (d instanceof Date) {
    return d.toISOString()
  }
  return new Date(String(d)).toISOString()
}

/**
 * GET /api/data
 * Load all user data from the database.
 * Returns the full AppData shape the frontend expects.
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthRequest).userId!

    const [itemsRes, purchasesRes, periodsRes, settingsRes, categoriesRes, notesRes] =
      await Promise.all([
        query(
          `SELECT id, name, normalized_name, category, created_at
           FROM expense_items
           WHERE user_id = $1
           ORDER BY created_at ASC`,
          [userId],
        ),
        query(
          `SELECT id, item_id, amount, date, time, notes, quantity, created_at
           FROM purchases
           WHERE user_id = $1
           ORDER BY created_at ASC`,
          [userId],
        ),
        query(
          `SELECT id, amount, amount_history, extra_funds, carry_over_applied, start_date, end_date, created_at
           FROM budget_periods
           WHERE user_id = $1
           ORDER BY created_at ASC`,
          [userId],
        ),
        query(
          `SELECT theme, carry_over_unused, notify_budget_warnings, notify_daily_reminders, current_period_id, hidden_category_ids
           FROM app_settings
           WHERE user_id = $1
           LIMIT 1`,
          [userId],
        ),
        query(
          `SELECT id, name, normalized_name, color
           FROM custom_categories
           WHERE user_id = $1`,
          [userId],
        ),
        query(
          `SELECT id, person_name, amount, notes, created_at
           FROM additional_notes
           WHERE user_id = $1
           ORDER BY created_at DESC`,
          [userId],
        ),
      ])

    const items = itemsRes.rows
    const purchases = purchasesRes.rows
    const periods = periodsRes.rows
    const settings = settingsRes.rows[0]
    const customCategories = categoriesRes.rows
    const additionalNotes = notesRes.rows

    const appData = {
      version: 1,
      items: items.map((i) => ({
        id: i.id,
        name: i.name,
        normalizedName: i.normalized_name,
        category: i.category,
        createdAt: toIsoString(i.created_at),
      })),
      purchases: purchases.map((p) => ({
        id: p.id,
        itemId: p.item_id,
        amount: Number(p.amount),
        date: toDateString(p.date),
        time: p.time || '',
        notes: p.notes || '',
        quantity: p.quantity !== null && p.quantity !== undefined ? Number(p.quantity) : null,
        createdAt: toIsoString(p.created_at),
      })),
      periods: periods.map((p) => ({
        id: p.id,
        amount: Number(p.amount),
        amountHistory: Array.isArray(p.amount_history) ? (p.amount_history as number[]) : [],
        extraFunds: Boolean(p.extra_funds),
        carryOverApplied: Number(p.carry_over_applied),
        startDate: toDateString(p.start_date),
        endDate: toDateString(p.end_date),
        createdAt: toIsoString(p.created_at),
      })),
      currentPeriodId:
        settings?.current_period_id ?? (periods.length > 0 ? periods[periods.length - 1].id : ''),
      settings: {
        theme: (settings?.theme as 'light' | 'dark' | 'system') ?? 'system',
        currencyCode: 'INR',
        currencySymbol: '₹',
        carryOverUnused: settings?.carry_over_unused ?? false,
        notifyBudgetWarnings: settings?.notify_budget_warnings ?? true,
        notifyDailyReminders: settings?.notify_daily_reminders ?? false,
      },
      customCategories: customCategories.map((c) => ({
        id: c.id,
        name: c.name,
        normalizedName: c.normalized_name,
        color: c.color,
      })),
      hiddenCategoryIds: Array.isArray(settings?.hidden_category_ids)
        ? (settings.hidden_category_ids as string[])
        : [],
      additionalNotes: additionalNotes.map((n) => ({
        id: n.id,
        personName: n.person_name,
        amount: Number(n.amount),
        notes: n.notes || '',
        createdAt: toIsoString(n.created_at),
      })),
    }

    res.json(appData)
  } catch (err) {
    console.error('Load data error:', err)
    res.status(500).json({ error: 'Could not load data.' })
  }
})

/**
 * PUT /api/data
 * Full-sync: saves the entire AppData snapshot to the database.
 * Uses a SQL transaction to replace all user data atomically.
 */
router.put('/', requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthRequest).userId!
    const body = req.body

    if (!body || body.version !== 1) {
      res.status(400).json({ error: 'Invalid data format.' })
      return
    }

    await withTransaction(async (client) => {
      // 1. Delete all existing user data (respecting foreign key order)
      await client.query('DELETE FROM purchases WHERE user_id = $1', [userId])
      await client.query('DELETE FROM additional_notes WHERE user_id = $1', [userId])
      await client.query('DELETE FROM custom_categories WHERE user_id = $1', [userId])
      await client.query('DELETE FROM expense_items WHERE user_id = $1', [userId])
      await client.query('DELETE FROM budget_periods WHERE user_id = $1', [userId])

      // 2. Upsert app settings
      await client.query(
        `INSERT INTO app_settings (
           user_id, theme, carry_over_unused, notify_budget_warnings,
           notify_daily_reminders, current_period_id, hidden_category_ids, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           theme = EXCLUDED.theme,
           carry_over_unused = EXCLUDED.carry_over_unused,
           notify_budget_warnings = EXCLUDED.notify_budget_warnings,
           notify_daily_reminders = EXCLUDED.notify_daily_reminders,
           current_period_id = EXCLUDED.current_period_id,
           hidden_category_ids = EXCLUDED.hidden_category_ids,
           updated_at = NOW()`,
        [
          userId,
          body.settings?.theme ?? 'system',
          Boolean(body.settings?.carryOverUnused ?? false),
          Boolean(body.settings?.notifyBudgetWarnings ?? true),
          Boolean(body.settings?.notifyDailyReminders ?? false),
          body.currentPeriodId ?? null,
          JSON.stringify(Array.isArray(body.hiddenCategoryIds) ? body.hiddenCategoryIds : []),
        ],
      )

      // 3. Insert budget periods
      const periods = Array.isArray(body.periods) ? body.periods : []
      if (periods.length > 0) {
        await client.query(
          `INSERT INTO budget_periods (
             id, user_id, amount, amount_history, extra_funds,
             carry_over_applied, start_date, end_date, created_at
           )
           SELECT * FROM UNNEST(
             $1::text[], $2::text[], $3::numeric[], $4::jsonb[], $5::boolean[],
             $6::numeric[], $7::date[], $8::date[], $9::timestamptz[]
           )`,
          [
            periods.map((p: any) => p.id),
            periods.map(() => userId),
            periods.map((p: any) => p.amount ?? 0),
            periods.map((p: any) => JSON.stringify(p.amountHistory ?? [])),
            periods.map((p: any) => Boolean(p.extraFunds)),
            periods.map((p: any) => p.carryOverApplied ?? 0),
            periods.map((p: any) => toDateString(p.startDate)),
            periods.map((p: any) => toDateString(p.endDate)),
            periods.map((p: any) => (p.createdAt ? new Date(p.createdAt) : new Date())),
          ],
        )
      }

      // 4. Insert expense items
      const validItems = Array.isArray(body.items) ? body.items : []
      if (validItems.length > 0) {
        await client.query(
          `INSERT INTO expense_items (
             id, user_id, name, normalized_name, category, created_at
           )
           SELECT * FROM UNNEST(
             $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[]
           )`,
          [
            validItems.map((i: any) => i.id),
            validItems.map(() => userId),
            validItems.map((i: any) => i.name),
            validItems.map((i: any) => i.normalizedName),
            validItems.map((i: any) => i.category),
            validItems.map((i: any) => (i.createdAt ? new Date(i.createdAt) : new Date())),
          ],
        )
      }

      // 5. Insert purchases (only for items that exist)
      const validItemIds = new Set(validItems.map((i: any) => i.id))
      const validPurchases = (Array.isArray(body.purchases) ? body.purchases : []).filter(
        (p: any) => validItemIds.has(p.itemId),
      )

      if (validPurchases.length > 0) {
        await client.query(
          `INSERT INTO purchases (
             id, user_id, item_id, amount, date, time, notes, quantity, created_at
           )
           SELECT * FROM UNNEST(
             $1::text[], $2::text[], $3::text[], $4::numeric[], $5::date[],
             $6::text[], $7::text[], $8::numeric[], $9::timestamptz[]
           )`,
          [
            validPurchases.map((p: any) => p.id),
            validPurchases.map(() => userId),
            validPurchases.map((p: any) => p.itemId),
            validPurchases.map((p: any) => p.amount),
            validPurchases.map((p: any) => toDateString(p.date)),
            validPurchases.map((p: any) => p.time ?? ''),
            validPurchases.map((p: any) => p.notes ?? ''),
            validPurchases.map((p: any) => p.quantity ?? null),
            validPurchases.map((p: any) => (p.createdAt ? new Date(p.createdAt) : new Date())),
          ],
        )
      }

      // 6. Insert custom categories
      const customCategories = Array.isArray(body.customCategories) ? body.customCategories : []
      if (customCategories.length > 0) {
        await client.query(
          `INSERT INTO custom_categories (
             id, user_id, name, normalized_name, color
           )
           SELECT * FROM UNNEST(
             $1::text[], $2::text[], $3::text[], $4::text[], $5::text[]
           )`,
          [
            customCategories.map((c: any) => c.id),
            customCategories.map(() => userId),
            customCategories.map((c: any) => c.name),
            customCategories.map((c: any) => c.normalizedName),
            customCategories.map((c: any) => c.color),
          ],
        )
      }

      // 7. Insert additional notes
      const additionalNotes = Array.isArray(body.additionalNotes) ? body.additionalNotes : []
      if (additionalNotes.length > 0) {
        await client.query(
          `INSERT INTO additional_notes (
             id, user_id, person_name, amount, notes, created_at
           )
           SELECT * FROM UNNEST(
             $1::text[], $2::text[], $3::text[], $4::numeric[], $5::text[], $6::timestamptz[]
           )`,
          [
            additionalNotes.map((n: any) => n.id),
            additionalNotes.map(() => userId),
            additionalNotes.map((n: any) => n.personName),
            additionalNotes.map((n: any) => n.amount),
            additionalNotes.map((n: any) => n.notes ?? ''),
            additionalNotes.map((n: any) => (n.createdAt ? new Date(n.createdAt) : new Date())),
          ],
        )
      }
    })

    res.json({ ok: true })
  } catch (err) {
    console.error('Save data error:', err)
    res.status(500).json({ error: 'Could not save data.' })
  }
})

export default router
