import type { JSX, RefObject } from 'react'
import { useEffect, useRef, useState } from 'react'
import { MonitorSmartphone, Plus, X } from 'lucide-react'
import type { Rect, SidePanelInfo, SplitGroup, UIState } from '@shared/types'
import { BLANK_URL } from '@shared/url'
import { cmd, run } from '@renderer/lib/api'
import { devtoolsDockOf, devtoolsDockedInFrame } from '@renderer/lib/contentRadius'
import { coverPrimed, hideFollowsCover } from '@renderer/lib/cover'
import { fakeboxHoldsChrome, fakeboxMorphStore } from '@renderer/lib/fakeboxMorph'
import { useViewport } from '@renderer/lib/formFactor'
import { SPLIT_GAP, SPLIT_GAP_TOUCH, splitPaneRects } from '@renderer/lib/layout'
import { MOTION_POP_MS } from '@renderer/lib/motion/tokens'
import { bandSeatStore } from '@renderer/lib/pageBand'
import { isPageTab } from '@renderer/lib/pages'
import { isPdfViewerTab } from '@renderer/lib/pdfViewer'
import { usePrivateCoverUp } from '@renderer/lib/privateLock'
import { closeQuitHoldCover, openQuitHoldCover } from '@renderer/lib/quitHoldCover'
import { holdCoversPage, pageCanPaint } from '@renderer/lib/quitHoldRoute'
import { readerCrossingOf, readerCrossingStore } from '@renderer/lib/readerTransition'
import { activeTab, isEmptySplitPane, isForeignTab } from '@renderer/lib/selectors'
import { useChord } from '@renderer/lib/shortcuts'
import { useRecedeSurface } from '@renderer/hooks/useRecedeSurface'
import { barStateOf } from '@renderer/lib/translate'
import {
  captureActiveTab,
  closeFindBar,
  closeZoom,
  menuAloneOverContent,
  panelAloneOverContent,
  uiStore,
  type UiState
} from '@renderer/lib/ui'
import { extensionChromeAloneOverContent } from '@renderer/lib/extensions/scrim'
import { cn } from '@renderer/lib/utils'
import { dropStore } from '@renderer/lib/drag'
import { newTabGrowStore } from '@renderer/lib/newtab'
import { PickerStrip } from '../autofill/PickerStrip'
import { Urlbar } from '../urlbar/Urlbar'
import { NewTabPage } from '../newtab/NewTabPage'
import { OverlayHost } from '../overlays/OverlayHost'
import { QuitHoldNotice } from '../overlays/QuitHold'
import { InternalPageHost } from '../pages/InternalPageHost'
import { PdfViewerBar } from '../pdf/PdfViewerBar'
import { PrivateLockCover } from '../phone/PrivateLockCover'
import { TranslateBar } from '../translate/TranslateBar'
import { CoverImage } from './CoverImage'
import { EmptyPane } from './EmptyPane'
import { FindBar } from './FindBar'
import { GlanceFrame } from './GlanceFrame'
import { HistoryNavBubble } from './HistoryNavBubble'
import { LoadProgress } from './LoadProgress'
import { PageBandHost } from './PageBandHost'
import { PageBandLayer } from './PageBandLayer'
import { PullIndicator } from './PullIndicator'
import { ReadAloudPanel } from './ReadAloudPanel'
import { ReaderCrossing } from './ReaderCrossing'
import { SplitChrome } from './SplitChrome'
import { useLayoutReporter } from './useLayoutReporter'
import { ZoomSheet } from './ZoomSheet'

interface Props {
  state: UIState
  ui: UiState
  /**
   * Whether the open URL bar is drawn in this frame (the desktop layouts: floating in the page's
   * area, or attached across its top). The phone and the tablet shells draw it themselves – the
   * phone in its bar band, the tablet as its toolbar pill's popup – and pass false.
   */
  hostsUrlbar?: boolean
}

/**
 * The area where tab views live. Everything rendered here is chrome that shows *around* or
 * *instead of* the web content (split gutters, glance frame, URL bar, panels, empty state).
 */
