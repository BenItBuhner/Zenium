// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ImportKindOutcome, ImportProgress, ImportSource, UIState } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/defaults'

vi.mock('@renderer/lib/api', () => ({
  cmd: vi.fn(async () => null),
  run: vi.fn(),
  onEvent: vi.fn(() => () => undefined)
}))

import { cmd, run } from '@renderer/lib/api'
import { FrameDialogHost, closeAllPopovers } from '@renderer/lib/portals'
import { viewportStore } from '@renderer/lib/formFactor'
import { FILE_SOURCE, IMPORT_READY } from '@renderer/lib/importData'
import { uiStore } from '@renderer/lib/ui'
import { ImportDialog } from '../ImportDialog'

/*
 * Chrome's "Import bookmarks and settings" on a mouse (ID-23's UI): the dialog probes the
 * sources as it opens and comes up on the first browser found with every kind checked, a
 * browser with two profiles gets the Profile menulist, a kind the source cannot give is a
 * disabled row whose second line is the recorded limit, a running Firefox is the refusal line
 * with Import off while a running Chrome is a notice with Import armed, Import asks `import.run`
 * for the source and the checked kinds and the form goes busy (read-only at full opacity, the
 * status line naming the kind being read), and the result takes the body – the headline, the
 * source, a row per kind, the limits as an inline note, Chrome's "Show bookmarks bar" box –
 * with Done dismissing the run and, when the box stayed checked, showing the bar.
 */

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function source(patch: Partial<ImportSource> & Pick<ImportSource, 'id' | 'browser'>): ImportSource {
  const names: Partial<Record<ImportSource['browser'], string>> = {
    chrome: 'Google Chrome',
    chromium: 'Chromium',
    edge: 'Microsoft Edge',
    firefox: 'Firefox',
    safari: 'Safari',
    file: 'Bookmarks HTML file'
  }
  const families = {
    chrome: 'chromium',
    chromium: 'chromium',
    edge: 'chromium',
    firefox: 'firefox',
    safari: 'safari',
    file: 'file'
  } as const
  return {
    family: families[patch.browser as keyof typeof families] ?? 'chromium',
    browserName: names[patch.browser]!,
    profileId: patch.id.split(':')[1] ?? '',
    name: names[patch.browser]!,
    path: '',
    running: false,
    kinds: ['bookmarks', 'history', 'passwords', 'addresses'],
    limits: {},
    ...patch
  }
}

const FIREFOX_LIMIT =
  'Firefox keeps its passwords in its own store. Export them as a CSV file in Firefox, then import the file.'

const CHROME_1 = source({ id: 'chrome:Default', browser: 'chrome', name: 'Person 1' })
const CHROME_2 = source({
  id: 'chrome:Profile 2',
  browser: 'chrome',
  name: 'Work',
  email: 'bennett@example.com'
})
const FIREFOX = source({
  id: 'firefox:abcd.default-release',
  browser: 'firefox',
  kinds: ['bookmarks', 'history'],
  limits: { passwords: FIREFOX_LIMIT }
})
const HTML = source({
  id: FILE_SOURCE.bookmarks,
  browser: 'file',
  name: 'Bookmarks HTML file',
  kinds: ['bookmarks']
})
const SOURCES = [CHROME_1, CHROME_2, FIREFOX, HTML]

function outcome(patch: Partial<ImportKindOutcome> = {}): ImportKindOutcome {
  return { imported: 0, duplicates: 0, unreadable: 0, invalid: 0, error: null, ...patch }
}

function progress(patch: Partial<ImportProgress> = {}): ImportProgress {
  return {
    source: CHROME_1,
    kinds: ['bookmarks', 'history', 'passwords'],
    status: 'done',
    current: null,
    results: {},
    error: null,
    folderId: null,
    startedAt: 1,
    finishedAt: 2,
    ...patch
  }
}

/** The dialog reads the running import and the bookmarks bar setting; nothing else of the state. */
function state(
  patch: Partial<UIState> = {},
  bookmarksBar = DEFAULT_SETTINGS.bookmarksBar
): UIState {
  return {
    platform: 'linux',
    import: null,
    settings: { ...DEFAULT_SETTINGS, bookmarksBar },
    ...patch
  } as unknown as UIState
}

let root: Root | null = null
let mount: HTMLElement | null = null

