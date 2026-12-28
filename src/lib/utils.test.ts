import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copyText } from './utils'

let clipboardDescriptor: PropertyDescriptor | undefined
let execCommandDescriptor: PropertyDescriptor | undefined

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value })
}

function setExecCommand(value: unknown): void {
  Object.defineProperty(document, 'execCommand', { configurable: true, value })
}

beforeEach(() => {
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  execCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand')
})

afterEach(() => {
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
  } else {
    delete (navigator as unknown as Record<string, unknown>).clipboard
  }
  if (execCommandDescriptor) {
    Object.defineProperty(document, 'execCommand', execCommandDescriptor)
  } else {
    delete (document as unknown as Record<string, unknown>).execCommand
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('copyText', () => {
  it('uses the Clipboard API when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })

    await expect(copyText('hello')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('hello')
  })

  it('falls back to execCommand and removes the temporary textarea', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    setClipboard({ writeText })
    const execCommand = vi.fn(() => {
      expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('hello')
      return true
    })
    setExecCommand(execCommand)

    await expect(copyText('hello')).resolves.toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('cleans up the textarea even when execCommand throws', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) })
    setExecCommand(
      vi.fn(() => {
        throw new Error('copy failed')
      }),
    )

    await expect(copyText('hello')).resolves.toBe(false)
    expect(document.querySelector('textarea')).toBeNull()
  })
})