export function ContentArea({ state, ui, hostsUrlbar = true }: Props): JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null)
  const sidePanelRef = useRef<HTMLDivElement>(null)
  // The frame recedes under a phone sheet (main.css reads `--zen-recede` on it, §11.1).
  const frameRef = useRef<HTMLDivElement>(null)
  useRecedeSurface(frameRef)
  const tab = activeTab(state)
  const group = tab?.splitGroupId ? (state.splitGroups[tab.splitGroupId] ?? null) : null
  // A developer toolbox docked in the frame's box on a page the window shows (§9.29), and where
  // the tab in front keeps its own – the side its page's picture is anchored to under a cover.
  const toolboxDocked = devtoolsDockedInFrame(state)
  const toolboxDock = tab ? devtoolsDockOf(state, tab.id) : null
  // With a toolbox docked in the frame the host's picture of the page is the page's part of the
  // box alone – the toolbox is not in its `capturePage` – so it is drawn at its own size in the
  // page's corner (the toolbox at the right or the bottom: the top-left; at the left: the
  // top-right), never scaled up over the whole box; the toolbox's own picture lies under it.
  const coverFit =
    toolboxDocked && !group
      ? toolboxDock === 'left'
        ? 'object-contain object-right-top'
        : 'object-contain object-left-top'
      : 'object-cover object-top'
  // The toolbox's own picture is anchored to the band's side of the box – the bottom for a
  // bottom dock, the right or the left edge for a side dock – so the host's cut of the frontend
  // to the band (its width the box's for a bottom dock, its height the box's for a side dock,
  // `object-contain` at scale 1) lands where the band is, and a picture of the whole box, which
  // the host hands over before the frontend has said where its hole is, fills the box the same.
  const toolboxFit =
    toolboxDock === 'bottom'
      ? 'object-contain object-left-bottom'
      : toolboxDock === 'right'
        ? 'object-contain object-right-top'
        : 'object-contain object-left-top'
  const glanceActive = ui.glanceActive
  const glanceTabId = state.glance?.tabId ?? null
  const glanceParentId = state.glance?.parentTabId ?? null

  // Glance: freeze the parent behind a snapshot, animate the card in, then show the view.
  useEffect(() => {
    if (!glanceTabId) {
      uiStore.set({ glanceActive: false, glanceReady: false })
      return
    }
    let cancelled = false
    void captureActiveTab(glanceParentId).then(() => {
      if (cancelled) return
      uiStore.set({ glanceActive: true })
      // The card's pop (`zen-animate-pop`) and a two-frame margin, then the view shows.
      setTimeout(() => {
        if (!cancelled) uiStore.set({ glanceReady: true })
      }, MOTION_POP_MS + 30)
    })
    return () => {
      cancelled = true
    }
  }, [glanceTabId, glanceParentId])

  const { area, contentHidden } = useLayoutReporter(
    viewportRef,
    frameRef,
    sidePanelRef,
    state,
    ui,
    glanceActive
  )
  // The page-edge band's seat (motion spec §3.4, `lib/pageBand.ts`): the page's rect is the
  // viewport's less the band's seated height at its top – the reporter lays the views out under
  // it, and the frame's own chrome over the page (the split gutters, the glance frame, the
  // floating URL bar, the page's picture) keeps to the same rect. 0 wherever no band stands.
  const seat = Math.min(
    bandSeatStore.use((s) => s.seat),
    area?.height ?? 0
  )
  const local: Rect | null = area
    ? { x: 0, y: seat, width: area.width, height: area.height - seat }
    : null
  // The phone shell draws the URL bar itself: its field sits in the bar band outside this frame.
  const { formFactor, coarse } = useViewport()
  const phone = formFactor === 'phone'
  const tablet = formFactor === 'tablet'
  // The reader crossing (MOT-36, `lib/readerTransition.ts`): the phone's way into Reader View
  // and out, the page's picture under the reader's surface while the core crosses. The store
  // is set only where the crossing runs (the phone on the Android chassis); the layer is the
  // phone's, and the frame's load bar stays in view over it as the crossing's sign of life.
  const crossing = readerCrossingStore.use((s) => readerCrossingOf(s, tab?.id))
  const crossingHere = phone && crossing !== null
  // The empty panes of the split on screen (split-04): the chrome draws each where its blank
  // tab's view would be – the field, the "Choose a tab" button – and the URL bar opened for one
  // floats in that pane's box rather than over the frame.
  const emptyPanes =
    group && local && !contentHidden && !glanceActive
      ? splitPaneRects(local, group, coarse ? SPLIT_GAP_TOUCH : SPLIT_GAP).filter((p) =>
          isEmptySplitPane(state, p.tabId)
        )
      : []
  const urlbarArea =
    (ui.urlbar.pane ? emptyPanes.find((p) => p.tabId === ui.urlbar.tabId)?.rect : undefined) ??
    local
  // The phone's gesture stage draws its own cards where the page was; nothing to dim behind it.
  // Its URL bar covers the frame completely, so there is nothing to dim behind that either.
  const staged = ui.stageActive && !overlayCoversContentBesidesStage(ui)
  const foreign = isForeignTab(state, tab?.id)
  // The page-edge band's host is the desktop's: Android lays its band over the WebView itself.
  // "Make Zenium your default browser" and "Restore pages?" stood above the page as strips
  // inside the frame (`DefaultBrowserBanner.tsx`, `CrashRestoreBanner.tsx`), the layout
  // reporter's viewport shrinking by their height, until W8-M2 and W8-M3 retired them to the
  // band (`PageBandHost`, motion spec §3.4): the one prompt about the page at the frame's top
  // edge, in the page's surface, the page travelling down to make room.
  const pageBand = !phone && state.platform !== 'android'
  // The layer a page the chrome draws itself rides on under the band (`PageBandLayer`, §3.4,
  // §10): on the desktop with the band's host, on the page's seat and offset; on Android too,
  // where the band's host (`lib/band/androidHost.ts`) writes the chrome page's own pair for
  // such a page in place of the WebView's translation – a chrome page and the phone's new tab
  // page have no view under them for the pull channel to move (the Design Lead's (B) on #735's
  // question (8)), and that pair is the layer's alone, never the layout report's.
  const chromePageBand = pageBand || state.platform === 'android'
  // The phone draws a new tab page in the frame where the blank page would be (the desktop
  // keeps Zen's bare frame). Its view is never placed there – see `useLayoutReporter`.
  const newTabPage = phone && tab !== null && tab.url === BLANK_URL && !foreign
  // The grow surface is a stage layer too, but the page it reveals must be painted under it: the
  // surface fades on its own progress and the page shows through (NewTabGrowLayer).
  const growing = newTabGrowStore.use((s) => s.phase !== 'idle')
  // The page's field on its way to or from the omnibox (NTP-02, lib/fakeboxMorph.ts): the page
  // stays painted under the arriving sheet, fading on the morph's value, until the field lands.
  const morph = fakeboxMorphStore.use()
  const morphHolds = tab !== null && morph.tabId === tab.id && fakeboxHoldsChrome(morph)
  // An internal page (Settings) is chrome like the new tab page: neither has a view to snapshot,
  // and both stay drawn under a sheet's own scrim, so nothing dims them from here.
  const pageTab = isPageTab(tab)
  // The lock cover over a locked private tab (INC-05): it paints the tab's own picture, blurred,
  // under its veil, so the plain snapshot stands aside; the gesture stage and the phone's
  // omnibox cover the frame whole and take it over as they take the snapshot over.
  const lockCover =
    usePrivateCoverUp(state) && tab !== null && !staged && !(phone && ui.urlbar.open)
  // Where the chrome lies under the page views, a capture of the active page is mounted the
  // moment it exists, whether or not anything covers the page yet: under the live page nothing
  // of it shows, and it is painted by the time a sheet asks for the page to go (`coverPrimed`,
  // lib/cover.ts) – the capture `prepareMenu` takes as the finger lands on the menu button.
  const primed = ui.snapshot !== null && coverPrimed(state.platform, ui.snapshotTabId, tab?.id)
  // The split the pictured tab stands in, laid out in the picture's own box (the frame under
  // the band's seat): its panes are drawn where their views were, with their headers.
  const snapshotTab = ui.snapshotTabId ? state.tabs[ui.snapshotTabId] : undefined
  const snapshotGroup = snapshotTab?.splitGroupId
    ? (state.splitGroups[snapshotTab.splitGroupId] ?? null)
    : null
  const snapshotPanes =
    snapshotGroup && local
      ? splitPaneRects(
          { x: 0, y: 0, width: local.width, height: local.height },
          snapshotGroup,
          coarse ? SPLIT_GAP_TOUCH : SPLIT_GAP
        )
      : null
  const showSnapshot =
    (contentHidden || glanceActive || primed) &&
    Boolean(tab) &&
    !pageTab &&
    !staged &&
    !(phone && ui.urlbar.open) &&
    !newTabPage &&
    !lockCover
  // "Hold ⌘Q to quit" (session-08): over a live page the page script paints the notice itself
  // (`shared/quitHoldPanel`; the view lies over the chrome, and hiding it would drop the key up
  // the hold waits for), so the chrome draws its own copy only where no live page is in the
  // frame – a chrome page, the empty frame, a page under its cover (the URL bar, a menu, a
  // dialog), a page shown in another window, the phone's new tab page or its gesture stage –
  // or where the page cannot paint: its renderer gone or hung (`lib/quitHoldRoute.ts`).
  const pageLive =
    tab !== null &&
    !pageTab &&
    !foreign &&
    !newTabPage &&
    !staged &&
    !contentHidden &&
    pageCanPaint(tab)
  // A hold over a HUNG page (C4 after the prompt's Wait): the twin is drawn, but the view over
  // the chrome keeps the hung renderer's last frame painted above it – so the view gives way to
  // its picture for the hold, as under the "Page unresponsive" prompt, and comes back with the
  // hold's cancel or end (`lib/quitHoldCover.ts`). A page shown in another window has no view
  // here to give way; a chrome page has no renderer to hang.
  const holdCoverTabId =
    tab !== null && !pageTab && !foreign && holdCoversPage(state.window.quitHold, tab)
      ? tab.id
      : null
  useEffect(() => {
    if (!holdCoverTabId) return
    void openQuitHoldCover(holdCoverTabId)
    return () => closeQuitHoldCover()
  }, [holdCoverTabId])
  const dropKey = dropStore.use((s) => s.key)
  const dropOverPage = dropStore.use((s) => s.page)
  // The translate bar shares the frame with the live page, under the strips and directly above
  // the page; chrome that stands in for the page (panels, the gesture stage) takes the whole frame.
  const translateBar = barStateOf(state, tab?.id)
  const showTranslateBar =
    translateBar !== null && !foreign && ui.overlay === 'none' && !ui.stageActive

  // The load bar is the phone's (and Android's at any width); the desktop program has not adopted
  // it yet, so Electron's wide layout renders the frame alone as it did.
  const loadBar = phone || state.platform === 'android'

  // The inline PDF viewer's bar (CT-02) docks where the find bar and the zoom sheet do, one of
  // the three at a time: the find bar over a viewer tab searches the document itself and takes
  // the slot over while it is up; a page shown in another window has no controls here.
  const pdfBar =
    state.capabilities.pdfViewer &&
    tab !== null &&
    !foreign &&
    !ui.findOpen &&
    !ui.zoomTabId &&
    isPdfViewerTab(state, tab.id)

  // Read aloud's player is the fourth docked panel (§9.32: one in the slot at a time). A session
  // starting takes the slot – the find bar and the zoom sheet give it up, as they do for each
  // other – and a find or zoom opened while it reads takes the slot back for its stay: the
  // panel hides, the session goes on (the OS controls still carry it), and it returns when they
  // close. The PDF viewer's bar keeps the slot on its tab (a document there is the viewer's,
  // not an article). The panel is the session's tab's: another tab in front shows no player.
  // One component on every host, in the frame's shape on each (§9.32): inside the frame on the
  // hairline on a desktop, a second card under the frame on the phone.
  const readAloud = state.readAloud
  const readAloudTabId = readAloud?.tabId ?? null
  useEffect(() => {
    if (!readAloudTabId) return
    const current = uiStore.get()
    if (current.findOpen) closeFindBar()
    if (current.zoomTabId) closeZoom()
  }, [readAloudTabId])
  const readAloudDocked =
    readAloud !== null &&
    tab !== null &&
    readAloud.tabId === tab.id &&
    !foreign &&
    !ui.findOpen &&
    ui.zoomTabId === null &&
    !pdfBar

  // Overlays are hosted beside the frame, not inside it: on phones the frame recedes (scales to
  // .97) under a sheet, and a sheet mounted within it would shrink with the page – its 44 px
  // targets measured 42.7. The wrapper has the frame's box and no transform of its own.
  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div
        ref={frameRef}
        className="zen-content-frame relative flex h-full min-h-0 flex-col overflow-hidden"
        data-staged={staged || undefined}
        // A phone panel takes the whole frame (OverlayShell): what it covers – a chrome page's
        // own rows and headings, the find bar – leaves the accessibility tree with it (§9.22:
        // nothing focusable is left behind; A11Y-01: TalkBack's order is the visual order).
        inert={phone && ui.overlay !== 'none' ? true : undefined}
      >
        {showTranslateBar && <TranslateBar state={state} tab={translateBar} />}
        <div className="flex min-h-0 flex-1 flex-row">
          {/* A tab dragged onto the page (past the split zones at its edges) tears off into a new window. */}
          <div ref={viewportRef} className="relative min-h-0 flex-1 overflow-hidden" data-tear-zone>
            {/* The page-edge band at the frame's top edge (§3.4); the page's rect under it is `local`. */}
            {pageBand && <PageBandHost state={state} ui={ui} />}
            {state.capabilities.pullToRefresh && <PullIndicator />}
            {/* Idle it draws nothing; only a touch host in 3-button navigation mode ever starts it (GN-04). */}
            <HistoryNavBubble />
            {!tab && !ui.urlbar.open && ui.overlay === 'none' && !staged && <EmptyState />}
            {tab &&
              pageTab &&
              // A chrome page has no view for the core to move under the band: where the band
              // is hosted it rides on the band's seat and offset as the views do (§3.4, §10).
              (chromePageBand ? (
                <PageBandLayer source={pageBand ? 'page' : 'chrome-page'}>
                  <InternalPageHost state={state} tab={tab} hidden={staged} />
                </PageBandLayer>
              ) : (
                <InternalPageHost state={state} tab={tab} hidden={staged} />
              ))}
            {newTabPage &&
              // Kept mounted under the omnibox and the gesture stage (which draws its own cards),
              // just not painted, so the page is there the moment they leave. Drawn by the chrome
              // over `zen://blank`, it rides on the band's layer as a chrome page does (Android).
              (chromePageBand ? (
                <PageBandLayer source={pageBand ? 'page' : 'chrome-page'}>
                  <NewTabPage
                    state={state}
                    tab={tab}
                    hidden={(ui.urlbar.open && !morphHolds) || (staged && !growing)}
                  />
                </PageBandLayer>
              ) : (
                <NewTabPage
                  state={state}
                  tab={tab}
                  hidden={(ui.urlbar.open && !morphHolds) || (staged && !growing)}
                />
              ))}
            {tab && foreign && !contentHidden && !glanceActive && (
              <ForeignTabPreview tabId={tab.id} />
            )}
            {showSnapshot && (
              // The page's picture stands where the page is laid out: under the band's seat.
              <div className="absolute inset-0" style={seat ? { top: seat } : undefined}>
                {ui.snapshot &&
                ui.snapshotTabId &&
                ui.snapshotTabId === (glanceActive ? glanceParentId : tab?.id) ? (
                  <>
                    {/*
                     * The toolbox docked in the box (§9.29), from the host's capture of its
                     * frontend – cut to the toolbox's band once the frontend has said where the
                     * page's hole is, the whole box with its seam before – laid under the page's
                     * picture, which covers the page's hole in it: a menu over a docked toolbox
                     * leaves the toolbox in view rather than the frame's ground. Anchored to the
                     * band's side (toolboxFit) so either cut lands where the band is. Not a
                     * tracked cover: the page view waits for the page's picture alone, so the
                     * hole is never bare for a frame while this decodes.
                     */}
                    {ui.toolboxSnapshot && toolboxDocked && !group ? (
                      <img
                        data-testid="toolbox-cover"
                        src={ui.toolboxSnapshot}
                        alt=""
                        decoding="sync"
                        draggable={false}
                        className={cn('absolute inset-0 h-full w-full', toolboxFit)}
                      />
                    ) : null}
                    {snapshotPanes
                      ? // A split stands whole under a cover: every pane's picture in its own
                        // box, where its view was, never the active pane's stretched over all.
                        snapshotPanes.map((pane) => {
                          const box = {
                            left: pane.rect.x,
                            top: pane.rect.y,
                            width: pane.rect.width,
                            height: pane.rect.height
                          }
                          if (pane.tabId === ui.snapshotTabId)
                            return (
                              <CoverImage
                                key={pane.tabId}
                                tabId={pane.tabId}
                                src={ui.snapshot!}
                                cover={hideFollowsCover()}
                                className="absolute rounded-[var(--zen-radius-inner,6px)] object-cover object-left-top"
                                style={box}
                              />
                            )
                          const picture = ui.splitSnapshots[pane.tabId]
                          return picture ? (
                            <img
                              key={pane.tabId}
                              src={picture}
                              alt=""
                              decoding="sync"
                              draggable={false}
                              data-split-pane-cover={pane.tabId}
                              className="absolute rounded-[var(--zen-radius-inner,6px)] object-cover object-left-top"
                              style={box}
                            />
                          ) : null
                        })
                      : null}
                    {snapshotPanes && snapshotGroup && local ? (
                      // The panes' headers as they stood – still, under the cover.
                      <div
                        className="pointer-events-none absolute inset-0"
                        inert
                        data-split-cover-chrome
                      >
                        <SplitChrome
                          state={state}
                          group={snapshotGroup}
                          area={{ x: 0, y: 0, width: local.width, height: local.height }}
                          activeTabId={ui.snapshotTabId}
                        />
                      </div>
                    ) : null}
                    {snapshotPanes ? null : (
                      <CoverImage
                        tabId={ui.snapshotTabId}
                        src={ui.snapshot}
                        // The page is swapped for this picture on every host: the view goes only
                        // once the picture is painted (see lib/cover.ts, `hideFollowsCover`).
                        cover={hideFollowsCover()}
                        // Positioned, so it paints over the toolbox's picture before it in order.
                        className={cn('relative h-full w-full', coverFit)}
                      />
                    )}
                  </>
                ) : null}
                {/*
                 * Desktop and tablet: the capture is dimmed under the URL bar and the overlays.
                 * Panels draw no scrim: a bar panel, the star bubble, the puzzle panel, a local
                 * menu or the popup frame leaves the capture undimmed; an extension prompt's
                 * scrim is the frame dialog host's (the sheet's on a phone). On a phone the
                 * capture is drawn plain: the sheet's scrim, fading with the sheet's own progress
                 * over the receded frame, is the one dim layer (design language v2 draft §11.5)
                 * – a second, timed fade here was seen stacking with it. A tab drag dims the
                 * page only while the pointer is over it, with the split targets (split-12,
                 * BUG-011): a plain reorder in the strip leaves the page looking as it was.
                 * The tablet's core menus are popovers too (v2 §9.36, `TabletMenu`): no dim
                 * under them either. Web capture draws the frame's §9.5 scrim itself, with
                 * the marquee cut out of it (`CaptureOverlay`): no dim under it, or the
                 * cut-out would show the page dimmed. A frame dialog – a window prompt, a
                 * folder's delete prompt, the print preview, any dialog the frame host
                 * places over a web page – holds the page under its picture
                 * (`holdFrameDialogCover`, from its open to the end of its way out), and the
                 * host's §9.5 scrim is the ONE dim over that picture (#294: `.zen-frame-scrim`
                 * at .45 / .55); this layer under it as well read 96 where the scrim alone
                 * reads 144 (pr-392 A2). The security prompt and the leak warning said the same
                 * by their own flags (`panelAloneOverContent`); the cover says it for every one.
                 */}
                {!phone &&
                  !ui.capture &&
                  ui.frameDialogCover === 0 &&
                  !panelAloneOverContent(ui) &&
                  !extensionChromeAloneOverContent(ui) &&
                  !(tablet && menuAloneOverContent(ui)) && (
                    <div
                      data-testid="content-dim"
                      className={cn(
                        'absolute inset-0 bg-black/35 transition-opacity',
                        ui.drag && 'bg-black/20',
                        ui.drag && !dropOverPage && 'opacity-0'
                      )}
                    />
                  )}
              </div>
            )}
            {crossingHere && crossing && <ReaderCrossing crossing={crossing} fit={coverFit} />}
            {tab && !pageTab && (
              // Always mounted so a cover the lock released under lifts before it goes; it draws
              // nothing while not asked for. Over the phone's new tab page (chrome, no view to
              // picture) the veil's backdrop blur does the covering.
              <PrivateLockCover shown={lockCover} tab={newTabPage ? null : tab} />
            )}
            {group && local && !contentHidden && !glanceActive && (
              <SplitChrome state={state} group={group} area={local} activeTabId={tab?.id ?? null} />
            )}
            {group &&
              area &&
              emptyPanes.map((p) => (
                <EmptyPane
                  key={p.tabId}
                  state={state}
                  ui={ui}
                  tabId={p.tabId}
                  groupId={group.id}
                  rect={p.rect}
                  viewport={area}
                />
              ))}
            {/* The split targets show once the pointer is over the page, not as the drag starts (split-12). */}
            {ui.drag && dropOverPage && local && tab && (
              <SplitDropZones
                dropKey={dropKey}
                group={group}
                area={local}
                draggedTabId={ui.drag.tabId}
                edges={state.settings.splitEdgeZones}
              />
            )}
            {glanceActive && state.glance && local && (
              <GlanceFrame
                state={state}
                glance={state.glance}
                area={local}
                ready={ui.glanceReady}
              />
            )}
            {ui.urlbar.open && local && !phone && hostsUrlbar && (
              <Urlbar
                key={`${ui.urlbar.mode}-${ui.urlbar.tabId ?? 'new'}`}
                state={state}
                urlbar={ui.urlbar}
                area={urlbarArea}
              />
            )}
          </div>
          {state.sidePanel && !phone && (
            <SidePanelStrip panel={state.sidePanel} bodyRef={sidePanelRef} />
          )}
        </div>
        {ui.findOpen && ui.findTabId && state.tabs[ui.findTabId] && (
          <FindBar state={state} tabId={ui.findTabId} ui={ui} docked="content" />
        )}
        {ui.zoomTabId && state.capabilities.pageControls && (
          <ZoomSheet state={state} tabId={ui.zoomTabId} />
        )}
        {pdfBar && tab && <PdfViewerBar key={tab.id} state={state} tabId={tab.id} />}
        {readAloudDocked && <ReadAloudPanel session={readAloud} />}
        {/* The autofill picker of a host without a popup surface docks here, above the keyboard. */}
        <PickerStrip state={state} />
      </div>
      {/* The bar is the frame's edge: it recedes with the frame, and overlays cover both. */}
      {loadBar && (
        <LoadProgress
          tab={tab}
          hidden={(contentHidden && !crossingHere) || glanceActive || foreign}
        />
      )}
      {ui.overlay !== 'none' && <OverlayHost state={state} ui={ui} />}
      {/* Above the frame's overlays and dialogs, as the page-drawn one stands over the page. */}
      <QuitHoldNotice hold={state.window.quitHold} show={!pageLive} />
    </div>
  )
}