function render(el: ReactElement): HTMLElement {
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
  act(() => root!.render(el))
  return mount
}

function rerender(el: ReactElement): void {
  act(() => root!.render(el))
}

function dialog(s: UIState = state()): ReactElement {
  return (
    <FrameDialogHost>
      <ImportDialog state={s} />
    </FrameDialogHost>
  )
}

/** Open the dialog and let the source probe answer. */
async function open(sources: ImportSource[] = SOURCES, s: UIState = state()): Promise<HTMLElement> {
  vi.mocked(cmd).mockImplementation(async (name: string) => {
    if (name === 'import.sources') return sources as never
    return null as never
  })
  uiStore.set({ importDialog: { source: null } })
  const el = render(dialog(s))
  await act(async () => {
    await Promise.resolve()
  })
  return el
}

function press(target: Element): void {
  act(() => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function menulists(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[aria-haspopup="listbox"]'))
}

async function pick(trigger: HTMLElement, label: string): Promise<void> {
  await act(async () => {
    press(trigger)
    await Promise.resolve()
  })
  const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
  const option = options.find((o) => o.textContent?.trim() === label)
  if (!option) throw new Error(`no option "${label}" among ${options.map((o) => o.textContent)}`)
  press(option)
}

function kinds(): Array<{ kind: string; checked: boolean; disabled: boolean; text: string }> {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-import-kind]'))
    .filter((row) => row.closest('[data-testid="import-kinds"]'))
    .map((row) => {
      const box = row.querySelector<HTMLInputElement>('input[type="checkbox"]')!
      return {
        kind: row.dataset.importKind!,
        checked: box.checked,
        disabled: box.disabled,
        text: row.textContent ?? ''
      }
    })
}

function submitButton(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('[data-testid="import-submit"]')!
}

function panel(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-testid="import-dialog"]')!
}

beforeEach(() => {
  act(() => viewportStore.set({ ...viewportStore.get(), formFactor: 'desktop', coarse: false }))
})

