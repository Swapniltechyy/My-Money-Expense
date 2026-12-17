import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { query, withTransaction } from '../db.js'
import { signToken, requireAuth, type AuthRequest } from '../middleware/auth.js'
import { generateOtp, sendOtpEmail } from '../lib/mailer.js'

const router = Router()

const SALT_ROUNDS = 10
const OTP_EXPIRY_MINUTES = 10

interface UserRow {
  id: string
  name: string
  email: string
  password_hash: string
  created_at: Date | string
}

/**
 * POST /api/auth/register
 * Body: { name: string, email: string, password: string }
 * Creates a new user and returns a JWT.
 */
router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = req.body

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Name is required.' })
      return
    }
    if (!email || typeof email !== 'string' || !email.trim()) {
      res.status(400).json({ error: 'Email is required.' })
      return
    }
    const trimmedEmail = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      res.status(400).json({ error: 'Enter a valid email address.' })
      return
    }
    if (!password || typeof password !== 'string' || password.length < 4) {
      res.status(400).json({ error: 'Password must be at least 4 characters.' })
      return
    }

    const trimmedName = name.trim()

    // Check if user already exists (case-insensitive)
    const existingName = await query<{ id: string }>(
      'SELECT id FROM users WHERE LOWER(name) = LOWER($1) LIMIT 1',
      [trimmedName],
    )
    if (existingName.rows.length > 0) {
      res.status(409).json({ error: 'That name is already registered. Sign in instead.' })
      return
    }

    const existingEmail = await query<{ id: string }>(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [trimmedEmail],
    )
    if (existingEmail.rows.length > 0) {
      res.status(409).json({ error: 'That email is already registered. Sign in instead.' })
      return
    }

    // Hash password with bcrypt
    const salt = await bcrypt.genSalt(SALT_ROUNDS)
    const passwordHash = await bcrypt.hash(password, salt)
    const userId = randomUUID()

    const user = await withTransaction(async (client) => {
      const inserted = await client.query<{ id: string; name: string }>(
        `INSERT INTO users (id, name, email, password_hash, salt)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name`,
        [userId, trimmedName, trimmedEmail, passwordHash, salt],
      )

      // Create default app settings for the new user
      await client.query(
        'INSERT INTO app_settings (user_id) VALUES ($1)',
        [userId],
      )

      return inserted.rows[0]
    })

    const token = signToken(user.id)

    res.status(201).json({
      token,
      user: { id: user.id, name: user.name },
    })
  } catch (err) {
    console.error('Register error:', err)
    res.status(500).json({ error: 'Could not create account.' })
  }
})

/**
 * POST /api/auth/login
 * Body: { name: string, password: string }
 * Verifies credentials and returns a JWT.
 */
router.post('/login', async (req, res) => {
  try {
    const { name, password } = req.body

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Name is required.' })
      return
    }
    if (!password || typeof password !== 'string') {
      res.status(400).json({ error: 'Password is required.' })
      return
    }

    const trimmedName = name.trim()

    // Find user (case-insensitive)
    const result = await query<Pick<UserRow, 'id' | 'name' | 'password_hash'>>(
      'SELECT id, name, password_hash FROM users WHERE LOWER(name) = LOWER($1) LIMIT 1',
      [trimmedName],
    )
    const user = result.rows[0]
    if (!user) {
      res.status(401).json({ error: 'Name or password is incorrect.' })
      return
    }

    // Verify password
    const valid = await bcrypt.compare(password, user.password_hash)
    if (!valid) {
      res.status(401).json({ error: 'Name or password is incorrect.' })
      return
    }

    const token = signToken(user.id)

    res.json({
      token,
      user: { id: user.id, name: user.name },
    })
  } catch (err) {
    console.error('Login error:', err)
    res.status(500).json({ error: 'Could not sign in.' })
  }
})

/**
 * GET /api/auth/me
 * Requires Bearer token.
 * Returns the authenticated user's info.
 */
router.get('/me', requireAuth, async (req, res) => {
  try {
    const authReq = req as AuthRequest
    const result = await query<Pick<UserRow, 'id' | 'name' | 'created_at'>>(
      'SELECT id, name, created_at FROM users WHERE id = $1 LIMIT 1',
      [authReq.userId],
    )
    const user = result.rows[0]
    if (!user) {
      res.status(404).json({ error: 'User not found.' })
      return
    }
    res.json({
      user: {
        id: user.id,
        name: user.name,
        createdAt: user.created_at,
      },
    })
  } catch (err) {
    console.error('Me error:', err)
    res.status(500).json({ error: 'Could not fetch user.' })
  }
})

