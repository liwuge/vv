import { describe, expect, it } from 'vitest'
import {
  DEFAULT_AUTO_LOCK_MINUTES,
  MAX_AUTO_LOCK_MINUTES,
  MIN_AUTO_LOCK_MINUTES,
  createWebAccessRecord,
  isIdleExpired,
  isWebAccessRecord,
  normalizeAutoLockMinutes,
  parseAutoLockMinutesDraft,
  validateNewPassword,
  verifyWebAccessRecord,
} from './auth'

describe('access password and idle-lock rules', () => {
  it('uses a 30 minute default and clamps stored values to one day', () => {
    expect(DEFAULT_AUTO_LOCK_MINUTES).toBe(30)
    expect(MIN_AUTO_LOCK_MINUTES).toBe(1)
    expect(MAX_AUTO_LOCK_MINUTES).toBe(1440)
    expect(normalizeAutoLockMinutes(undefined)).toBe(30)
    expect(normalizeAutoLockMinutes('45')).toBe(45)
    expect(normalizeAutoLockMinutes(0)).toBe(1)
    expect(normalizeAutoLockMinutes(5000)).toBe(1440)
    expect(normalizeAutoLockMinutes('not a number')).toBe(30)
  })

  it('accepts only whole-minute drafts in range', () => {
    expect(parseAutoLockMinutesDraft('30')).toBe(30)
    expect(parseAutoLockMinutesDraft(' 1 ')).toBe(1)
    expect(parseAutoLockMinutesDraft('1440')).toBe(1440)
    expect(parseAutoLockMinutesDraft('0')).toBeNull()
    expect(parseAutoLockMinutesDraft('1441')).toBeNull()
    expect(parseAutoLockMinutesDraft('1.5')).toBeNull()
    expect(parseAutoLockMinutesDraft('')).toBeNull()
  })

  it('expires at the configured boundary and ignores clocks moving backwards', () => {
    const start = 1_000_000
    expect(isIdleExpired(start, start + 29 * 60_000, 30)).toBe(false)
    expect(isIdleExpired(start, start + 30 * 60_000, 30)).toBe(true)
    expect(isIdleExpired(start, start - 1, 30)).toBe(false)
    expect(isIdleExpired(Number.NaN, start, 30)).toBe(false)
  })

  it('counts Unicode characters rather than UTF-8 bytes', () => {
    expect(validateNewPassword('密码密码', '密码密码')).toContain('至少')
    expect(validateNewPassword('密码密码密码', '密码密码密码')).toBeNull()
    expect(validateNewPassword('abcdef', 'abcdeg')).toContain('不一致')
    expect(validateNewPassword('a'.repeat(129), 'a'.repeat(129))).toContain('不能超过')
  })

  it('verifies a salted browser record without storing the password', async () => {
    const password = 'correct horse 电池 订书钉'
    const first = await createWebAccessRecord(password)
    const second = await createWebAccessRecord(password)
    expect(first.version).toBe(1)
    expect(first.iterations).toBe(210_000)
    expect(first.salt).not.toBe(second.salt)
    expect(first.hash).not.toBe(second.hash)
    expect(JSON.stringify(first)).not.toContain(password)
    expect(await verifyWebAccessRecord(first, password)).toBe(true)
    expect(await verifyWebAccessRecord(first, 'wrong password')).toBe(false)
    expect(await verifyWebAccessRecord({ ...first, iterations: 1 }, password)).toBe(false)
  })

  it('rejects truncated salts, hashes, and malformed base64 before deriving a key', () => {
    const salt = 'MDEyMzQ1Njc4OWFiY2RlZg=='
    const hash = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY='
    expect(isWebAccessRecord({ version: 1, salt, hash, iterations: 210_000 })).toBe(true)
    expect(isWebAccessRecord({ version: 1, salt: '', hash, iterations: 210_000 })).toBe(false)
    expect(isWebAccessRecord({ version: 1, salt, hash: hash.slice(0, 12), iterations: 210_000 })).toBe(false)
    expect(isWebAccessRecord({ version: 1, salt, hash, iterations: 210_000.5 })).toBe(false)
    expect(isWebAccessRecord({ version: 1, salt: '***', hash, iterations: 210_000 })).toBe(false)
    expect(isWebAccessRecord({ version: 1, salt, hash, iterations: 2_000_001 })).toBe(false)
  })
})
