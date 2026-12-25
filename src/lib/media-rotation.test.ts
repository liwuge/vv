import { describe, expect, it } from 'vitest'
import {
  fittedImageViewerStyle,
  fittedVideoStyle,
  isSidewaysRotation,
  normalizeRotation,
  rotateClockwise,
  rotateCounterClockwise,
  rotationTransform,
} from './media-rotation'

describe('media rotation helpers', () => {
  it('normalizes arbitrary angles to the nearest clockwise quarter turn', () => {
    expect(normalizeRotation(-90)).toBe(270)
    expect(normalizeRotation(450)).toBe(90)
    expect(normalizeRotation(89)).toBe(90)
    expect(normalizeRotation(0)).toBe(0)
  })

  it('cycles clockwise and counter-clockwise through all four turns', () => {
    expect(rotateClockwise(0)).toBe(90)
    expect(rotateClockwise(90)).toBe(180)
    expect(rotateClockwise(180)).toBe(270)
    expect(rotateClockwise(270)).toBe(0)
    expect(rotateCounterClockwise(0)).toBe(270)
    expect(rotateCounterClockwise(90)).toBe(0)
  })

  it('only treats portrait quarter turns as sideways', () => {
    expect(isSidewaysRotation(90)).toBe(true)
    expect(isSidewaysRotation(270)).toBe(true)
    expect(isSidewaysRotation(0)).toBe(false)
    expect(isSidewaysRotation(180)).toBe(false)
  })

  it('builds a CSS rotate transform from the normalized turn', () => {
    expect(rotationTransform(-90)).toBe('rotate(270deg)')
    expect(rotationTransform(180)).toBe('rotate(180deg)')
  })

  it('keeps a non-sideways video at its natural 100% stage size', () => {
    expect(fittedVideoStyle(180, 800, 450)).toEqual({ width: '100%', height: '100%', transform: 'rotate(180deg)' })
  })

  it('swaps the rotated video box around the stage center for sideways turns', () => {
    expect(fittedVideoStyle(90, 800, 450)).toEqual({
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: '450px',
      height: '800px',
      maxWidth: 'none',
      maxHeight: 'none',
      transform: 'translate(-50%, -50%) rotate(90deg)',
    })
    expect(fittedVideoStyle(270, 800, 450).transform).toBe('translate(-50%, -50%) rotate(270deg)')
  })

  it('falls back to a full-stage box while the stage has not been measured', () => {
    expect(fittedVideoStyle(90, 0, 0)).toEqual({ width: '100%', height: '100%', transform: 'rotate(90deg)' })
  })

  it('fits rotated images within the swapped viewport constraints', () => {
    expect(fittedImageViewerStyle(0, 1440, 900)).toEqual({ transform: 'rotate(0deg)' })
    expect(fittedImageViewerStyle(90, 1440, 900)).toEqual({
      transform: 'rotate(90deg)',
      maxWidth: '900px',
      maxHeight: '1440px',
      width: 'auto',
      height: 'auto',
    })
    expect(fittedImageViewerStyle(180, 0, 0)).toEqual({ transform: 'rotate(180deg)' })
  })
})
