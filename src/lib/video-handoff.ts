import type Hls from 'hls.js'
import type { QuarterTurn } from '@/lib/media-rotation'

export type HandoffPlaybackKind = 'hls' | 'http' | 'local'

/**
 * An active inline video that can be moved into the fullscreen player without
 * reloading its source. Hls.js keeps its MediaSource/attachments as long as the
 * same <video> element stays alive and attached to the instance.
 */
export interface VideoHandoff {
  itemId: string
  video: HTMLVideoElement
  hls: Hls | null
  playbackKind: HandoffPlaybackKind
  originalUrl: string
  resolvedUrl: string
  rotation: QuarterTurn
  /** Continue playing (or loading with autoplay intent) after the move. */
  shouldPlay: boolean
  /** Preserve a loading indicator if the inline player was still preparing. */
  loading: boolean
}

let pending: VideoHandoff | null = null

export function setVideoHandoff(handoff: VideoHandoff): void {
  pending = handoff
}

export function peekVideoHandoff(): VideoHandoff | null {
  return pending
}

export function takeVideoHandoff(itemId: string): VideoHandoff | null {
  const handoff = pending
  if (!handoff || handoff.itemId !== itemId) return null
  pending = null
  return handoff
}

export function clearVideoHandoff(): void {
  pending = null
}