/**
 * The extension side panel's strip (`chrome.sidePanel`): the panel's own page is a host view
 * placed over the body by the layout reporter; the strip reserves the room beside the page and
 * carries the extension's name and a close button. Plain and functional; its design pass is
 * deferred with the styling hold.
 */
function SidePanelStrip({
  panel,
  bodyRef
}: {
  panel: SidePanelInfo
  bodyRef: RefObject<HTMLDivElement | null>
}): JSX.Element {
  return (
    <section
      className="flex w-[360px] shrink-0 flex-col border-l border-[var(--zen-border)] bg-[var(--zen-bg)]"
      aria-label={`${panel.name} side panel`}
      // The side panel pane of the F6 rotation (lib/panes.ts): the strip's controls are what
      // the chrome can focus; the panel's own page is a host view.
      data-pane="sidepanel"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 px-3 text-[13px]">
        {panel.icon && <img src={panel.icon} alt="" className="h-4 w-4" draggable={false} />}
        <span className="min-w-0 flex-1 truncate font-medium">{panel.name}</span>
        <button
          type="button"
          className="flex h-6 w-6 items-center justify-center rounded text-[var(--zen-muted)] hover:bg-[var(--zen-element-bg-hover)] hover:text-[var(--zen-fg)]"
          title="Close side panel"
          onClick={() => run('extension.closeSidePanel', undefined)}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div ref={bodyRef} className="min-h-0 flex-1" />
    </section>
  )
}

