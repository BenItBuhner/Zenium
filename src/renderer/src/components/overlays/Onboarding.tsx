import type { JSX } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Eye, Layers, PanelLeftClose, RefreshCw, Rss, Sparkles } from 'lucide-react'
import type { ColorScheme, ImportSource, UIState } from '@shared/types'
import { ONBOARDING_ESSENTIALS } from '@shared/defaults'
import { THEME_PRESETS, resolveTheme } from '@shared/theme'
import { formatBinding } from '@shared/shortcuts'
import { cmd, run } from '@renderer/lib/api'
import { useViewport } from '@renderer/lib/formFactor'
import { browserSources, listNames, sourceGroups } from '@renderer/lib/importData'
import { MOTION_POP_MS } from '@renderer/lib/motion/tokens'
import { openImportSurface, openSettings } from '@renderer/lib/pages'
import {
  isTouchOnly,
  tourFeatures,
  tourSteps,
  type TourFeature,
  type TourStep
} from '@renderer/lib/onboarding'
import { tourAsksSearchChoice } from '@renderer/lib/searchChoice'
import { activeTab } from '@renderer/lib/selectors'
import { cn } from '@renderer/lib/utils'
import { Button } from '../ui/button'
import { PhoneOnboarding } from './PhoneOnboarding'
import { SearchChoiceActions, SearchChoiceStep } from './SearchChoice'

const FEATURES: Record<TourFeature, { icon: typeof Layers; title: string; text: string }> = {
  spaces: {
    icon: Layers,
    title: 'Spaces',
    text: 'Separate tabs by project. Each Space has its own colours, pinned tabs and container.'
  },
  compact: {
    icon: PanelLeftClose,
    title: 'Compact Mode',
    text: 'Hide the sidebar and toolbar; they slide back in when you hover the edge.'
  },
  glance: {
    icon: Eye,
    title: 'Glance & Split View',
    text: 'Alt+click a link to peek at it, or put up to four tabs side by side.'
  },
  boosts: {
    icon: Sparkles,
    title: 'Boosts',
    text: 'Tint a site, swap its fonts, zap elements you never want to see, force dark mode.'
  },
  livefolders: {
    icon: Rss,
    title: 'Live Folders',
    text: 'Folders that fill themselves with your GitHub pull requests, issues or a feed.'
  },
  sync: {
    icon: RefreshCw,
    title: 'Sync',
    text: 'Keep Spaces, folders and pinned tabs identical on every computer, end-to-end encrypted.'
  }
}

/**
 * Runs `then` once the tour's overlay has left: its exit is a pop (`MOTION_POP_MS`), and what
 * the tour opens behind it – Settings, the import dialog – comes a frame after, never under it.
 */
function afterExit(then: () => void): void {
  setTimeout(() => requestAnimationFrame(then), MOTION_POP_MS)
}

/**
 * The first run. Phones get a short full-screen flow of their own; everything else gets the
 * tour mirroring Zen 1.22's onboarding – look, search engine, Chrome's import offer when another
 * browser's profile is on this computer (ID-23), Essentials, a tour of Spaces / Boosts / Live
 * Folders, sync where the host has it and the key shortcuts where there is a keyboard to press
 * them on.
 */
export function Onboarding({ state }: { state: UIState }): JSX.Element {
  const viewport = useViewport()
  if (viewport.formFactor === 'phone') return <PhoneOnboarding state={state} />
  return <DesktopOnboarding state={state} touchOnly={isTouchOnly(viewport)} />
}

