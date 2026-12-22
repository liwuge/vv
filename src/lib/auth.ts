export const DEFAULT_AUTO_LOCK_MINUTES = 30
export const MIN_AUTO_LOCK_MINUTES = 1
export const MAX_AUTO_LOCK_MINUTES = 1440

export const MIN_PASSWORD_LENGTH = 6
export const MAX_PASSWORD_LENGTH = 128

/** A local verifier for browser mode. The password itself is never stored. */
export interface WebAccessRecord {
  version: 1
  salt: string
  hash: string
  iterations: number
}

const PBKDF2_ITERATIONS = 210_000
const SALT_BYTES = 16
const HASH_BYTES = 32

export function normalizeAutoLockMinutes(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_AUTO_LOCK_MINUTES
  return Math.min(MAX_AUTO_LOCK_MINUTES, Math.max(MIN_AUTO_LOCK_MINUTES, Math.floor(parsed)))
}

export function parseAutoLockMinutesDraft(value: string): number | null {
  const text = value.trim()
  if (!/^\d+$/.test(text)) return null
  const parsed = Number(text)
  if (!Number.isSafeInteger(parsed) || parsed < MIN_AUTO_LOCK_MINUTES || parsed > MAX_AUTO_LOCK_MINUTES) return null
  return parsed
}

export function isIdleExpired(lastActivity: number, now: number, timeoutMinutes: number): boolean {
  if (!Number.isFinite(lastActivity) || !Number.isFinite(now) || now < lastActivity) return false
  const minutes = normalizeAutoLockMinutes(timeoutMinutes)
  return now - lastActivity >= minutes * 60_000
}

export function validateNewPassword(password: string, confirmation: string): string | null {
  const length = [...password].length
  if (length < MIN_PASSWORD_LENGTH) return `访问密码至少需要 ${MIN_PASSWORD_LENGTH} 个字符`
  if (length > MAX_PASSWORD_LENGTH) return `访问密码不能超过 ${MAX_PASSWORD_LENGTH} 个字符`
  if (password !== confirmation) return '两次输入的密码不一致'
  return null
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array | null {
  try {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}

async function derivePasswordHash(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const keyMaterial = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveBits',
  ])
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    keyMaterial,
    HASH_BYTES * 8,
  )
  return new Uint8Array(bits)
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index]
  return difference === 0
}

export async function createWebAccessRecord(password: string): Promise<WebAccessRecord> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const hash = await derivePasswordHash(password, salt, PBKDF2_ITERATIONS)
  return {
    version: 1,
    salt: bytesToBase64(salt),
    hash: bytesToBase64(hash),
    iterations: PBKDF2_ITERATIONS,
  }
}

export function isWebAccessRecord(value: unknown): value is WebAccessRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<WebAccessRecord>
  if (
    record.version !== 1 ||
    typeof record.salt !== 'string' ||
    typeof record.hash !== 'string' ||
    typeof record.iterations !== 'number' ||
    !Number.isInteger(record.iterations) ||
    record.iterations < 100_000 ||
    record.iterations > 2_000_000
  ) {
    return false
  }
  return base64ToBytes(record.salt)?.length === SALT_BYTES && base64ToBytes(record.hash)?.length === HASH_BYTES
}

export async function verifyWebAccessRecord(record: WebAccessRecord, password: string): Promise<boolean> {
  if (!isWebAccessRecord(record)) return false
  const salt = base64ToBytes(record.salt)
  const expected = base64ToBytes(record.hash)
  if (!salt || !expected) return false
  const candidate = await derivePasswordHash(password, salt, record.iterations)
  return equalBytes(candidate, expected)
}