afterEach(async () => {
  act(() => root?.unmount())
  mount?.remove()
  root = null
  mount = null
  document.getElementById('zen-chrome-layer')?.remove()
  closeAllPopovers()
  uiStore.set({ importDialog: null })
  vi.mocked(cmd).mockReset()
  vi.mocked(cmd).mockImplementation(async () => null as never)
  vi.mocked(run).mockClear()
  await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('the import dialog', () => {
  it('probes the sources as it opens, then comes up on the first browser with every kind checked', async () => {
    const before = vi.mocked(cmd).mock.calls.length
    uiStore.set({ importDialog: { source: null } })
    vi.mocked(cmd).mockImplementation(
      () => new Promise<never>(() => undefined) // the probe still running
    )
    render(dialog())
    expect(panel().dataset.phase).toBe('loading')
    expect(panel().textContent).toContain('Looking for other browsers on this computer…')
    expect(
      vi
        .mocked(cmd)
        .mock.calls.slice(before)
        .map((c) => c[0])
    ).toEqual(['import.sources'])
    act(() => root!.unmount())
    mount?.remove()

    await open()
    expect(panel().dataset.phase).toBe('form')
    // The 400 form width, the title in Chrome's words.
    expect(panel().style.width).toBe('400px')
    expect(panel().textContent).toContain('Import bookmarks and settings')
    const [from, profile] = menulists()
    expect(from!.textContent).toContain('Google Chrome')
    // Chrome has two profiles here: the Profile menulist tells them apart, the account beside.
    expect(profile!.textContent).toContain('Person 1')
    // Four rows for a Chromium browser, the fourth the Autofill page's "Addresses" – its label
    // alone, as its siblings' (ID-57).
    expect(kinds()).toEqual([
      { kind: 'bookmarks', checked: true, disabled: false, text: 'Bookmarks' },
      { kind: 'history', checked: true, disabled: false, text: 'Browsing history' },
      { kind: 'passwords', checked: true, disabled: false, text: 'Saved passwords' },
      { kind: 'addresses', checked: true, disabled: false, text: 'Addresses' }
    ])
    expect(document.querySelector('[data-testid="import-running"]')).toBeNull()
    expect(submitButton().disabled).toBe(false)
  })

  it('switching to Firefox drops the Profile menulist and disables the passwords row with its recorded limit', async () => {
    await open()
    await pick(menulists()[0]!, 'Firefox')
    expect(menulists()).toHaveLength(1)
    // Firefox has no addresses row at all: the kind is Chromium's, and no limit is recorded for it.
    const rows = kinds()
    expect(rows.map((r) => [r.kind, r.checked, r.disabled, r.text])).toEqual([
      ['bookmarks', true, false, 'Bookmarks'],
      ['history', true, false, 'Browsing history'],
      ['passwords', false, true, 'Saved passwords']
    ])
    // The recorded limit is the note under the rows – not a second line inside the disabled row,
    // where the check row's §9.30 .4 would leave it unreadable – in one ink: the disabled row
    // above names the kind, so no run-in label at full ink on a 69% line (§4).
    const notes = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="import-limit"]'))
    expect(notes.map((n) => n.textContent)).toEqual([FIREFOX_LIMIT])
    expect(notes[0]!.querySelector('.text-\\[var\\(--v2-text\\)\\]')).toBeNull()
    expect(submitButton().disabled).toBe(false)
  })

  it('a Firefox profile with a login store offers its passwords and asks for the primary password, sent with the run only when typed (ID-42)', async () => {
    const withLogins: ImportSource = {
      ...FIREFOX,
      kinds: ['bookmarks', 'history', 'passwords'],
      limits: {}
    }
    await open([CHROME_1, withLogins])
    const fieldBlock = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-testid="import-primary-password"]')
    // Chrome's passwords come from the keyring: no field for them.
    expect(fieldBlock()).toBeNull()

    await pick(menulists()[0]!, 'Firefox')
    expect(kinds().map((r) => [r.kind, r.checked, r.disabled])).toEqual([
      ['bookmarks', true, false],
      ['history', true, false],
      ['passwords', true, false]
    ])
    expect(document.querySelectorAll('[data-testid="import-limit"]')).toHaveLength(0)
    const block = fieldBlock()!
    expect(block.textContent).toContain('Firefox primary password')
    expect(block.textContent).toContain(
      'Leave this empty unless Firefox asks for a primary password before showing your saved passwords.'
    )
    const field = block.querySelector<HTMLInputElement>('input')!
    expect(field.type).toBe('password')
    expect(field.getAttribute('aria-describedby')).toBe(`${field.id}-hint`)
    expect(document.getElementById(`${field.id}-hint`)).not.toBeNull()

    // The field goes with the passwords box: unchecked, no password is asked for.
    const passwords = document.querySelector<HTMLInputElement>(
      '[data-import-kind="passwords"] input'
    )!
    act(() => {
      passwords.click()
    })
    expect(fieldBlock()).toBeNull()
    act(() => {
      passwords.click()
    })
    expect(fieldBlock()).not.toBeNull()

    // Left empty, the run goes without the argument (the engine's empty default).
    press(submitButton())
    expect(vi.mocked(cmd)).toHaveBeenLastCalledWith('import.run', {
      source: withLogins.id,
      kinds: ['bookmarks', 'history', 'passwords']
    })
    // `import.run` answered null (the form comes back), so the field can be typed into.
    await act(async () => {
      await Promise.resolve()
    })
    expect(panel().dataset.phase).toBe('form')
    const input = fieldBlock()!.querySelector<HTMLInputElement>('input')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'hunter2')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe('hunter2')
    // Enter in the field is the Import press; the typed password travels with the run.
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      )
    })
    expect(vi.mocked(cmd)).toHaveBeenLastCalledWith('import.run', {
      source: withLogins.id,
      kinds: ['bookmarks', 'history', 'passwords'],
      primaryPassword: 'hunter2'
    })
  })

  it('a typed primary password is one profile’s: a change of profile or browser drops it', async () => {
    const home: ImportSource = {
      ...FIREFOX,
      name: 'default-release',
      kinds: ['bookmarks', 'history', 'passwords'],
      limits: {}
    }
    const work: ImportSource = { ...home, id: 'firefox:efgh.work', name: 'work' }
    await open([CHROME_1, home, work])
    await pick(menulists()[0]!, 'Firefox')
    const input = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>('[data-testid="import-primary-password"] input')!
    const type = (value: string): void =>
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(input(), value)
        input().dispatchEvent(new Event('input', { bubbles: true }))
      })
    type('hunter2')
    expect(input().value).toBe('hunter2')

    // Another profile of the same browser: its store has its own primary password (or none).
    await pick(menulists()[1]!, 'work')
    expect(input().value).toBe('')
    press(submitButton())
    expect(vi.mocked(cmd)).toHaveBeenLastCalledWith('import.run', {
      source: work.id,
      kinds: ['bookmarks', 'history', 'passwords']
    })
    await act(async () => {
      await Promise.resolve()
    })

    // Away to another browser and back: the value typed for Firefox before does not return.
    type('hunter2')
    await pick(menulists()[0]!, 'Google Chrome')
    expect(document.querySelector('[data-testid="import-primary-password"]')).toBeNull()
    await pick(menulists()[0]!, 'Firefox')
    expect(input().value).toBe('')
  })

  it('the status line’s slot stands blank under the form, so the press of Import moves nothing (§9.30)', async () => {
    await open()
    // Present and empty in the form phase: the same 28 px box the busy line fills, a live region
    // that is read when its words arrive.
    const slot = document.querySelector<HTMLElement>('[data-testid="import-progress"]')!
    expect(slot).not.toBeNull()
    expect(slot.textContent).toBe('')
    expect(slot.getAttribute('role')).toBe('status')
    expect(slot.dataset.blank).toBe('')
    expect(slot.className).toContain('min-h-7')
    expect(slot.className).toContain('pt-2')
  })

  it('a running Firefox is the refusal line naming it, Import off; a running Chrome a notice with Import armed', async () => {
    await open([
      { ...CHROME_1, running: true },
      { ...FIREFOX, running: true }
    ])
    let line = document.querySelector<HTMLElement>('[data-testid="import-running"]')!
    expect(line.textContent).toBe(
      'Google Chrome is open. Zenium reads a copy of its data; if the import fails, close Google Chrome and try again.'
    )
    expect(line.className).toContain('--v2-warn')
    expect(submitButton().disabled).toBe(false)

    await pick(menulists()[0]!, 'Firefox')
    line = document.querySelector<HTMLElement>('[data-testid="import-running"]')!
    expect(line.textContent).toBe('Firefox is open. Close Firefox and try again.')
    expect(line.className).toContain('--v2-danger')
    expect(submitButton().disabled).toBe(true)
  })

  it('opens on the preselected source (the first-run offer’s pick, the pane’s file row)', async () => {
    vi.mocked(cmd).mockImplementation(async (name: string) =>
      name === 'import.sources' ? (SOURCES as never) : (null as never)
    )
    uiStore.set({ importDialog: { source: CHROME_2.id } })
    render(dialog())
    await act(async () => {
      await Promise.resolve()
    })
    expect(menulists()[1]!.textContent).toContain('Work')
    expect(panel().textContent).toContain('bennett@example.com')
    act(() => root!.unmount())
    mount?.remove()

    uiStore.set({ importDialog: { source: FILE_SOURCE.bookmarks } })
    render(dialog())
    await act(async () => {
      await Promise.resolve()
    })
    expect(menulists()).toHaveLength(1)
    expect(menulists()[0]!.textContent).toContain('Bookmarks HTML file')
    expect(kinds().map((r) => r.kind)).toEqual(['bookmarks'])
  })

  it('Import asks for the source and the checked kinds, goes busy, and shows the result Done dismisses', async () => {
    let finish: (p: ImportProgress) => void = () => undefined
    const running = new Promise<ImportProgress>((resolve) => {
      finish = resolve
    })
    vi.mocked(cmd).mockImplementation(async (name: string) => {
      if (name === 'import.sources') return SOURCES as never
      if (name === 'import.run') return running as never
      return null as never
    })
    uiStore.set({ importDialog: { source: null } })
    render(dialog())
    await act(async () => {
      await Promise.resolve()
    })

    // Unchecking history keeps the other three for the run.
    const history = document.querySelector<HTMLInputElement>('[data-import-kind="history"] input')!
    act(() => {
      history.click()
    })
    expect(kinds().map((r) => r.checked)).toEqual([true, false, true, true])

    press(submitButton())
    expect(vi.mocked(cmd)).toHaveBeenCalledWith('import.run', {
      source: CHROME_1.id,
      kinds: ['bookmarks', 'passwords', 'addresses']
    })
    // Busy from the press: the primary spins at full ink – busy is not disabled (§9.30) – Cancel
    // is off, the fields are read-only in place.
    expect(panel().dataset.phase).toBe('busy')
    expect(submitButton().getAttribute('aria-busy')).toBe('true')
    expect(submitButton().disabled).toBe(false)
    const cancel = Array.from(panel().querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel'
    )!
    expect(cancel.disabled).toBe(true)
    const runningState = progress({
      status: 'running',
      kinds: ['bookmarks', 'passwords'],
      current: 'passwords',
      results: { bookmarks: outcome({ imported: 12 }) },
      finishedAt: null
    })
    rerender(dialog(state({ import: runningState })))
    expect(menulists()[0]!.getAttribute('aria-readonly')).toBe('true')
    expect(document.querySelector('[data-testid="import-kinds"]')!.getAttribute('aria-busy')).toBe(
      'true'
    )
    const status = document.querySelector<HTMLElement>('[data-testid="import-progress"]')!
    expect(status.textContent).toBe('Importing saved passwords…')
    expect(status.dataset.blank).toBeUndefined()
    // Escape does not leave a working import.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(uiStore.get().importDialog).not.toBeNull()

    const done = progress({
      kinds: ['bookmarks', 'passwords', 'addresses'],
      results: {
        bookmarks: outcome({ imported: 12, duplicates: 3 }),
        passwords: outcome({ imported: 4, unreadable: 2 }),
        addresses: outcome({ imported: 3, duplicates: 1 })
      },
      folderId: 'folder-1'
    })
    finish(done)
    rerender(dialog(state({ import: done })))
    await act(async () => {
      await Promise.resolve()
    })
    expect(panel().dataset.phase).toBe('result')
    const result = document.querySelector<HTMLElement>('[data-testid="import-result"]')!
    expect(result.dataset.failed).toBeUndefined()
    expect(result.textContent).toContain(IMPORT_READY)
    expect(result.textContent).toContain('From Google Chrome (Person 1)')
    const rows = Array.from(result.querySelectorAll<HTMLElement>('li[data-import-kind]'))
    expect(rows.map((r) => r.dataset.importKind)).toEqual(['bookmarks', 'passwords', 'addresses'])
    expect(rows[0]!.textContent).toContain('12 bookmarks imported')
    expect(rows[0]!.textContent).toContain('3 already saved')
    expect(rows[1]!.textContent).toContain('4 passwords imported')
    expect(rows[1]!.textContent).toContain('2 could not be opened')
    // The Addresses row counts as its siblings do: the count line, then what was already saved.
    expect(rows[2]!.textContent).toContain('Addresses')
    expect(rows[2]!.textContent).toContain('3 addresses imported')
    expect(rows[2]!.textContent).toContain('1 already saved')
    // The headline takes the focus so the outcome is read.
    expect(document.activeElement?.textContent).toBe(IMPORT_READY)
    // Bookmarks came in and the bar is not always shown: Chrome's box, checked.
    const bar = document.querySelector<HTMLElement>('[data-testid="import-show-bar"] input')!
    expect((bar as HTMLInputElement).checked).toBe(true)
    // A folder was made: Show bookmarks beside Done.
    expect(document.querySelector('[data-testid="import-show-bookmarks"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="import-again"]')).toBeNull()

    press(document.querySelector('[data-testid="import-done"]')!)
    expect(vi.mocked(run)).toHaveBeenCalledWith('settings.update', { bookmarksBar: 'always' })
    expect(vi.mocked(run)).toHaveBeenCalledWith('import.dismiss', undefined)
    // The chassis closes on its spring; the store flag clears as the motion ends.
    await vi.waitFor(() => expect(uiStore.get().importDialog).toBeNull())
  })

  it('a failed run is the failure as headline, the limits as a note, Try again back to the form', async () => {
    const failed = progress({
      source: FIREFOX,
      kinds: ['bookmarks', 'history'],
      status: 'failed',
      error: 'Firefox is open. Close Firefox and try again.',
      results: {}
    })
    vi.mocked(cmd).mockImplementation(async (name: string) => {
      if (name === 'import.sources') return SOURCES as never
      if (name === 'import.run') return failed as never
      return null as never
    })
    uiStore.set({ importDialog: { source: FIREFOX.id } })
    render(dialog())
    await act(async () => {
      await Promise.resolve()
    })
    press(submitButton())
    rerender(dialog(state({ import: failed })))
    await act(async () => {
      await Promise.resolve()
    })
    const result = document.querySelector<HTMLElement>('[data-testid="import-result"]')!
    expect(result.dataset.failed).toBe('true')
    const headline = document.querySelector<HTMLElement>('[data-testid="import-result-headline"]')!
    expect(headline.textContent).toBe('Firefox is open. Close Firefox and try again.')
    expect(headline.className).toContain('--v2-danger')
    expect(result.textContent).toContain('From Firefox')
    // The kind the source cannot give is a row of the list's own anatomy: the kind's 15 label,
    // the limit as its 13 line, the aside glyph – not a smaller note under the rows.
    const note = document.querySelector<HTMLElement>('li[data-testid="import-limit"]')!
    expect(note.dataset.importKind).toBe('passwords')
    const [label, line] = Array.from(note.querySelectorAll<HTMLElement>('div > div'))
    expect(label!.textContent).toBe('Saved passwords')
    expect(label!.className).toContain('text-[15px]')
    expect(line!.textContent).toBe(FIREFOX_LIMIT)
    expect(line!.className).toContain('text-[13px]')
    expect(line!.className).toContain('--v2-text-deemphasized')
    // No bookmarks came in: no bar box, no Show bookmarks.
    expect(document.querySelector('[data-testid="import-show-bar"]')).toBeNull()
    expect(document.querySelector('[data-testid="import-show-bookmarks"]')).toBeNull()

    vi.mocked(run).mockClear()
    press(document.querySelector('[data-testid="import-again"]')!)
    expect(vi.mocked(run)).toHaveBeenCalledWith('import.dismiss', undefined)
    rerender(dialog(state({ import: null })))
    await act(async () => {
      await Promise.resolve()
    })
    expect(panel().dataset.phase).toBe('form')
    expect(menulists()[0]!.textContent).toContain('Firefox')
  })

  it('a run whose every kind failed is a failure: the headline names it in the danger ink over the kind’s reason, Try again offered (#259 ruling)', async () => {
    const noBookmarks = progress({
      source: HTML,
      kinds: ['bookmarks'],
      status: 'done',
      results: { bookmarks: outcome({ error: 'No bookmarks were found in that file.' }) }
    })
    vi.mocked(cmd).mockImplementation(async (name: string) => {
      if (name === 'import.sources') return SOURCES as never
      if (name === 'import.run') return noBookmarks as never
      return null as never
    })
    uiStore.set({ importDialog: { source: HTML.id } })
    render(dialog())
    await act(async () => {
      await Promise.resolve()
    })
    press(submitButton())
    rerender(dialog(state({ import: noBookmarks })))
    await act(async () => {
      await Promise.resolve()
    })
    const result = document.querySelector<HTMLElement>('[data-testid="import-result"]')!
    expect(result.dataset.failed).toBe('true')
    const headline = document.querySelector<HTMLElement>('[data-testid="import-result-headline"]')!
    expect(headline.textContent).toBe('Bookmarks could not be imported.')
    expect(headline.className).toContain('--v2-danger')
    // The row carries the reason in the same ink; the headline does not repeat it.
    const row = result.querySelector<HTMLElement>('li[data-import-kind="bookmarks"]')!
    const [label, line] = Array.from(row.querySelectorAll<HTMLElement>('div > div'))
    expect(label!.textContent).toBe('Bookmarks')
    expect(line!.textContent).toBe('No bookmarks were found in that file.')
    expect(line!.className).toContain('--v2-danger')
    expect(document.querySelector('[data-testid="import-again"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="import-show-bookmarks"]')).toBeNull()
  })

  it('a finished import left from before is dismissed as the dialog opens, and Cancel leaves the form', async () => {
    const stale = progress({ results: { bookmarks: outcome({ imported: 2 }) } })
    await open(SOURCES, state({ import: stale }))
    expect(vi.mocked(run)).toHaveBeenCalledWith('import.dismiss', undefined)
    // Not this dialog's run: the form, not a result.
    expect(panel().dataset.phase).toBe('form')
    const cancel = Array.from(panel().querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel'
    )!
    press(cancel)
    await vi.waitFor(() => expect(uiStore.get().importDialog).toBeNull())
  })
})