/**
 * Chrome that takes the content area over from the gesture stage (URL bar, panels, a tab drag).
 * The phone's Spaces drawer and the menu sheets are not counted: they open over the overview,
 * which keeps the stage – and the snapshot must not show through the grid behind them.
 */
function overlayCoversContentBesidesStage(ui: UiState): boolean {
  return (
    ui.overlay !== 'none' ||
    ui.urlbar.open ||
    ui.drag !== null ||
    ui.siteInfoOpen ||
    ui.blockedPopupsPanel !== null ||
    ui.securityPromptOpen ||
    ui.credentialLeakOpen ||
    ui.permissionPromptOpen ||
    ui.pageDialogOpen ||
    ui.unresponsivePromptOpen ||
    ui.windowPromptOpen ||
    ui.clearBrowsingDataOpen ||
    ui.nameWindowOpen ||
    ui.autofillPrompt !== null
  )
}

/**
 * Zen window sync: a tab selected in two windows keeps a single live page. The window that does
 * not hold it shows a dimmed preview; focusing (or clicking) brings the page over.
 */
function ForeignTabPreview({ tabId }: { tabId: string }): JSX.Element {
  const [snapshot, setSnapshot] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    const capture = (): void => {
      void cmd('overlay.snapshot', { tabId })
        .then((data) => {
          if (!cancelled && data) setSnapshot(data)
        })
        .catch(() => undefined)
    }
    capture()
    const timer = setInterval(capture, 2500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [tabId])
  return (
    <div
      className="absolute inset-0 z-10 cursor-pointer"
      onClick={() => run('tab.activate', { tabId })}
      title="Click to show this tab here"
    >
      {snapshot && (
        <img
          src={snapshot}
          alt=""
          className="h-full w-full object-cover object-top"
          draggable={false}
        />
      )}
      <div className="absolute inset-0 bg-black/40" />
      <div className="zen-panel zen-animate-in absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 px-4 py-2.5 text-[13px]">
        <MonitorSmartphone className="h-4 w-4 opacity-70" />
        <span>Open in another window</span>
        <span className="text-[var(--zen-muted)]">· click to bring it here</span>
      </div>
    </div>
  )
}