// ─── Forgot Password Flow ────────────────────────────────────────────────────

/**
 * POST /api/auth/forgot-password
 * Body: { email: string }
 * Generates a 6-digit OTP, stores it in DB, and sends it via email.
 */
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body

    if (!email || typeof email !== 'string' || !email.trim()) {
      res.status(400).json({ error: 'Email is required.' })
      return
    }

    const trimmedEmail = email.trim().toLowerCase()

    // Check if user exists
    const userResult = await query<{ id: string }>(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [trimmedEmail],
    )
    if (userResult.rows.length === 0) {
      // Don't reveal whether email exists — still return success
      res.json({ message: 'If an account exists with that email, an OTP has been sent.' })
      return
    }

    // Invalidate any existing unused OTPs for this email
    await query(
      'UPDATE otps SET used = true WHERE email = $1 AND used = false',
      [trimmedEmail],
    )

    // Generate and store new OTP
    const code = generateOtp()
    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000)

    await query(
      'INSERT INTO otps (id, email, code, expires_at) VALUES ($1, $2, $3, $4)',
      [randomUUID(), trimmedEmail, code, expiresAt],
    )

    // Send OTP via email
    await sendOtpEmail(trimmedEmail, code)

    res.json({ message: 'If an account exists with that email, an OTP has been sent.' })
  } catch (err) {
    console.error('Forgot password error:', err)
    res.status(500).json({ error: 'Could not send OTP. Please try again.' })
  }
})

/**
 * POST /api/auth/verify-otp
 * Body: { email: string, code: string }
 * Verifies that the OTP is valid and not expired.
 */
router.post('/verify-otp', async (req, res) => {
  try {
    const { email, code } = req.body

    if (!email || !code) {
      res.status(400).json({ error: 'Email and OTP code are required.' })
      return
    }

    const trimmedEmail = email.trim().toLowerCase()
    const trimmedCode = code.trim()

    const otpResult = await query<{ id: string }>(
      `SELECT id FROM otps
       WHERE email = $1 AND code = $2 AND used = false AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1`,
      [trimmedEmail, trimmedCode],
    )

    if (otpResult.rows.length === 0) {
      res.status(400).json({ error: 'Invalid or expired OTP. Please request a new one.' })
      return
    }

    res.json({ valid: true })
  } catch (err) {
    console.error('Verify OTP error:', err)
    res.status(500).json({ error: 'Could not verify OTP.' })
  }
})

/**
 * POST /api/auth/reset-password
 * Body: { email: string, code: string, newPassword: string }
 * Re-verifies the OTP, then updates the user's password.
 */
router.post('/reset-password', async (req, res) => {
  try {
    const { email, code, newPassword } = req.body

    if (!email || !code || !newPassword) {
      res.status(400).json({ error: 'Email, OTP code, and new password are required.' })
      return
    }
    if (typeof newPassword !== 'string' || newPassword.length < 4) {
      res.status(400).json({ error: 'Password must be at least 4 characters.' })
      return
    }

    const trimmedEmail = email.trim().toLowerCase()
    const trimmedCode = code.trim()

    // Re-verify OTP
    const otpResult = await query<{ id: string }>(
      `SELECT id FROM otps
       WHERE email = $1 AND code = $2 AND used = false AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1`,
      [trimmedEmail, trimmedCode],
    )
    const otp = otpResult.rows[0]

    if (!otp) {
      res.status(400).json({ error: 'Invalid or expired OTP. Please request a new one.' })
      return
    }

    // Find the user
    const userResult = await query<{ id: string }>(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [trimmedEmail],
    )
    const user = userResult.rows[0]
    if (!user) {
      res.status(404).json({ error: 'User not found.' })
      return
    }

    // Hash new password
    const salt = await bcrypt.genSalt(SALT_ROUNDS)
    const passwordHash = await bcrypt.hash(newPassword, salt)

    await withTransaction(async (client) => {
      await client.query(
        'UPDATE users SET password_hash = $1, salt = $2, updated_at = NOW() WHERE id = $3',
        [passwordHash, salt, user.id],
      )
      await client.query('UPDATE otps SET used = true WHERE id = $1', [otp.id])
    })

    res.json({ message: 'Password has been reset. You can now sign in.' })
  } catch (err) {
    console.error('Reset password error:', err)
    res.status(500).json({ error: 'Could not reset password.' })
  }
})

export default router
