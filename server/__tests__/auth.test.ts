import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import bcrypt from 'bcryptjs'
import { signToken } from '../middleware/auth.js'

const mockQuery = vi.fn()
const mockClientQuery = vi.fn()
const mockWithTransaction = vi.fn()
const mockSendOtpEmail = vi.fn()

vi.mock('../db.js', () => ({
  query: (...args: any[]) => mockQuery(...args),
  withTransaction: (fn: (client: { query: typeof mockClientQuery }) => Promise<any>) =>
    mockWithTransaction(fn),
}))

vi.mock('../lib/mailer.js', () => ({
  generateOtp: () => '123456',
  sendOtpEmail: (...args: any[]) => mockSendOtpEmail(...args),
}))

import app from '../app.js'

describe('Auth API (/api/auth)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWithTransaction.mockImplementation(async (fn) => fn({ query: mockClientQuery }))
    mockSendOtpEmail.mockResolvedValue(undefined)
  })

  describe('POST /api/auth/register', () => {
    it('creates a user and returns 201 with token and user', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [] }) // check name
        .mockResolvedValueOnce({ rows: [] }) // check email
      mockClientQuery
        .mockResolvedValueOnce({ rows: [{ id: 'user-1', name: 'Alice' }] }) // insert user
        .mockResolvedValueOnce({ rows: [] }) // insert app_settings

      const res = await request(app).post('/api/auth/register').send({
        name: 'Alice',
        email: 'Alice@Example.com',
        password: 'secret',
      })

      expect(res.status).toBe(201)
      expect(typeof res.body.token).toBe('string')
      expect(res.body.user).toEqual({ id: 'user-1', name: 'Alice' })
      expect(mockClientQuery).toHaveBeenCalledTimes(2)
      expect(mockClientQuery.mock.calls[0][1][2]).toBe('alice@example.com')
    })

    it('returns 400 for invalid email or short password', async () => {
      const badEmail = await request(app).post('/api/auth/register').send({
        name: 'Alice',
        email: 'not-an-email',
        password: 'secret',
      })
      expect(badEmail.status).toBe(400)
      expect(badEmail.body.error).toBe('Enter a valid email address.')

      const shortPass = await request(app).post('/api/auth/register').send({
        name: 'Alice',
        email: 'alice@example.com',
        password: '123',
      })
      expect(shortPass.status).toBe(400)
      expect(shortPass.body.error).toBe('Password must be at least 4 characters.')
    })

    it('returns 409 when name or email already exists', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'existing' }] })

      const dupName = await request(app).post('/api/auth/register').send({
        name: 'Alice',
        email: 'alice@example.com',
        password: 'secret',
      })
      expect(dupName.status).toBe(409)
      expect(dupName.body.error).toBe('That name is already registered. Sign in instead.')

      mockQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'existing' }] })

      const dupEmail = await request(app).post('/api/auth/register').send({
        name: 'Alice2',
        email: 'alice@example.com',
        password: 'secret',
      })
      expect(dupEmail.status).toBe(409)
      expect(dupEmail.body.error).toBe('That email is already registered. Sign in instead.')
    })
  })

  describe('POST /api/auth/login', () => {
    it('returns token and user when credentials are valid', async () => {
      const hash = await bcrypt.hash('secret', 4)
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'user-1', name: 'Alice', password_hash: hash }],
      })

      const res = await request(app).post('/api/auth/login').send({
        name: 'alice',
        password: 'secret',
      })

      expect(res.status).toBe(200)
      expect(typeof res.body.token).toBe('string')
      expect(res.body.user).toEqual({ id: 'user-1', name: 'Alice' })
    })

    it('returns 401 for unknown user or wrong password', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] })

      const noUser = await request(app).post('/api/auth/login').send({
        name: 'nobody',
        password: 'secret',
      })
      expect(noUser.status).toBe(401)

      const hash = await bcrypt.hash('secret', 4)
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'user-1', name: 'Alice', password_hash: hash }],
      })

      const wrongPass = await request(app).post('/api/auth/login').send({
        name: 'Alice',
        password: 'wrong',
      })
      expect(wrongPass.status).toBe(401)
    })
  })

  describe('GET /api/auth/me', () => {
    it('returns 401 without a valid bearer token', async () => {
      const res = await request(app).get('/api/auth/me')
      expect(res.status).toBe(401)
    })

    it('returns user info when authenticated', async () => {
      const createdAt = new Date('2026-01-01T00:00:00.000Z')
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'user-1', name: 'Alice', created_at: createdAt }],
      })

      const token = signToken('user-1')
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)

      expect(res.status).toBe(200)
      expect(res.body.user).toEqual({
        id: 'user-1',
        name: 'Alice',
        createdAt: createdAt.toISOString(),
      })
    })

    it('returns 404 when user no longer exists', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] })
      const token = signToken('missing-user')

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)

      expect(res.status).toBe(404)
    })
  })

  describe('POST /api/auth/forgot-password', () => {
    it('sends an OTP email when the user exists', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] }) // find user
        .mockResolvedValueOnce({ rows: [] }) // invalidate old otps
        .mockResolvedValueOnce({ rows: [] }) // insert otp

      const res = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'alice@example.com' })

      expect(res.status).toBe(200)
      expect(res.body.message).toContain('OTP has been sent')
      expect(mockSendOtpEmail).toHaveBeenCalledWith('alice@example.com', '123456')
    })

    it('returns generic success even if email does not exist', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] })

      const res = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'unknown@example.com' })

      expect(res.status).toBe(200)
      expect(mockSendOtpEmail).not.toHaveBeenCalled()
    })
  })

  describe('POST /api/auth/verify-otp', () => {
    it('returns valid: true for a valid OTP', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'otp-1' }] })

      const res = await request(app).post('/api/auth/verify-otp').send({
        email: 'alice@example.com',
        code: '123456',
      })

      expect(res.status).toBe(200)
      expect(res.body).toEqual({ valid: true })
    })

    it('returns 400 for an invalid or expired OTP', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] })

      const res = await request(app).post('/api/auth/verify-otp').send({
        email: 'alice@example.com',
        code: '000000',
      })

      expect(res.status).toBe(400)
    })
  })

  describe('POST /api/auth/reset-password', () => {
    it('updates password and marks OTP as used', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'otp-1' }] }) // verify otp
        .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] }) // find user
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] }) // update password
        .mockResolvedValueOnce({ rows: [] }) // mark otp used

      const res = await request(app).post('/api/auth/reset-password').send({
        email: 'alice@example.com',
        code: '123456',
        newPassword: 'newpassword',
      })

      expect(res.status).toBe(200)
      expect(res.body.message).toContain('Password has been reset')
      expect(mockClientQuery).toHaveBeenCalledTimes(2)
    })

    it('returns 400 when OTP is invalid', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] })

      const res = await request(app).post('/api/auth/reset-password').send({
        email: 'alice@example.com',
        code: '999999',
        newPassword: 'newpassword',
      })

      expect(res.status).toBe(400)
    })
  })
})
