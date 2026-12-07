import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MenuItemTemplate, MenuPopupOptions } from '../../../core/platform'

/*
 * The host's menus (`platform/menus.ts`). Every popup menu – the "⋯" app menu and the context
 * menus alike – is drawn by the renderer: its template goes there as a `menu.show` descriptor
 * through `RendererMenuHost`, and a pick comes back by id. A context menu opens at the pointer
 * (read from the system, in the window's content coordinates) or hangs from the element the
 * keyboard opened it on; its edit roles (Cut, Copy, Paste…) become clicks on the document that
 * had the keyboard. The macOS menu bar is set natively from the same templates: at once, and
 * again with the favicons its rows carry once those the cache lacked are fetched (History ›
 * Recently Visited's, shortcuts-menus-157); a `data:` or remote picture becomes the item's
 * 16 × 16 image, a wide artwork cropped to its centre square first.
 */

interface FakeImage {
  size: { width: number; height: number }
  ops: string[]
  isEmpty: () => boolean
  getSize: () => { width: number; height: number }
  crop: (rect: { x: number; y: number; width: number; height: number }) => FakeImage
  resize: (size: { width: number; height: number }) => FakeImage
}

function image(width: number, height: number, ops: string[] = []): FakeImage {
  return {
    size: { width, height },
    ops,
    isEmpty: () => width === 0 || height === 0,
    getSize: () => ({ width, height }),
    crop: (rect) =>
      image(rect.width, rect.height, [
        ...ops,
        `crop ${rect.x},${rect.y} ${rect.width}×${rect.height}`
      ]),
    resize: (size) =>
      image(size.width, size.height, [...ops, `resize ${size.width}×${size.height}`])
  }
}

const built: Electron.MenuItemConstructorOptions[][] = []
/** The options each built menu was popped up with, in order. */
const popped: Electron.PopupOptions[] = []
/** The picture each `data:` URL decodes to, by URL. */
const decoded = new Map<string, FakeImage>()
/** The picture each remote URL fetches, by URL. */
const remote = new Map<string, FakeImage>()

vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: (items: Electron.MenuItemConstructorOptions[]) => {
      built.push(items)
      return { popup: (options: Electron.PopupOptions) => popped.push(options) }
    },
    setApplicationMenu: vi.fn()
  },
  nativeImage: {
    createFromDataURL: (src: string) => decoded.get(src) ?? image(0, 0),
    createFromBuffer: (buffer: Buffer) => remote.get(buffer.toString('utf8')) ?? image(0, 0)
  },
  net: {
    fetch: async (url: string) => ({
      ok: remote.has(url),
      arrayBuffer: async () => Buffer.from(url, 'utf8')
    })
  },
  screen: { getCursorScreenPoint: () => cursor },
  webContents: { getFocusedWebContents: () => focused }
}))

/** Where the system says the pointer is (screen coordinates). */
let cursor = { x: 0, y: 0 }
/** The document that has the keyboard, as `webContents.getFocusedWebContents` reports it. */
let focused: object | null = null

const { ElectronMenus } = await import('../menus')

/** The window's content size, the box a menu's position is kept inside. */
const CONTENT = { width: 1600, height: 1000 }
/** Where the window's content stands on the screen. */
const ORIGIN = { x: 100, y: 50 }
/** The chrome's own document. */
const chromeContents = { name: 'chrome' }
/** A live window, as the host's menus read it. */
const host = (): {
  alive: boolean
  win: object
  contentSize: () => typeof CONTENT
} => ({
  alive: true,
  win: { webContents: chromeContents, getContentBounds: () => ({ ...ORIGIN, ...CONTENT }) },
  contentSize: () => CONTENT
})

type Descriptor = import('@shared/types').MenuDescriptor

