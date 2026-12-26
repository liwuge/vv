import { afterEach, describe, expect, it } from 'vitest'
import type Hls from 'hls.js'
import {
  clearVideoHandoff,
  peekVideoHandoff,
  setVideoHandoff,
  takeVideoHandoff,
  type VideoHandoff,
} from './video-handoff'

function makeHandoff(itemId = 'video-1'): VideoHandoff {
  const video = {} as HTMLVideoElement
  return {
    itemId,
    video,
    hls: null as unknown as Hls,
    playbackKind: 'http',
    originalUrl: 'https://cdn.example/video.mp4',
    resolvedUrl: 'https://cdn.example/video.mp4',
    rotation: 90,
    shouldPlay: true,
    loading: false,
  }
}

afterEach(() => {
  clearVideoHandoff()
})

describe('video handoff between the inline and fullscreen players', () => {
  it('stores and exposes the active handoff without consuming it', () => {
    const handoff = makeHandoff()
    setVideoHandoff(handoff)

    expect(peekVideoHandoff()).toBe(handoff)
    expect(peekVideoHandoff()?.video).toBe(handoff.video)
    expect(peekVideoHandoff()?.rotation).toBe(90)
  })

  it('only hands off to the matching item and consumes it once', () => {
    const handoff = makeHandoff('video-1')
    setVideoHandoff(handoff)

    expect(takeVideoHandoff('another-video')).toBeNull()
    expect(peekVideoHandoff()).toBe(handoff)

    expect(takeVideoHandoff('video-1')).toBe(handoff)
    expect(peekVideoHandoff()).toBeNull()
    expect(takeVideoHandoff('video-1')).toBeNull()
  })

  it('clears a pending handoff when playback is abandoned or reopened', () => {
    setVideoHandoff(makeHandoff('video-1'))
    clearVideoHandoff()
    expect(peekVideoHandoff()).toBeNull()
    expect(takeVideoHandoff('video-1')).toBeNull()
  })
})