function EmptyState(): JSX.Element {
  // The chord from the active key table (`Ctrl T`, `⌘T`); nothing while New Tab is unbound.
  const chord = useChord('tab.new')?.replace(/\+(?=.)/g, ' ')
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[var(--zen-muted)]">
      <div className="text-lg font-medium text-[var(--zen-fg)]">This Space is empty</div>
      <p className="text-[13px]">Open a new tab to start browsing.</p>
      <button
        type="button"
        className="mt-2 inline-flex h-9 items-center gap-2 rounded-full bg-[var(--zen-element-bg)] px-4 text-[13px] text-[var(--zen-fg)] hover:bg-[var(--zen-element-bg-hover)]"
        onClick={() => window.dispatchEvent(new CustomEvent('zen-new-tab'))}
      >
        <Plus className="h-4 w-4" /> New Tab
        {chord && <kbd className="zen-kbd zen-kbd-hint ml-1">{chord}</kbd>}
      </button>
    </div>
  )
}

const ZONE_CLASS =
  'absolute flex items-center justify-center rounded-xl border-2 border-dashed border-white/30 text-[13px] font-medium text-white/80 transition-colors'

/**
 * Zen: drop a dragged tab on an edge of the content area to split it with the active tab (Chrome
 * and Edge's edge drop), or to join the split shown here as a pane on that side. With a split
 * open each pane is a target too (Edge): the dragged tab takes the pane over from the tab shown
 * in it, or – dragged from another pane of the same split – swaps panes with it. The edge zones
 * lie over the panes and win where they overlap. Mounted only while the pointer is over the
 * page (`dropStore.page`, split-12); `edges` off (Settings › Look and Feel › "Split view drag
 * and drop") leaves the four edge zones out and keeps the panes.
 */