/** A context menu, as the host sends it to the renderer to draw. */
function contextMenu(
  items: MenuItemTemplate[],
  options: Partial<MenuPopupOptions> = {}
): { descriptor: Descriptor; menus: InstanceType<typeof ElectronMenus> } {
  const menus = new ElectronMenus()
  const send = vi.fn()
  const win = { host: host(), send } as never
  menus.popup(items, { source: 'tab', win, ...options })
  expect(built).toHaveLength(0)
  expect(send).toHaveBeenCalledTimes(1)
  const [event, descriptor] = send.mock.calls[0] as [string, Descriptor]
  expect(event).toBe('menu.show')
  return { descriptor, menus }
}

/** A menu bar's one menu, as the host builds it for Electron on macOS (the native menus left). */
async function barMenu(items: MenuItemTemplate[]): Promise<Electron.MenuItemConstructorOptions[]> {
  onPlatform('darwin')
  const menus = new ElectronMenus()
  menus.setApplicationMenu!([{ label: 'Menu', submenu: items }])
  // The bar is set again once uncached remote icons are fetched.
  await new Promise((resolve) => setTimeout(resolve, 0))
  const last = built.at(-1)
  if (!last) throw new Error('no menu was built')
  return last[0].submenu as Electron.MenuItemConstructorOptions[]
}

const icon = (item: Electron.MenuItemConstructorOptions): FakeImage =>
  item.icon as unknown as FakeImage

const platform = Object.getOwnPropertyDescriptor(process, 'platform')
/** The desktop the host believes it is on; the suites read as Linux unless they say otherwise. */
const onPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}

beforeEach(() => {
  built.length = 0
  popped.length = 0
  decoded.clear()
  remote.clear()
  cursor = { x: 0, y: 0 }
  focused = null
  onPlatform('linux')
})

afterEach(() => {
  if (platform) Object.defineProperty(process, 'platform', platform)
})

describe('the app menu is the renderer’s', () => {
  it('sends the app menu’s template to the renderer as a descriptor – chords as hints, submenus nested – and never builds it natively; a pick runs the item', () => {
    const menus = new ElectronMenus()
    const send = vi.fn()
    const win = { host: host(), send } as never
    const settings = vi.fn()
    const closed = vi.fn()
    menus.popup(
      [
        { label: 'New Tab', accelerator: 'Ctrl+T', hint: 'Ctrl+T', click: vi.fn() },
        { type: 'separator' },
        {
          label: 'History',
          submenu: [{ label: 'Recently Closed', submenu: [{ label: 'Example', click: closed }] }]
        },
        { label: 'Settings', click: settings }
      ],
      { source: 'app', win, x: 200, y: 44, keyboard: true }
    )
    expect(built).toHaveLength(0)
    expect(send).toHaveBeenCalledTimes(1)
    const [event, descriptor] = send.mock.calls[0] as [
      string,
      import('@shared/types').MenuDescriptor
    ]
    expect(event).toBe('menu.show')
    expect(descriptor.source).toBe('app')
    expect(descriptor.keyboard).toBe(true)
    expect(descriptor).toMatchObject({ x: 200, y: 44 })
    expect(descriptor.items.map((i) => [i.type, i.label, i.hint ?? null])).toEqual([
      ['normal', 'New Tab', 'Ctrl+T'],
      ['separator', '', null],
      ['normal', 'History', null],
      ['normal', 'Settings', null]
    ])
    const recently = descriptor.items[2].submenu?.[0]
    expect(recently?.label).toBe('Recently Closed')
    expect(recently?.submenu?.[0].label).toBe('Example')
    // The pick, by the id the descriptor gave the row, runs the template's handler here.
    menus.activate(descriptor.id, descriptor.items[3].id)
    expect(settings).toHaveBeenCalledTimes(1)
    // The menu is spent: a second pick on it does nothing, and a close of a stale id neither.
    menus.activate(descriptor.id, recently!.submenu![0].id)
    expect(closed).not.toHaveBeenCalled()
    menus.dismiss(descriptor.id)
  })

  it('a web app window’s "⋯" menu takes the same path', () => {
    const menus = new ElectronMenus()
    const send = vi.fn()
    const win = { host: host(), send, chrome: 'app' } as never
    menus.popup([{ label: 'Copy URL', click: vi.fn() }], { source: 'app', win })
    expect(built).toHaveLength(0)
    expect(send).toHaveBeenCalledWith('menu.show', expect.objectContaining({ source: 'app' }))
  })

  it('a context menu is the renderer’s too: the same panel, never a native one', () => {
    const { descriptor } = contextMenu([{ label: 'Reload', accelerator: 'Ctrl+R', hint: 'Ctrl+R' }])
    expect(descriptor.source).toBe('tab')
    // No Alt marker: the renderer's menus take their letters from the label itself.
    expect(descriptor.items.map((i) => [i.label, i.hint ?? null])).toEqual([['Reload', 'Ctrl+R']])
  })

  it('an extension button’s context menu opens at the button, in the same panel', () => {
    const { descriptor } = contextMenu([{ label: 'Options', click: vi.fn() }], {
      source: 'extension',
      x: 300,
      y: 44
    })
    expect(descriptor).toMatchObject({ source: 'extension', x: 300, y: 44 })
  })
})

