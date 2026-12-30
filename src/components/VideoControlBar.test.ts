import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import VideoControlBar from './VideoControlBar.vue'

let wrapper: VueWrapper | null = null

function makeVideo(duration = 125): HTMLVideoElement {
  const video = document.createElement('video')
  Object.defineProperty(video, 'duration', { configurable: true, value: duration })
  document.body.append(video)
  return video
}

function mountBar(video: HTMLVideoElement): VueWrapper {
  wrapper = mount(VideoControlBar, { props: { video }, attachTo: document.body })
  return wrapper
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('VideoControlBar', () => {
  it('tracks the video time and seeks through the unrotated timeline input', async () => {
    const video = makeVideo(125)
    const bar = mountBar(video)
    await nextTick()

    const slider = bar.get<HTMLInputElement>('[data-vv-video-progress]')
    expect(slider.element.disabled).toBe(false)
    expect(slider.element.max).toBe('125')
    expect(slider.element.value).toBe('0')

    video.currentTime = 30
    video.dispatchEvent(new Event('timeupdate'))
    await nextTick()
    expect(slider.element.value).toBe('30')
    expect(bar.get('[data-vv-video-time]').text()).toContain('0:30 / 2:05')
    expect(slider.attributes('aria-valuetext')).toBe('0:30 / 2:05')

    slider.element.value = '42'
    await slider.trigger('input')
    expect(video.currentTime).toBe(42)
    expect(slider.element.value).toBe('42')
    expect(bar.get('[data-vv-video-time]').text()).toContain('0:42 / 2:05')
  })

  it('keeps the timeline disabled until the video reports a finite duration', async () => {
    const video = document.createElement('video')
    Object.defineProperty(video, 'duration', { configurable: true, value: Number.NaN })
    document.body.append(video)
    const bar = mountBar(video)
    await nextTick()

    const slider = bar.get<HTMLInputElement>('[data-vv-video-progress]')
    expect(slider.element.disabled).toBe(true)
    expect(bar.get('[data-vv-video-time]').text()).toContain('0:00 / 0:00')

    Object.defineProperty(video, 'duration', { configurable: true, value: 65 })
    video.dispatchEvent(new Event('durationchange'))
    await nextTick()
    expect(slider.element.disabled).toBe(false)
    expect(slider.element.max).toBe('65')
    expect(bar.get('[data-vv-video-time]').text()).toContain('0:00 / 1:05')
  })

  it('toggles playback and exposes the current playing state', async () => {
    const video = makeVideo()
    const play = vi.spyOn(video, 'play').mockResolvedValue()
    const pause = vi.spyOn(video, 'pause').mockImplementation(() => undefined)
    const bar = mountBar(video)
    await nextTick()

    const toggle = bar.get('[data-vv-video-play-toggle]')
    expect(toggle.attributes('aria-label')).toBe('播放')
    await toggle.trigger('click')
    expect(play).toHaveBeenCalledTimes(1)

    Object.defineProperty(video, 'paused', { configurable: true, value: false })
    video.dispatchEvent(new Event('play'))
    await nextTick()
    expect(toggle.attributes('aria-label')).toBe('暂停')
    await toggle.trigger('click')
    expect(pause).toHaveBeenCalledTimes(1)

    Object.defineProperty(video, 'paused', { configurable: true, value: true })
    video.dispatchEvent(new Event('pause'))
    await nextTick()
    expect(toggle.attributes('aria-label')).toBe('播放')
  })

  it('mutes and restores sound from the control bar', async () => {
    const video = makeVideo()
    const bar = mountBar(video)
    await nextTick()
    const mute = bar.get('[data-vv-video-mute]')
    expect(mute.attributes('aria-label')).toBe('静音')
    expect(video.muted).toBe(false)

    await mute.trigger('click')
    expect(video.muted).toBe(true)
    expect(mute.attributes('aria-label')).toBe('取消静音')
    expect(bar.get<HTMLInputElement>('[data-vv-video-volume]').element.value).toBe('0')

    await mute.trigger('click')
    expect(video.muted).toBe(false)
    expect(video.volume).toBe(1)
    expect(mute.attributes('aria-label')).toBe('静音')
  })

  it('detaches its media listeners when unmounted', async () => {
    const video = makeVideo()
    const bar = mountBar(video)
    await nextTick()
    const slider = bar.get<HTMLInputElement>('[data-vv-video-progress]')
    wrapper?.unmount()
    wrapper = null
    video.currentTime = 60
    video.dispatchEvent(new Event('timeupdate'))
    await nextTick()
    expect(slider.element.value).toBe('0')
  })
})
