import { describe, expect, it } from 'vitest'
import type { UIState } from '@shared/types'
import { nativeCaption, ownCaption } from '../caption'

function state(overlay: boolean, chrome: UIState['window']['chrome']): UIState {
  return {
    capabilities: { windowControls: true, windowControlsOverlay: overlay },
    window: { chrome }
  } as unknown as UIState
}

describe('caption buttons on Windows', () => {
  it('draws its own buttons in a browser window, so no band is kept for the OS', () => {
    expect(ownCaption(state(true, 'full'))).toBe(true)
    expect(nativeCaption(state(true, 'full'))).toBe(false)
  })

  it('keeps the OS buttons (and Snap Layouts) on popups and app windows', () => {
    for (const chrome of ['popup', 'app'] as const) {
      expect(nativeCaption(state(true, chrome))).toBe(true)
      expect(ownCaption(state(true, chrome))).toBe(false)
    }
  })

  it('leaves hosts without the overlay alone', () => {
    expect(nativeCaption(state(false, 'full'))).toBe(false)
    expect(ownCaption(state(false, 'full'))).toBe(false)
  })
})

describe('caption buttons on Linux', () => {
  function linux(chrome: UIState['window']['chrome']): UIState {
    return {
      platform: 'linux',
      capabilities: { windowControls: true, windowControlsOverlay: false },
      window: { chrome }
    } as unknown as UIState
  }

  it('draws them in the window corner, not in the sidebar', () => {
    expect(ownCaption(linux('full'))).toBe(true)
  })

  it('leaves popups and app windows with their own title rows', () => {
    expect(ownCaption(linux('popup'))).toBe(false)
    expect(ownCaption(linux('app'))).toBe(false)
  })

  it('never on macOS or a host without window buttons', () => {
    const mac = { ...linux('full'), platform: 'darwin' } as UIState
    const android = {
      ...linux('full'),
      platform: 'android',
      capabilities: { windowControls: false, windowControlsOverlay: false }
    } as unknown as UIState
    expect(ownCaption(mac)).toBe(false)
    expect(ownCaption(android)).toBe(false)
  })
})