describe('the macOS menu bar’s labels (context-menus-118)', () => {
  const labels = (items: Electron.MenuItemConstructorOptions[]): (string | undefined)[] =>
    items.map((item) => item.label)

  it('macOS: no marker – Cocoa menus drop a lone & and read && as & – but the & is doubled', () => {
    onPlatform('darwin')
    const menus = new ElectronMenus()
    menus.setApplicationMenu!([
      { label: 'File', submenu: [{ label: 'Save & Share' }, { label: 'Quit' }] }
    ])
    const [file] = built.at(-1)!
    expect(file.label).toBe('File')
    expect(labels(file.submenu as Electron.MenuItemConstructorOptions[])).toEqual([
      'Save && Share',
      'Quit'
    ])
  })
})

describe('native menu icons (the macOS menu bar)', () => {
  it('resizes a square favicon to 16 without cropping', async () => {
    decoded.set('data:image/png;base64,SQUARE', image(32, 32))
    const [item] = await barMenu([{ label: 'Site', icon: 'data:image/png;base64,SQUARE' }])
    expect(icon(item).ops).toEqual(['resize 16×16'])
    expect(icon(item).size).toEqual({ width: 16, height: 16 })
  })

  it('crops a wide picture (a 16:9 artwork) to its centre square before the resize, as the hub’s tile covers it', async () => {
    decoded.set('data:image/jpeg;base64,WIDE', image(1200, 630))
    const [item] = await barMenu([{ label: 'Now Playing…', icon: 'data:image/jpeg;base64,WIDE' }])
    expect(icon(item).ops).toEqual(['crop 285,0 630×630', 'resize 16×16'])
  })

  it('crops a tall picture the same way', async () => {
    decoded.set('data:image/png;base64,TALL', image(300, 500))
    const [item] = await barMenu([{ label: 'Now Playing…', icon: 'data:image/png;base64,TALL' }])
    expect(icon(item).ops).toEqual(['crop 0,100 300×300', 'resize 16×16'])
  })

  it('treats a remote artwork the same, fetched before the menu opens', async () => {
    remote.set('https://music.example.com/cover.jpg', image(640, 360))
    const [item] = await barMenu([
      { label: 'Now Playing…', icon: 'https://music.example.com/cover.jpg' }
    ])
    expect(icon(item).ops).toEqual(['crop 140,0 360×360', 'resize 16×16'])
  })

  it('leaves an item without a decodable picture icon-less', async () => {
    const [item] = await barMenu([{ label: 'Now Playing…', icon: 'data:image/png;base64,BROKEN' }])
    expect(item.icon).toBeUndefined()
    const [plain] = await barMenu([{ label: 'Now Playing…', icon: null }])
    expect(plain.icon).toBeUndefined()
  })
})