function SplitDropZones({
  dropKey,
  group,
  area,
  draggedTabId,
  edges
}: {
  dropKey: string | null
  group: SplitGroup | null
  area: Rect
  draggedTabId: string
  edges: boolean
}): JSX.Element {
  const { coarse } = useViewport()
  const zone = (key: string, className: string, label: string): JSX.Element => (
    <div
      data-drop={`split:${key}`}
      className={cn(
        ZONE_CLASS,
        'pointer-events-auto',
        className,
        dropKey === `split:${key}` && 'border-white bg-white/20'
      )}
    >
      {label}
    </div>
  )
  const panes = group
    ? splitPaneRects(area, group, coarse ? SPLIT_GAP_TOUCH : SPLIT_GAP).filter(
        (p) => p.tabId !== draggedTabId
      )
    : []
  const swap = group?.tabIds.includes(draggedTabId) ?? false
  return (
    <div className="absolute inset-0 z-20">
      {panes.map((p) => (
        <div
          key={p.tabId}
          data-drop={`pane:${p.tabId}`}
          className={cn(ZONE_CLASS, dropKey === `pane:${p.tabId}` && 'border-white bg-white/20')}
          style={{
            left: p.header.x + PANE_INSET,
            top: p.header.y + PANE_INSET,
            width: Math.max(0, p.header.width - PANE_INSET * 2),
            height: Math.max(0, p.header.height + p.frame.height - PANE_INSET * 2)
          }}
        >
          {swap ? 'Swap panes' : 'Replace this pane'}
        </div>
      ))}
      {/* The zones' frame lets the pointer through to the panes; the zones themselves take it. */}
      {edges && (
        <div className="pointer-events-none absolute inset-0 p-4">
          <div className="relative h-full w-full">
            {zone('left', 'left-0 top-[20%] bottom-[20%] w-[22%]', 'Split left')}
            {zone('right', 'right-0 top-[20%] bottom-[20%] w-[22%]', 'Split right')}
            {zone('top', 'top-0 left-[26%] right-[26%] h-[18%]', 'Split top')}
            {zone('bottom', 'bottom-0 left-[26%] right-[26%] h-[18%]', 'Split bottom')}
          </div>
        </div>
      )}
    </div>
  )
}

/** A pane's target keeps clear of its edges: the gap beside it and the page's rounded corners. */
const PANE_INSET = 16