function DesktopOnboarding({
  state,
  touchOnly
}: {
  state: UIState
  touchOnly: boolean
}): JSX.Element {
  const sync = state.capabilities.sync
  // Chrome's first-run offer: the browsers found on this computer, probed as the tour opens
  // (files alone are no offer). The step joins the tour once the probe answers.
  const [found, setFound] = useState<ImportSource[]>([])
  /** The user picked on the import step; until then the first browser found is the pick. */
  const pickedImport = useRef(false)
  useEffect(() => {
    let live = true
    void cmd('import.sources', undefined).then((sources) => {
      if (!live) return
      const browsersFound = browserSources(sources ?? [])
      setFound(browsersFound)
      // Someone setting Zenium up usually comes from the browser they use: offer it first.
      if (!pickedImport.current && browsersFound[0]) setImportFrom(browsersFound[0].id)
    })
    return () => {
      live = false
    }
  }, [])
  const browsers = useMemo(() => sourceGroups(found), [found])
  const importable = browsers.length > 0
  const steps = useMemo(
    () => tourSteps({ sync }, touchOnly, importable),
    [sync, touchOnly, importable]
  )
  const features = useMemo(() => tourFeatures({ sync }, touchOnly), [sync, touchOnly])
  const [step, setStep] = useState<TourStep>('welcome')
  /** The `ImportSource.id` picked on the import step; null is "Not now". */
  const [importFrom, setImportFrom] = useState<string | null>(null)
  const [scheme, setScheme] = useState<ColorScheme>('system')
  // In the EEA the search step is the choice screen (W6-2): nothing picked in advance, the
  // step's own "Set as default" / "Skip for now" in the footer, and the core told at once.
  // Elsewhere the step keeps its three tiles with the shipped default picked. Which step the
  // tour has is settled when the tour mounts: Set and Skip answer the choice in the state, and
  // Back after either returns to the answered choice step with its pick, not to the other form.
  const [choice] = useState(() => tourAsksSearchChoice(state))
  const [engine, setEngine] = useState<string | null>(choice ? null : 'google')
  const [picked, setPicked] = useState<string[]>([])
  const [presetIndex, setPresetIndex] = useState(0)
  const [setupSync, setSetupSync] = useState(false)
  const dark =
    scheme === 'dark' ||
    (scheme === 'system' &&
      (state.systemDark ?? window.matchMedia('(prefers-color-scheme: dark)').matches))
  const index = Math.max(0, steps.indexOf(step))
  const preview = useMemo(
    () => resolveTheme(THEME_PRESETS[presetIndex].theme, dark),
    [presetIndex, dark]
  )

  const choiceStep = choice && step === 'search'
  const next = (): void => setStep(steps[Math.min(steps.length - 1, index + 1)])
  // Skip never installs a pick (§9.39): a tile picked and then skipped is let go, so `finish()`
  // sends the profile's own engine and Back shows the step with nothing picked. After Set the
  // core holds the record and `engine` equals it, so `finish()` repeats what was recorded.
  const skipChoice = (): void => {
    setEngine(null)
    run('searchChoice.skip', undefined)
    next()
  }
  const chooseEngine = (): void => {
    if (engine === null) return
    run('searchChoice.choose', { engineId: engine })
    next()
  }
  // Escape on the choice step is "Skip for now", wherever the keyboard is.
  useEffect(() => {
    if (!choiceStep) return
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      skipChoice()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the handler reads the step's terms at the time
  }, [choiceStep, index])

  const finish = (): void => {
    run('space.update', {
      spaceId: state.activeSpaceId,
      patch: { theme: THEME_PRESETS[presetIndex].theme }
    })
    run('onboarding.complete', {
      // The choice step told the core its pick already (or skipped, keeping the default).
      searchEngineId: engine ?? state.settings.searchEngineId,
      colorScheme: scheme,
      essentials: picked
    })
    const wantsSync = sync && setupSync
    if (importFrom) {
      // Settings with the import dialog up on the picked browser; on Sync when both were asked
      // for, so the dialog's Done leaves the user where the second wish is met.
      const tabId = activeTab(state)?.id ?? null
      afterExit(() => void openImportSurface(tabId, importFrom, wantsSync ? 'sync' : 'import'))
    } else if (wantsSync) afterExit(() => openSettings('sync'))
  }

  const highlights = state.shortcuts.filter((s) =>
    [
      'zen-compact-mode-toggle',
      'key_newNavigatorTab',
      'zen-workspace-forward',
      'zen-split-view-vertical',
      'zen-toggle-pin-tab',
      'focusURLBar',
      'key_newNavigator',
      'key_privatebrowsing'
    ].includes(s.id)
  )

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center"
      style={{ background: preview.background }}
      data-testid="onboarding"
    >
      <div className="zen-texture" />
      <div className="zen-panel zen-animate-pop relative w-[640px] max-w-[calc(100%-32px)] p-8">
        <div className="mb-6 flex items-center gap-1.5">
          {steps.map((s, i) => (
            <span
              key={s}
              className={cn(
                'h-1 flex-1 rounded-full transition-colors',
                i <= index ? 'bg-[var(--zen-accent)]' : 'bg-[var(--zen-element-bg-active)]'
              )}
            />
          ))}
        </div>

        {step === 'welcome' && (
          <div className="flex flex-col gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">Welcome to Zenium</h1>
            <p className="text-[14px] leading-relaxed text-[var(--zen-muted)]">
              A calmer way to browse, now running on Chromium. Vertical tabs, Spaces, Essentials,
              Glance, Split View, Compact Mode, Boosts and Live Folders — synced across your devices
              if you like. Let&apos;s set things up in a minute.
            </p>
          </div>
        )}

        {step === 'look' && (
          <div className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold">Choose your look</h2>
            <div className="grid grid-cols-3 gap-2">
              {(['system', 'light', 'dark'] as ColorScheme[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={cn(
                    'zen-squircle h-10 rounded-xl border border-[var(--zen-border)] text-[13px] capitalize hover:bg-[var(--zen-element-bg)]',
                    scheme === s && 'ring-2 ring-[var(--zen-accent)]'
                  )}
                  onClick={() => setScheme(s)}
                >
                  {s === 'system' ? 'Follow system' : s}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-6 gap-2">
              {THEME_PRESETS.map((p, i) => (
                <button
                  key={p.name}
                  type="button"
                  title={p.name}
                  className={cn(
                    'zen-squircle h-14 rounded-xl ring-1 ring-black/10 transition-transform hover:scale-[1.03]',
                    presetIndex === i && 'ring-2 ring-[var(--zen-accent)]'
                  )}
                  style={{ background: resolveTheme(p.theme, dark).background }}
                  onClick={() => setPresetIndex(i)}
                />
              ))}
            </div>
            <p className="text-[12px] text-[var(--zen-muted)]">
              Every Space can have its own gradient — change it anytime from the palette button in
              the sidebar.
            </p>
          </div>
        )}

        {choiceStep && <SearchChoiceStep state={state} picked={engine} onPick={setEngine} />}

        {step === 'search' && !choice && (
          <div className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold">Pick a search engine</h2>
            <div className="grid grid-cols-3 gap-2">
              {state.searchEngines
                .filter((e) => ['google', 'duckduckgo', 'ecosia'].includes(e.id))
                .map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    className={cn(
                      'zen-squircle flex h-20 flex-col items-center justify-center gap-1 rounded-xl border border-[var(--zen-border)] hover:bg-[var(--zen-element-bg)]',
                      engine === e.id && 'ring-2 ring-[var(--zen-accent)]'
                    )}
                    onClick={() => setEngine(e.id)}
                  >
                    <span className="zen-squircle flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--zen-element-bg)] text-sm font-semibold">
                      {e.glyph}
                    </span>
                    <span className="text-[13px]">{e.name}</span>
                  </button>
                ))}
            </div>
            <p className="text-[12px] text-[var(--zen-muted)]">
              You can add more engines and keywords later in Settings → Search.
            </p>
          </div>
        )}

        {step === 'import' && (
          <div className="flex flex-col gap-4" data-testid="onboarding-import">
            <h2 className="text-xl font-semibold">Move in from your old browser</h2>
            <p className="text-[13px] leading-relaxed text-[var(--zen-muted)]">
              Zenium found {listNames(browsers.map((b) => b.label))} on this computer. Bring over
              your bookmarks, history, passwords, open tabs and Spaces, and stay signed in to your
              sites – you choose what comes over, and nothing in the other browser changes.
            </p>
            {/* One choice among the browsers and "Not now": a radio group (§9.14's image radio
                cards), not a set of toggles – each card says whether it is the one checked. */}
            <div
              className="grid grid-cols-2 gap-2"
              role="radiogroup"
              aria-label="Import from another browser"
            >
              {browsers.map((b) => {
                const first = b.profiles[0]!
                const on = importFrom !== null && b.profiles.some((p) => p.id === importFrom)
                const detail =
                  b.profiles.length > 1
                    ? `${b.profiles.length} profiles`
                    : (first.email ?? (first.running ? 'Open right now' : 'One profile'))
                return (
                  <button
                    key={b.key}
                    type="button"
                    role="radio"
                    className={cn(
                      'zen-squircle flex flex-col items-start gap-1 rounded-xl border border-[var(--zen-border)] p-3 text-left hover:bg-[var(--zen-element-bg)]',
                      on && 'bg-[var(--zen-element-bg-active)] ring-2 ring-[var(--zen-accent)]'
                    )}
                    aria-checked={on}
                    onClick={() => {
                      pickedImport.current = true
                      setImportFrom(first.id)
                    }}
                    data-import-browser={b.browser}
                  >
                    <span className="text-[13px] font-medium">Import from {b.label}</span>
                    <span className="text-[11.5px] text-[var(--zen-muted)]">{detail}</span>
                  </button>
                )
              })}
              <button
                type="button"
                role="radio"
                className={cn(
                  'zen-squircle flex flex-col items-start gap-1 rounded-xl border border-[var(--zen-border)] p-3 text-left hover:bg-[var(--zen-element-bg)]',
                  importFrom === null &&
                    'bg-[var(--zen-element-bg-active)] ring-2 ring-[var(--zen-accent)]'
                )}
                aria-checked={importFrom === null}
                onClick={() => {
                  pickedImport.current = true
                  setImportFrom(null)
                }}
                data-import-browser="none"
              >
                <span className="text-[13px] font-medium">Not now</span>
                <span className="text-[11.5px] text-[var(--zen-muted)]">
                  You can import later from Settings → Import.
                </span>
              </button>
            </div>
          </div>
        )}

        {step === 'essentials' && (
          <div className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold">Choose your Essentials</h2>
            <p className="text-[13px] text-[var(--zen-muted)]">
              Essentials sit at the top of every space. They stay unloaded until you click them.
            </p>
            <div className="grid grid-cols-4 gap-2">
              {ONBOARDING_ESSENTIALS.map((e) => {
                const on = picked.includes(e.url)
                return (
                  <button
                    key={e.url}
                    type="button"
                    className={cn(
                      'zen-squircle relative flex h-16 flex-col items-center justify-center gap-1 rounded-xl border border-[var(--zen-border)] text-[12.5px] hover:bg-[var(--zen-element-bg)]',
                      on && 'bg-[var(--zen-element-bg-active)] ring-2 ring-[var(--zen-accent)]'
                    )}
                    onClick={() =>
                      setPicked((p) => (on ? p.filter((u) => u !== e.url) : [...p, e.url]))
                    }
                  >
                    {on && (
                      <Check className="absolute right-1.5 top-1.5 h-3.5 w-3.5 text-[var(--zen-accent)]" />
                    )}
                    <span className="text-base font-semibold">{e.title.slice(0, 1)}</span>
                    <span>{e.title}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {step === 'features' && (
          <div className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold">What makes Zenium, Zenium</h2>
            <div className="grid grid-cols-2 gap-2">
              {features
                .map((id) => FEATURES[id])
                .map((f) => (
                  <div
                    key={f.title}
                    className="zen-squircle flex gap-3 rounded-xl border border-[var(--zen-border)] p-3"
                  >
                    <span className="zen-squircle flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--zen-element-bg)]">
                      <f.icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium">{f.title}</span>
                      <span className="block text-[11.5px] leading-snug text-[var(--zen-muted)]">
                        {f.text}
                      </span>
                    </span>
                  </div>
                ))}
            </div>
          </div>
        )}

        {step === 'sync' && (
          <div className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold">Sync your Spaces across devices</h2>
            <p className="text-[13px] leading-relaxed text-[var(--zen-muted)]">
              Point Zenium at a folder your cloud drive or Syncthing already keeps in sync, choose a
              passphrase, and your Spaces, folders, pinned tabs, Essentials, containers and settings
              follow you to every computer. Everything is encrypted before it leaves this device.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {[
                {
                  on: false,
                  title: 'Not now',
                  text: 'You can turn it on later in Settings → Sync.'
                },
                { on: true, title: 'Set up sync', text: 'Open the sync settings after this tour.' }
              ].map((o) => (
                <button
                  key={o.title}
                  type="button"
                  className={cn(
                    'zen-squircle flex flex-col items-start gap-1 rounded-xl border border-[var(--zen-border)] p-3 text-left hover:bg-[var(--zen-element-bg)]',
                    setupSync === o.on &&
                      'bg-[var(--zen-element-bg-active)] ring-2 ring-[var(--zen-accent)]'
                  )}
                  onClick={() => setSetupSync(o.on)}
                >
                  <span className="text-[13px] font-medium">{o.title}</span>
                  <span className="text-[11.5px] text-[var(--zen-muted)]">{o.text}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {step === 'shortcuts' && (
          <div className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold">A few shortcuts to know</h2>
            <div className="grid grid-cols-2 gap-2">
              {highlights.map((s) => (
                <div
                  key={s.id}
                  className="zen-squircle flex items-center justify-between rounded-xl border border-[var(--zen-border)] px-3 py-2 text-[13px]"
                >
                  <span>{s.label}</span>
                  <kbd className="zen-kbd">{formatBinding(s.binding, state.platform)}</kbd>
                </div>
              ))}
              <div className="zen-squircle flex items-center justify-between rounded-xl border border-[var(--zen-border)] px-3 py-2 text-[13px]">
                <span>Glance a link</span>
                <kbd className="zen-kbd">Alt + Click</kbd>
              </div>
              <div className="zen-squircle flex items-center justify-between rounded-xl border border-[var(--zen-border)] px-3 py-2 text-[13px]">
                <span>Split with a tab</span>
                <kbd className="zen-kbd">Alt + Click tab</kbd>
              </div>
            </div>
            <p className="text-[12px] text-[var(--zen-muted)]">
              All shortcuts can be changed in Settings → Keyboard Shortcuts.
            </p>
          </div>
        )}

        <div className="mt-8 flex items-center justify-between">
          <Button
            variant="ghost"
            onClick={() => setStep(steps[Math.max(0, index - 1)])}
            disabled={index === 0}
          >
            Back
          </Button>
          {choiceStep ? (
            // The choice step's own verbs (W6-2): no Skip tour past it, no Continue without a
            // pick – Set as default goes on, Skip for now goes on with nothing recorded.
            <SearchChoiceActions picked={engine} onSkip={skipChoice} onChoose={chooseEngine} />
          ) : (
            <div className="flex items-center gap-2">
              {index > 0 && index < steps.length - 1 && (
                <Button variant="ghost" onClick={finish}>
                  Skip tour
                </Button>
              )}
              {index < steps.length - 1 ? (
                <Button onClick={() => setStep(steps[index + 1])}>Continue</Button>
              ) : (
                <Button onClick={finish}>Start browsing</Button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