describe('the macOS menu bar’s favicons (History › Recently Visited, shortcuts-menus-157)', () => {
  let setApplicationMenu: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    onPlatform('darwin')
    setApplicationMenu = (await import('electron')).Menu.setApplicationMenu as ReturnType<
      typeof vi.fn
    >
    setApplicationMenu.mockClear()
  })

  /** The fetches behind a set bar have landed. */
  const fetched = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  /** The History menu with a Recently Visited block whose rows carry the favicons given. */
  const bar = (rows: Array<[label: string, icon: string]>): MenuItemTemplate[] => [
    {
      label: 'History',
      submenu: [
        { label: 'Show Full History' },
        { type: 'separator' },
        { label: 'Recently Visited', enabled: false, note: true },
        ...rows.map(([label, icon]): MenuItemTemplate => ({ label, icon, click: vi.fn() }))
      ]
    }
  ]

  /** The Recently Visited rows of the last bar built, by label and the ops of their icon. */
  const visited = (): Array<[string, string[] | undefined]> => {
    const history = built.at(-1)?.[0]
    const rows = (history?.submenu as Electron.MenuItemConstructorOptions[]).slice(3)
    return rows.map((row) => [row.label ?? '', row.icon ? icon(row).ops : undefined])
  }

  it('sets the bar at once without the favicons the cache lacks, fetches them behind it and sets it again with them in place', async () => {
    remote.set('https://docs.example/favicon.ico', image(32, 32))
    remote.set('https://mail.example/icon.png', image(64, 64))
    const menus = new ElectronMenus()
    expect(menus.setApplicationMenu).toBeDefined()
    menus.setApplicationMenu!(
      bar([
        ['Docs', 'https://docs.example/favicon.ico'],
        ['Mail', 'https://mail.example/icon.png'],
        ['Gone', 'https://gone.example/favicon.ico']
      ])
    )
    // The bar stands before any fetch: a state change never shows late in it.
    expect(setApplicationMenu).toHaveBeenCalledTimes(1)
    expect(visited()).toEqual([
      ['Docs', undefined],
      ['Mail', undefined],
      ['Gone', undefined]
    ])
    await fetched()
    // Set again once the favicons are in – 16 × 16 as the context menus draw them; the row whose
    // fetch failed stays icon-less (and is not retried, as `popup()` leaves it).
    expect(setApplicationMenu).toHaveBeenCalledTimes(2)
    expect(visited()).toEqual([
      ['Docs', ['resize 16×16']],
      ['Mail', ['resize 16×16']],
      ['Gone', undefined]
    ])
    // The same rows again: every favicon known, the bar set once.
    menus.setApplicationMenu!(
      bar([
        ['Docs', 'https://docs.example/favicon.ico'],
        ['Gone', 'https://gone.example/favicon.ico']
      ])
    )
    expect(setApplicationMenu).toHaveBeenCalledTimes(3)
    expect(visited()).toEqual([
      ['Docs', ['resize 16×16']],
      ['Gone', undefined]
    ])
    await fetched()
    expect(setApplicationMenu).toHaveBeenCalledTimes(3)
  })

  it('a bar set while the favicons are in flight supersedes the older one, whose favicons set nothing again', async () => {
    remote.set('https://old.example/favicon.ico', image(32, 32))
    const menus = new ElectronMenus()
    menus.setApplicationMenu!(bar([['Old', 'https://old.example/favicon.ico']]))
    menus.setApplicationMenu!(bar([['New', 'data:image/png;base64,NEW']]))
    expect(setApplicationMenu).toHaveBeenCalledTimes(2)
    await fetched()
    // Old's favicon landed; the bar shows New, and is not set a third time with Old's rows.
    expect(setApplicationMenu).toHaveBeenCalledTimes(2)
    expect(visited().map(([label]) => label)).toEqual(['New'])
  })

  it('a fetch that brought no favicon sets the bar no second time', async () => {
    const menus = new ElectronMenus()
    menus.setApplicationMenu!(bar([['Gone', 'https://gone.example/favicon.ico']]))
    expect(setApplicationMenu).toHaveBeenCalledTimes(1)
    await fetched()
    expect(setApplicationMenu).toHaveBeenCalledTimes(1)
    expect(visited()).toEqual([['Gone', undefined]])
  })

  it('exists on macOS alone: the other desktops have no menu bar to set', () => {
    onPlatform('linux')
    expect(new ElectronMenus().setApplicationMenu).toBeUndefined()
  })
})

describe('where a context menu opens (shortcuts-menus-167, §9.23)', () => {
  const items = [{ label: 'Reload', click: vi.fn() }]

  it('a pointer’s menu opens at the pointer, in the window’s content coordinates', () => {
    cursor = { x: 100 + 640, y: 50 + 300 }
    const { descriptor } = contextMenu(items)
    expect(descriptor).toMatchObject({ x: 640, y: 300 })
  })

  it('a pointer outside the window leaves the place to the renderer’s last point', () => {
    cursor = { x: 10, y: 10 }
    const { descriptor } = contextMenu(items)
    expect(descriptor.x).toBeNull()
    expect(descriptor.y).toBeNull()
  })

  it('a menu anchored to a point opens there', () => {
    const { descriptor } = contextMenu(items, { x: 300.4, y: 44 })
    expect(descriptor).toMatchObject({ x: 300, y: 44 })
  })

  it('a keyboard menu hangs from the focused element’s bottom-left corner and says it is the keyboard’s', () => {
    const { descriptor } = contextMenu(items, {
      x: 112,
      y: 54,
      keyboard: true,
      rect: { x: 12, y: 40, width: 200, height: 28 }
    })
    expect(descriptor).toMatchObject({ x: 12, y: 68, keyboard: true })
  })

  it('an element out of the window anchors the menu at the window’s edge', () => {
    const { descriptor } = contextMenu(items, {
      keyboard: true,
      rect: { x: 12, y: -60, width: 200, height: 28 }
    })
    expect(descriptor).toMatchObject({ x: 12, y: 0 })
  })

  it('a menu asked for while the window is gone never opens', () => {
    const menus = new ElectronMenus()
    const send = vi.fn()
    const win = { host: { ...host(), alive: false }, send } as never
    menus.popup(items, { source: 'tab', win, x: 10, y: 10 })
    expect(built).toHaveLength(0)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('edit commands in a context menu', () => {
  const editable = (): { calls: string[]; contents: Record<string, unknown> } => {
    const calls: string[] = []
    const contents: Record<string, unknown> = { isDestroyed: () => false }
    for (const name of ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete'])
      contents[name] = () => calls.push(name)
    contents.selectAll = () => calls.push('selectAll')
    return { calls, contents }
  }

  it('runs on the page that had the keyboard, with the usual chord shown, the page taking it back', () => {
    const page = editable()
    focused = page.contents
    const { descriptor, menus } = contextMenu(
      [
        { label: 'Cut', role: 'cut' },
        { label: 'Paste', role: 'paste', enabled: false },
        { label: 'Paste as Plain Text', role: 'pasteAndMatchStyle' }
      ],
      { source: 'page' }
    )
    expect(descriptor.items.map((i) => [i.label, i.hint ?? null, i.enabled])).toEqual([
      ['Cut', 'Ctrl+X', true],
      ['Paste', 'Ctrl+V', false],
      ['Paste as Plain Text', 'Ctrl+Shift+V', true]
    ])
    expect(descriptor.items.some((i) => i.keepsKeyboard)).toBe(false)
    menus.activate(descriptor.id, descriptor.items[0].id)
    expect(page.calls).toEqual(['cut'])
  })

  it('on the address bar keeps the keyboard in the chrome, so the field gets it back', () => {
    const chrome = editable()
    Object.assign(chromeContents, chrome.contents)
    focused = chromeContents
    const { descriptor, menus } = contextMenu([{ label: 'Paste', role: 'paste' }], {
      source: 'urlbar'
    })
    expect(descriptor.items[0]).toMatchObject({ keepsKeyboard: true })
    menus.activate(descriptor.id, descriptor.items[0].id)
    expect(chrome.calls).toEqual(['paste'])
  })

  it('reads ⌘ chords on macOS', () => {
    onPlatform('darwin')
    focused = editable().contents
    const { descriptor } = contextMenu([{ label: 'Copy', role: 'copy' }], { source: 'page' })
    expect(descriptor.items[0].hint).toBe('⌘C')
  })
})
