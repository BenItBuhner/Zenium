// Zenium desktop boot smoke: launches a packaged build with Playwright for Electron, walks through
// the shortcuts and window behaviour a first-time user hits, records every JS error, crash and
// blocking dialog, takes OS-level screenshots at each step and writes one JSON result per step.
//
//   node smoke.mjs --exe <executable> --label <name> --out <dir>
//        [--scenarios boot,restore,walkthrough,crash,clear-on-exit,scale,dark,mv3-worker,pip,split,features,recaptcha,downloads,notifications,restart-registration,private-taskbar,quit-hold,visibility,default-browser,menu-bar,mcp,agent-space-restore,os-settings]
//        [--extra-args="--no-sandbox --disable-gpu"]   (space-separated, passed to the app)
//        [--sandbox]             (the run is a sandboxed leg: Chromium's sandbox stays on, so
//                                 --no-sandbox in --extra-args is refused and ELECTRON_DISABLE_SANDBOX
//                                 – Electron's --no-sandbox from the environment – is kept out
//                                 of the launch; on Linux the build's chrome-sandbox helper has
//                                 to be setuid root where the kernel denies unprivileged user
//                                 namespaces – ci.yml's step does that to the unpacked build.
//                                 What the leg is for: Electron runs service-worker preload
//                                 scripts in its sandboxed renderer client only, which the app
//                                 asks for with --enable-sandbox whatever the OS sandbox does
//                                 (src/main/platform/sandbox.ts); the mv3-worker scenario expects
//                                 Zenium's chrome.* layer in the MV3 worker on both legs – here
//                                 with the OS sandbox on, under --no-sandbox by the app's switch)
//        [--allowlist known-failures.json] [--render-budget-ms 10000]
//        [--first-launch-render-budget-ms 20000] [--quit-budget-ms 15000]
//        (the render budget is judged on the renderer's own first paint – `firstPaintMs`, read
//         off its performance timeline – not on the main-process launch handshake; render-timing.mjs)
//        [--step-timeout-ms 60000] [--evaluate-timeout-ms 30000] [--watchdog-min 15]
//        [--force-urlbar-blur]   (the URL bar's field let go of the keyboard and the chrome told
//                                 the new tab's view took it, before the harness acts on the bar:
//                                 the slow runner's order, which left main's boot smoke a bar with
//                                 no caret; the caret check has to come out green through it)
//        [--update-aria]         (write the walkthrough's aria snapshots over the baselines in
//                                 .github/smoke/aria/ instead of comparing against them: the way
//                                 to take a deliberate change of the chrome's tree; review the
//                                 diff before committing it)
//
// Scenarios (each one launch of the executable, on profiles under one temporary root; the pages
// they load come from boot-fixture.mjs's server on 127.0.0.1, started once per run, so a run
// needs no internet – `recaptcha` alone reaches www.google.com, and skips itself when it cannot):
//   boot         first launch: onboarding (on screen – in the DOM and painted – within the
//                first-launch render budget, then clicked through with the same budget), one
//                visible window titled Zenium, the fixture's first page typed into the URL bar
//                the new tab left by the onboarding has up (that tab loads it in place), a
//                graceful quit (the preset's chord, "Quit Zenium?" answered when several tabs
//                are open; on macOS the chord is HELD – Warn Before Quitting (⌘Q) is on by
//                default, so the key down arms the "Hold ⌘Q to quit" panel and the quit comes
//                at the hold's 1.5 s, with no tab-count question) that leaves `cleanExit: true`
//                in the profile
//   restore      the profile from `boot` comes back with its tab loaded, no onboarding and no
//                "Restore pages?" band (skipped, like `crash`, when boot's launch or onboarding
//                failed: that profile is not past onboarding; scenario-deps.mjs)
//   walkthrough  the Chrome-preset shortcuts (#126) on a fresh profile past onboarding: Ctrl+T,
//                the accessibility tree of the resting window, the open app menu, the open URL
//                bar, a hosted Settings dialog and the Web capture overlay against the aria
//                snapshots checked in under .github/smoke/aria/ with axe-core's verdict on each
//                (no serious or critical violation; .github/smoke/aria/axe-known.json names the
//                tolerated ones on surfaces the chrome does not own), Ctrl+F (the field takes
//                the keyboard, Escape closes the bar and hands it back to the page),
//                Ctrl+plus/minus with the zoom bubble and Ctrl+0 ending it with the zoom chip
//                (nothing rises at the default zoom, W8-F12), Ctrl+Shift+S's Web capture overlay
//                over the page's picture (its toolbar, the chrome inert, the view out of its
//                box – parked in a corner or hidden) and Escape taking it down whole, F11,
//                Ctrl+N, Ctrl+Shift+N, Ctrl+H, Ctrl+Shift+O, Settings from the toolbar menu
//                with its Layout card
//                flipping the rows into the horizontal strip, a tab put in a new folder from
//                its row's menu, the folder closed into a SAVED group with its page listed and
//                opened again, the page context menu, a
//                second instance handing its URL over, Ctrl+Shift+W's "Close N tabs?" cancelled,
//                Ctrl+W, a pop-up opened by a real click on a button inside a cross-origin iframe
//                (a local fixture: the frame's gesture reaches the pop-up blocker, the pop-up is
//                a toolbar-only window that keeps its opener, its page runs the page preload –
//                Chrome's `chrome.app`, Zenium's tab-modal `alert` – and closes itself; #142),
//                then "Quit Zenium?" (#129); Escape between steps (Linux job)
//   crash        the profile from `boot`, killed while it runs (`cleanExit: false` stays behind);
//                the next launch lists the tabs unloaded and offers "Restore pages?", Restore
//                loads the page again, the run quits cleanly (Linux job; two launches: crash and
//                crash-restore)
//   clear-on-exit  clear browsing data on exit (#310), on the local fixture's cookie page. The
//                quit run: a profile seeded with privacy.clearOnExit = cookies + cache sets the
//                fixture's cookie, quits (the run happens once the quit is agreed, ahead of the
//                final write) within the budget, cleanExit: true, no owed marker in sitedata.json;
//                the relaunch restores the page and the cookie is gone (the wire, the page, the
//                jar). The owed clear at launch: a profile without clear-on-exit sets the cookie
//                and quits (the jar's file names it), the marker is written into sitedata.json by
//                hand, the launch consumes it (the field null) and the cookie is gone (Linux job;
//                four launches: clear-on-exit, clear-on-exit-relaunch, clear-on-exit-owed-seed,
//                clear-on-exit-owed-launch)
//   scale        --force-device-scale-factor=1.5 renders at devicePixelRatio 1.5
//   launch-url   a fresh profile past onboarding launched with the fixture's first page on the
//                command line (`zenium <url>`: the default-browser path with Zenium closed, a
//                dropped file; W8-F14) comes up as Chrome does – ONE tab, on the page, one
//                sidebar row, and no URL bar over it once the fresh tab's announcement would have
//                been due (W5-F2's fresh tab took the launch as a second tab and the bar armed for
//                the window opened over the page, bound to no tab); then a graceful quit
//   dark         OS dark mode (or nativeTheme where the OS has no switch) reaches the chrome
//   mv3-worker   Zenium's chrome.* layer for MV3 background workers (the service-worker preload
//                of src/preload/extension.ts): a profile past onboarding installs the unpacked
//                fixture extension under fixtures/mv3-worker through the management page's drop
//                path (the install prompt accepted), whose worker logs the `chrome` surface it
//                starts with; the line is read off the session's ServiceWorkers console events.
//                The layer must be there (`chrome.permissions`, `windows`, `contextMenus`
//                defined) on both legs: Electron evaluates service-worker preloads in its
//                sandboxed renderer client only, and the app asks for that client with its own
//                --enable-sandbox whether or not the OS sandbox is on (in-house fix D, row 14;
//                before it a --no-sandbox launch got the engine's bare chrome.*). Under --sandbox
//                the proof is the layer where the OS sandbox is on; under --no-sandbox it is the
//                app's own switch. The app's startup self-check ("the service-worker preload did
//                not run") must stay silent on either leg. The run has to say which it is
//                (--sandbox, or --no-sandbox among the extra args); a worker console error from
//                an extension is a failure (Linux job: one leg each way)
//   pip          picture-in-picture (pip-02): a profile past onboarding (sidebar at 320, where
//                the media hub's toolbar button stands in the row) opens video-fixture.mjs's
//                page, whose `<video>` plays its own canvas with a tone – the views' autoplay
//                policy refuses the page's gesture-less play(), one real click plays it – and
//                the hub's popover lists the tab's player as playing with the Picture in picture
//                button. That button puts the video in its small window
//                (`document.pictureInPictureElement` set; on Linux the X server shows exactly
//                one "Picture in picture" window with a size); the page.pip chord
//                (Ctrl+Shift+]) brings it back (the element cleared, `leavepictureinpicture`
//                seen, the window gone, the video still playing) (Linux job)
//   split        a split view's life (ci-07), on a profile past onboarding with the fixture's
//                pages: two tabs, Toggle Split View Vertical (Ctrl+Alt+V in the Chrome preset)
//                makes one vertical split of both in halves – the model's group, both tabs
//                pointing at it, the panes' views side by side to the sizes, the sidebar's group
//                row; a third tab's row dragged from the sidebar onto the content area's right
//                edge zone (a real pointer drag on the chrome page; the zone lights up under the
//                pointer) joins as the right pane, in thirds; its header's un-split button with
//                Shift held leaves a two-pane split in halves with the third tab still open; the
//                divider dragged right by 15 % of the area moves the ratio to 0.65 / 0.35 and the
//                views with it; the left pane's segment dragged from the split row onto the
//                right pane ("Swap panes") reverses the group's tabs with the slots' sizes kept
//                and each tab placed where the other stood; a graceful quit persists the group;
//                the relaunch (split-restore) shows the same group, tabs and ratio without
//                "Restore pages?"; Unsplit View (Ctrl+Alt+U) dissolves it, the active tab's view
//                has the whole area, all three tabs stay. At every state the panes are held
//                against the chrome's own layout report (`layout.report`, read off the app's
//                invoke handler): a placement per pane and no other, side by side to the sizes,
//                each view standing at its placement's rect (Linux job; two launches: split and
//                split-restore)
//   features     the feature legs (ci-04), one launch of a profile past onboarding with search
//                suggestions off and the bookmarks bar always on, a step each: the omnibox –
//                "second page" typed over the first page brings up a history row for the
//                fixture's second page (closed before, so it is history and no open tab), the
//                arrow key selects it, Enter navigates the tab to it in place, no engine asked;
//                three Settings `?row=` landings (zenium://settings/look?row=split-edge-zones,
//                tabs?row=pinned-close, resources?row=protect-pinned) – the row's group at the
//                column's top under its scroll padding, the row within the column, the page
//                carrying data-landing; Reader View on the fixture's article – the tab read as
//                readerable, Ctrl+Alt+R puts it on zen://reader for the article – a reader
//                document laid over the page, which stands untouched beneath – with the pill's
//                Reader View chip aria-pressed=true and the article's words in the reader
//                document, again brings the article back with the chip unpressed; the bookmarks
//                bar – Ctrl+D's star bubble ("Bookmark added"), the Folder menulist files the
//                bookmark to the Bookmarks bar and its chip appears named for the page, a click
//                on the chip from the second page's tab opens the article in that tab, "Delete"
//                from the chip's native menu takes chip and bookmark away (Linux job)
//   recaptcha    Google's reCAPTCHA v2 widget completes on Google's own demo page (W5-P1, the
//                compat sweep's row 281): a profile past onboarding opens
//                https://www.google.com/recaptcha/api2/demo from the URL bar; the anchor frame
//                with its checkbox and then the challenge `bframe` are there within 10 s of
//                the load (the widget's anchor asks the Storage Access API for its cookies before
//                it answers its handshake – a prompt left pending there stalled it until its 15 s
//                timer); one trusted click at the checkbox ticks it (aria-checked=true) or puts
//                the image challenge up within 20 s (a fresh profile on an automated build gets
//                the challenge; either is the handshake at work); once the timer's window has
//                passed, no `reCAPTCHA Timeout` and no permissions-policy violation among the
//                tab's console lines; a graceful quit. The one scenario that leaves the loopback
//                fixture (`allow-network` in its result): the harness reaches www.google.com
//                first and records the scenario as skipped, with the reason, when it cannot
//                (Linux job)
//   notifications  a page's Web Notification on the OS (os-27/os-28/os-30; notifications-
//                scenario.mjs): a profile past onboarding whose permissions.json allows
//                notifications for the fixture origin reads `Notification.permission ===
//                'granted'`; on Windows the AppUserModelId class key the app registers for
//                itself (DisplayName, IconUri) and, for the installed build, the shortcuts'
//                System.AppUserModel.ID; `new Notification()` fires `show` and Electron's toast
//                log (ELECTRON_DEBUG_NOTIFICATIONS) says "Notification created"; Windows then has
//                the per-sender Notifications\Settings key Settings lists the app from (the
//                banner, the platform's store and a UI Automation click on the banner are
//                recorded, not judged: the runner's session shows no banner); the
//                notification's `click`, dispatched in the page under a user gesture, brings
//                its tab back to the front through the preload's focus IPC and the core's reveal
//                (Windows jobs; the click's app path runs everywhere)
//   restart-registration  Windows relaunches Zenium with its session after a restart or a
//                sign-out (os-49; restart-scenario.mjs): with the user's "restart my apps when I
//                sign back in" toggle set on, the main window's `session-end` (emitted from the
//                main process as Electron raises it off WM_ENDSESSION) writes this profile's
//                RunOnce entry – the executable, `--user-data-dir=<profile>`,
//                `--restore-last-session` – and the `[zen] restart:` line says so; a `will-quit`
//                takes it back; the toggle off, and the Restart Manager's `close-app`, write
//                nothing; a `logoff` end registers again and the entry stands after the process
//                is ended the way Windows ends it (taskkill); the entry is deleted and the
//                toggle put back at the end (Windows jobs; no runner restarts)
//   private-taskbar  Private windows on a taskbar group of their own with the private icon
//                (os-56; private-taskbar-scenario.mjs): a private window opened from the main
//                window's chrome carries, in its frame's shell property store, the second
//                AppUserModelID (`<app id>.private`), a relaunch command that opens a private
//                window of this copy on this profile, the group's name "Zenium (Private)" and
//                the private ICO this copy ships; the main window's frame carries none of its
//                own; the id's class key holds the name and the private PNG (Windows jobs; the
//                taskbar itself is on the screenshot, not judged)
//   quit-hold    Hold ⌘Q to quit on macOS (session-08; the W5-19 slice): a profile past
//                onboarding with a page up has "Warn Before Quitting (⌘Q)" in the Zenium menu
//                as a checkbox, checked, with `settings.warnBeforeQuitting === true` behind it;
//                ⌘Q's key down alone (sent to the chrome) arms the hold – `window.quitHold`
//                carries the chord and its 1500 ms – and the key up at 0.5 s takes it down
//                with nothing quit: the key up is scheduled INSIDE the app, on a main-process
//                timer in the same evaluate as the key down, which returns both moments off
//                the app's clock (`upAt − downAt` ≈ 500; W8-F9 – timed from the harness, one
//                app.getState round trip on macos-x64 outlasted the hold and the app quit), and
//                the arming is read by concurrent polls judged by their timestamps (a poll that
//                answered after the release proves nothing and fails nothing); the menu item
//                clicked in the main process turns the setting off and the row unchecked; the
//                graceful quit then comes at the PRESS, with no hold, and the profile's
//                state.json keeps `warnBeforeQuitting: false` (macOS jobs; every other macOS
//                scenario's graceful quit holds the chord and records the hold it saw – `hold`
//                in the quit step, the screen grabbed mid-hold as <scenario>-quit-hold.png; a
//                quit not exited by the hold's end and a margin is traced through the budget –
//                `window.quitHold` and a main-process probe every 500 ms, `trace` in the step
//                and in a "did not exit" failure's message; the harness holds on Linux too when
//                --extra-args carries the app's --test-quit-hold, the stand-in's chord being
//                Ctrl+Shift+Q)
//   visibility   a tab page's document.visibilityState follows its window as a Chrome tab's does
//                (W6-F6; visibility-scenario.mjs): a profile past onboarding with the fixture's
//                first page in a tab, its visibilitychange events counted in the page; the main
//                window minimised from the main process reads `hidden` in the page and its view
//                hidden to Chromium, restored `visible` again, one event each way (under Xvfb
//                minimize() is a no-op – no window manager – and the pair records `skipped` with
//                the reason); hidden and shown the same; a window of the harness's own over a
//                quarter of the main window takes the focus and the page stays `visible` with no
//                event (a blur is not hidden); one over the whole of it reads `hidden` where the
//                OS tracks occlusion natively (Windows, macOS; judged) and is recorded on Linux
//                (the X server's word), the events exactly the flips either way; the Web
//                capture overlay parks the page's view (W6-F5, the page `visible`), the window
//                hidden takes the parked view down for real (`hidden`) and shown parks it again
//                (`visible`), Escape puts the view back in its box. Before the app's window is
//                moved, the same moves on a throwaway BrowserWindow + WebContentsView made in
//                the app's process record what Electron forwards natively on the OS (the
//                `native-forwarding` step; not judged) (Linux, Windows and macOS jobs)
//   default-browser  Set as default on macOS (os-07; default-browser-scenario.mjs): the bundle's
//                Info.plist claims http and https (CFBundleURLTypes); `defaultBrowser.request`
//                calls app.setAsDefaultProtocolClient('http') – the call the OS's "Do you want
//                to change your default web browser?" dialog answers; the dialog is on the
//                screenshot and, where System Events may (the GitHub runners allow UI
//                scripting), found among every process's windows and answered "Use", after
//                which the app has to see to https (held with http on macOS 26, claimed
//                otherwise) and resolve the request true once LaunchServices reports http
//                held; LaunchServices' LSHandlers are read before and after for the record
//                (macOS jobs)
//   menu-bar     the macOS menu bar as the main process holds it (shortcuts-menus-160, -162,
//                -123; menu-bar-scenario.mjs): Menu.getApplicationMenu() read through the
//                harness – Chrome's menus in Chrome's order with the Tab menu between Bookmarks
//                and Window; the Tab menu's rows, order, the Chrome preset's chords and the
//                enabled states with a new tab page in front and then a site page with a tab
//                below it, its direction rows flipped to the Right and back with the strip's
//                layout; Pin Tab / Unpin Tab and Mute Site / Unmute Site picked through the
//                items' own click and read back; the Help menu's rows under the help role –
//                Report an Issue… on Chrome's chord, Report an Unsafe Site… greyed on the new
//                tab page and enabled on the site page; About
//                Zenium an enabled row of the application menu opening Settings › About. Off
//                macOS the one step reads that no application menu is set (macOS jobs judge
//                the bar; the Windows unpacked leg and the Linux job the absence)
//   mcp          the MCP server (Settings → AI Agents) soaked, short (mcp-scenario.mjs, the legs
//                of scripts/mcp-soak.mjs run in-process): a profile past onboarding with the
//                server on at a free port, scripts allowed, new agents let in; once agent.json
//                says running, 6 agent lives 3 at a time over HTTP – initialize, status,
//                background mode, a tab on the soak's own fixture page, snapshot, screenshot,
//                the form, foreground mode, screenshot, `zen_session end` (closeTabs on the even
//                ones), a call after it on the SAME session id, an earlier session's orphaned
//                group adopted, end, DELETE – then 2 more through `zenium --mcp` (one shim
//                process each), a client dropped without DELETE whose group another adopts
//                (force: true soft until E; after the DELETE for real), a made-up session id
//                answered 200 + "resumed" with the token and 404 without, and an HTTP session
//                plus a shim process carried across a graceful quit and relaunch of the same
//                profile (`mcp-restart`): both must answer afterwards. A step fails on a hard
//                check; the soft ones (`… (until B)`, `… (until E)`) are its detail only.
//                What the soak left is adopted and closed, `zenium://diagnostics` read, and the
//                whole verdict – counts, client p50 / p95 per tool and leg, the server's
//                counters – written to <out>/<label>/soak.json (Linux, under Xvfb)
//   agent-space-restore
//                the agents' space around a restore (agent-space-scenario.mjs; guards #573):
//                two launches from a profile seeded as the MCP soak leaves one – a user space
//                with the fixture's page(s), the shared Agents space (its `agent` mark) empty,
//                the window's activeSpaceId on it, `lastUserSpaceId` set on the first launch
//                and absent on the second (`agent-space-session`). Each boot must come up on
//                the user space with its tab active and the agents' space still empty (no
//                zen://newtab seeded), read through app.getState. The first launch has one tab
//                and the quit chord quits without a question; the second has two, an agent over
//                the local MCP server opens a tab in the agents' space in background mode, the
//                chord asks "Quit Zenium?" for "2 tabs" (Cancel), zen_mode foreground takeScreen
//                plus a snapshot move the window onto the agents' space, zen_session end
//                closeTabs moves it back, and the quit asks for 2 tabs; state.json after each
//                quit has cleanExit and the window on the user space. warnBeforeQuitting is
//                seeded off so that a Mac's chord asks like the others' (all five installer legs)
//   os-settings  two Settings rows whose reading is the OS's (os-settings-scenario.mjs; W8-F5 /
//                F6): `accent-row` reads systemPreferences.getAccentColor() raw, the core's
//                UIState.systemAccent from it, and Settings › Look and Feel's Appearance group –
//                the "Use system accent colour" row present as an off checkbox on Windows and
//                macOS with the core holding the OS's #rrggbb (the hex in the log), absent with
//                the core holding null on Linux; `system-proxy-door` fires
//                system.openProxySettings from the chrome page as Settings › System's row does
//                and reads its answer – `opened` on Windows and macOS with the one expected URL
//                handed to shell.openExternal (ms-settings:network-proxy; the System Settings
//                extension's x-apple.systempreferences: URL), recorded by a pass-through wrapper
//                so the OS app really opens, its process read 3 s later with the screen as it is
//                and closed again (win-session.ps1's kill; osascript's quit, pkill when refused);
//                `unsupported` with no shell call on a Linux runner with no desktop named (all
//                five installer legs and the Linux boot set)
//
// Windows and macOS run boot, restore, scale, dark, visibility and os-settings (the installed
// Windows build boot and restore), Windows notifications, restart-registration and
// private-taskbar too and macOS quit-hold, default-browser and menu-bar too (menu-bar's no-bar
// step runs on the Windows unpacked leg as well); the walkthrough, the crash pair, clear-on-exit,
// the two mv3-worker legs, pip, the split pair, features, recaptcha and mcp run on Linux under
// Xvfb only (visibility runs there too, on its own step, os-settings and menu-bar's no-bar step
// with the boot set).
//
// Zero tolerated JS errors: a chrome console error, a chrome page error, a preload or Electron-side
// error in a tab view, a main-process exception, a crashed process, a blocking native dialog or a
// failed step is a "failure". Failures matching .github/smoke/known-failures.json are reported by
// their bug id and tolerated; anything else makes the run exit 1. Console errors logged by the web
// pages themselves (http(s)://…, the fixture's included) are recorded but never gate. A failed
// step also grabs the screen as it was (<scenario>-<step>-failed.png, named in the failure).
//
// Exit codes: 0 pass (only known failures, if any), 1 unexpected failures, 2 usage, 3 watchdog.

import { _electron as electron } from 'playwright'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ARIA_STATES,
  ariaBaselineName,
  ariaDiff,
  axeVerdict,
  flattenAxe,
  formatAriaDiff,
  formatAxeViolation,
  normalizeAriaSnapshot,
  parseAxeAllowlist,
  withAriaFacts
} from './aria.mjs'
import { AGENT_SPACE_SCENARIO, scenarioAgentSpace } from './agent-space-scenario.mjs'
import { FIND_MATCHES, FIND_WORD, isWebPage, startBootFixture } from './boot-fixture.mjs'
import { DEFAULT_BROWSER_SCENARIO, scenarioDefaultBrowser } from './default-browser-scenario.mjs'
import { DOWNLOADS_SCENARIO, scenarioDownloads } from './downloads-scenario.mjs'
import { classifyFailures, formatFailure, loadKnownFailures } from './known-failures.mjs'
import { MCP_SCENARIO, scenarioMcp } from './mcp-scenario.mjs'
import { MENU_BAR_SCENARIO, scenarioMenuBar } from './menu-bar-scenario.mjs'
import { NOTIFICATIONS_SCENARIO, scenarioNotifications } from './notifications-scenario.mjs'
import { OS_SETTINGS_SCENARIO, scenarioOsSettings } from './os-settings-scenario.mjs'
import { RESTART_SCENARIO, scenarioRestartRegistration } from './restart-scenario.mjs'
import { PRIVATE_TASKBAR_SCENARIO, scenarioPrivateTaskbar } from './private-taskbar-scenario.mjs'
import {
  COOKIE_PATH,
  FIXTURE_COOKIE,
  buttonScreenPoint,
  startPopupFixture
} from './popup-fixture.mjs'
import {
  STATE_FILE,
  fromRenameWindow,
  readProfileState,
  requireStateFile,
  stateAfterKill,
  stateSource
} from './profile-state.mjs'
import {
  CARET_BUDGET_MS,
  CARET_POLL_EVERY_MS,
  URLBAR_FIELD_OWNER,
  caretVerdict,
  isNewTabUrl,
  newTabPlan,
  retryDetail,
  rowsExpected,
  waitForTabWithRetry
} from './navigation.mjs'
import {
  HOLD_RELEASE_ATTEMPTS,
  HOLD_RELEASE_AT_MS,
  QUIT_HOLD_MS,
  QUIT_TRACE_EVERY_MS,
  exitWithin,
  formatHoldRead,
  formatQuitTrace,
  holdReleaseRedrives,
  judgeHoldRelease,
  mainProcessState,
  probeOutcome,
  readHold,
  unlessNoWindow,
  unlessTargetClosed
} from './quit.mjs'
import { skipReason, skippedEntries } from './scenario-deps.mjs'
import {
  launchHandshakeNote,
  renderBudgetError,
  renderSignal,
  renderTimeForBudget
} from './render-timing.mjs'
import {
  SITE_DATA_FILE,
  cookieRequests,
  owedClear,
  owedClearOf,
  sessionClearsSince,
  withOwedClear
} from './site-data.mjs'
import { startVideoFixture } from './video-fixture.mjs'
import { isPopupSurfaceUrl, isWindowChromeUrl, viewInBox } from './views.mjs'
import { VISIBILITY_SCENARIO, scenarioVisibility } from './visibility-scenario.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const IS_WIN = process.platform === 'win32'
const IS_MAC = process.platform === 'darwin'
const IS_LINUX = process.platform === 'linux'
const ACCEL = IS_MAC ? 'Meta' : 'Control'
// The Chrome shortcut preset is the default (#126): Chrome's chords on every platform.
const QUIT_COMBO = IS_MAC ? 'Meta+q' : 'Control+Shift+q'
// On a Mac the chord is held QUIT_HOLD_MS (quit.mjs; `QUIT_HOLD_MS` in src/core/quitHold.ts,
// Chrome's `kTimeToConfirmQuit`) before the app quits (session-08), and the smoke keeps the keys
// down a margin past it before letting go.
const QUIT_HOLD_MARGIN_MS = 1000
// The chord as the hold's panel spells it ("Hold ⌘Q to quit"; the stand-in names Chrome's Linux chord).
const QUIT_HOLD_CHORD = IS_MAC ? '⌘Q' : 'Ctrl + Shift + Q'
// The macOS application menu's checkbox that arms the hold (src/core/menuBar.ts).
const WARN_BEFORE_QUITTING_LABEL = 'Warn Before Quitting (⌘Q)'
const PRIVATE_WINDOW_COMBO = `${ACCEL}+Shift+n`
const FULLSCREEN_COMBO = IS_MAC ? 'Control+Meta+f' : 'F11'
// Web capture (`capture.start`, the Chrome preset's Ctrl+Shift+S; Edge's chord) and the desktop's
// overlay for it, a modal dialog over the content frame (components/capture/CaptureOverlay.tsx).
const CAPTURE_COMBO = `${ACCEL}+Shift+s`
const CAPTURE_OVERLAY = '[role="dialog"][aria-label="Screenshot"]'
// "Restore pages?" after an unclean exit: the page-edge band's crash-restore tenant (W8-M3;
// components/content/useCrashRestoreBand.ts – the strip above the frame before it), the band's
// root naming its tenant.
const CRASH_RESTORE_BAND = '.zen-band[data-key="crash-restore"]'

const opts = parseArgs(process.argv.slice(2))
if (!opts.exe || !opts.label || !opts.out) {
  console.error('usage: node smoke.mjs --exe <exe> --label <label> --out <dir> [--scenarios a,b]')
  process.exit(2)
}
const outDir = path.resolve(opts.out, opts.label)
fs.mkdirSync(outDir, { recursive: true })
const scenarios = String(opts.scenarios ?? 'boot,restore')
  .split(',')
  .filter(Boolean)
const EXTRA_ARGS =
  typeof opts['extra-args'] === 'string' ? opts['extra-args'].split(' ').filter(Boolean) : []
// The run is a sandboxed leg (--sandbox): Chromium's sandbox stays on for every launch. The lib
// of the store's drives has the same opt-in (`sandbox: true`, which leaves --no-sandbox out of
// the launch); here the caller keeps --no-sandbox out of --extra-args, and the flag says so.
const SANDBOX = opts.sandbox === true
const NO_SANDBOX_ARG = EXTRA_ARGS.includes('--no-sandbox')
// The app holds the quit chord on every OS under this flag (src/main/platform/backgroundWork.ts).
const QUIT_HOLD_EVERYWHERE = EXTRA_ARGS.includes('--test-quit-hold')
if (SANDBOX && NO_SANDBOX_ARG) {
  console.error('--sandbox contradicts --no-sandbox in --extra-args: pick one')
  process.exit(2)
}
if (scenarios.includes('mv3-worker') && !SANDBOX && !NO_SANDBOX_ARG) {
  // The two legs prove two different things (the layer where the OS sandbox is on; the app's
  // own --enable-sandbox where it is off): a run that says neither would record neither.
  console.error('mv3-worker needs --sandbox or --no-sandbox in --extra-args to say which leg it is')
  process.exit(2)
}
const RENDER_BUDGET_MS = Number(opts['render-budget-ms'] ?? 10000)
// The first time this run launches the executable is a cold launch: the build was packaged (or
// installed) moments ago and nothing has mapped its pages yet. On macos-15-intel that first
// paint took 10.4 s and 12.5 s (#165's first run, main at 36e0ae1) against 1.5–6 s for every
// launch after it, so the first launch has its own bound. The warm one stays at 10 s: a
// regression in what the chrome does before its first paint still shows on every later launch.
const FIRST_LAUNCH_RENDER_BUDGET_MS = Number(opts['first-launch-render-budget-ms'] ?? 20000)
// The longest a launch waits for the chrome page at all; past it the launch step fails outright.
const RENDER_WAIT_MS = Math.max(RENDER_BUDGET_MS, FIRST_LAUNCH_RENDER_BUDGET_MS) * 3
// How long the launch waits for the chrome's first `paint` entry once its root is attached: the
// frame that shows the root is presented after the root is (W8-H2, run 36366601282: the entry
// landed 39–47 ms before the read on several launches, after it on `restore`'s). What is left
// of the render budget, but at least the grace (a budget already spent still gets the entry a
// presented frame is about to record) and at most the ceiling (a document that records none –
// none has been seen – does not hold the scenario for a first launch's whole budget; the
// composite is the verdict then, as before).
const PAINT_READ_GRACE_MS = 500
const PAINT_READ_MAX_MS = 5000
// From the quit chord (or the Quit button) to the process's exit event. The app itself quits
// within a second; the rest is Electron's teardown after the last window closes, which took 6 s
// on windows-11-arm (#148, #157) against the 5 s this used to be. Only a process still alive
// when the budget runs out is a failure.
const QUIT_BUDGET_MS = Number(opts['quit-budget-ms'] ?? 15000)
const STEP_TIMEOUT_MS = Number(opts['step-timeout-ms'] ?? 60000)
const EVALUATE_TIMEOUT_MS = Number(opts['evaluate-timeout-ms'] ?? 30000)
// Budget for a click on a button the chrome has just painted for the first time (the
// crash-restore band). Playwright waits for the button to be actionable; on a busy runner that
// took 5.1 s on one green run and 8 s on a red one, so 5 s is a margin, not a check. What the
// wait is for: the button has to hold still across two animation frames, and a chrome page whose
// window has no frames yet runs none (see Session.waitForFrames). The onboarding's clicks, on the
// run's cold launch, first wait for the frames and then click within the launch's render budget.
const FIRST_PAINT_CLICK_MS = Number(opts['first-paint-click-ms'] ?? 15000)
const WATCHDOG_MS = Number(opts['watchdog-min'] ?? 15) * 60 * 1000
// The forced failure path of the URL bar steps: before the harness acts on a bar that is up, the
// chrome's focused control is blurred – as the chrome itself did on `focus.page` (a page's view
// took the keyboard) until lib/panes.ts pageTookKeyboard – and the chrome is then told the page's
// view took the keyboard, the event the new tab's own view sends as it is shown: on a slow
// machine after the bar has focused its field. Main's boot smoke was in the state that left three
// times on 2026-09-22 (see Session.closeUrlbar). The steps have to get through it, and the caret
// check in openUrlInNewTab has to read the field focused: the bar's answer to the event.
const FORCE_URLBAR_BLUR = opts['force-urlbar-blur'] === true
// The walkthrough's aria snapshots are written over their baselines instead of compared.
const UPDATE_ARIA = opts['update-aria'] === true
const allowlistFile = path.resolve(opts.allowlist ?? path.join(here, 'known-failures.json'))
// The aria baselines and the axe allowlist of the walkthrough's accessibility step (ci-13).
const ariaDir = path.join(here, 'aria')
const axeKnownFile = path.join(ariaDir, 'axe-known.json')
// axe-core's bundle, read from the dev dependency and evaluated in the chrome page.
const AXE_SOURCE = createRequire(import.meta.url).resolve('axe-core/axe.min.js')

// Every scenario gets a profile under one temporary root; nothing touches the runner's real
// profile. Linux additionally isolates the XDG directories Electron derives appData from.
const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), `zenium-smoke-${opts.label}-`))
const isolationEnv = IS_LINUX
  ? {
      XDG_CONFIG_HOME: path.join(profileRoot, 'xdg-config'),
      XDG_CACHE_HOME: path.join(profileRoot, 'xdg-cache'),
      XDG_DATA_HOME: path.join(profileRoot, 'xdg-data')
    }
  : {}
for (const dir of Object.values(isolationEnv)) fs.mkdirSync(dir, { recursive: true })

const context = { platform: process.platform, arch: process.arch, label: opts.label }

/**
 * The sandbox the run launches with, for the result: whether the leg is sandboxed and, on Linux,
 * the state of the build's `chrome-sandbox` helper beside the executable – Chromium's way into
 * the sandbox where the kernel denies unprivileged user namespaces (ubuntu-24.04's AppArmor
 * default) is that helper, root-owned and setuid (mode 4755); electron-builder's installers
 * leave it so, an unpacked build does not. A sandboxed leg without it is left to the launch:
 * Chromium refuses to start and says why, which the launch step reports.
 *
 * Two more ways --no-sandbox reaches the app without the leg passing it. Playwright's Electron
 * launcher adds it on Linux unless asked not to (1.63; the launch asks, `chromiumSandbox`). And
 * Electron reads ELECTRON_DISABLE_SANDBOX in the environment as the switch, whatever the command
 * line says (Electron 44.4.5, measured), so a sandboxed leg drops it from the launch's
 * environment (Session.launchEnv) and says here whether the run's environment carried it.
 */
function sandboxFacts() {
  const envDisable = process.env.ELECTRON_DISABLE_SANDBOX
  const facts = {
    sandboxed: !NO_SANDBOX_ARG && (SANDBOX || envDisable === undefined),
    requested: SANDBOX,
    envDisableSandbox: envDisable ?? null,
    envDisableSandboxDropped: SANDBOX && envDisable !== undefined
  }
  if (!IS_LINUX) return facts
  const helper = path.join(path.dirname(path.resolve(opts.exe)), 'chrome-sandbox')
  try {
    const st = fs.statSync(helper)
    facts.helper = {
      path: helper,
      uid: st.uid,
      mode: (st.mode & 0o7777).toString(8),
      setuidRoot: st.uid === 0 && (st.mode & 0o4000) !== 0
    }
  } catch (e) {
    facts.helper = { path: helper, error: String(e.message) }
  }
  return facts
}

const result = {
  label: opts.label,
  exe: opts.exe,
  platform: process.platform,
  arch: process.arch,
  osRelease: os.release(),
  startedAt: new Date().toISOString(),
  budgets: {
    renderMs: RENDER_BUDGET_MS,
    firstLaunchRenderMs: FIRST_LAUNCH_RENDER_BUDGET_MS,
    quitMs: QUIT_BUDGET_MS
  },
  sandbox: sandboxFacts(),
  scenarios: {},
  screenshots: [],
  failures: [],
  verdict: null
}
const logFile = path.join(outDir, 'smoke.log')
fs.writeFileSync(logFile, '')
let currentSession = null
let shotIndex = 0
let displaySize = null
let launchesSoFar = 0

// ---------------------------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------------------------

/** `--key value`, `--key=value` (the form for values that start with `--`) and bare `--flag`. */
function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) continue
    const eq = a.indexOf('=')
    if (eq > 2) {
      out[a.slice(2, eq)] = a.slice(eq + 1)
      continue
    }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next
      i++
    } else out[key] = true
  }
  return out
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`
  console.log(line)
  try {
    fs.appendFileSync(logFile, line + '\n')
  } catch {
    // best effort
  }
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2))
}

function withTimeout(promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/** Evaluated in a page: resolves once two animation frames have run, i.e. the page is painting. */
const twoAnimationFrames = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))

/** Poll `fn` until it returns a truthy value; throws with `what` when the deadline passes. */
async function waitFor(fn, timeoutMs, what, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs
  let last
  for (;;) {
    last = await fn()
    if (last) return last
    if (Date.now() >= deadline) break
    await delay(intervalMs)
  }
  throw new Error(`${what} (not within ${timeoutMs} ms; last value ${JSON.stringify(last)})`)
}

/** A chord ("Meta+q", "Control+Shift+q") as `webContents.sendInputEvent` takes it: the key and its modifiers. */
function keyEventParts(combo) {
  const parts = combo.split('+')
  const key = parts.pop()
  const modifiers = parts.map(
    (m) => ({ Control: 'control', Meta: 'meta', Shift: 'shift', Alt: 'alt' })[m] || m.toLowerCase()
  )
  return { key, modifiers }
}

function sh(cmd, args, timeout = 60000, extra = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout, ...extra })
  return {
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    error: res.error ? String(res.error.message) : undefined
  }
}

function ps(scriptName, args, timeout = 60000) {
  return sh(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(here, scriptName),
      ...args
    ],
    timeout,
    { windowsHide: true }
  )
}

function osascript(script, timeout = 30000) {
  return sh('osascript', ['-e', script], timeout)
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function realPath(p) {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return p
  }
}

function killAppProcesses() {
  if (IS_WIN) sh('taskkill', ['/F', '/IM', path.basename(opts.exe), '/T'], 20000)
  else sh('pkill', ['-9', '-f', `^${escapeRegExp(opts.exe)}( |$)`], 20000)
}

// ---------------------------------------------------------------------------------------------
// OS-level screenshots: tab pages are WebContentsViews, so page.screenshot() would only show the
// chrome layer. Linux grabs the Xvfb screen with ffmpeg, Windows copies the screen through GDI,
// macOS uses screencapture.
// ---------------------------------------------------------------------------------------------

function linuxDisplaySize() {
  if (displaySize) return displaySize
  const r = sh('xdpyinfo', [], 10000)
  const m = /dimensions:\s+(\d+)x(\d+)/.exec(r.stdout)
  displaySize = m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1600, height: 1000 }
  return displaySize
}

function osScreenshot(file) {
  if (IS_LINUX) {
    const { width, height } = linuxDisplaySize()
    return sh(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'x11grab',
        '-video_size',
        `${width}x${height}`,
        '-i',
        process.env.DISPLAY || ':0',
        '-frames:v',
        '1',
        file
      ],
      30000
    )
  }
  if (IS_WIN) return ps('win-screenshot.ps1', ['-Path', file], 45000)
  if (IS_MAC) return sh('screencapture', ['-x', file], 45000)
  return { status: 1, stderr: 'unsupported platform' }
}

/**
 * The X display's pixels right now, Linux only: one frame of the screen as raw RGB – the grab
 * osScreenshot encodes as a PNG, undecoded – with `at(x, y)`, the [r, g, b] the screen shows at
 * device pixel (x, y). For a check of what is on the screen where a page should be (the mcp
 * scenario's stage hand-off): a page's own capture and its document's word say nothing about
 * that. Null where there is no such grab (another platform, ffmpeg failing).
 */
function screenPixels() {
  if (!IS_LINUX) return null
  const { width, height } = linuxDisplaySize()
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'x11grab',
      '-video_size',
      `${width}x${height}`,
      '-i',
      process.env.DISPLAY || ':0',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-'
    ],
    { timeout: 30000, maxBuffer: width * height * 3 + 1024 * 1024 }
  )
  const raw = res.stdout
  if (res.status !== 0 || !Buffer.isBuffer(raw) || raw.length < width * height * 3) return null
  return {
    width,
    height,
    at(x, y) {
      const i = (Math.round(y) * width + Math.round(x)) * 3
      return i >= 0 && i + 2 < raw.length ? [raw[i], raw[i + 1], raw[i + 2]] : null
    }
  }
}

/** The screen as it is right now: no bring-to-front, no settle (the app may be gone or stuck). */
function grabScreen(name) {
  const file = path.join(outDir, `${String(++shotIndex).padStart(2, '0')}-${name}.png`)
  const r = osScreenshot(file)
  const ok = fs.existsSync(file) && fs.statSync(file).size > 0
  if (!ok) log(`screenshot ${name} failed: ${r.stderr || r.stdout || r.error || 'no file'}`)
  result.screenshots.push({ name, file: path.basename(file), ok })
  return { file: path.basename(file), ok }
}

async function shot(name, session = null) {
  if (session) {
    await session.bringToFront().catch(() => undefined)
    await session.settle().catch(() => undefined)
  }
  return grabScreen(name).file
}

// ---------------------------------------------------------------------------------------------
// Main-process hook. Runs inside the Electron main process through Playwright's Node inspector,
// so it can only use what it receives as arguments. It streams every observation as one JSON line
// to `options.eventsFile` (or, without fs access, to stderr prefixed SMOKE_EVENT), which survives
// the process exiting mid-quit; the harness reads the file, never main-process memory.
// ---------------------------------------------------------------------------------------------

function hookMain({ app, webContents, BrowserWindow, Menu, dialog, session, ipcMain }, options) {
  const g = globalThis
  if (g.__smoke) return { hooked: false, reason: 'already hooked' }
  let fsModule = null
  try {
    fsModule =
      process.mainModule && process.mainModule.require ? process.mainModule.require('fs') : null
  } catch {
    fsModule = null
  }
  if (!fsModule) {
    try {
      fsModule = typeof globalThis.require === 'function' ? globalThis.require('fs') : null
    } catch {
      fsModule = null
    }
  }
  const smoke = {
    menus: [],
    dialogs: [],
    autoCloseMenuMs: 0,
    autoPickMenuItem: null,
    quitting: false,
    transport: fsModule ? 'file' : 'stderr'
  }
  g.__smoke = smoke
  const safe = (fn, fallback = null) => {
    try {
      return fn()
    } catch {
      return fallback
    }
  }
  const clip = (v, n = 4000) => String(v ?? '').slice(0, n)
  const emit = (e) => {
    const line = JSON.stringify({ t: Date.now(), quitting: smoke.quitting, ...e })
    try {
      if (fsModule) fsModule.appendFileSync(options.eventsFile, line + '\n')
      else process.stderr.write(`SMOKE_EVENT ${line}\n`)
    } catch {
      // nothing left to report to
    }
  }
  const isChrome = (wc) =>
    BrowserWindow.getAllWindows().some((w) => safe(() => w.webContents.id === wc.id, false))

  const hook = (wc) => {
    if (!wc || wc.__smokeHooked) return
    wc.__smokeHooked = true
    wc.on('console-message', (event, level, message, line, sourceId) => {
      const d =
        event && typeof event === 'object' && 'message' in event
          ? event
          : { level, message, lineNumber: line, sourceId }
      emit({
        type: 'console',
        wc: wc.id,
        chrome: isChrome(wc),
        url: safe(() => wc.getURL(), ''),
        level: d.level,
        message: clip(d.message),
        sourceId: d.sourceId,
        line: d.lineNumber
      })
    })
    wc.on('render-process-gone', (_e, details) =>
      emit({
        type: 'render-process-gone',
        wc: wc.id,
        chrome: isChrome(wc),
        url: safe(() => wc.getURL(), ''),
        ...details
      })
    )
    wc.on('unresponsive', () =>
      emit({ type: 'unresponsive', wc: wc.id, url: safe(() => wc.getURL(), '') })
    )
    // The keyboard's every move between the window's documents, as the main process sees it: a
    // webContents taking (`took`) or losing it, whether it is the chrome's, and for a page view
    // whether the view was on screen at that moment. What a URL bar with no caret is read
    // against (Session.urlbarCaret's `facts`): the chrome hears a page taking the keyboard only
    // when its view is shown or the core asked for it (platform/views.ts).
    const viewOf = () =>
      BrowserWindow.getAllWindows()
        .flatMap((w) => safe(() => w.contentView.children, []))
        .find((v) => safe(() => v.webContents && v.webContents.id === wc.id, false))
    const keyboard = (took) => {
      const view = viewOf()
      emit({
        type: 'keyboard',
        wc: wc.id,
        chrome: isChrome(wc),
        took,
        visible: view ? safe(() => view.getVisible(), null) : null,
        url: safe(() => wc.getURL(), '').slice(0, 120)
      })
    }
    wc.on('focus', () => keyboard(true))
    wc.on('blur', () => keyboard(false))
    wc.on('did-fail-load', (_e, code, desc, url, isMain) =>
      emit({ type: 'did-fail-load', wc: wc.id, code, desc, url, isMain })
    )
    wc.on('preload-error', (_e, preloadPath, err) =>
      emit({
        type: 'preload-error',
        wc: wc.id,
        preloadPath,
        message: clip((err && (err.stack || err.message)) || err)
      })
    )
    // The page script's gesture reports and blocked pop-ups, timed: what the pop-up step reads
    // when a window.open was refused (did the frame's gesture reach the app, and before the ask?).
    // And the page's focus requests (a notification's onclick calling window.focus(), which the
    // page preload forwards as {type:'focus'}): what the notifications scenario reads to tell the
    // page's ask from the core's reveal.
    wc.on('ipc-message', (event, channel, message) => {
      const kind = message && typeof message === 'object' ? message.type : undefined
      if (channel !== 'zen:page' || !['activation', 'popup-blocked', 'focus'].includes(kind)) return
      emit({
        type: 'page-message',
        wc: wc.id,
        frame: safe(() => event.senderFrame && event.senderFrame.url, null),
        message: kind,
        url: kind === 'popup-blocked' ? clip(message.url, 500) : undefined
      })
    })
  }
  webContents.getAllWebContents().forEach(hook)
  app.on('web-contents-created', (_e, wc) => hook(wc))
  // Every window.open the app's handler answers from now on (pages wired after the hook), with
  // its verdict: read alongside the page-message events when the pop-up step fails.
  const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0] || {})
  if (proto && typeof proto.setWindowOpenHandler === 'function' && !proto.__smokeWrapped) {
    const origSetHandler = proto.setWindowOpenHandler
    proto.setWindowOpenHandler = function (handler) {
      return origSetHandler.call(this, (details) => {
        const verdict = handler(details)
        emit({
          type: 'window-open',
          wc: this.id,
          url: clip(details && details.url, 500),
          disposition: details && details.disposition,
          action: verdict && verdict.action
        })
        // The app's `createWindow` (the adopted guest goes into a Zenium window): whether it ran
        // and what it made of the guest, or the exception that stopped it.
        if (verdict && typeof verdict.createWindow === 'function') {
          const create = verdict.createWindow
          verdict.createWindow = (options) => {
            const guest = options && options.webContents
            try {
              const made = create(options)
              emit({
                type: 'create-window',
                wc: this.id,
                guest: guest ? guest.id : null,
                made: made ? made.id : null,
                windows: BrowserWindow.getAllWindows().length
              })
              return made
            } catch (err) {
              emit({
                type: 'create-window',
                wc: this.id,
                guest: guest ? guest.id : null,
                error: clip((err && err.stack) || err)
              })
              throw err
            }
          }
        }
        return verdict
      })
    }
    proto.__smokeWrapped = true
  }
  // The engine's clears, timed: "clear browsing data" ends in `session.clearStorageData`,
  // `clearCache` and `clearCodeCaches` (src/main/platform/sessions.ts), so the clear-on-exit
  // scenario reads from these whether a run happened, on which partition and how long the engine
  // took. The methods sit on the Session prototype (gin's constructible classes fill it); the
  // wrap is recorded in the hook result, so a build where they moved fails the step in words.
  const sessionProto = safe(() => Object.getPrototypeOf(session.defaultSession), null)
  const sessionClears = []
  if (sessionProto && !sessionProto.__smokeWrapped) {
    for (const name of ['clearStorageData', 'clearCache', 'clearCodeCaches']) {
      const orig = sessionProto[name]
      if (typeof orig !== 'function') continue
      sessionProto[name] = function (...args) {
        const t0 = Date.now()
        const storagePath = safe(() => this.storagePath, null)
        const opt = args[0] && typeof args[0] === 'object' ? args[0] : undefined
        const outcome = orig.apply(this, args)
        Promise.resolve(outcome).then(
          () =>
            emit({
              type: 'session-clear',
              method: name,
              storagePath,
              options: opt,
              ok: true,
              ms: Date.now() - t0
            }),
          (err) =>
            emit({
              type: 'session-clear',
              method: name,
              storagePath,
              options: opt,
              ok: false,
              error: clip((err && err.message) || err),
              ms: Date.now() - t0
            })
        )
        return outcome
      }
      sessionClears.push(name)
    }
    sessionProto.__smokeWrapped = true
  }
  // What service workers log, per session: an MV3 background worker's console has no
  // webContents, so its lines come through the session's ServiceWorkers `console-message`
  // (the mv3-worker scenario reads its fixture's probe off these; a worker error from an
  // extension is a failure). Wired for the partitions named in the options – the default
  // container's, which exists from the app's start (src/main/platform/sessions.ts partitionFor)
  // – and for every session created from here on. Electron 44's details: `message`, `level`
  // (0–3: verbose, info, warning, error), `sourceUrl`, `lineNumber`, `versionId`.
  const workerPartitions = []
  const hookWorkers = (ses, partition) => {
    const workers = safe(() => ses.serviceWorkers, null)
    if (!workers || workers.__smokeHooked) return
    workers.__smokeHooked = true
    workerPartitions.push(partition)
    workers.on('console-message', (_e, d) => {
      const detail = d && typeof d === 'object' ? d : {}
      emit({
        type: 'worker-console',
        partition,
        level: detail.level,
        message: clip(detail.message),
        sourceUrl: detail.sourceUrl,
        line: detail.lineNumber,
        versionId: detail.versionId
      })
    })
  }
  for (const partition of options.workerPartitions || []) {
    hookWorkers(
      safe(() => session.fromPartition(partition), null),
      partition
    )
  }
  app.on('session-created', (ses) =>
    hookWorkers(ses, safe(() => ses.storagePath, null) || `session-${workerPartitions.length}`)
  )
  app.on('browser-window-created', (_e, w) =>
    emit({ type: 'window-created', window: w.id, windows: BrowserWindow.getAllWindows().length })
  )
  app.on('child-process-gone', (_e, details) => emit({ type: 'child-process-gone', ...details }))
  app.on('before-quit', () => {
    smoke.quitting = true
    emit({ type: 'before-quit' })
  })
  // A second listener makes Electron skip its modal "A JavaScript error occurred in the main
  // process" box; the exception is recorded (and gated) instead of blocking the run.
  process.on('uncaughtException', (err) =>
    emit({ type: 'main-uncaught-exception', message: clip((err && err.stack) || err) })
  )
  process.on('unhandledRejection', (reason) =>
    emit({ type: 'main-unhandled-rejection', message: clip((reason && reason.stack) || reason) })
  )

  // Native popup menus (page context menu, the toolbar "Menu" button) would wait for a real user:
  // record their items, close them after a delay, or pick one item by label for the harness.
  // A label on Windows and Linux carries its Alt mnemonic's marker (`&Delete`, `Cu&t`; W7-2) and
  // a literal `&` doubled: the harness reads it as the menu draws it – the marker gone, `&&` an
  // `&` – and matches a pick on that reading.
  const readLabel = (label) => (typeof label === 'string' ? label.replace(/&(&?)/g, '$1') : label)
  const describe = (items) =>
    (items || []).map((i) => ({
      label: readLabel(i.label),
      type: i.type,
      role: i.role,
      enabled: i.enabled,
      submenu: i.submenu ? describe(i.submenu.items) : undefined
    }))
  const findItem = (items, label) => {
    for (const i of items || []) {
      if (readLabel(i.label) === label) return i
      const sub = i.submenu ? findItem(i.submenu.items, label) : null
      if (sub) return sub
    }
    return null
  }
  const origPopup = Menu.prototype.popup
  Menu.prototype.popup = function (popupOptions) {
    const entry = { t: Date.now(), items: describe(this.items), closed: false, picked: null }
    smoke.menus.push(entry)
    emit({ type: 'menu-popup', labels: entry.items.map((i) => i.label || i.type || i.role) })
    const pick = smoke.autoPickMenuItem
    if (pick) {
      smoke.autoPickMenuItem = null
      const item = findItem(this.items, pick)
      setTimeout(() => {
        try {
          this.closePopup()
          entry.closed = true
        } catch (e) {
          entry.closeError = String(e && e.message)
        }
        if (!item) entry.pickError = `no menu item labelled ${pick}`
        else {
          try {
            item.click(undefined, BrowserWindow.getFocusedWindow() || undefined, undefined)
            entry.picked = pick
          } catch (e) {
            entry.pickError = String(e && e.message)
          }
        }
      }, 150)
    } else if (smoke.autoCloseMenuMs > 0) {
      setTimeout(() => {
        try {
          this.closePopup()
          entry.closed = true
        } catch (e) {
          entry.closeError = String(e && e.message)
        }
      }, smoke.autoCloseMenuMs)
    }
    return origPopup.call(this, popupOptions)
  }

  // Nobody is there to answer a native dialog: record it as a failure and answer it.
  const wrapDialog = (name, kind) => {
    const orig = dialog[name]
    if (typeof orig !== 'function') return
    dialog[name] = function (...args) {
      const o =
        args.find((a) => a && typeof a === 'object' && !('id' in a && 'webContents' in a)) || {}
      const strings = args.filter((a) => typeof a === 'string')
      const entry = {
        t: Date.now(),
        method: name,
        message: o.message ?? o.title ?? strings[0],
        detail: o.detail ?? strings[1],
        buttons: o.buttons
      }
      smoke.dialogs.push(entry)
      emit({ type: 'dialog', ...entry })
      if (kind === 'message-sync') return 0
      if (kind === 'message') return Promise.resolve({ response: 0, checkboxChecked: false })
      if (kind === 'file-sync') return undefined
      if (kind === 'file') return Promise.resolve({ canceled: true, filePaths: [], filePath: '' })
      return undefined
    }
  }
  wrapDialog('showMessageBox', 'message')
  wrapDialog('showMessageBoxSync', 'message-sync')
  wrapDialog('showErrorBox', 'error')
  wrapDialog('showOpenDialog', 'file')
  wrapDialog('showOpenDialogSync', 'file-sync')
  wrapDialog('showSaveDialog', 'file')
  wrapDialog('showSaveDialogSync', 'file-sync')

  // The chrome's layout reports – `layout.report`, the placements the chrome asks of the core
  // for every page view it shows (a split's panes among them; useLayoutReporter.ts) – read off
  // the app's one `zen:cmd` invoke handler on its way through: Electron keeps the handlers in
  // ipcMain's `_invokeHandlers` map (Electron 44, lib/browser/api/ipc-main-impl.ts), and the
  // app's is wrapped there. The last 64, stamped and named for the window whose chrome sent
  // them; `layouts` stays null where the map or the handler is not there, and a reader says so.
  smoke.layouts = null
  const invokeHandlers = safe(() => ipcMain._invokeHandlers, null)
  const cmdHandler = invokeHandlers instanceof Map ? invokeHandlers.get('zen:cmd') : null
  if (typeof cmdHandler === 'function') {
    smoke.layouts = []
    invokeHandlers.set('zen:cmd', (event, ...rest) => {
      if (rest[0] === 'layout.report') {
        const w = safe(() => BrowserWindow.fromWebContents(event.sender), null)
        smoke.layouts.push({ t: Date.now(), windowId: w ? w.id : null, report: rest[1] })
        if (smoke.layouts.length > 64) smoke.layouts.splice(0, smoke.layouts.length - 64)
      }
      return cmdHandler(event, ...rest)
    })
  }
  return {
    hooked: true,
    transport: smoke.transport,
    sessionClears,
    workerPartitions,
    layoutReports: smoke.layouts !== null
  }
}

// The persistent session every extension loads into (src/main/platform/sessions.ts partitionFor:
// the default container's), whose service workers' console the hook listens to.
const DEFAULT_CONTAINER_PARTITION = 'persist:zen-default'

// ---------------------------------------------------------------------------------------------
// Event classification: every hook event that counts as a failure becomes a failure record
// (kind, message, source) the allowlist can match.
// ---------------------------------------------------------------------------------------------

const ERROR_LEVELS = new Set(['error', 3])
const INTERNAL_SOURCE = /electron\/js2c|sandbox_bundle|sandboxed_renderer|preload|node:electron/i
const INTERNAL_URL = /^(zen:|about:blank|file:|chrome-error:|devtools:|$)/
const CLEAN_REASONS = new Set(['clean-exit'])

function failureFromEvent(e, scenario) {
  const base = { scenario, at: e.t, quitting: Boolean(e.quitting) }
  switch (e.type) {
    case 'console': {
      if (!ERROR_LEVELS.has(e.level)) return null
      const source = [e.sourceId, e.line].filter((v) => v !== undefined && v !== '').join(':')
      if (e.chrome)
        return { ...base, kind: 'chrome-console-error', message: e.message, source, url: e.url }
      if (INTERNAL_SOURCE.test(e.sourceId || '') || INTERNAL_URL.test(e.url || '')) {
        return { ...base, kind: 'view-console-error', message: e.message, source, url: e.url }
      }
      // A web page's own console error: recorded (info) but not gated.
      return {
        ...base,
        kind: 'page-console-error',
        message: e.message,
        source,
        url: e.url,
        info: true
      }
    }
    case 'worker-console': {
      // An extension's background worker logging an error (Zenium's own layer failing to
      // install says so here, as `[zenium] …`) gates; a site's worker is the site's business.
      if (e.level !== 3) return null
      const source = [e.sourceUrl, e.line].filter((v) => v !== undefined && v !== '').join(':')
      return {
        ...base,
        kind: 'worker-console-error',
        message: e.message,
        source,
        url: e.sourceUrl,
        info: !/^chrome-extension:\/\//.test(e.sourceUrl || '')
      }
    }
    case 'render-process-gone':
    case 'child-process-gone': {
      if (CLEAN_REASONS.has(e.reason)) return null
      const what = e.type === 'child-process-gone' ? `${e.type} ${e.serviceName || ''}` : e.type
      return {
        ...base,
        kind: 'process-gone',
        message: `${what} reason=${e.reason} exitCode=${e.exitCode} url=${e.url || ''}`.trim(),
        // Renderers torn down while the app quits are not crashes.
        info: Boolean(e.quitting)
      }
    }
    case 'unresponsive':
      return {
        ...base,
        kind: 'process-gone',
        message: `webContents ${e.wc} unresponsive (${e.url})`
      }
    case 'preload-error':
      return { ...base, kind: 'preload-error', message: e.message, source: e.preloadPath }
    case 'main-uncaught-exception':
    case 'main-unhandled-rejection':
      return { ...base, kind: 'main-exception', message: `${e.type}: ${e.message}` }
    case 'dialog':
      return {
        ...base,
        kind: 'dialog',
        message: `${e.method}: ${e.message ?? ''}${e.detail ? ` - ${e.detail}` : ''}`
      }
    default:
      return null
  }
}

// ---------------------------------------------------------------------------------------------
// App session: one launch of the executable with one profile.
// ---------------------------------------------------------------------------------------------

class Session {
  constructor(scenario, userData, { args = [], env = {} } = {}) {
    this.scenario = scenario
    this.userData = userData
    this.extraArgs = args
    this.extraEnv = env
    this.eventsFile = path.join(outDir, `${scenario}-main-events.jsonl`)
    fs.writeFileSync(this.eventsFile, '')
    this.stderr = []
    this.stdout = []
    this.pageErrors = []
    this.steps = []
    this.timings = {}
    this.exit = null
    this.quitStartedAt = null
    this.killedAt = null
    this.mainWindowId = null
    /** The launched process (cmd.exe on Windows, see `launch`) and the browser process itself. */
    this.pid = null
    this.appPid = null
  }

  launchArgs() {
    return [...EXTRA_ARGS, `--user-data-dir=${this.userData}`, ...this.extraArgs]
  }

  launchEnv() {
    const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '1', ...isolationEnv, ...this.extraEnv }
    // Electron's --no-sandbox from the environment: a sandboxed leg launches without it (the
    // result's `sandbox` facts say whether the run's environment carried it).
    if (SANDBOX) delete env.ELECTRON_DISABLE_SANDBOX
    return env
  }

  async launch() {
    const t0 = Date.now()
    // The run's first launch is the cold one (FIRST_LAUNCH_RENDER_BUDGET_MS); the counter moves
    // whatever becomes of it, since the launch after a failed first one is a warm launch too.
    this.renderBudgetMs = launchesSoFar === 0 ? FIRST_LAUNCH_RENDER_BUDGET_MS : RENDER_BUDGET_MS
    launchesSoFar++
    log(`launching ${opts.exe} ${this.launchArgs().join(' ')} (${this.scenario})`)
    const tLaunch = Date.now()
    this.app = await electron.launch({
      executablePath: opts.exe,
      args: this.launchArgs(),
      env: this.launchEnv(),
      // Playwright 1.63's Electron launcher puts --no-sandbox in front of the arguments on Linux
      // unless told not to (up to 1.62 it did so only for root). The leg's own arguments decide
      // here: ci.yml's --no-sandbox legs pass the switch themselves, a --sandbox leg passes none
      // (run 35851382792's sandboxed leg saw the switch it never passed).
      chromiumSandbox: true,
      // Playwright would otherwise emulate prefers-color-scheme: light on every page it attaches
      // to; null means the pages follow the OS / nativeTheme like they do for a user.
      colorScheme: null,
      timeout: 90000
    })
    // Every launch phase, timed: which one ate the wait is the evidence a render-budget failure
    // needs (W8-H2: two isolated ~10.05–10.09 s `launchMs` on windows-x64 unpacked, app painted
    // meanwhile, phase unknown). `launchResolveMs` is Playwright's own handshake – the spawn, the
    // two debugger lines, both sockets, the CDP attach and its first two main-process commands;
    // the evaluates below run against the MAIN process too. The app's side of the same clock is
    // read where it stands: the OS's process creation and Node's start (`processStartMs`,
    // `nodeStartMs`, off the pid evaluate) and the chrome document's start and paint
    // (`chromeNavStartMs`, `firstPaintMs`, off its performance timeline).
    this.timings.launchResolveMs = Date.now() - tLaunch
    // A main process blocked by a synchronous native dialog never answers an evaluate: fence
    // every call so the step fails instead of the whole run stalling.
    const rawEvaluate = this.app.evaluate.bind(this.app)
    this.app.evaluate = (fn, arg) =>
      withTimeout(rawEvaluate(fn, arg), EVALUATE_TIMEOUT_MS, 'app.evaluate')
    const proc = this.app.process()
    this.pid = proc.pid
    proc.stderr?.on('data', (d) => this.stderr.push(d.toString()))
    proc.stdout?.on('data', (d) => this.stdout.push(d.toString()))
    this.exitPromise = new Promise((resolve) => {
      proc.on('exit', (code, signal) => {
        this.exit = { code, signal, at: Date.now() }
        resolve(this.exit)
      })
    })
    this.app.on('window', (page) => this.attachPage(page))
    for (const p of this.app.windows()) this.attachPage(p)
    const tHook = Date.now()
    this.hookResult = await this.app.evaluate(hookMain, {
      eventsFile: this.eventsFile,
      workerPartitions: [DEFAULT_CONTAINER_PARTITION]
    })
    this.timings.hookMs = Date.now() - tHook
    this.timings.launchMs = Date.now() - t0
    // The browser process's own pid. Playwright 1.63 launches Electron on Windows through
    // cmd.exe (`shell: true` in its Electron launcher), so `proc.pid` is the shell's there and
    // a taskkill or a window enumeration keyed on it misses the app (run 36020202657 saw no
    // windows under it and a kill that left the app running); on Linux and macOS both are one.
    const tPid = Date.now()
    const main = await this.app.evaluate(() => ({
      pid: process.pid,
      // Electron's `process.getCreationTime`: the OS's creation time of this process, epoch ms.
      createdAt: typeof process.getCreationTime === 'function' ? process.getCreationTime() : null,
      uptimeMs: Math.round(process.uptime() * 1000)
    }))
    this.timings.pidMs = Date.now() - tPid
    this.appPid = main.pid
    // The app's own clock against the launch's: when the OS created the browser process (the
    // spawn through cmd.exe and anything that held the executable before it ran) and when Node
    // started in it – both offsets from `t0`, so a wait before the app existed reads apart from
    // one while it was booting.
    if (typeof main.createdAt === 'number' && Number.isFinite(main.createdAt)) {
      this.timings.processStartMs = Math.max(0, Math.round(main.createdAt - t0))
    }
    this.timings.nodeStartMs = Math.max(0, Date.now() - t0 - main.uptimeMs)
    const tPage = Date.now()
    this.chrome = await this.waitForChromePage(RENDER_WAIT_MS)
    this.timings.chromePageMs = Date.now() - tPage
    const tRoot = Date.now()
    await this.chrome.locator('[data-testid="chrome-root"]').waitFor({
      state: 'attached',
      timeout: RENDER_WAIT_MS
    })
    this.timings.rootAttachMs = Date.now() - tRoot
    this.timings.chromeRenderedMs = Date.now() - t0
    // The renderer's own first paint, relative to this launch's start: read cross-process from the
    // chrome page's performance timeline (`timeOrigin` + the paint entry, both wall-clock epoch ms
    // like `t0`), so it is the renderer thread's answer and not gated on the main process the
    // evaluates above wait on. The render budget is judged on this; `chromeRenderedMs` and the
    // per-phase timings stay as the launch handshake's record (`readChromePaint`, render-timing.mjs).
    // The root attaches before the frame that shows it is presented – the paint entry landed
    // 39–47 ms before this read on several windows-x64 launches and after it on `restore`'s (run
    // 36366601282) – so the read waits for the entry: what is left of the budget, within
    // [PAINT_READ_GRACE_MS, PAINT_READ_MAX_MS].
    const paint = await this.readChromePaint(
      t0,
      Math.min(
        PAINT_READ_MAX_MS,
        Math.max(PAINT_READ_GRACE_MS, this.renderBudgetMs - (Date.now() - t0))
      )
    )
    this.timings.chromeNavStartMs = paint.chromeNavStartMs
    this.timings.firstPaintMs = paint.firstPaintMs
    this.timings.paintReadMs = paint.waitedMs
    await this.traceFocus()
    this.mainWindowId = await this.app.evaluate(({ BrowserWindow }) => {
      const wins = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)
      return wins.length ? wins[0].id : null
    })
    if (IS_LINUX && !displaySize) {
      // Physical size of the Xvfb screen for ffmpeg's x11grab.
      displaySize = await this.app.evaluate(({ screen }) => {
        const d = screen.getPrimaryDisplay()
        return {
          width: Math.round(d.size.width * d.scaleFactor),
          height: Math.round(d.size.height * d.scaleFactor)
        }
      })
    }
    return this
  }

  /**
   * The chrome document's own clock as millisecond offsets from this launch's `t0`, read from
   * the renderer's `performance` timeline: `chromeNavStartMs` is `timeOrigin` (the document's
   * navigation start, wall-clock epoch ms – when the main process had the window up and loading)
   * minus `t0` (also `Date.now()` epoch ms on the same machine, so the two are comparable across
   * processes); `firstPaintMs` adds the latest `paint` entry's `startTime`. The evaluate runs on
   * the renderer thread, so it is not delayed by a busy main process the way `chromeRenderedMs`
   * is. A document with no paint entry yet is watched for one (`PerformanceObserver`, the
   * buffered entries included) up to `waitMs`, and `waitedMs` says how long that took. Each
   * reads null when the renderer reported no such entry in that time or could not answer – the
   * caller then judges the budget on `chromeRenderedMs`, as before (render-timing.mjs
   * `renderTimeForBudget`).
   */
  async readChromePaint(t0, waitMs = PAINT_READ_GRACE_MS) {
    const out = { chromeNavStartMs: null, firstPaintMs: null, waitedMs: null }
    const started = Date.now()
    try {
      const reading = await this.chrome.evaluate(
        (limitMs) =>
          new Promise((resolve) => {
            const latest = () => {
              const paints = performance.getEntriesByType('paint')
              return paints.length ? Math.max(...paints.map((p) => p.startTime)) : null
            }
            let settled = false
            let observer = null
            const finish = () => {
              if (settled) return
              settled = true
              if (observer) observer.disconnect()
              resolve({ timeOrigin: performance.timeOrigin, paint: latest() })
            }
            if (latest() !== null) return finish()
            try {
              observer = new PerformanceObserver(() => finish())
              observer.observe({ type: 'paint', buffered: true })
            } catch {
              observer = null
            }
            setTimeout(finish, limitMs)
          }),
        Math.max(0, Math.round(waitMs))
      )
      out.waitedMs = Date.now() - started
      if (reading && typeof reading.timeOrigin === 'number') {
        out.chromeNavStartMs = Math.max(0, Math.round(reading.timeOrigin - t0))
        if (typeof reading.paint === 'number') {
          out.firstPaintMs = Math.max(0, Math.round(reading.timeOrigin + reading.paint - t0))
        }
      }
    } catch {
      // A page gone or an evaluate refused: fall back to the composite reading.
      out.waitedMs = Date.now() - started
    }
    return out
  }

  attachPage(page) {
    if (page.__smokeAttached) return
    page.__smokeAttached = true
    page.on('pageerror', (err) =>
      this.pageErrors.push({
        kind: 'chrome-pageerror',
        scenario: this.scenario,
        at: Date.now(),
        url: page.url(),
        message: String(err && (err.stack || err.message || err)).slice(0, 4000)
      })
    )
    page.on('crash', () => {
      // A renderer going with the process the harness itself killed is no crash.
      if (this.killedAt) return
      this.pageErrors.push({
        kind: 'process-gone',
        scenario: this.scenario,
        at: Date.now(),
        url: page.url(),
        message: 'chrome page crashed (Playwright crash event)'
      })
    })
  }

  /**
   * The windows' chrome pages: the renderer's `index.html` loaded as a window's chrome. Not the
   * popup surface's document (`index.html?surface=popup`, `isPopupSurfaceUrl`): a view inside a
   * window for the autofill picker and the selection's mini menu, without a chrome root, and
   * alive for a while after what it showed went – the walkthrough's find bar leaves a selection
   * behind that puts the mini menu up, and every step that walks the chrome pages for their root
   * (new-window, private-window) would otherwise wait on a page that never has one.
   */
  chromePages() {
    return this.app.windows().filter((p) => isWindowChromeUrl(p.url()))
  }

  async waitForChromePage(timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const pages = this.chromePages()
      if (pages.length) return pages[0]
      await this.app
        .waitForEvent('window', { timeout: Math.max(1, Math.min(2000, deadline - Date.now())) })
        .catch(() => undefined)
    }
    const urls = this.app.windows().map((p) => p.url())
    throw new Error(`no chrome page (file://…/index.html) within ${timeoutMs} ms; pages: ${urls}`)
  }

  /**
   * Playwright turns `Emulation.setFocusEmulationEnabled` on for every page it attaches (its
   * default page overrides), which makes the renderer report itself focused and so pins
   * `document.visibilityState` to `visible` however the window behaves – a page read through the
   * harness would never see `hidden`. This turns it off again, through the page's own Playwright
   * CDP session (the same session that enabled it), so the page's visibility follows its window as
   * it does for a user. Only the `visibility` scenario needs an honest reading and calls it; every
   * other scenario leaves Playwright's default in place. Playwright applies the override once, at
   * page init, so a page just attached is given a moment first (`settleMs`) and this disable is the
   * last word. Matches every attached page whose URL contains `marker`; returns what it did.
   */
  async honestVisibility(marker, { timeoutMs = 8000, settleMs = 600 } = {}) {
    const found = await waitFor(
      () => {
        const pages = this.app.windows().filter((p) => p.url().includes(marker))
        return pages.length ? pages : null
      },
      timeoutMs,
      `a page whose URL contains ${JSON.stringify(marker)} to read its visibility honestly`
    )
    await delay(settleMs)
    const results = []
    for (const page of found) results.push(await this.unpinFocusEmulation(page))
    return { marker, pages: results.length, results }
  }

  /**
   * `Emulation.setFocusEmulationEnabled` off for one Playwright `page`, reached through its own CDP
   * session (`_mainFrameSession._client`, Playwright internals – the harness already uses `toImpl`
   * for `app.process()`). A shape the internals no longer have, or a page gone, is reported rather
   * than thrown so the caller's own reading is what judges the outcome.
   */
  async unpinFocusEmulation(page) {
    try {
      const impl = page._connection?.toImpl?.(page)
      const client = impl?.delegate?._mainFrameSession?._client
      if (!client)
        return { unpinned: false, why: 'no CDP session on the page (Playwright internals moved)' }
      await client.send('Emulation.setFocusEmulationEnabled', { enabled: false })
      return { unpinned: true, url: page.url().slice(0, 80) }
    } catch (e) {
      return { unpinned: false, why: String(e && (e.message || e)).slice(0, 200) }
    }
  }

  /**
   * Runs one fenced step; a failure is recorded, with the screen as it was at that moment
   * (`screen`, the file's name), and the scenario carries on.
   */
  async step(name, fn, { timeoutMs = STEP_TIMEOUT_MS, fatal = false } = {}) {
    const t = Date.now()
    const entry = { name, ok: false, ms: 0 }
    log(`step ${name}: start`)
    try {
      const detail = await withTimeout(fn(), timeoutMs, `step ${name}`)
      entry.ok = true
      if (detail !== undefined) entry.detail = detail
    } catch (e) {
      entry.error = String(e && (e.stack || e.message || e)).slice(0, 4000)
      // What the step had gathered before it failed (an error thrown with a `detail`).
      if (e && typeof e === 'object' && e.detail !== undefined) entry.detail = e.detail
      const screen = grabScreen(`${this.scenario}-${name}-failed`)
      if (screen.ok) entry.screen = screen.file
      log(
        `step ${name} FAILED: ${entry.error.split('\n')[0]}${screen.ok ? ` (screen: ${screen.file})` : ''}`
      )
    }
    entry.ms = Date.now() - t
    this.steps.push(entry)
    log(`step ${name}: ${entry.ok ? 'ok' : 'fail'} (${entry.ms} ms)`)
    if (!entry.ok && fatal) throw new Error(`fatal step ${name}: ${entry.error.split('\n')[0]}`)
    return entry
  }

  readEvents() {
    const out = []
    let text = ''
    try {
      text = fs.readFileSync(this.eventsFile, 'utf8')
    } catch {
      return out
    }
    const fromStderr = this.stderr
      .join('')
      .split(/\r?\n/)
      .filter((l) => l.startsWith('SMOKE_EVENT '))
      .map((l) => l.slice('SMOKE_EVENT '.length))
    for (const line of [...text.split('\n'), ...fromStderr]) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line))
      } catch {
        // a line cut short by the process exiting
      }
    }
    return out.sort((a, b) => a.t - b.t)
  }

  window(id = this.mainWindowId) {
    return this.app.evaluate(({ BrowserWindow }, wid) => {
      const w = (wid && BrowserWindow.fromId(wid)) || BrowserWindow.getAllWindows()[0]
      if (!w || w.isDestroyed()) return null
      return {
        id: w.id,
        title: w.getTitle(),
        bounds: w.getBounds(),
        visible: w.isVisible(),
        focused: w.isFocused(),
        maximized: w.isMaximized(),
        fullScreen: w.isFullScreen(),
        minimized: w.isMinimized()
      }
    }, id)
  }

  windowCount() {
    return this.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  }

  /**
   * Tab pages: every webContents that is not a window's chrome page, not the popup surface's
   * document (`isPopupSurfaceUrl`; a view of the window's, not a page of it) and not devtools.
   */
  async tabs() {
    const views = await this.app.evaluate(({ webContents, BrowserWindow }) => {
      const chromeIds = new Set(BrowserWindow.getAllWindows().map((w) => w.webContents.id))
      return webContents
        .getAllWebContents()
        .filter((wc) => {
          try {
            return !chromeIds.has(wc.id) && !wc.getURL().startsWith('devtools://')
          } catch {
            return false
          }
        })
        .map((wc) => ({
          id: wc.id,
          url: wc.getURL(),
          title: wc.getTitle(),
          loading: wc.isLoading(),
          zoomFactor: wc.getZoomFactor()
        }))
    })
    return views.filter((view) => !isPopupSurfaceUrl(view.url))
  }

  async waitForTab(urlPrefix, timeoutMs = 30000) {
    return waitFor(
      async () => (await this.tabs()).find((t) => t.url.startsWith(urlPrefix) && !t.loading),
      timeoutMs,
      `tab ${urlPrefix} loaded`,
      250
    )
  }

  sidebarTab(title, page = this.chrome) {
    return page.locator('[data-testid="tab-title"]').filter({ hasText: title })
  }

  /**
   * Keyboard shortcut through webContents.sendInputEvent on the window's chrome page: the same
   * browser-side path a physical key press takes into Electron's before-input-event, where the
   * app's shortcut table lives. (Playwright's CDP key events are delivered to the renderer only.)
   */
  press(combo, windowId = this.mainWindowId) {
    return this.sendKeys(combo, ['keyDown', 'keyUp'], windowId)
  }

  /** The chord's keys pressed and kept down – `releaseKeys` lets them go (the quit hold, session-08). */
  holdKeys(combo, windowId = this.mainWindowId) {
    return this.sendKeys(combo, ['keyDown'], windowId)
  }

  releaseKeys(combo, windowId = this.mainWindowId) {
    return this.sendKeys(combo, ['keyUp'], windowId)
  }

  /** The keys sent; resolves with `{ at }`, the app's clock as the first went out. */
  sendKeys(combo, types, windowId) {
    const { key, modifiers } = keyEventParts(combo)
    return this.app.evaluate(
      ({ BrowserWindow }, { key, modifiers, windowId, types }) => {
        const w =
          (windowId && BrowserWindow.fromId(windowId)) ||
          BrowserWindow.getFocusedWindow() ||
          BrowserWindow.getAllWindows()[0]
        if (!w || w.isDestroyed()) throw new Error('no window to send keys to')
        w.focus()
        w.webContents.focus()
        const at = Date.now()
        for (const type of types) w.webContents.sendInputEvent({ type, keyCode: key, modifiers })
        return { at }
      },
      { key, modifiers, windowId, types }
    )
  }

  /**
   * The chord's keys down, and up again `holdForMs` later BY THE APP'S OWN CLOCK (W8-F9): one
   * evaluate in the main process sends the key down, schedules the key up on a timer there and
   * resolves once it has gone out, with `{ downAt, upAt, released, error }` – both moments from
   * the app's `Date.now()` (the harness's wall clock on the same machine), `released` false with
   * the reason when the key up could not be sent (the window gone). The hold's length so holds no
   * inspector or renderer round trip: the quit-hold scenario's `hold-release` used to time it
   * from the harness – key down, app.getState polls, key up – and on macos-x64 one poll's round
   * trip outlasted the hold's 1500 ms, so the app quit on the hold before the release was sent
   * (five reds in 37 h, the arm64 twin green every time). A quit under the hold takes the target
   * away before the timer fires; the caller reads that off the rejection.
   */
  holdKeysFor(combo, holdForMs, windowId = this.mainWindowId) {
    const { key, modifiers } = keyEventParts(combo)
    return this.app.evaluate(
      ({ BrowserWindow }, { key, modifiers, windowId, holdForMs }) =>
        new Promise((resolve, reject) => {
          const w =
            (windowId && BrowserWindow.fromId(windowId)) ||
            BrowserWindow.getFocusedWindow() ||
            BrowserWindow.getAllWindows()[0]
          if (!w || w.isDestroyed()) {
            reject(new Error('no window to send keys to'))
            return
          }
          w.focus()
          w.webContents.focus()
          const downAt = Date.now()
          w.webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
          setTimeout(() => {
            const upAt = Date.now()
            let released = false
            let error = null
            try {
              if (w.isDestroyed()) error = 'the window was gone'
              else {
                w.webContents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
                released = true
              }
            } catch (e) {
              error = String(e && e.message ? e.message : e)
            }
            resolve({ downAt, upAt, released, error })
          }, holdForMs)
        }),
      { key, modifiers, windowId, holdForMs }
    )
  }

  /** The core's state as the chrome reads it (`app.getState`). */
  appState(page = this.chrome) {
    return page.evaluate(() => window.zen.invoke('app.getState'))
  }

  /**
   * Whether the quit chord holds on this host (session-08): a Mac with "Warn Before Quitting
   * (⌘Q)" set, which it is by default. Elsewhere the chord quits at once, whatever the setting
   * – unless the app was launched with `--test-quit-hold` (the drives' stand-in, which holds
   * on every OS), which a run under an X server can pass in --extra-args to walk this path.
   */
  async quitChordHolds() {
    if (!IS_MAC && !QUIT_HOLD_EVERYWHERE) return false
    const state = await this.appState()
    return state.settings.warnBeforeQuitting !== false
  }

  /**
   * The quit chord held until the app quits (session-08, Chrome's "Hold ⌘Q to Quit"): the keys
   * go down and stay down – a key up before the hold's 1500 ms releases it and nothing quits –
   * while the chrome's state is read for the hold ("Hold ⌘Q to quit" is up: `window.quitHold`
   * names the chord and the duration), and they come up again only once the app has exited or
   * the hold has had its time and a margin (a downloads question or a slow teardown can keep
   * the app alive past it; a hold that ran its time quits whatever the keys do after). Returns
   * what was seen: the hold's state, whether the exit came within the hold, `downAt`, the key
   * down's moment on the app's clock, and `polls`, every read of the state.
   *
   * The reads are bounded (`readHold`, W8-H6): one that has not answered within
   * HOLD_READ_BOUND_MS counts as stalled and the next goes out, so a slow round trip cannot
   * swallow the whole hold. It did – macos-x64, run 36816729301, `visibility`: the one read in
   * flight hung from the key down until the quit closed its target, 2.5 s later, and its
   * closed-target fallback read as "no hold" although the hold had armed, run and quit the app.
   *
   * No exit by then is read BEFORE the keys come up (W8-F9): the chrome's `window.quitHold` and
   * the main process, one `sampleQuit` into `trace` – a hold still up says the hold's timer never
   * fired, none says it fired (and its quit was refused or stalled) or was cancelled – which is
   * what a "did not exit" failure could not tell afterwards (macos-x64 `dark/quit`, run
   * 36295201671: no before-quit for 17.8 s, the main process answering, nothing recorded between
   * the chord and the forced close).
   */
  async holdQuitChord(trace = []) {
    const sentAt = Date.now()
    const down = await Promise.race([unlessTargetClosed(this.holdKeys(QUIT_COMBO)), delay(3000)])
    const read = () => this.appState().then((st) => st.window.quitHold)
    const { panel, polls } = await readHold(read, { since: sentAt })
    // The screen while the keys are down: "Hold ⌘Q to quit" over the page, as the Mac draws it
    // (no bring-to-front or settle first – the hold has 1500 ms, and a screencapture takes
    // most of a second of it on a runner).
    const shot = panel && !panel.error ? grabScreen(`${this.scenario}-quit-hold`) : null
    const exit = await exitWithin(
      this.exitPromise,
      QUIT_HOLD_MS + QUIT_HOLD_MARGIN_MS,
      this.quitStartedAt
    )
    // The keys come up only if the app is still there to see them: a quit that began at the
    // hold's end but has not exited within the margin (a slow teardown on a runner) has torn its
    // windows down already, so the release finds none – the quit under way, not a fault; the
    // exit budget that follows in `quitGracefully` judges it.
    if (!exit) {
      await this.sampleQuit(trace, this.quitStartedAt)
      await Promise.race([
        unlessNoWindow(unlessTargetClosed(this.releaseKeys(QUIT_COMBO))),
        delay(3000)
      ])
    }
    return {
      panel,
      shot,
      exitedDuringHold: Boolean(exit),
      downAt: down && typeof down === 'object' ? (down.at ?? null) : null,
      polls
    }
  }

  /**
   * The hold's reading for a failure message (`formatHoldRead`): what `hold`, one
   * `holdQuitChord`, polled, and the span from the key down to the first before-quit the hook
   * recorded, measured on the app's clock from `downAt` or, when that was not read, on the
   * harness's from `chordAt`.
   */
  describeHoldRead(hold, chordAt) {
    const first = this.readEvents().find((e) => e.type === 'before-quit')
    return formatHoldRead({
      polls: hold.polls,
      beforeQuitAt: first && typeof first.t === 'number' ? first.t : null,
      downAt: hold.downAt,
      chordAt
    })
  }

  /**
   * One reading of a quit under way, pushed onto `trace` and returned: `at` (ms since `since`,
   * the chord), `quitHold` – the chrome's `window.quitHold` through app.getState (null, the hold's
   * state, or 'gone' / 'blocked' / `{ error }` when the read did not answer within 3 s) – and the
   * main process probed with an evaluate: `main` its state (`probeOutcome`), `windows` and
   * `focused` what the probe counted. Both reads go out together, capped, and never throw: the
   * app may be quitting under them (W8-F9).
   */
  async sampleQuit(trace, since) {
    const at = Date.now() - since
    const [hold, main] = await Promise.all([
      probeOutcome(
        this.appState().then((st) => st.window.quitHold),
        3000
      ),
      probeOutcome(
        this.app.evaluate(({ BrowserWindow }) => ({
          windows: BrowserWindow.getAllWindows().length,
          focused: BrowserWindow.getFocusedWindow() !== null
        })),
        3000
      )
    ])
    const sample = {
      at,
      quitHold:
        hold.state === 'responsive'
          ? hold.value
          : hold.state.startsWith('error')
            ? { error: hold.state.slice('error: '.length) }
            : hold.state,
      main: main.state,
      windows: main.state === 'responsive' ? main.value.windows : null,
      focused: main.state === 'responsive' ? main.value.focused : null
    }
    trace.push(sample)
    return sample
  }

  /**
   * The quit under way read every QUIT_TRACE_EVERY_MS from `from` (a moment on the harness's
   * clock) until the exit or `stop()`, each reading a `sampleQuit` onto `trace` (W8-F9). One
   * reading at a time – a slow answer defers the next, never overlaps it – so a quitting app
   * meets at most one pair of calls in flight. `done` settles once the loop has left.
   */
  traceQuit(trace, { from, since }) {
    let stopped = false
    let wake = () => {}
    const stopping = new Promise((resolve) => {
      wake = resolve
    })
    const done = (async () => {
      let next = from
      while (!stopped && !this.exit) {
        const wait = next - Date.now()
        if (wait > 0) await Promise.race([delay(wait), stopping])
        if (stopped || this.exit) break
        await this.sampleQuit(trace, since)
        next = Math.max(next + QUIT_TRACE_EVERY_MS, Date.now())
      }
    })()
    return {
      stop() {
        stopped = true
        wake()
      },
      done
    }
  }

  bringToFront(windowId = this.mainWindowId) {
    return this.app.evaluate(({ BrowserWindow, app }, wid) => {
      const w =
        (wid && BrowserWindow.fromId(wid)) ||
        BrowserWindow.getAllWindows().find((x) => x.isVisible()) ||
        BrowserWindow.getAllWindows()[0]
      if (w && !w.isDestroyed()) {
        w.show()
        w.focus()
        w.moveTop()
        // Windows keeps another process's active window above an HWND_TOP request from a
        // background process (windows-11-arm leaves a first-logon terminal in the foreground, so
        // every screenshot showed it over the app). A TOPMOST round trip ends with HWND_NOTOPMOST,
        // which places the window above every non-topmost window regardless of activation.
        if (process.platform === 'win32') {
          const wasOnTop = w.isAlwaysOnTop()
          w.setAlwaysOnTop(true)
          w.setAlwaysOnTop(wasOnTop)
        }
      }
      if (app.focus) app.focus({ steal: true })
    }, windowId)
  }

  /** Two animation frames in the chrome page: the last DOM change has been committed and painted. */
  settle(page = this.chrome) {
    return withTimeout(page.evaluate(twoAnimationFrames), 3000, 'settle').catch(() => false)
  }

  /**
   * Waits for the chrome page to run two animation frames; resolves with how long they took, or
   * null when none ran within `timeoutMs`. A page whose DOM is complete but whose window has no
   * frames yet – the GPU process still coming up on a cold launch (the compositor's frames are
   * what drive animation-frame callbacks), the window not shown or occluded – runs no callback at
   * all, so a single evaluate would hang for the whole wait: each attempt is fenced at a second
   * and asked again until the deadline (a stale attempt resolving later goes nowhere).
   */
  async waitForFrames(timeoutMs, page = this.chrome) {
    const t0 = Date.now()
    const deadline = t0 + timeoutMs
    for (;;) {
      const slice = Math.min(1000, deadline - Date.now())
      if (slice <= 0) return null
      const attempt = Date.now()
      const ticked = await withTimeout(page.evaluate(twoAnimationFrames), slice, 'frames').then(
        () => true,
        () => false
      )
      if (ticked) return Date.now() - t0
      // An evaluate that failed outright (the page gone) rather than timing out: not a busy loop.
      if (Date.now() - attempt < slice)
        await delay(Math.min(250, Math.max(0, deadline - Date.now())))
    }
  }

  shot(name) {
    return shot(`${this.scenario}-${name}`, this)
  }

  /**
   * The screen as it stands, nothing done to the app first: no bring-to-front – which shows a
   * hidden window, restores a minimised one (`show()` un-minimises on Windows and macOS) and puts
   * the app's window over a cover a step put up, the very states such a step is photographing –
   * and no settle.
   */
  shotAsIs(name) {
    return grabScreen(`${this.scenario}-${name}`).file
  }

  /** The main window's chrome webContents id (the page the sidebar, URL bar and dialogs live in). */
  chromeWebContentsId(windowId = this.mainWindowId) {
    return this.app.evaluate(({ BrowserWindow }, wid) => {
      const w = (wid && BrowserWindow.fromId(wid)) || BrowserWindow.getAllWindows()[0]
      return w && !w.isDestroyed() ? w.webContents.id : null
    }, windowId)
  }

  /**
   * Where the keyboard is, for the steps that assert it: `chrome` (the window's chrome page, with
   * the focused element's test id when it has one), `tab:<id>` (a page, by its webContents id)
   * or `none`. Asked of the main window's own documents – its chrome, then the views in its
   * content view – and not of `webContents.getFocusedWebContents()`: on macOS a WebContentsView
   * that is in no window (the new tab page the core preloads off the window, core/newtab.ts)
   * reports itself focused once its document commits and goes on saying so, and Electron's
   * answer was that view while the window's keyboard was the chrome's – the URL bar's field with
   * its caret read as `tab:<preload>` on both macOS runners (PR #347, 2026-09-22; `facts` in
   * the step's detail: the chrome focused, its document with the focus and the field active,
   * the one view in the window hidden and not focused). The keyboard is the window's: a view
   * has it only in a window, and the chrome lets go of it (a `blur`) when a view in its window
   * takes it, so the chrome's own word comes first.
   */
  async keyboardOwner(windowId = this.mainWindowId) {
    const owner = await this.app.evaluate(({ BrowserWindow }, wid) => {
      const w = (wid && BrowserWindow.fromId(wid)) || BrowserWindow.getAllWindows()[0]
      if (!w || w.isDestroyed()) return null
      if (w.webContents.isFocused()) return 'chrome'
      const focusedView = (view) => {
        for (const v of view.children || []) {
          const wc = v.webContents
          if (wc && !wc.isDestroyed() && wc.isFocused()) return wc.id
          const inner = focusedView(v)
          if (inner !== null) return inner
        }
        return null
      }
      const id = focusedView(w.contentView)
      return id === null ? null : `tab:${id}`
    }, windowId)
    if (owner === null) return 'none'
    if (owner !== 'chrome') return owner
    const active = await this.chrome
      .evaluate(() => {
        const el = document.activeElement
        return el && el !== document.body ? el.getAttribute('data-testid') || el.tagName : null
      })
      .catch(() => null)
    return active ? `chrome:${active}` : 'chrome'
  }

  /** Rows in the sidebar's tab list (the active space). */
  sidebarTabCount(page = this.chrome) {
    return page.locator('[data-testid="tab"]').count()
  }

  /** The URL bar's field in `page` (a window's chrome page). */
  urlbarInput(page = this.chrome) {
    return page.locator('[data-testid="urlbar-input"]').first()
  }

  /**
   * What the URL bar in `page` shows, for navigation.mjs's newTabPlan: `barVisible`, and
   * `submitTabUrl` – the URL of the tab a submit acts on in place (the field's
   * `data-zen-menu-tab`, looked up in the app state), null when a submit opens a new tab
   * instead, '' for a tab id the state does not list.
   */
  async urlbarState(page = this.chrome) {
    const input = this.urlbarInput(page)
    const barVisible = await input.isVisible().catch(() => false)
    if (!barVisible) return { barVisible, submitTabId: null, submitTabUrl: null }
    const submitTabId = await input.getAttribute('data-zen-menu-tab').catch(() => null)
    if (!submitTabId) return { barVisible, submitTabId: null, submitTabUrl: null }
    const submitTabUrl = await page
      .evaluate(
        async (id) => (await window.zen.invoke('app.getState')).tabs?.[id]?.url ?? '',
        submitTabId
      )
      .catch(() => '')
    return { barVisible, submitTabId, submitTabUrl }
  }

  /**
   * `urlbarState`, after the fresh tab's bar when one is due: a window opens with a tab from its
   * creation (W5-F2, core/browser.ts ensureFirstTab – a profile past onboarding boots to one new
   * tab page, as it did with session restore off), and the core announces that tab's bar 150 ms
   * after the chrome is ready (`newtab.opened`, onChromeReady), which is after the harness's
   * launch step can be done with the chrome root. A bar read as down over an active new tab
   * page is asked again until it is up or `timeoutMs` is out – then the reading stands and
   * newTabPlan opens a tab of its own, as it would over any page with no bar.
   */
  async freshTabBar(timeoutMs = 2000, page = this.chrome) {
    let shown = await this.urlbarState(page)
    if (shown.barVisible) return shown
    const activeUrl = await page
      .evaluate(async () => {
        const state = await window.zen.invoke('app.getState')
        const id = state?.spaces?.find((sp) => sp.id === state.activeSpaceId)?.activeTabId
        return id ? (state.tabs?.[id]?.url ?? null) : null
      })
      .catch(() => null)
    if (!isNewTabUrl(activeUrl)) return shown
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await delay(100)
      shown = await this.urlbarState(page)
      if (shown.barVisible) break
    }
    return shown
  }

  /**
   * The chrome's focused control let go, as the chrome did on `focus.page` until lib/panes.ts
   * pageTookKeyboard kept the URL bar's field (releaseChromeFocus, still the answer for any other
   * control): --force-urlbar-blur's way into the state main's boot smoke failed in.
   */
  blurChromeFocus(page = this.chrome) {
    return page.evaluate(() => {
      const el = document.activeElement
      if (el && el !== document.body) el.blur()
    })
  }

  /**
   * The chrome told that tab `tabId`'s page view took the keyboard: the `focus.page` event as
   * the main process sends it (`zen:event`, platform/window.ts), which the new tab's own view
   * sends as it is shown – on a slow machine after the new-tab bar has focused its field.
   * --force-urlbar-blur's second half (openUrlInNewTab): blurChromeFocus is the chrome's old
   * answer to that event, this the event itself, so what the chrome does with it now – the bar
   * keeps its field and takes the keyboard back (lib/panes.ts pageTookKeyboard) – is what the
   * caret check reads. The view cannot be made to send it from here: under the bar it is hidden,
   * and a hidden view's focus is one the host takes straight back, unreported (platform/views.ts).
   */
  pageTookKeyboard(tabId, windowId = this.mainWindowId) {
    return this.app.evaluate(
      ({ BrowserWindow }, { wid, tabId }) => {
        const w = (wid && BrowserWindow.fromId(wid)) || BrowserWindow.getAllWindows()[0]
        if (!w || w.isDestroyed()) return false
        w.webContents.send('zen:event', 'focus.page', { tabId })
        return true
      },
      { wid: windowId, tabId }
    )
  }

  /** The active tab's id in the app state as the chrome in `page` reads it (null: none). */
  activeTabId(page = this.chrome) {
    return page
      .evaluate(async () => {
        const state = await window.zen.invoke('app.getState')
        return state?.spaces?.find((sp) => sp.id === state.activeSpaceId)?.activeTabId ?? null
      })
      .catch(() => null)
  }

  /**
   * The chrome page in `page` keeps a trace of what moves its keyboard, for a URL bar found with
   * no caret (urlbarCaret's `facts.chrome`): the core's events about the keyboard and the bar
   * (`focus.page`, `newtab.opened`, `urlbar.toggle`, `layout.applied`), the document gaining and
   * losing the window's keyboard (`window.focus` / `window.blur`), and its focused element
   * changing (`focusin` / `focusout`, the element by test id or tag). Installed once per page,
   * at launch; the last 500 entries are kept.
   */
  traceFocus(page = this.chrome) {
    return page
      .evaluate(() => {
        if (window.__zenSmokeFocus) return false
        const trace = []
        const name = (el) => {
          if (!(el instanceof Element)) return null
          if (el === document.body) return 'body'
          return el.getAttribute('data-testid') || el.tagName
        }
        const push = (ev, extra) => {
          if (trace.length >= 500) trace.shift()
          trace.push({ at: Date.now(), ev, ...extra })
        }
        window.zen.on('focus.page', (p) =>
          push('focus.page', { tabId: p?.tabId ?? null, active: name(document.activeElement) })
        )
        window.zen.on('newtab.opened', (p) => push('newtab.opened', { tabId: p?.tabId ?? null }))
        window.zen.on('urlbar.toggle', (p) => push('urlbar.toggle', { mode: p?.mode ?? null }))
        window.zen.on('layout.applied', (p) =>
          push('layout.applied', {
            contentHidden: p?.contentHidden ?? null,
            hid: p?.hid?.length ?? 0,
            shown: p?.shown?.length ?? 0
          })
        )
        window.addEventListener('focus', () =>
          push('window.focus', { active: name(document.activeElement) })
        )
        window.addEventListener('blur', () =>
          push('window.blur', { active: name(document.activeElement) })
        )
        document.addEventListener('focusin', (e) => push('focusin', { el: name(e.target) }), true)
        document.addEventListener(
          'focusout',
          (e) => push('focusout', { el: name(e.target), to: name(e.relatedTarget) }),
          true
        )
        window.__zenSmokeFocus = trace
        return true
      })
      .catch(() => false)
  }

  /**
   * Where the keyboard is as the main process sees it, for a URL bar found with no caret
   * (urlbarCaret's `facts.main`): whether the window has the system's focus, Electron's focused
   * webContents and every webContents that says it is focused (`claimants`, each with whether
   * it is in a window – a view off the window says so on macOS, keyboardOwner), the chrome's,
   * the window's content size (`content`, the box a parked view stands one pixel inside of;
   * views.mjs) and each view in the window's content view – its webContents, whether it is
   * shown, whether it holds the keyboard, its address and bounds.
   */
  keyboardFacts(windowId = this.mainWindowId) {
    return this.app.evaluate(({ BrowserWindow, webContents }, wid) => {
      const w = (wid && BrowserWindow.fromId(wid)) || BrowserWindow.getAllWindows()[0]
      if (!w || w.isDestroyed()) return null
      const contentBounds = w.getContentBounds()
      const focused = webContents.getFocusedWebContents()
      const inWindow = new Set()
      const collect = (view) => {
        for (const v of view.children || []) {
          if (v.webContents) inWindow.add(v.webContents.id)
          collect(v)
        }
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue
        inWindow.add(win.webContents.id)
        collect(win.contentView)
      }
      const claimants = webContents
        .getAllWebContents()
        .filter((wc) => !wc.isDestroyed() && wc.isFocused())
        .map((wc) => ({ wc: wc.id, inWindow: inWindow.has(wc.id), url: wc.getURL().slice(0, 120) }))
      const views = w.contentView.children.map((v) => {
        const wc = v.webContents
        if (!wc) return { view: 'no-webContents' }
        const gone = wc.isDestroyed()
        return {
          wc: wc.id,
          visible: typeof v.getVisible === 'function' ? v.getVisible() : null,
          focused: !gone && wc.isFocused(),
          url: gone ? null : wc.getURL().slice(0, 120),
          bounds: typeof v.getBounds === 'function' ? v.getBounds() : null
        }
      })
      return {
        windowFocused: w.isFocused(),
        focused: focused && !focused.isDestroyed() ? focused.id : null,
        claimants,
        chrome: w.webContents.id,
        chromeFocused: w.webContents.isFocused(),
        content: { width: contentBounds.width, height: contentBounds.height },
        views
      }
    }, windowId)
  }

  /**
   * The caret of the URL bar that is up: whether its field holds the keyboard – the chrome page
   * has it, not a page's view, and the field is the document's active element (keyboardOwner
   * `chrome:urlbar-input`, which reads `webContents.isFocused()` in the main process and the
   * renderer's `document.activeElement`) – read every `everyMs` to a `budgetMs` budget, because
   * the bar taking the keyboard back from the new tab's view (lib/panes.ts pageTookKeyboard →
   * focus.chrome) is an IPC round trip away, and on the windows-arm64 legs (the slow Intel-emulated
   * runner) it took longer than a fixed 3 s wait allowed – the bar found up with no caret after
   * 3097 ms, three times on 2026-09-27 (W8-F10). `{ focused, owner, ms, bar, trace }` for the
   * step's detail: `owner` the last reading, `bar` how the bar came to be up (`found-up`,
   * `accel-t`) and `trace` the stamped polls (`{ ms, owner }`, one per poll); navigation.mjs
   * caretVerdict judges it and its failure carries the trace (the step's own screenshot the still).
   * A caret that does not come also carries the case for the verdict: `owners`, every reading the
   * owner changed with, and `facts` – the main process's view of the keyboard (keyboardFacts, with
   * the field's own focus and selection), its keyboard moves through the budget (hookMain's
   * `keyboard` events) and the chrome's own trace of them (traceFocus).
   */
  async urlbarCaret(bar, budgetMs = CARET_BUDGET_MS, everyMs = CARET_POLL_EVERY_MS) {
    const t0 = Date.now()
    const owners = []
    const trace = []
    for (;;) {
      const owner = await this.keyboardOwner()
      const ms = Date.now() - t0
      if (!owners.length || owners[owners.length - 1].owner !== owner) owners.push({ ms, owner })
      trace.push({ ms, owner })
      if (owner === URLBAR_FIELD_OWNER) return { focused: true, owner, ms, bar, trace }
      if (ms >= budgetMs) {
        const since = t0 - 10000
        const main = await this.keyboardFacts().catch((e) => ({ error: String(e.message || e) }))
        const chrome = await this.chrome
          .evaluate((since) => {
            const el = document.activeElement
            const field = document.querySelector('[data-testid="urlbar-input"]')
            const selection =
              field && typeof field.selectionStart === 'number'
                ? { start: field.selectionStart, end: field.selectionEnd, active: el === field }
                : null
            return {
              hasFocus: document.hasFocus(),
              active:
                el && el !== document.body ? el.getAttribute('data-testid') || el.tagName : null,
              selection,
              trace: (window.__zenSmokeFocus || []).filter((e) => e.at >= since).slice(-200)
            }
          }, since)
          .catch((e) => ({ error: String(e.message || e) }))
        const keyboard = this.readEvents()
          .filter((e) => e.type === 'keyboard' && e.t >= since)
          .map(({ t, wc, chrome, took, visible, url }) => ({ t, wc, chrome, took, visible, url }))
        return { focused: false, owner, ms, bar, owners, trace, facts: { main, chrome, keyboard } }
      }
      await delay(everyMs)
    }
  }

  /**
   * `url` into the URL bar that is up in `page`, submitted: the field focused first – a field
   * that has lost the keyboard while its bar stayed up (closeUrlbar) takes text this way all the
   * same – then filled, then Enter through the window's chrome (press).
   */
  async submitUrl(url, { page = this.chrome, windowId = this.mainWindowId } = {}) {
    const input = this.urlbarInput(page)
    await input.waitFor({ state: 'visible', timeout: 8000 })
    await input.focus()
    await input.fill(url)
    await this.press('Enter', windowId)
  }

  /**
   * One Escape at the URL bar in `page`: its field focused first, when the bar is up, then the
   * key through the window's chrome. The bar's Escape is its field's own key handler – the
   * chrome's document-level Escape stands back while the bar is open (App.tsx useGlobalKeys) –
   * so an Escape the field does not hold the keyboard for closes nothing.
   */
  async escapeUrlbar({ page = this.chrome, windowId = this.mainWindowId } = {}) {
    const input = this.urlbarInput(page)
    if (await input.isVisible().catch(() => false)) {
      await input.focus({ timeout: 1000 }).catch(() => undefined)
    }
    await this.press('Escape', windowId)
  }

  /**
   * Closes the URL bar in `page` when it is up: Escape at its field (escapeUrlbar), up to a
   * second for the bar to go, again while it stays – a bar with rows up takes two (the first
   * Escape puts the rows away). Resolves `{ closed, tries }`, `closed: false` once `timeoutMs`
   * is spent.
   *
   * Field first because the field could have lost the keyboard while the bar stayed up: the
   * chrome used to blur its focused control whenever a page's view took the keyboard
   * (`focus.page` → releaseChromeFocus), and the new tab page the onboarding's end adopts does
   * that a moment after the new-tab bar focused its field – on the runner, after; on a fast
   * machine, before, where the field's later focus() wins. Main's boot smoke had the bar up with
   * no caret in `02-after-onboarding.png` three times on 2026-09-22 (9bdc1c30, 630b7dd7,
   * 7669e6b4); one Escape then did nothing and the 5 s wait for the bar to hide ran out. The
   * chrome now keeps the bar's field through that event (lib/panes.ts pageTookKeyboard); the
   * harness still asks nothing of the caret here (openUrlInNewTab reads it, where it matters).
   */
  async closeUrlbar({ page = this.chrome, windowId = this.mainWindowId, timeoutMs = 8000 } = {}) {
    const input = this.urlbarInput(page)
    if (FORCE_URLBAR_BLUR) await this.blurChromeFocus(page).catch(() => undefined)
    const deadline = Date.now() + timeoutMs
    let tries = 0
    while (await input.isVisible().catch(() => false)) {
      if (Date.now() >= deadline) return { closed: false, tries }
      tries++
      await this.escapeUrlbar({ page, windowId })
      await input.waitFor({ state: 'hidden', timeout: 1000 }).catch(() => undefined)
    }
    return { closed: true, tries }
  }

  /** The ids of every window but the main one. */
  otherWindowIds() {
    return this.app.evaluate(
      ({ BrowserWindow }, main) =>
        BrowserWindow.getAllWindows()
          .filter((w) => w.id !== main)
          .map((w) => w.id),
      this.mainWindowId
    )
  }

  /** `code` run in the top document of tab `tabId` (its main world; a promise it returns is awaited). */
  tabEval(tabId, code) {
    return this.app.evaluate(
      ({ webContents }, { tabId, code }) => {
        const wc = webContents.fromId(tabId)
        if (!wc || wc.isDestroyed()) throw new Error(`tab webContents ${tabId} is gone`)
        return wc.executeJavaScript(code)
      },
      { tabId, code }
    )
  }

  /**
   * The cookies named `name` in the jar of tab `tabId`'s session (its container's partition), and
   * where that partition keeps its files: what the engine holds, read from the main process
   * rather than from the page.
   */
  tabCookies(tabId, name) {
    return this.app.evaluate(
      async ({ webContents }, { tabId, name }) => {
        const wc = webContents.fromId(tabId)
        if (!wc || wc.isDestroyed()) throw new Error(`tab webContents ${tabId} is gone`)
        const cookies = await wc.session.cookies.get({ name })
        return {
          storagePath: wc.session.storagePath,
          cookies: cookies.map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path,
            session: c.session,
            expirationDate: c.expirationDate
          }))
        }
      },
      { tabId, name }
    )
  }

  /**
   * The child frame of tab `tabId` whose document is on `origin`, as the main process sees it:
   * its URL and whether it runs in a process of its own (null while there is no such frame).
   */
  frameIn(tabId, origin) {
    return this.app.evaluate(
      ({ webContents }, { tabId, origin }) => {
        const wc = webContents.fromId(tabId)
        if (!wc || wc.isDestroyed()) return null
        const top = wc.mainFrame
        const frame = top.frames.find((f) => f.url.startsWith(origin))
        if (!frame) return null
        return {
          url: frame.url,
          outOfProcess: frame.processId !== top.processId,
          processId: frame.processId,
          topProcessId: top.processId
        }
      },
      { tabId, origin }
    )
  }

  /** `code` run inside that child frame (its own main world). */
  frameEval(tabId, origin, code) {
    return this.app.evaluate(
      ({ webContents }, { tabId, origin, code }) => {
        const wc = webContents.fromId(tabId)
        const frame =
          wc && !wc.isDestroyed() ? wc.mainFrame.frames.find((f) => f.url.startsWith(origin)) : null
        if (!frame) throw new Error(`no frame on ${origin} in tab ${tabId}`)
        return frame.executeJavaScript(code)
      },
      { tabId, origin, code }
    )
  }

  /**
   * Where the view of tab `tabId` is on the screen: the window's content origin plus the view's
   * bounds within it (DIPs), with the display's scale factor for tools that count device pixels,
   * and under `local` the view's bounds within the window's content – the chrome page's own
   * coordinates, what a layout report's placement names.
   */
  tabViewScreenRect(tabId, windowId = this.mainWindowId) {
    return this.app.evaluate(
      ({ BrowserWindow, screen }, { tabId, windowId }) => {
        const w = BrowserWindow.fromId(windowId)
        if (!w || w.isDestroyed()) return null
        const find = (parent, ox, oy) => {
          for (const v of parent.children || []) {
            const b = v.getBounds()
            if (v.webContents && v.webContents.id === tabId) {
              return { x: ox + b.x, y: oy + b.y, width: b.width, height: b.height }
            }
            const inner = find(v, ox + b.x, oy + b.y)
            if (inner) return inner
          }
          return null
        }
        const local = find(w.contentView, 0, 0)
        if (!local) return null
        const content = w.getContentBounds()
        return {
          x: content.x + local.x,
          y: content.y + local.y,
          width: local.width,
          height: local.height,
          scale: screen.getDisplayMatching(content).scaleFactor,
          local
        }
      },
      { tabId, windowId }
    )
  }

  /**
   * The last layout report the chrome of window `windowId` sent the core (hookMain's read of
   * `layout.report`): `report.placements` – a tab id, the rect its view takes in the window's
   * content (CSS px, the chrome page's coordinates) and its radius – with `contentHidden`,
   * under a stamp. Null while none was seen since the hook; throws where the hook has no read.
   */
  lastLayoutReport(windowId = this.mainWindowId) {
    return this.app.evaluate((_electron, windowId) => {
      const layouts = globalThis.__smoke.layouts
      if (!layouts) {
        throw new Error(
          "no read of the chrome's layout reports: the hook found no zen:cmd invoke handler to wrap"
        )
      }
      for (let i = layouts.length - 1; i >= 0; i--) {
        if (layouts[i].windowId === windowId) return layouts[i]
      }
      return null
    }, windowId)
  }

  /**
   * The chrome's window-modal question ("Close N tabs?" before a window with several tabs
   * closes, "Quit Zenium?" before quitting with several tabs; #129), read from the page: its
   * kind, heading and text, or null while none is up.
   */
  async windowPrompt(page = this.chrome) {
    const prompt = page.locator('[data-window-prompt]').first()
    if (!(await prompt.isVisible().catch(() => false))) return null
    const heading = await prompt.getByRole('heading').first().textContent()
    const text = await prompt.textContent()
    return {
      kind: await prompt.getAttribute('data-window-prompt'),
      heading: (heading ?? '').trim(),
      text: (text ?? '').replace(/\s+/g, ' ').trim()
    }
  }

  /**
   * Nothing chrome-side may stay open between steps: Escape (a menu, a bubble, the find bar, the
   * URL bar from its field), two frames, then a URL bar still up is closed from its field
   * (closeUrlbar) – a bar whose field let go of the keyboard does not hear the first one.
   */
  async reset() {
    await this.press('Escape')
    await this.settle()
    const bar = await this.closeUrlbar()
    if (!bar.closed) {
      throw new Error(`the URL bar stayed up through ${bar.tries} Escapes at its field (reset)`)
    }
  }

  /**
   * Quit the way a user does, with the preset's quit chord. With more than one tab open the chrome
   * first asks "Quit Zenium?" (the "warn before closing a window with multiple tabs" setting is
   * on by default): the question must show exactly then, name the tab count, and its Quit button
   * ends the run. The app has to exit with code 0 within the budget either way.
   *
   * On a Mac the chord is HELD (session-08, Chrome's "Hold ⌘Q to Quit", on by default): a press
   * arms the hold and its key up releases it, and nothing quits; the keys stay down through the
   * hold's 1500 ms and the app quits at its end. The held quit is the confirmation (design
   * language v2 §10.5), so no "Quit Zenium?" comes for the open tabs then. What the hold showed
   * is returned with the exit (`hold`), the macOS runner's evidence of it in every scenario.
   *
   * The exit is the process's exit event and nothing else. From the moment the app quits,
   * Playwright's connections to it are gone – before the process is, by seconds on a slow runner
   * – so a call still in flight then ("Target page, context or browser has been closed") is the
   * quit happening, and an evaluate can neither confirm the exit nor tell a slow teardown from a
   * hang (#148, #157). Callers read state.json only after this returns: the write a graceful
   * quit ends with is the run's last one (#150), complete once the process has exited.
   *
   * A quit still alive at the hold's end and a margin is READ through the budget (W8-F9): the
   * chrome's `window.quitHold` and the main process every QUIT_TRACE_EVERY_MS (`traceQuit`,
   * after `holdQuitChord`'s reading before the release), the hook's before-quit events, and the
   * screen while the app is still up. A "did not exit" failure carries them – `quitHold` at
   * +2.5 s and through the budget, the probes, `before-quit` or none – so it says whether the
   * hold's timer never fired (the hold still up), the hold was cancelled or its quit refused (the
   * hold gone, no before-quit) or the quit stalled after before-quit; `trace` is in the step's
   * detail and in the return. Nothing is read while the quit comes within the hold and margin,
   * so the green path is as before.
   */
  async quitGracefully(budgetMs = QUIT_BUDGET_MS) {
    const tabs = await this.sidebarTabCount().catch(() => 0)
    const holds = await this.quitChordHolds().catch(() => false)
    const expectPrompt = tabs > 1 && !holds
    this.quitStartedAt = Date.now()
    const chordAt = this.quitStartedAt
    const trace = []
    let hold = null
    if (holds) {
      hold = await this.holdQuitChord(trace)
    } else {
      // The chord's evaluate may lose its target: the quit it triggers can take the main-process
      // session down before the reply arrives. The exit event says what happened then.
      await Promise.race([unlessTargetClosed(this.press(QUIT_COMBO)), delay(3000)])
    }
    // The trace's readings start where the hold's margin ends (the held path took that one
    // itself, so its next comes a period later) and go on until the exit or the budget's end.
    const tracer = this.traceQuit(trace, {
      from: chordAt + QUIT_HOLD_MS + QUIT_HOLD_MARGIN_MS + (hold ? QUIT_TRACE_EVERY_MS : 0),
      since: chordAt
    })
    try {
      const prompt = this.chrome.locator('[data-window-prompt="quit"]').first()
      // The wait ends early when the chrome page closes under it: the app quitting without asking.
      const first = await Promise.race([
        this.exitPromise.then(() => 'exit'),
        prompt
          .waitFor({ state: 'visible', timeout: budgetMs })
          .then(() => 'prompt')
          .catch(() => 'no-prompt')
      ])
      let asked = null
      if (first === 'prompt') {
        asked = await this.windowPrompt()
        await shot(`${this.scenario}-quit-prompt`, this)
        if (asked.heading !== 'Quit Zenium?' || !asked.text.includes(`${tabs} tabs`)) {
          throw new Error(
            `quit question reads "${asked.heading}" / "${asked.text}" with ${tabs} tabs open`
          )
        }
        // Quit closes the window the button is in; the click's reply may not make it back.
        await unlessTargetClosed(
          prompt.getByRole('button', { name: 'Quit', exact: true }).click({ timeout: 5000 })
        )
        this.quitStartedAt = Date.now()
      }
      // One budget from the chord (or from Quit): the time the question took to show counts.
      const exit = await exitWithin(this.exitPromise, budgetMs, this.quitStartedAt)
      const ms = Date.now() - this.quitStartedAt
      if (!exit) {
        // Still alive past the bound. Whether the main process answers tells a quit that never
        // started (responsive: the chord went nowhere; a prompt may be up) from a blocked one (a
        // native dialog) from one gone from Playwright's view (windows and debugger closed, the
        // process not ending: a teardown slower than the bound, or stuck).
        tracer.stop()
        await tracer.done
        const last = await this.sampleQuit(trace, chordAt)
        const main = last.main
        const late = main === 'responsive' ? await this.windowPrompt().catch(() => null) : null
        // The hook's before-quit events so far: a quit that began (and stalled after) or none.
        const beforeQuit = this.readEvents()
          .filter((e) => e.type === 'before-quit')
          .map((e) => `+${e.t - chordAt} ms`)
        // The screen while the app is still up; the step's own still comes after the close.
        const stuck = grabScreen(`${this.scenario}-quit-stuck`)
        log(
          `app did not exit within ${budgetMs} ms after ${QUIT_COMBO} (main process ${main}); trace ${formatQuitTrace(trace, chordAt)}; closing`
        )
        await this.forceClose()
        const err = new Error(
          `app did not exit within ${budgetMs} ms after ${QUIT_COMBO}${asked ? ' and Quit' : ''} (main process ${main}; prompt ${JSON.stringify(late)}; before-quit ${beforeQuit.length ? beforeQuit.join(', ') : 'none'}; hold ${hold ? `${JSON.stringify(hold.panel)} (${this.describeHoldRead(hold, chordAt)})` : 'n/a'}; trace ${formatQuitTrace(trace, chordAt)}; still ${stuck.ok ? stuck.file : 'none'}; exit after forceClose ${JSON.stringify(this.exit)})`
        )
        err.detail = { trace, beforeQuit, hold, prompt: late, still: stuck.ok ? stuck.file : null }
        throw err
      }
      if (exit.code !== 0)
        throw new Error(`app exited with code ${exit.code} signal ${exit.signal} after ${ms} ms`)
      if (expectPrompt && !asked)
        throw new Error(`quit went ahead without "Quit Zenium?" although ${tabs} tabs were open`)
      if (!expectPrompt && asked)
        throw new Error(
          `"Quit Zenium?" asked with ${tabs} tab${tabs === 1 ? '' : 's'} open${holds ? ' after the chord was held (the hold is the confirmation)' : ''}: ${JSON.stringify(asked)}`
        )
      if (hold) {
        // The hold must have shown: the chrome's state named it while the keys were down, with
        // the Mac's chord and Chrome's 1500 ms; and the quit must have come from the hold's end,
        // not before it (a quit at the press is the hold not running).
        if (!hold.panel || hold.panel.error || hold.panel.chord !== QUIT_HOLD_CHORD) {
          const err = new Error(
            `the quit chord held showed no hold: ${JSON.stringify(hold.panel)}; ${this.describeHoldRead(hold, chordAt)}`
          )
          err.detail = { hold, trace }
          throw err
        }
        if (hold.panel.durationMs !== QUIT_HOLD_MS) {
          throw new Error(`the hold runs ${hold.panel.durationMs} ms, not ${QUIT_HOLD_MS}`)
        }
        if (ms < QUIT_HOLD_MS) {
          throw new Error(`the app quit ${ms} ms after the chord went down, before the hold's end`)
        }
      }
      return { ms, exit, prompt: asked, hold, ...(trace.length ? { trace } : {}) }
    } finally {
      tracer.stop()
      await tracer.done
    }
  }

  /**
   * End the process the way a crash does: no quit path, no clean-exit marker. The browser
   * process is the one ended (its children follow it); on Windows the cmd.exe Playwright
   * launched it through exits with it, which is the exit the launch promise sees.
   */
  async kill() {
    this.killedAt = Date.now()
    const pid = this.appPid ?? this.pid
    if (IS_WIN) sh('taskkill', ['/F', '/PID', String(pid)], 20000)
    else process.kill(pid, 'SIGKILL')
    const exit = await Promise.race([this.exitPromise, delay(10000).then(() => null)])
    if (!exit) throw new Error(`process ${pid} still alive 10 s after SIGKILL`)
    return exit
  }

  /** Playwright's close() needs a live main-process event loop, so fall back to killing the tree. */
  async forceClose() {
    if (this.exit) return this.exit
    this.quitStartedAt ??= Date.now()
    await Promise.race([this.app.close().catch(() => undefined), delay(8000)])
    if (!this.exit && this.pid) {
      // The tree under the browser process; the launching shell, where there is one, exits
      // with it (a tree kill from the shell's pid would take the browser too, but the shell
      // may already be gone while the app lives on).
      const pid = this.appPid ?? this.pid
      log(`force killing pid ${pid}`)
      if (IS_WIN) sh('taskkill', ['/F', '/T', '/PID', String(pid)], 20000)
      else {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // already gone
        }
      }
      await Promise.race([this.exitPromise, delay(5000)])
    }
    return this.exit
  }

  /** Every failure of this session: failed steps, hook events, Playwright page errors. */
  failures() {
    const out = []
    for (const st of this.steps) {
      if (!st.ok) {
        out.push({
          kind: 'step',
          scenario: this.scenario,
          step: st.name,
          message: st.error,
          ...(st.screen ? { screen: st.screen } : {})
        })
      }
    }
    for (const e of this.readEvents()) {
      const f = failureFromEvent(e, this.scenario)
      if (f) out.push(f)
    }
    out.push(...this.pageErrors)
    return out
  }

  saveLogs() {
    fs.writeFileSync(path.join(outDir, `${this.scenario}-stderr.log`), this.stderr.join(''))
    fs.writeFileSync(path.join(outDir, `${this.scenario}-stdout.log`), this.stdout.join(''))
  }

  summary() {
    const failures = this.failures()
    return {
      scenario: this.scenario,
      pid: this.appPid ?? this.pid,
      launcherPid: this.pid,
      hook: this.hookResult,
      timings: this.timings,
      exit: this.exit,
      steps: this.steps,
      failures,
      events: this.readEvents().length
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------------------------

// Automatic updates stay off in every smoke profile: left on, the app could find a newer release
// within seconds of launching and replace the binary under test on quit. The shortcut preset is
// written out because a state file without one reads as a profile from before the setting and
// gets the one-time "shortcuts now follow Chrome" toast (#126); a first run has the default.
const HARNESS_SETTINGS = {
  updates: { autoCheck: false, autoDownload: false, channel: 'stable' },
  shortcutPreset: 'chrome'
}

/**
 * A profile with the harness settings, past onboarding when asked, plus `settings` on top (a
 * scenario's own, e.g. `privacy.clearOnExit`; the state's sanitisers fill in the rest). A
 * profile of that name from an earlier launch goes first, with the retries every teardown
 * removal runs with (a Chromium helper may still be flushing into it – #392's sign-in smoke).
 */
function freshProfile(name, { onboardingDone = false, settings: extra = {} } = {}) {
  const dir = path.join(profileRoot, name)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  fs.mkdirSync(path.join(dir, 'zen'), { recursive: true })
  const settings = { ...structuredClone(HARNESS_SETTINGS), ...structuredClone(extra) }
  if (onboardingDone) settings.onboardingDone = true
  writeJson(path.join(dir, 'zen', 'state.json'), { version: 2, settings })
  return dir
}

/**
 * The profile's state file as the smoke reads it (profile-state.mjs `readProfileState`), under
 * the store's own rule: `state.json`, else `state.json.bak` – the version the last write
 * replaced, which is what the app reads when a kill landed between the store's two renames and
 * left no `state.json` – else `{ error }` naming both. `file` says which answered. `cleanExit`
 * is #129's marker: false from the first write of a run, true from the write a graceful quit
 * ends with, absent from a profile no run has written yet.
 */
function readState(userData) {
  return readProfileState(path.join(userData, 'zen'))
}

/**
 * The state after a graceful quit: `state.json` itself (the quit's last write has landed before
 * the process exits; the backup is never the answer here – `requireStateFile`), the marker set,
 * and (when asked) a tab on `url`.
 */
function assertCleanState(userData, url) {
  const state = requireStateFile(readState(userData), 'after the quit')
  if (state.cleanExit !== true) {
    throw new Error(`state.json lacks cleanExit: true after the quit: ${JSON.stringify(state)}`)
  }
  if (url && !state.tabs?.some((t) => t.url.startsWith(url))) {
    throw new Error(`state.json has no ${url} tab: ${JSON.stringify(state)}`)
  }
  return state
}

/**
 * The profile's site-data document (#310's `sitedata.json`, beside state.json) as the smoke reads
 * it: `doc` parsed (undefined without a file), `owed` what it owes (site-data.mjs's
 * `owedClearOf`: undefined for no file, null for a marker dropped or never written, else the
 * marker), `error` for a file that is not JSON (a write mid-rename would be: reread).
 */
function readSiteData(userData) {
  const file = path.join(userData, 'zen', SITE_DATA_FILE)
  if (!fs.existsSync(file)) return { file, doc: undefined, owed: undefined }
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { file, doc, owed: owedClearOf(doc) }
  } catch (e) {
    return { file, error: String(e.message) }
  }
}

/** Writes `marker` into the profile's sitedata.json as the clear its next launch owes. */
function writeOwedClear(userData, marker) {
  const { file, doc } = readSiteData(userData)
  const written = withOwedClear(doc ?? null, marker)
  writeJson(file, written)
  return written
}

/** The document after a quit that owes nothing: present (when `expectFile`) and no marker. */
function assertNoOwedClear(userData, { expectFile = true } = {}) {
  const siteData = readSiteData(userData)
  if (siteData.error) throw new Error(`${SITE_DATA_FILE} unreadable: ${siteData.error}`)
  if (expectFile && siteData.doc === undefined) {
    throw new Error(`${SITE_DATA_FILE} missing: the marker was never written before the run`)
  }
  if (siteData.owed) {
    throw new Error(
      `${SITE_DATA_FILE} still owes a clear (the run did not report done): ${JSON.stringify(siteData.doc)}`
    )
  }
  return siteData.doc ?? null
}

/**
 * Whether the partition's cookie store on disk names `name`: the SQLite `Cookies` file (and
 * its journal, where a commit may still sit) keeps cookie names in clear text, so a persistent
 * cookie that survived a quit shows there. The evidence a cookie was in the profile before the
 * launch that clears it.
 */
function cookieStoreNames(storagePath, name) {
  const files = fs.existsSync(storagePath)
    ? fs.readdirSync(storagePath).filter((f) => f.startsWith('Cookies'))
    : []
  const named = files.filter((f) => fs.readFileSync(path.join(storagePath, f)).includes(name))
  return { storagePath, files, named, found: named.length > 0 }
}

// ---------------------------------------------------------------------------------------------
// Scenario helpers
// ---------------------------------------------------------------------------------------------

async function runScenario(name, userData, sessionOptions, body) {
  const s = new Session(name, userData, sessionOptions)
  currentSession = s
  const out = { userData }
  try {
    await s.step(
      'launch',
      async () => {
        await s.launch()
        const facts = await s.app.evaluate(({ app }) => ({
          version: app.getVersion(),
          name: app.getName(),
          userData: app.getPath('userData'),
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          // Whether the renderers run without Chromium's sandbox (the mv3-worker scenario
          // records it; a --sandbox leg must read false here).
          noSandbox: app.commandLine.hasSwitch('no-sandbox')
        }))
        if (SANDBOX && facts.noSandbox) {
          throw new Error('the app runs with --no-sandbox on a --sandbox leg')
        }
        if (NO_SANDBOX_ARG && !facts.noSandbox) {
          throw new Error('the app does not see the --no-sandbox the leg passed')
        }
        // Resolved on both sides: macOS reports /private/var/... for the /var/... tmpdir.
        if (!realPath(facts.userData).startsWith(realPath(profileRoot))) {
          throw new Error(`profile not isolated: userData is ${facts.userData}`)
        }
        // The budget is judged on the renderer's own first paint where it was read, else on the
        // composite `chromeRenderedMs`: a launch handshake that waits on the main process (or on
        // anything before Playwright is attached) inflates the composite but not the paint
        // (render-timing.mjs; W8-H2). The composite and the per-phase timings stay in the detail
        // as the handshake's record, and a handshake over the budget is named in the log so the
        // record is read even on a green launch.
        const renderError = renderBudgetError(s.timings, s.renderBudgetMs, {
          firstLaunch: s.renderBudgetMs !== RENDER_BUDGET_MS
        })
        if (renderError) throw new Error(renderError)
        const handshake = launchHandshakeNote(s.timings, s.renderBudgetMs)
        if (handshake) log(`${name}: ${handshake}`)
        return {
          ...s.timings,
          renderBudgetMs: s.renderBudgetMs,
          renderMs: renderTimeForBudget(s.timings),
          renderSignal: renderSignal(s.timings),
          ...facts
        }
      },
      { timeoutMs: RENDER_WAIT_MS + 90000, fatal: true }
    )
    await body(s, out)
  } catch (e) {
    out.fatal = String(e && (e.stack || e.message || e))
    log(`${name}: ${out.fatal.split('\n')[0]}`)
  }
  if (s.app && !s.exit) await s.forceClose().catch(() => undefined)
  s.saveLogs()
  out.session = s.summary()
  result.scenarios[name] = out
  writeJson(path.join(outDir, 'result.json'), result)
  return out
}

/**
 * `url` into a tab of its own – typed into the URL bar that is up, or into the one Accel+T
 * brings up – and Enter: the page loaded, and the sidebar rows the way in says (navigation.mjs
 * newTabPlan: unchanged when the blank tab the bar was over took the URL in place, one more when
 * a tab was opened). Returns the tab (as the main process sees it), the sidebar row count and
 * the `way`. `landsOn` is where the tab ends up when `url` redirects (the fixture's cookie set
 * page).
 *
 * A bar that is already up is used, not closed first. After the onboarding the core opens a new
 * tab with its bar up in new-tab mode, and that bar's field could have let go of the keyboard by
 * the time this runs (Session.closeUrlbar says how); the one Escape this used to send then
 * closed nothing and its 5 s wait for the bar to hide ran out (main red on 9bdc1c30, 630b7dd7
 * and 7669e6b4). Focusing the field and typing into it needs no key the field must already own.
 * A window opens with a tab from its creation (W5-F2), so a profile past onboarding boots to one
 * new tab page whose bar the core announces 150 ms after the chrome is ready: the bar's state is
 * read once that bar is up (Session.freshTabBar), and the fixture's first page takes that tab
 * in place – one sidebar row, as after the onboarding.
 *
 * The caret is read before the harness touches the field (`caret` in the result: the bar up –
 * found up after the tour, or brought up with Accel+T – with its field holding the keyboard, or
 * the user's typing would go nowhere), and left to the step to judge once its work is done
 * (navigation.mjs caretVerdict): the focus-first way in is kept whatever the caret said, so the
 * page loads, the run goes on and a regression is one failure, named.
 */
async function openUrlInNewTab(s, url, { landsOn = url } = {}) {
  const input = s.urlbarInput()
  await s.settle()
  const shown = await s.freshTabBar()
  const plan = newTabPlan(shown)
  const rowsBefore = await s.sidebarTabCount()
  // Main-process events recorded before this navigation are not its failures.
  const eventsBefore = s.readEvents().length
  if (plan.way === 'close-then-new') {
    // Over a page's own address: a submit would replace that page. Closed, then Accel+T.
    const bar = await s.closeUrlbar()
    if (!bar.closed) {
      throw new Error(
        `the URL bar over ${shown.submitTabUrl} stayed up through ${bar.tries} Escapes at its field`
      )
    }
  }
  if (plan.way !== 'use') {
    await s.press(`${ACCEL}+t`)
    await input.waitFor({ state: 'visible', timeout: 8000 })
  }
  if (FORCE_URLBAR_BLUR) {
    // The slow runner's order, forced on the bar that is up: the field had the keyboard and let
    // go of it – the chrome's old answer to the page's view taking the keyboard – and then the
    // event itself reaches the chrome: the new tab's own view took the keyboard. The chrome's
    // answer now is what the caret check reads.
    const tabId = (await s.urlbarState()).submitTabId ?? (await s.activeTabId())
    await s.blurChromeFocus()
    await s.pageTookKeyboard(tabId)
    log(
      `${url}: --force-urlbar-blur let the chrome's focused control go, then told the chrome tab ${tabId}'s view took the keyboard`
    )
  }
  const caret = await s.urlbarCaret(plan.way === 'use' ? 'found-up' : 'accel-t')
  log(
    `${url}: the URL bar ${caret.bar === 'found-up' ? 'found up' : 'brought up with Accel+T'} ${
      caret.focused
        ? `has its caret (${caret.ms} ms)`
        : `has NO caret: the keyboard is ${caret.owner} after ${caret.ms} ms; the case: ${JSON.stringify(
            { owners: caret.owners, ...caret.facts }
          ).slice(0, 6000)}`
    }`
  )
  await s.submitUrl(url)
  // One network hiccup on the runner (a TLS reset, `ERR_CONNECTION_RESET`) lands the tab on the
  // error page; the step retries the navigation once in that tab (Accel+L, the address again)
  // and says so in its detail. A second failure fails the step (navigation.mjs).
  const { tab, retried } = await waitForTabWithRetry({
    url,
    loaded: async () => (await s.tabs()).find((t) => t.url.startsWith(landsOn) && !t.loading),
    events: async () => s.readEvents().slice(eventsBefore),
    retry: async (failure) => {
      log(`${url}: ${retryDetail(failure)}`)
      await s.press(`${ACCEL}+l`)
      await s.submitUrl(url)
    },
    timeoutMs: 45000
  })
  const expected = rowsExpected(rowsBefore, plan)
  let rows = null
  await waitFor(
    async () => {
      rows = await s.sidebarTabCount()
      return rows === expected ? { rows } : null
    },
    10000,
    `${expected} sidebar row(s) with ${url} in (${rowsBefore} before; the URL went in by way of ${plan.way}${
      shown.submitTabUrl ? ` over ${shown.submitTabUrl}` : ''
    })`
  ).catch((err) => {
    throw new Error(`${err.message}; ${rows} row(s) on screen`)
  })
  return {
    tab,
    sidebarTabs: rows,
    way: plan.way,
    caret,
    retried: retried ? retryDetail(retried) : null
  }
}

/**
 * The walkthrough's accessibility audit (parity row ci-13): for each state of the chrome the
 * step brings up, the aria snapshot of the surface that state is about – Playwright's
 * `locator.ariaSnapshot()`, the tree as a screen reader gets it, roles, names and states –
 * against the baseline checked in under .github/smoke/aria/ (`--update-aria` writes the
 * baselines instead), and axe-core over the whole chrome document as it stands then. The
 * snapshot read is written beside the results (`aria/<state>.aria.yaml` in the artifact) either
 * way, so a failed comparison can be reviewed – and, once agreed, copied over the baseline.
 *
 * A serious or critical axe violation fails the step unless `aria/axe-known.json` names it (an
 * entry is for a surface another program owns – services, extensions – never the chrome's own);
 * moderate and minor ones are reported in the step's detail and tolerated. The states are the
 * resting window, the open app menu, the open URL bar and a hosted Settings dialog, and (a11y
 * pass 2, W4-6) the cover behind that dialog, a toolbar control's tooltip on keyboard focus, the
 * tab rows' places and states, (pass 3, W5-1) the rename field open beside its row, and the
 * find bar's status region – these five with the facts the snapshot leaves out written under it
 * (aria.mjs `withAriaFacts`, `readFacts` below).
 */
class AriaAudit {
  constructor(session, { origin }) {
    this.s = session
    this.origin = origin
    this.states = {}
    this.allowlist = fs.existsSync(axeKnownFile)
      ? parseAxeAllowlist(JSON.parse(fs.readFileSync(axeKnownFile, 'utf8')))
      : []
    this.outDir = path.join(outDir, 'aria')
    fs.mkdirSync(this.outDir, { recursive: true })
    this.axeLoaded = new WeakSet()
  }

  /** axe evaluated once per chrome page (a `Runtime.evaluate` is not subject to the page's CSP). */
  async loadAxe(page) {
    if (this.axeLoaded.has(page)) return
    const present = await page.evaluate(() => typeof globalThis.axe !== 'undefined')
    if (!present) await page.evaluate(fs.readFileSync(AXE_SOURCE, 'utf8'))
    this.axeLoaded.add(page)
  }

  /** axe over the document; the violations flattened, one record per node. */
  async runAxe(page) {
    await this.loadAxe(page)
    const results = await withTimeout(
      page.evaluate(() =>
        globalThis.axe.run(document, {
          resultTypes: ['violations'],
          elementRef: false,
          // The chrome is a document of one application; the rules on a web page's outline
          // (one h1, no skipped levels, a region round every word) do not describe it.
          rules: {
            'page-has-heading-one': { enabled: false },
            'heading-order': { enabled: false },
            region: { enabled: false }
          }
        })
      ),
      EVALUATE_TIMEOUT_MS,
      'axe.run'
    )
    return flattenAxe(results)
  }

  /**
   * The page with whatever just opened at rest: the way in of a dialog (its 180 ms pop), a menu
   * or the URL bar's rows ends before the state is read. axe reads a panel mid-pop at the
   * opacity of that frame – the description's ink thinned over the scrim under it – and finds a
   * contrast the settled panel does not have (2.6:1 for 6.4:1 on 2026-09-23). Finite animations
   * and transitions only: a spinner never ends. Then the harness's two frames.
   */
  async settled(page) {
    await withTimeout(
      page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter(
              (a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity
            )
            .map((a) =>
              a.finished.then(
                () => undefined,
                () => undefined
              )
            )
        )
      ),
      3000,
      'the way in'
    ).catch(() => undefined)
    await this.s.settle(page)
  }

  /**
   * What the aria snapshot leaves out, read from the chrome document for the facts under a
   * state's snapshot (aria.mjs `formatAriaFacts`): for each element `selectors` match, in the
   * order given, its role (the `role` attribute, else the landmark its tag is, else its tag),
   * its name (`aria-label`, else `aria-labelledby`'s text, else a control's `<label>`, else,
   * for a role its content names – a button, a tab, a status region – its text with the
   * `aria-hidden` parts left out, as a reader gets it; a landmark, frame or dialog takes none
   * from its content), the states `focused`, `selected` and `inert` (the element or an
   * ancestor), the attributes in `attrs` (`aria-…` or `data-…`, written without the prefix, the
   * value as written) and its accessible description (`aria-describedby`'s targets' text –
   * hidden ones included, as Chromium reads them – else `aria-description`). A selector may be
   * `{ selector, as }` to write `as` for the role (the content frame has none). A selector that
   * matches nothing writes `- none <selector>`, so an absent surface shows in the diff rather
   * than vanishing from it.
   */
  readFacts(page, selectors, attrs = []) {
    return page.evaluate(
      ({ selectors, attrs }) => {
        const landmarks = {
          aside: 'complementary',
          main: 'main',
          nav: 'navigation',
          header: 'banner',
          footer: 'contentinfo',
          form: 'form',
          button: 'button',
          input: 'textbox'
        }
        const namedByContent = new Set([
          'button',
          'tab',
          'menuitem',
          'option',
          'link',
          'heading',
          'status',
          'tooltip',
          'checkbox',
          'radio',
          'switch',
          'treeitem',
          'cell'
        ])
        const textOf = (ids) =>
          (ids ?? '')
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => (document.getElementById(id)?.textContent ?? '').trim())
            .filter(Boolean)
            .join(' ')
        const spoken = (node) => {
          if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
          if (node.nodeType !== Node.ELEMENT_NODE || node.getAttribute('aria-hidden') === 'true') {
            return ''
          }
          return [...node.childNodes].map(spoken).join('')
        }
        const labelOf = (el) =>
          [...(el.labels ?? [])]
            .map((label) => (label.textContent ?? '').trim())
            .filter(Boolean)
            .join(' ')
        const facts = []
        for (const entry of selectors) {
          const { selector, as } = typeof entry === 'string' ? { selector: entry } : entry
          const found = [...document.querySelectorAll(selector)]
          if (!found.length) facts.push({ role: 'none', name: selector })
          for (const el of found) {
            const role =
              as ||
              el.getAttribute('role') ||
              landmarks[el.tagName.toLowerCase()] ||
              el.tagName.toLowerCase()
            const name =
              el.getAttribute('aria-label') ||
              textOf(el.getAttribute('aria-labelledby')) ||
              labelOf(el) ||
              (namedByContent.has(role) ? spoken(el).replace(/\s+/g, ' ').trim() : '') ||
              null
            const flags = []
            if (el === document.activeElement) flags.push('focused')
            if (el.getAttribute('aria-selected') === 'true') flags.push('selected')
            if (el.closest('[inert]')) flags.push('inert')
            const read = {}
            for (const attr of attrs) {
              read[attr.replace(/^(aria|data)-/, '')] = el.getAttribute(attr)
            }
            const description = el.hasAttribute('aria-describedby')
              ? textOf(el.getAttribute('aria-describedby'))
              : el.getAttribute('aria-description')
            facts.push({ role, name, flags, attrs: read, description: description || null })
          }
        }
        return facts
      },
      { selectors, attrs }
    )
  }

  /**
   * One state: `locator` is the surface whose tree is snapshotted (the chrome root at rest, the
   * menu, the omnibox, the dialog); axe runs over the page the locator is on. `facts`, for a
   * state that has them, reads them (`readFacts`) once the page has settled; they are written
   * under the snapshot and compared with it. Throws on a snapshot that differs from its baseline
   * or a gating axe violation, after both were read.
   */
  async state(name, locator, facts) {
    if (!ARIA_STATES.includes(name)) throw new Error(`unknown aria state ${name}`)
    const page = locator.page()
    await this.settled(page)
    const raw = await withTimeout(locator.ariaSnapshot(), EVALUATE_TIMEOUT_MS, `aria ${name}`)
    const actual = withAriaFacts(
      normalizeAriaSnapshot(raw, { origin: this.origin }),
      facts ? await facts() : undefined
    )
    const file = ariaBaselineName(name)
    fs.writeFileSync(path.join(this.outDir, file), actual)
    const baselineFile = path.join(ariaDir, file)
    const entry = { snapshotLines: actual.split('\n').length - 1, axe: null }
    this.states[name] = entry
    const problems = []
    if (UPDATE_ARIA) {
      fs.mkdirSync(ariaDir, { recursive: true })
      fs.writeFileSync(baselineFile, actual)
      entry.snapshot = 'written'
      log(`aria ${name}: baseline written (${entry.snapshotLines} lines)`)
    } else if (!fs.existsSync(baselineFile)) {
      entry.snapshot = 'no-baseline'
      problems.push(
        `aria snapshot "${name}" has no baseline at ${baselineFile} (run with --update-aria)`
      )
    } else {
      const expected = normalizeAriaSnapshot(fs.readFileSync(baselineFile, 'utf8'))
      const diff = ariaDiff(expected, actual)
      entry.snapshot = diff ? 'differs' : 'matches'
      if (diff) {
        entry.diff = diff
        problems.push(formatAriaDiff(name, diff))
      }
      log(`aria ${name}: ${entry.snapshot} (${entry.snapshotLines} lines)`)
    }
    const violations = await this.runAxe(page)
    const verdict = axeVerdict(name, violations, this.allowlist)
    entry.axe = {
      violations: violations.length,
      failing: verdict.failing,
      tolerated: verdict.tolerated,
      other: verdict.other
    }
    log(
      `axe ${name}: ${violations.length} violation(s): ${verdict.failing.length} failing, ${verdict.tolerated.length} known, ${verdict.other.length} below the gate`
    )
    for (const v of [...verdict.failing, ...verdict.tolerated, ...verdict.other]) {
      log(`  ${formatAxeViolation(v)}`)
    }
    if (verdict.failing.length) {
      problems.push(
        `axe on "${name}": ${verdict.failing.length} serious/critical violation(s):\n` +
          verdict.failing.map((v) => `  ${formatAxeViolation(v)}`).join('\n')
      )
    }
    if (problems.length) {
      const err = new Error(problems.join('\n'))
      err.detail = { states: this.states }
      throw err
    }
  }

  /** The step's detail: per state, the snapshot's verdict and axe's counts. */
  summary() {
    const missing = ARIA_STATES.filter((name) => !this.states[name])
    return { states: this.states, missing, baselines: path.relative(process.cwd(), ariaDir) }
  }
}

async function closeExtraWindows(s) {
  await s.app.evaluate(({ BrowserWindow }, keep) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.id !== keep) w.close()
  }, s.mainWindowId)
  await waitFor(async () => (await s.windowCount()) === 1, 10000, 'extra windows closed')
}

/**
 * The next native menu `trigger` opens, with the item labelled `label` picked: the main-process
 * hook (`autoPickMenuItem`) closes the popup and runs the item's click, as a user's choice would,
 * since nobody is there to click on a native menu under Xvfb. Resolves with the menu's labels
 * and the pick; throws, with the labels the menu had, when no item bore the label.
 */
async function pickFromNextMenu(s, label, trigger) {
  const before = await s.app.evaluate(() => globalThis.__smoke.menus.length)
  await s.app.evaluate((_electron, l) => {
    globalThis.__smoke.autoPickMenuItem = l
  }, label)
  try {
    await trigger()
    const entry = await waitFor(
      () =>
        s.app.evaluate((_electron, n) => {
          const m = globalThis.__smoke.menus
          if (m.length <= n) return null
          const e = m[m.length - 1]
          if (!e.picked && !e.pickError) return null
          const labels = []
          const walk = (items) => {
            for (const i of items || []) {
              if (i.label) labels.push(i.label)
              if (i.submenu) walk(i.submenu)
            }
          }
          walk(e.items)
          return { picked: e.picked ?? null, pickError: e.pickError ?? null, labels }
        }, before),
      10000,
      `a menu with "${label}" picked`
    )
    if (entry.pickError) {
      throw new Error(`${entry.pickError}; the menu read: ${entry.labels.join(' | ')}`)
    }
    return entry
  } finally {
    await s.app
      .evaluate(() => {
        globalThis.__smoke.autoPickMenuItem = null
      })
      .catch(() => undefined)
  }
}

/** The sidebar row of the tab titled `title`. */
function sidebarRow(s, title) {
  return s.chrome
    .locator('[data-testid="tab"]')
    .filter({ has: s.chrome.locator('[data-testid="tab-title"]', { hasText: title }) })
    .first()
}

/**
 * The private window's new tab page has the "Block third-party cookies" switch (the private-scoped
 * setting of #218): the row is there once the page has its state, and a real click on the switch
 * flips `privacy.thirdPartyCookiesPrivate` – off writes `allow`, on writes `block` – while the
 * regular mode is left alone. The click goes through xdotool like the pop-up step's: the served
 * page is a WebContentsView, not a Playwright page. Returns the step's detail.
 */
async function privateCookiesSwitch(s, privateWindowId) {
  // A window opened by a synthetic shortcut gets no focus from a window manager and lands behind
  // the main one; under Xvfb without one it can sit fully under it. A window Chromium finds
  // occluded gets no rendering updates: the chrome's ResizeObserver never measures the content
  // frame, no `layout.report` reaches the core, and the page's view – created and attached –
  // stays hidden (main red twice on 2026-09-20 with `{url: "zen://newtab/", visible: false}`
  // after 15 s). So the window is raised before anything is waited for, the wait is split into
  // the view existing and the view being shown, and a view that stays hidden gets the chrome
  // nudged into a fresh report: the window raised again and resized by a pixel and back.
  await s.bringToFront(privateWindowId)
  // The window's chrome page: the Escapes below go to its URL bar's field (Session.escapeUrlbar).
  const privateChrome = await chromePageWithRoot(s, 'data-window-kind', 'private', 10000)
  const nudged = []
  const windowViews = () =>
    s.app.evaluate(({ BrowserWindow }, wid) => {
      const w = BrowserWindow.fromId(wid)
      if (!w || w.isDestroyed()) return { shown: null, views: 'window gone' }
      const views = []
      const walk = (parent) => {
        for (const v of parent.children || []) {
          const wc = v.webContents
          if (wc && !wc.isDestroyed()) {
            views.push({
              id: wc.id,
              url: wc.getURL(),
              visible: v.getVisible(),
              loading: wc.isLoading()
            })
          }
          walk(v)
        }
      }
      walk(w.contentView)
      const page = (v) => v.url.startsWith('zen://newtab')
      const hit = views.find((v) => page(v) && v.visible && !v.loading)
      return { shown: hit ? hit.id : null, exists: views.some(page), views }
    }, privateWindowId)
  const nudge = () =>
    s.app.evaluate(({ BrowserWindow }, wid) => {
      const w = BrowserWindow.fromId(wid)
      if (!w || w.isDestroyed()) return
      w.show()
      w.focus()
      w.moveTop()
      const [width, height] = w.getSize()
      w.setSize(width + 1, height)
      w.setSize(width, height)
    }, privateWindowId)
  // What the window holds goes into a failure, so a miss says which page the window shows.
  let seen = null
  // (a) The page's view exists in the window (the window may hold an adopted preload of it too).
  await waitFor(
    async () => {
      const snapshot = await windowViews()
      seen = snapshot.views
      return snapshot.exists ? true : null
    },
    15000,
    "the private window's zen://newtab view"
  ).catch((err) => {
    throw new Error(`${err.message}; the window's views: ${JSON.stringify(seen)}`)
  })
  // (b) The view is shown and its page loaded: the chrome placed it. A hidden view here is
  // usually by design, not a stall: 150 ms after the chrome is up the core opens the URL bar in
  // its new-tab mode over the private new tab page (`newtab.opened`), and an open URL bar covers
  // the content (`overlayCoversContent`), so the chrome reports `contentHidden` and shows the
  // page's picture instead of the live view. Whether the first look lands before or after that
  // 150 ms decided the outcome (main red three times on `visible: false`). So while the view is
  // hidden, Escape closes the bar every second (the later click needs it closed anyway) – at
  // the bar's field, which may have let go of the keyboard while the bar stayed up
  // (Session.closeUrlbar) – and every 4 s the chrome is nudged into another layout report as a
  // fallback.
  let lastNudge = Date.now()
  let lastEscape = 0
  const escaped = []
  const ntpId = await waitFor(
    async () => {
      const snapshot = await windowViews()
      seen = snapshot.views
      if (snapshot.shown) return snapshot.shown
      if (Date.now() - lastEscape >= 1000) {
        lastEscape = Date.now()
        escaped.push(new Date().toISOString())
        await s.escapeUrlbar({ page: privateChrome, windowId: privateWindowId })
      }
      if (Date.now() - lastNudge >= 4000) {
        lastNudge = Date.now()
        nudged.push(new Date().toISOString())
        await nudge()
      }
      return null
    },
    20000,
    "the private window's zen://newtab view shown by the chrome"
  ).catch((err) => {
    throw new Error(
      `${err.message}; the window's views: ${JSON.stringify(seen)}; escaped ${escaped.length}, nudged ${nudged.length} time(s)`
    )
  })
  const probe = `(() => {
      const row = document.getElementById('zen-cookies')
      const sw = document.getElementById('zen-cookies-switch')
      const desc = document.getElementById('zen-cookies-desc')
      if (!row || !sw) return null
      const r = sw.getBoundingClientRect()
      return {
        hidden: row.hidden,
        role: sw.getAttribute('role'),
        checked: sw.getAttribute('aria-checked'),
        disabled: sw.disabled,
        label: (document.getElementById('zen-cookies-label') || {}).textContent,
        description: desc && desc.textContent,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height }
      }
    })()`
  const privacy = async () =>
    (await s.chrome.evaluate(() => window.zen.invoke('app.getState'))).settings.privacy
  const before = await privacy()
  // (1) The row exists on the private page, a switch in the position the settings give it.
  const row = await waitFor(
    async () => {
      const r = await s.tabEval(ntpId, probe).catch(() => null)
      return r && !r.hidden ? r : null
    },
    10000,
    'the "Block third-party cookies" row on the private new tab page'
  )
  const detail = { privateWindowId, ntpId, before, row, nudged, escaped }
  if (row.role !== 'switch' || row.label !== 'Block third-party cookies') {
    throw new Error(`the row is not the switch it should be: ${JSON.stringify(row)}`)
  }
  if (row.disabled && before.thirdPartyCookies !== 'block') {
    throw new Error(`the switch is disabled while the global mode is ${before.thirdPartyCookies}`)
  }
  // (2) A real click at the switch flips the setting the way the switch reads: on -> block,
  // off -> allow, never default. The window opened behind the main one (a synthetic shortcut
  // gives it no focus from the window manager): raise it and wait until it is the focused
  // window, then its URL bar is closed (Escape at its field, until the bar is gone) so the page
  // is what sits under the pointer; the view's place is read after that, once the window has
  // settled.
  await s.bringToFront(privateWindowId)
  await waitFor(
    () =>
      s.app.evaluate(
        ({ BrowserWindow }, wid) => BrowserWindow.fromId(wid)?.isFocused() ?? false,
        privateWindowId
      ),
    8000,
    'the private window focused'
  )
  const bar = await s.closeUrlbar({ page: privateChrome, windowId: privateWindowId })
  if (!bar.closed) {
    throw new Error(
      `the private window's URL bar stayed up through ${bar.tries} Escapes at its field`
    )
  }
  detail.barClosedAfter = bar.tries
  await s.settle()
  await delay(500)
  const view = await s.tabViewScreenRect(ntpId, privateWindowId)
  if (!view) throw new Error(`no view for the page ${ntpId} in window ${privateWindowId}`)
  const zoom = (await s.tabs()).find((t) => t.id === ntpId)?.zoomFactor ?? 1
  const rowNow = await s.tabEval(ntpId, probe)
  const point = buttonScreenPoint({
    view,
    frame: { left: 0, top: 0 },
    button: rowNow.rect,
    zoom,
    scale: view.scale
  })
  detail.geometry = { view, zoom, point }
  if (!point.inside) {
    throw new Error(`the switch is outside the page view: ${JSON.stringify(detail.geometry)}`)
  }
  await s.shot('05a-private-cookies-row')
  const wantAfterClick = rowNow.checked === 'true' ? 'allow' : 'block'
  const flipped = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const p = await privacy()
      if (p.thirdPartyCookiesPrivate === wantAfterClick) return p
      if (Date.now() >= deadline) return null
      await delay(150)
    }
  }
  // The gesture, as the sign-in smoke sends its: trusted input through `sendInputEvent` at the
  // switch on the page's own webContents (the served page is the top document of its view, so
  // the event reaches it); when the setting has not moved, the pointer goes through X instead –
  // the window raised by the window manager first, since a window opened by a synthetic
  // shortcut can sit behind the main one.
  const local = {
    x: Math.round(rowNow.rect.left + rowNow.rect.width / 2),
    y: Math.round(rowNow.rect.top + rowNow.rect.height / 2)
  }
  await s.app.evaluate(
    ({ webContents }, { id, x, y }) => {
      const wc = webContents.fromId(id)
      if (!wc || wc.isDestroyed()) throw new Error(`page webContents ${id} is gone`)
      wc.focus()
      wc.sendInputEvent({ type: 'mouseMove', x, y })
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    },
    { id: ntpId, ...local }
  )
  let after = await flipped(4000)
  detail.gesture = after ? 'sendInputEvent' : 'sendInputEvent did not move the setting'
  if (!after) {
    const xid = await s.app.evaluate(({ BrowserWindow }, wid) => {
      const w = BrowserWindow.fromId(wid)
      const handle = w && !w.isDestroyed() ? w.getNativeWindowHandle() : null
      return handle && handle.length >= 4 ? handle.readUInt32LE(0) : null
    }, privateWindowId)
    if (xid) sh('xdotool', ['windowactivate', '--sync', String(xid)], 10000)
    await delay(300)
    xdotoolClick(point.x, point.y)
    after = await flipped(8000)
    detail.gesture += after ? `; xdotool at ${point.x},${point.y} did` : '; xdotool did not either'
    if (!after) {
      throw new Error(
        `privacy.thirdPartyCookiesPrivate did not become ${wantAfterClick} after the click (${detail.gesture}); geometry ${JSON.stringify(detail.geometry)}`
      )
    }
  }
  const rowAfter = await waitFor(
    async () => {
      const r = await s.tabEval(ntpId, probe).catch(() => null)
      return r && r.checked === (wantAfterClick === 'block' ? 'true' : 'false') ? r : null
    },
    8000,
    `aria-checked mirrors the ${wantAfterClick} choice`
  )
  detail.after = after
  detail.rowAfter = rowAfter
  if (after.thirdPartyCookies !== before.thirdPartyCookies) {
    throw new Error(
      `the private switch changed the regular mode: ${before.thirdPartyCookies} -> ${after.thirdPartyCookies}`
    )
  }
  await s.shot('05b-private-cookies-switch')
  return detail
}

/**
 * The chrome page whose root carries `attribute`=`value`, once it renders: `data-window-chrome`
 * (`full`, `popup`) for a window's chrome, `data-window-kind` (`synced`, `private`) for its kind.
 */
function chromePageWithRoot(s, attribute, value, timeoutMs) {
  return waitFor(
    async () => {
      for (const p of s.chromePages()) {
        const found = await p
          .locator('[data-testid="chrome-root"]')
          .getAttribute(attribute, { timeout: 1000 })
          .catch(() => null)
        if (found === value) return p
      }
      return null
    },
    timeoutMs,
    `a chrome page with ${attribute}=${value}`
  )
}

/**
 * A real click at device pixel (x, y) of the X display: xdotool's XTEST events take the path a
 * mouse's do (X server, Chromium's platform window, its input router), which is what a gesture
 * inside an out-of-process iframe needs – `webContents.sendInputEvent` reaches the top document's
 * widget only, and a DOM `click()` is no user gesture at all. The move is not `--sync`ed (that
 * waits for a motion event, which never comes when the pointer already rests on the point; X
 * delivers the move before the press anyway), and the press is held for a moment like a
 * person's: the frame reports the gesture on mousedown, the page opens its window on click.
 */
function xdotoolClick(x, y) {
  const r = sh(
    'xdotool',
    [
      'mousemove',
      String(x),
      String(y),
      'sleep',
      '0.25',
      'mousedown',
      '1',
      'sleep',
      '0.08',
      'mouseup',
      '1'
    ],
    15000
  )
  if (r.status !== 0) {
    throw new Error(`xdotool click at ${x},${y} failed: ${r.error || r.stderr || r.stdout}`)
  }
}

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------

// The pages the scenarios load (boot-fixture.mjs): `first` (the boot tab, restored by the later
// scenarios; the walkthrough's active tab), `second` (the walkthrough's other tab), `handoff`
// (the second instance's URL), each `{ url, title }` on the run's 127.0.0.1 origin. Started once
// per run by main(), ahead of the first scenario, so the URL `boot` persists – port included – is
// the one `restore` and `crash-restore` load again.
let bootSite = null

/** The window a user sees: one of them, titled with the product name, its chrome on screen. */
async function assertMainWindow(s) {
  const windows = await s.windowCount()
  if (windows !== 1) throw new Error(`${windows} windows open, expected 1`)
  const win = await s.window()
  if (!win || !win.visible) throw new Error(`main window not visible: ${JSON.stringify(win)}`)
  if (!/Zenium/.test(win.title)) throw new Error(`window title "${win.title}" lacks "Zenium"`)
  const chromeRoot = s.chrome.locator('[data-testid="chrome-root"]')
  if (!(await chromeRoot.isVisible())) throw new Error('chrome root not visible')
  return {
    windows,
    title: win.title,
    bounds: win.bounds,
    kind: await chromeRoot.getAttribute('data-window-kind')
  }
}

/**
 * Every platform's first launch: onboarding, one window titled Zenium, a tab on the fixture's
 * first page and a graceful quit that marks the profile cleanly exited (JS errors and dialogs
 * gate on their own).
 */
async function scenarioBoot() {
  const userData = freshProfile('profile')
  const page = bootSite.first
  return runScenario('boot', userData, {}, async (s, out) => {
    out.fixture = { origin: bootSite.origin, page: page.url }
    await s.step('onboarding', async () => {
      // The onboarding has the launch's render budget (the run's first launch is the cold one:
      // FIRST_LAUNCH_RENDER_BUDGET_MS) to be on screen, which is two things: in the DOM
      // (`visible`: laid out, nothing hiding it – a wait Playwright polls on timers) and painted
      // (the page runs animation frames, which the compositor's frames drive). The clicks then
      // get the same budget. Kept apart because they come apart: on 2026-09-22 (#327's merge ref,
      // the Ubuntu 24.04 image) the onboarding was in the DOM 2 s after a cold launch that took 4 s
      // to its chrome, and the window stayed blank for the 25 s after it – no frame, because
      // the GPU process was still probing GL through Mesa (some 190 MB of libgallium/libLLVM
      // paged in from a cold disk, under an Xvfb that has no GPU to find) before settling on
      // the software compositor; the Linux job now launches with --disable-gpu, which skips
      // that probe (ci.yml). Playwright's click, which needs the button to hold still across
      // two animation frames, waited its FIRST_PAINT_CLICK_MS out with nothing to measure and
      // the failure read "locator.click: Timeout 15000ms exceeded". Now it reads what was
      // missing, with the screen at that moment and what the main process knew of the GPU
      // (`gpu`: Electron's getGPUFeatureStatus – gpu_compositing "disabled_software" is the
      // Xvfb norm, with or without the flag).
      const budget = s.renderBudgetMs
      const onboarding = s.chrome.locator('[data-testid="onboarding"]')
      const gpuStatus = () =>
        s.app.evaluate(({ app }) => app.getGPUFeatureStatus()).catch((e) => String(e.message || e))
      const t0 = Date.now()
      await onboarding.waitFor({ state: 'visible', timeout: budget })
      const visibleMs = Date.now() - t0
      await s.bringToFront().catch(() => undefined)
      const paintedMs = await s.waitForFrames(Math.max(1, budget - visibleMs))
      if (paintedMs === null) {
        const win = await s.window().catch(() => null)
        const gpu = await gpuStatus()
        const where = win
          ? `window ${win.visible ? 'visible' : 'not visible'}, ${win.bounds.width}x${win.bounds.height}, title "${win.title}"`
          : 'no window'
        const compositing =
          gpu && typeof gpu === 'object'
            ? `gpu_compositing ${gpu.gpu_compositing}`
            : `gpu status: ${gpu}`
        const error = new Error(
          `onboarding in the DOM after ${visibleMs} ms but not painted: no animation frame in the chrome page within the ${budget} ms render budget (${where}; ${compositing})`
        )
        error.detail = { visibleMs, paintedMs: null, renderBudgetMs: budget, window: win, gpu }
        throw error
      }
      await s.shot('01-first-launch')
      await s.chrome.getByRole('button', { name: 'Continue' }).click({ timeout: budget })
      await s.chrome.getByRole('button', { name: 'Skip tour' }).click({ timeout: budget })
      await onboarding.waitFor({ state: 'detached', timeout: 10000 })
      await s.shot('02-after-onboarding')
      return {
        completed: true,
        visibleMs,
        paintedMs,
        renderBudgetMs: budget,
        gpu: await gpuStatus()
      }
    })

    await s.step('window', () => assertMainWindow(s))

    await s.step('new-tab-fixture', async () => {
      // The onboarding's end opened a new tab with its URL bar up in new-tab mode: that bar
      // takes the fixture's address and the tab loads it in place (one sidebar row). Its field
      // has to hold the keyboard as the harness finds it (`caret`): the new tab's own view takes
      // the keyboard as it is shown, and the chrome used to let the field go for it – after the
      // field's focus on the runner, so the bar stood with no caret (2026-09-22, three times).
      // Judged once the page is on screen, so a regression is this one step.
      const { tab, sidebarTabs, way, caret, retried } = await openUrlInNewTab(s, page.url)
      await s.sidebarTab(page.title).first().waitFor({ state: 'visible', timeout: 15000 })
      out.fixtureTab = tab
      await s.shot('03-fixture-page')
      return caretVerdict({
        url: tab.url,
        title: tab.title,
        sidebarTabs,
        way,
        caret,
        ...(retried ? { retried } : {})
      })
    })

    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      out.stateAfterQuit = assertCleanState(userData, page.url)
      return { ...r, state: out.stateAfterQuit }
    })
  })
}

/**
 * The profile from `boot` comes back after its graceful quit: the fixture's tab, no onboarding
 * and no "Restore pages?" band (the clean-exit marker was written, #129).
 */
async function scenarioRestore() {
  const userData = path.join(profileRoot, 'profile')
  const page = bootSite.first
  // Read before the launch: the app's first (debounced) write of the new run flips the marker
  // back to false, and how soon it lands after the chrome renders differs per platform. The
  // profile is one a graceful quit left, so `state.json` itself must answer (the backup would
  // be the write before the quit's last).
  const stateBefore = readState(userData)
  return runScenario('restore', userData, {}, async (s, out) => {
    out.stateBefore = stateBefore
    await s.step('restored-tab', async () => {
      requireStateFile(stateBefore, 'before the launch, after the graceful quit')
      if (stateBefore.cleanExit !== true) {
        throw new Error(`profile not marked cleanly exited: ${JSON.stringify(stateBefore)}`)
      }
      await s.sidebarTab(page.title).first().waitFor({ state: 'visible', timeout: 15000 })
      const onboarding = await s.chrome.locator('[data-testid="onboarding"]').count()
      if (onboarding) throw new Error('onboarding shown again on the second launch')
      // The page is loaded, not merely listed (after a crash it would be held back).
      const tab = await s.waitForTab(page.url, 30000)
      await s.settle()
      const restoreBar = await s.chrome.locator(CRASH_RESTORE_BAND).count()
      if (restoreBar) throw new Error('"Restore pages?" offered after a graceful quit')
      await s.shot('01-restored')
      return {
        sidebarTabs: await s.sidebarTabCount(),
        fixtureTitles: await s.sidebarTab(page.title).count(),
        liveTabs: (await s.tabs()).map((t) => t.url),
        loaded: tab.url,
        persisted: out.stateBefore.tabs
      }
    })
    await s.step('window', () => assertMainWindow(s))
    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      return { ...r, state: assertCleanState(userData, page.url) }
    })
  })
}

/**
 * The Linux job's walkthrough of the Chrome-preset shortcuts (#126) and the window questions
 * (#129) on a fresh profile past onboarding. Escape between steps: nothing chrome-side may carry
 * over from one to the next.
 */
async function scenarioWalkthrough() {
  const userData = freshProfile('profile-walkthrough', { onboardingDone: true })
  const page = bootSite.first
  return runScenario('walkthrough', userData, {}, async (s, out) => {
    out.fixture = {
      origin: bootSite.origin,
      pages: { first: page.url, second: bootSite.second.url, handoff: bootSite.handoff.url }
    }
    await s.step('new-tab', async () => {
      // The fresh window past onboarding opens with no tab and no bar: the first Ctrl+T makes
      // the tab that takes the first URL, the second Ctrl+T must add a row. The fixture's first
      // page comes last so it is the active tab the following steps act on.
      const first = await openUrlInNewTab(s, bootSite.second.url)
      const second = await openUrlInNewTab(s, page.url)
      await s.sidebarTab(page.title).first().waitFor({ state: 'visible', timeout: 15000 })
      if (second.sidebarTabs !== first.sidebarTabs + 1) {
        throw new Error(
          `${second.sidebarTabs} sidebar rows after the second Ctrl+T, ${first.sidebarTabs} after the first`
        )
      }
      out.fixtureTab = second.tab
      await s.shot('01-two-tabs')
      const detail = (r) => ({
        url: r.tab.url,
        title: r.tab.title,
        sidebarTabs: r.sidebarTabs,
        way: r.way,
        caret: r.caret
      })
      // Each Ctrl+T's bar with its caret as the harness found it – the user's Ctrl+T is the
      // other shape of the new tab's race (the boot scenario has the tour's).
      return caretVerdict({ first: detail(first), second: detail(second) }, [
        first.caret,
        second.caret
      ])
    })

    await s.step('accessibility', async () => {
      // The chrome's accessibility tree and axe's verdict in ten states (ci-13; the roles of
      // a11y-02): what a screen reader gets of the window at rest – the sidebar's landmarks, the
      // toolbar, the tablists with the two fixture tabs, the active one selected – of the app
      // menu, of the URL bar over the active tab, of a hosted dialog with the chrome inert
      // around it, and of the Web capture overlay over the page; then (a11y pass 2, W4-6) the
      // cover behind that dialog, a toolbar control's tooltip on keyboard focus, the tab rows'
      // places and states, the rename field open beside its row with the keyboard (a11y pass 3,
      // W5-1; a fact only a real browser holds), and the find bar's status region. Each snapshot
      // is compared with its baseline under .github/smoke/aria/ (`AriaAudit`); every state also
      // runs axe over the whole document.
      await s.reset()
      const audit = new AriaAudit(s, { origin: bootSite.origin })
      const rowsBefore = await s.sidebarTabCount()
      const button = s.chrome.locator('[data-zen-app-menu-button]').first()
      const menu = s.chrome.locator('.zen-v2-menu[role="menu"]').first()
      const page = s.chrome.locator('[data-testid="settings-page"]').first()
      const form = s.chrome.locator('[data-dialog="form:add-search-engine"]').first()
      const capture = s.chrome.locator(CAPTURE_OVERLAY).first()
      const tooltip = s.chrome.locator('#zen-tooltip')
      const tablist = s.chrome.locator('[role="tablist"]').first()
      const renameField = s.chrome.locator('.zen-tab-rename input').first()
      const findBar = s.chrome.locator('[data-testid="find-bar"]').first()
      let muted = false
      try {
        await audit.state('resting-window', s.chrome.locator('[data-testid="chrome-root"]'))

        // The app menu from its "⋯": the shared `.zen-v2-menu` under the button (§9.20).
        await button.click({ timeout: 5000 })
        await menu.waitFor({ state: 'visible', timeout: 5000 })
        await audit.state('app-menu', menu)
        await s.press('Escape')
        await menu.waitFor({ state: 'hidden', timeout: 5000 })

        // The URL bar over the active tab (Accel+L): the combobox with the address selected,
        // the listbox of rows under it – read once the rows are there (they come from the core).
        await s.press(`${ACCEL}+l`)
        const input = s.urlbarInput()
        await input.waitFor({ state: 'visible', timeout: 8000 })
        await waitFor(
          async () => (await s.keyboardOwner()) === URLBAR_FIELD_OWNER || null,
          5000,
          'the keyboard in the URL bar'
        )
        const omnibox = s.chrome.locator('.zen-omnibox').first()
        await omnibox
          .locator('[role="option"]')
          .first()
          .waitFor({ state: 'visible', timeout: 8000 })
        await audit.state('urlbar', omnibox)
        const bar = await s.closeUrlbar()
        if (!bar.closed) throw new Error(`the URL bar stayed up through ${bar.tries} Escapes`)

        // A hosted dialog: Settings › Search › Add search engine, the form dialog the stacked-
        // dialogs step also opens; cancelled, and the Settings tab closed, once read.
        if (IS_MAC) {
          await s.press('Meta+,')
        } else {
          await button.click({ timeout: 5000 })
          await menu.waitFor({ state: 'visible', timeout: 5000 })
          await menu
            .getByRole('menuitem', { name: 'Settings', exact: true })
            .click({ timeout: 5000 })
          await menu.waitFor({ state: 'hidden', timeout: 5000 })
        }
        await page.waitFor({ state: 'visible', timeout: 10000 })
        await s.settle()
        await s.chrome.locator('.zen-settings-nav-item', { hasText: 'Search' }).first().click()
        await s.chrome.locator('[data-row="add-search-engine"] button').first().click()
        await form.waitFor({ state: 'visible', timeout: 5000 })
        await audit.state('hosted-dialog', form)

        // The cover behind that dialog (a11y-32): the window chrome roots and the content frame
        // are inert – the sidebar, the toolbar's Back button, the frame beside the dialog host –
        // the dialog is live with the keyboard on its first field, and an F6 has moved the
        // keyboard nowhere (the pane rotation asks nothing while a dialog holds).
        await s.press('F6')
        await audit.state('dialog-cover', form, () =>
          audit.readFacts(s.chrome, [
            'aside[aria-label="Sidebar"]',
            'button[aria-label^="Back"]',
            { selector: 'main > :not(.zen-frame-dialogs)', as: 'frame' },
            '[role="dialog"], [role="alertdialog"]',
            ':focus'
          ])
        )
        await s.press('Escape')
        await form.waitFor({ state: 'hidden', timeout: 5000 })
        await s.press(`${ACCEL}+w`)
        await page.waitFor({ state: 'hidden', timeout: 8000 })
        await waitFor(
          async () => (await s.sidebarTabCount()) === rowsBefore,
          8000,
          `the Settings row gone (${rowsBefore} rows before)`
        )

        // The Web capture overlay over the active tab (the Chrome preset's Ctrl+Shift+S): the
        // modal dialog with its toolbar – the hint, Visible area, Full page, Cancel – as it
        // stands over the page's picture; Escape takes it down (the web-capture step is the
        // surface's behaviour, this its tree).
        await s.press(CAPTURE_COMBO)
        await capture.waitFor({ state: 'visible', timeout: 8000 })
        await capture
          .locator('[data-capture-toolbar]')
          .first()
          .waitFor({ state: 'visible', timeout: 5000 })
        await audit.state('web-capture', capture)
        await s.press('Escape')
        await capture.waitFor({ state: 'hidden', timeout: 8000 })

        // A toolbar control on keyboard focus shows its tooltip (a11y-26): Shift+Alt+T puts the
        // keyboard on the toolbar's first enabled control – the Back button, the fixture page
        // having a page behind it – and the tooltip is the control's description while it
        // shows; Escape hides it and leaves the keyboard where it was.
        await s.reset()
        await s.press('Shift+Alt+t')
        await tooltip.waitFor({ state: 'visible', timeout: 5000 })
        await audit.state('tooltip-focus', tooltip, () =>
          audit.readFacts(
            s.chrome,
            [':focus', '#zen-tooltip'],
            ['aria-describedby', 'data-side', 'data-by']
          )
        )
        await s.press('Escape')
        await tooltip.waitFor({ state: 'hidden', timeout: 5000 })

        // The tab rows (a11y-31): each row's place in its list (`aria-posinset` of
        // `aria-setsize`) and the states a reader hears in its description – the active fixture
        // tab muted for the read (Ctrl+M; unmuted the same way after).
        await s.press(`${ACCEL}+m`)
        muted = true
        const mutedRow = tablist.locator('[role="tab"][aria-selected="true"][aria-describedby]')
        await mutedRow.waitFor({ state: 'attached', timeout: 5000 })
        await audit.state('tab-row', tablist, () =>
          audit.readFacts(
            s.chrome,
            ['[role="tablist"] [role="tab"]'],
            ['aria-posinset', 'aria-setsize']
          )
        )
        await s.press(`${ACCEL}+m`)
        muted = false
        await mutedRow.waitFor({ state: 'detached', timeout: 5000 })

        // The row's rename field (a11y-31, axe nested-interactive) stands beside the row in the
        // chrome layer and takes the keyboard as it opens – a second click on the active row
        // within 400 ms opens it; Escape drops the edit and hands the keyboard back to the row.
        // Its focus is a real-browser fact the unit tests cannot hold (jsdom grants focus under
        // `visibility: hidden`; Chromium refuses it), which is why the smoke reads it. With the
        // field open (a11y pass 3, W5-1) the tablist is read and axe runs over the document: the
        // active row's tree holds no textbox – its title stands aside for the field, its Close
        // button stays – the field is a named textbox with the keyboard, and no `[role="tab"]`
        // holds an `input` (the `none` line), so `nested-interactive` has nothing to find.
        const activeRow = tablist.locator('[role="tab"][aria-selected="true"]').first()
        await activeRow.dblclick()
        await renameField.waitFor({ state: 'visible', timeout: 5000 })
        await waitFor(
          async () =>
            (await renameField.evaluate((el) => document.activeElement === el)) ? true : null,
          3000,
          'the keyboard in the rename field'
        )
        await audit.state('tab-rename', tablist, () =>
          audit.readFacts(
            s.chrome,
            [
              '[role="tablist"] [role="tab"][aria-selected="true"]',
              '.zen-tab-rename input',
              '[role="tab"] input'
            ],
            ['aria-posinset', 'aria-setsize']
          )
        )
        await s.press('Escape')
        await renameField.waitFor({ state: 'detached', timeout: 5000 })
        await waitFor(
          async () =>
            (await activeRow.evaluate((el) => document.activeElement === el)) ? true : null,
          3000,
          'the keyboard back on the row after Escape'
        )

        // The find bar's count is its own live region (a11y-35): the fixture's word found, the
        // region reads "1 of 2 matches" in words, polite and atomic, the figures hidden from it.
        await s.press(`${ACCEL}+f`)
        await findBar.waitFor({ state: 'visible', timeout: 8000 })
        const findInput = s.chrome.locator('[data-testid="find-input"]').first()
        await findInput.waitFor({ state: 'visible', timeout: 5000 })
        await findInput.fill(FIND_WORD)
        const findCount = s.chrome.locator('[data-testid="find-count"]').first()
        await waitFor(
          async () => {
            const text = ((await findCount.textContent().catch(() => null)) ?? '').trim()
            return text === `1/${FIND_MATCHES}` ? text : null
          },
          8000,
          `the find count reading 1/${FIND_MATCHES} for "${FIND_WORD}"`
        )
        await audit.state('find-status', findBar, () =>
          audit.readFacts(s.chrome, ['[data-testid="find-status"]'], ['aria-live', 'aria-atomic'])
        )
        // The field emptied before the bar closes: an empty query stops the page's find and
        // clears its selection (the core's `find.start`), where Escape alone keeps the match
        // selected and the bar's remembered query, and the find-bar step's own search would
        // then take up from that match (reading 2/2) instead of starting from the top.
        await findInput.fill('')
        await waitFor(
          async () =>
            ((await findCount.textContent().catch(() => null)) ?? '').trim() === '' || null,
          5000,
          'the find count cleared with the field'
        )
        await s.press('Escape')
        await findBar.waitFor({ state: 'hidden', timeout: 8000 })
      } catch (e) {
        // The failure keeps what was read up to it (a state's verdict is its own detail).
        if (e && typeof e === 'object' && !e.detail) e.detail = audit.summary()
        throw e
      } finally {
        // Whatever failed, the window is left as the step found it, so the steps after start
        // from the same window: the dialog cancelled, the overlay down, the menu or bar closed,
        // the Settings tab gone (a reset closes no tab), the rename field dropped, the find bar
        // closed, the tab unmuted.
        if (await form.isVisible().catch(() => false)) {
          await s.press('Escape')
          await form.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined)
        }
        if (await capture.isVisible().catch(() => false)) {
          await s.press('Escape')
          await capture.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined)
        }
        if (await renameField.isVisible().catch(() => false)) {
          await renameField.focus().catch(() => undefined)
          await s.press('Escape')
          await renameField.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined)
        }
        if (await findBar.isVisible().catch(() => false)) {
          await s.chrome
            .locator('[data-testid="find-input"]')
            .first()
            .fill('')
            .catch(() => undefined)
          await s.press('Escape')
          await findBar.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined)
        }
        if (muted) await s.press(`${ACCEL}+m`).catch(() => undefined)
        await s.reset().catch(() => undefined)
        if (await page.isVisible().catch(() => false)) {
          await s.press(`${ACCEL}+w`)
          await waitFor(
            async () => (await s.sidebarTabCount()) === rowsBefore,
            8000,
            `the Settings row gone (${rowsBefore} rows before)`
          ).catch(() => undefined)
        }
      }
      const summary = audit.summary()
      if (summary.missing.length) throw new Error(`states not audited: ${summary.missing}`)
      return summary
    })

    await s.step('find-bar', async () => {
      await s.reset()
      const tab = out.fixtureTab
      if (!tab) throw new Error('no fixture tab to find in')
      await s.press(`${ACCEL}+f`)
      const bar = s.chrome.locator('[data-testid="find-bar"]')
      await bar.first().waitFor({ state: 'visible', timeout: 8000 })
      const input = s.chrome.locator('[data-testid="find-input"]')
      await input.first().waitFor({ state: 'visible', timeout: 5000 })
      const opened = await waitFor(
        async () => {
          const owner = await s.keyboardOwner()
          return owner === 'chrome:find-input' ? owner : null
        },
        5000,
        'keyboard in the find field'
      )
      // The fixture's first page has the word a known number of times: the count says the page
      // was searched, not just that the bar opened.
      await input.first().fill(FIND_WORD)
      const counter = s.chrome.locator('[data-testid="find-count"]').first()
      const count = await waitFor(
        async () => {
          const text = ((await counter.textContent().catch(() => null)) ?? '').trim()
          return text === `1/${FIND_MATCHES}` ? text : null
        },
        8000,
        `the find count reading 1/${FIND_MATCHES} for "${FIND_WORD}"`
      )
      await s.shot('02-find-bar')
      await s.press('Escape')
      await bar.first().waitFor({ state: 'hidden', timeout: 8000 })
      // Escape hands the keyboard back to the page (closeFindBar → returnFocusToPage).
      const closed = await waitFor(
        async () => {
          const owner = await s.keyboardOwner()
          return owner === `tab:${tab.id}` ? owner : null
        },
        5000,
        `keyboard back on the page (tab ${tab.id})`
      )
      return { opened, count, closed }
    })

    await s.step('zoom', async () => {
      await s.reset()
      const zoom = async () => (await s.tabs()).find((t) => t.url.startsWith(page.url))?.zoomFactor
      const bubble = s.chrome.locator('[data-zoom-bubble]')
      const chip = s.chrome.locator('[data-zoom-chip]')
      const level = bubble.locator('#zen-zoom-level')
      /** The bubble is up and says `percent`; the page's factor agrees. */
      const expectZoom = async (factor, what) => {
        const percent = `${Math.round(factor * 100)}%`
        await waitFor(
          async () => {
            const z = await zoom()
            return z !== undefined && Math.abs(z - factor) < 0.01 ? z : null
          },
          8000,
          `${what}: page zoom ${factor}`
        )
        await level.waitFor({ state: 'visible', timeout: 5000 })
        const text = ((await level.textContent()) ?? '').trim()
        if (text !== percent)
          throw new Error(`${what}: zoom bubble says "${text}", page is at ${percent}`)
        return text
      }
      const z0 = await zoom()
      if (Math.abs(z0 - 1) > 0.01) throw new Error(`page starts at zoom ${z0}, expected 1`)
      if (await bubble.count()) throw new Error('zoom bubble up before any zoom step')
      await s.press(`${ACCEL}+=`)
      const z1 = await expectZoom(1.1, 'Ctrl+plus')
      await s.press(`${ACCEL}+=`)
      const z2 = await expectZoom(1.25, 'Ctrl+plus again')
      await s.shot('03-zoom-bubble')
      await s.press(`${ACCEL}+-`)
      const z3 = await expectZoom(1.1, 'Ctrl+minus')
      // Ctrl+0 lands on the default zoom: the pill's zoom chip goes (§9.29) and the bubble ends
      // with it – a change that leaves no chip raises no bubble on any road (W8-F12, #654);
      // Chrome's clocked 100 % notice is not owed. Nothing rises in the time it would have taken.
      await s.press(`${ACCEL}+0`)
      const z4 = await waitFor(
        async () => {
          const z = await zoom()
          return z !== undefined && Math.abs(z - 1) < 0.01 ? z : null
        },
        8000,
        'Ctrl+0: page zoom 1'
      )
      await bubble.first().waitFor({ state: 'hidden', timeout: 5000 })
      await chip.first().waitFor({ state: 'hidden', timeout: 5000 })
      await delay(1600)
      const bubblesAfter = await bubble.count()
      if (bubblesAfter) {
        const text = ((await level.textContent()) ?? '').trim()
        throw new Error(`Ctrl+0: a zoom bubble rose with no chip to hang from ("${text}")`)
      }
      return { z0, z1, z2, z3, z4, bubbleGone: true, chipGone: true }
    })

    // Web capture (Edge's; the desktop's overlay of components/capture/CaptureOverlay.tsx over
    // services' engine): the Chrome preset's Ctrl+Shift+S puts the overlay over the active tab –
    // the page's picture standing in for the live view, which the chrome takes out of its box
    // under the overlay (parked in a window corner with one pixel inside so the engine keeps it
    // visible and its prefetches running, W6-F5 platform/views.ts, or hidden), the toolbar with
    // the hint that the page's geometry is known and the two whole-page captures beside Cancel,
    // a field for the marquee's drag, the keyboard on the overlay and the window chrome inert
    // around it (§9.5, §9.22) – and Escape takes it down whole (capture-16: no half state): the
    // overlay gone, the chrome free, the view back in its box. The paint itself is the engine's
    // (shared/capture.ts, its own tests); this is the surface's way in and out.
    await s.step('web-capture', async () => {
      await s.reset()
      const tab = (await s.tabs()).find((t) => t.url.startsWith(page.url))
      if (!tab) throw new Error('the fixture tab is missing')
      const overlay = s.chrome.locator(CAPTURE_OVERLAY).first()
      const inertChrome = s.chrome.locator('[data-surface="window"][inert]')
      /**
       * Whether the window shows the fixture tab's view in its box – shown and not parked in a
       * corner (views.mjs viewInBox; null: no such view in the window).
       */
      const viewShown = async () => {
        const facts = await s.keyboardFacts()
        const view = (facts?.views ?? []).find((v) => v.wc === tab.id)
        return viewInBox(view, facts?.content)
      }
      if ((await viewShown()) !== true) {
        throw new Error("the fixture tab's view is not shown in its box before the capture")
      }
      if (await overlay.count()) throw new Error('the capture overlay is up before the chord')
      if (await inertChrome.count()) throw new Error('window chrome inert before the chord')
      await s.press(CAPTURE_COMBO)
      await overlay.waitFor({ state: 'visible', timeout: 8000 })
      const phase = await overlay.getAttribute('data-capture')
      if (phase !== 'selecting') {
        throw new Error(`the overlay opened in phase "${phase}", expected "selecting"`)
      }
      const toolbar = overlay.locator('[data-capture-toolbar]').first()
      await toolbar.waitFor({ state: 'visible', timeout: 5000 })
      const hint = ((await toolbar.locator('[data-capture-hint]').textContent()) ?? '').trim()
      if (hint !== 'Drag to select an area') {
        throw new Error(`the toolbar's hint reads "${hint}" (the page's geometry unknown?)`)
      }
      const controls = {}
      for (const name of ['visible', 'full', 'cancel']) {
        const control = toolbar.locator(`[data-capture-${name}]`).first()
        if (!(await control.isVisible()))
          throw new Error(`the toolbar's ${name} control is missing`)
        if ((await control.getAttribute('aria-disabled')) === 'true') {
          throw new Error(`the toolbar's ${name} control is disabled on a page with geometry`)
        }
        controls[name] = (
          (await control.textContent()) ??
          (await control.getAttribute('aria-label')) ??
          ''
        ).trim()
      }
      if (!(await overlay.locator('[data-capture-field]').count())) {
        throw new Error('no field for the marquee: the overlay takes no drag')
      }
      // The keyboard is the overlay's (§9.22: focus lands on its container), the window chrome
      // around it inert, the page behind its picture.
      const focused = await s.chrome.evaluate(() => {
        const el = document.activeElement
        return el && el !== document.body
          ? { role: el.getAttribute('role'), label: el.getAttribute('aria-label') }
          : null
      })
      if (focused?.label !== 'Screenshot') {
        throw new Error(`the focus is on ${JSON.stringify(focused)}, not the overlay`)
      }
      const inert = await inertChrome.count()
      if (inert === 0) throw new Error('the window chrome is not inert under the overlay')
      await waitFor(
        async () => ((await viewShown()) === false ? true : null),
        5000,
        "the page's view out of its box behind its picture (parked in a corner or hidden)"
      )
      await s.shot('03c-web-capture')
      await s.press('Escape')
      await overlay.waitFor({ state: 'hidden', timeout: 8000 })
      await waitFor(
        async () => ((await inertChrome.count()) === 0 ? true : null),
        5000,
        'the window chrome free of its inert'
      )
      await waitFor(
        async () => ((await viewShown()) === true ? true : null),
        8000,
        "the page's view back in its box"
      )
      return { phase, hint, controls, inertRoots: inert, keyboard: await s.keyboardOwner() }
    })

    // A page that never answers (BUG-009): the fixture takes the request and writes nothing, so
    // the navigation hangs before its document commits and the row spins until the user stops
    // it. Both shapes of the hang, each stopped its own way: a new tab's first navigation
    // stopped with Escape at the chrome – `press` goes through the window's chrome page, the
    // path a user's Escape takes while the keyboard is in the chrome (a tab whose view has no
    // document yet, the URL bar just closed), which the page handler in core/keys.ts never sees –
    // then that tab, on a committed page, leaving for the same address, stopped with the
    // toolbar's Stop button. What the fixture holds and what the app's own state says of the tab
    // are read, never a clock: the load hangs until it is stopped.
    await s.step('stop-hanging-load', async () => {
      await s.reset()
      const hang = bootSite.hanging
      const rowsBefore = await s.sidebarTabCount()
      /** The tab's record in the app state (the row's spinner is `loading`). */
      const record = (id) =>
        s.chrome
          .evaluate(async (tabId) => {
            const t = (await window.zen.invoke('app.getState')).tabs?.[tabId]
            return t ? { url: t.url, loading: t.loading, errorCode: t.errorCode ?? null } : null
          }, id)
          .catch(() => null)
      /** The fixture is sitting on `n` more requests for the hanging address than before. */
      const heldMore = (before) =>
        waitFor(
          () => (bootSite.held() > before ? bootSite.held() : null),
          15000,
          `the fixture holding the request for ${hang.url}`
        )
      const spinning = (id, what) =>
        waitFor(
          async () => ((await record(id))?.loading === true ? true : null),
          8000,
          `${what}: tab ${id} loading in the app state`
        )
      const stopped = (id, what) =>
        waitFor(
          async () => {
            const t = await record(id)
            return t && t.loading === false ? t : null
          },
          8000,
          `${what}: tab ${id} stopped`
        )

      // Shape 1: a new tab, its first navigation hanging. The bar's Enter closes it; the chrome's
      // Escape stack ends in Stop (hooks/useGlobalKeys.ts). The keyboard's owner at the press is
      // recorded: the new tab's own view, when it had a document to give the keyboard to.
      await s.press(`${ACCEL}+t`)
      await s.urlbarInput().waitFor({ state: 'visible', timeout: 8000 })
      let held = bootSite.held()
      await s.submitUrl(hang.url)
      await heldMore(held)
      const tabId = await waitFor(
        async () => {
          const id = await s.activeTabId()
          return id && (await record(id))?.url === hang.url ? id : null
        },
        8000,
        `the active tab at ${hang.url}`
      )
      await spinning(tabId, 'Escape')
      // The bar has gone: the chrome's document-level Escape stands back while it is up.
      await waitFor(
        async () => (!(await s.urlbarState()).barVisible ? true : null),
        8000,
        'the URL bar down after Enter'
      )
      const owner = await s.keyboardOwner()
      await s.shot('03b-hanging-load')
      await s.press('Escape')
      const afterEscape = await stopped(tabId, 'Escape')
      if (afterEscape.errorCode !== null) {
        throw new Error(`Escape left the tab on error ${afterEscape.errorCode}, not at rest`)
      }
      // At rest the request is gone from the server too: the socket went with the navigation.
      await waitFor(
        () => (bootSite.held() === held ? true : null),
        8000,
        'the fixture let go of the stopped request'
      )

      // Shape 2: the same tab on a committed page leaves for the hanging address; the reload
      // button, Stop while the tab loads, ends it.
      await s.press(`${ACCEL}+l`)
      await s.submitUrl(bootSite.second.url)
      await waitFor(
        async () => {
          const t = await record(tabId)
          return t && t.url === bootSite.second.url && t.loading === false ? t : null
        },
        15000,
        `tab ${tabId} on ${bootSite.second.url}`
      )
      held = bootSite.held()
      await s.press(`${ACCEL}+l`)
      await s.submitUrl(hang.url)
      await heldMore(held)
      await spinning(tabId, 'the Stop button')
      const button = s.chrome.locator(`[data-zen-menu="reload"][data-zen-menu-tab="${tabId}"]`)
      await button.first().waitFor({ state: 'visible', timeout: 8000 })
      // The button's name while it loads is its chrome tooltip's text (`data-tooltip`,
      // lib/tooltip.ts – a11y-26: the toolbar carries no native `title`).
      const titleWhileLoading = await waitFor(
        async () => {
          const title = await button.first().getAttribute('data-tooltip')
          return title && title.startsWith('Stop') ? title : null
        },
        8000,
        'the reload button turned into Stop'
      )
      await button.first().click()
      const afterButton = await stopped(tabId, 'the Stop button')
      if (afterButton.errorCode !== null) {
        throw new Error(`Stop left the tab on error ${afterButton.errorCode}, not at rest`)
      }
      const titleAtRest = await waitFor(
        async () => {
          const title = await button.first().getAttribute('data-tooltip')
          return title && title.startsWith('Reload') ? title : null
        },
        8000,
        'the Stop button turned back into Reload'
      )
      // The committed page stayed where it was: only the navigation went.
      const live = (await s.tabs()).find((t) => t.url === bootSite.second.url)
      if (!live) throw new Error(`the stopped tab's page is no longer ${bootSite.second.url}`)

      // Back to the walkthrough's two tabs, the fixture's first page active.
      await s.press(`${ACCEL}+w`)
      await waitFor(
        async () => ((await s.sidebarTabCount()) === rowsBefore ? true : null),
        8000,
        `${rowsBefore} sidebar rows again after Ctrl+W`
      )
      await s.sidebarTab(page.title).first().click()
      await waitFor(
        async () => {
          const id = await s.activeTabId()
          return id && (await record(id))?.url === page.url ? id : null
        },
        8000,
        `the fixture's first page active again`
      )
      return {
        url: hang.url,
        escape: { keyboardOwner: owner, ...afterEscape },
        button: { titleWhileLoading, titleAtRest, ...afterButton }
      }
    })

    await s.step('fullscreen', async () => {
      await s.reset()
      const combo = FULLSCREEN_COMBO
      await s.press(combo)
      await waitFor(async () => (await s.window())?.fullScreen, 10000, 'window fullscreen', 200)
      await s.shot('04-fullscreen')
      await s.press(combo)
      await waitFor(
        async () => !(await s.window())?.fullScreen,
        10000,
        'window left fullscreen',
        200
      )
      return 'entered and left'
    })

    await s.step('new-window', async () => {
      await s.reset()
      const before = await s.windowCount()
      await s.press(`${ACCEL}+n`)
      await waitFor(async () => (await s.windowCount()) >= before + 1, 10000, 'second window')
      await waitFor(async () => s.chromePages().length >= 2, 10000, 'second chrome page')
      const kinds = []
      for (const p of s.chromePages()) {
        await p
          .locator('[data-testid="chrome-root"]')
          .waitFor({ state: 'attached', timeout: 10000 })
        kinds.push(await p.locator('[data-testid="chrome-root"]').getAttribute('data-window-kind'))
      }
      return { windows: await s.windowCount(), kinds }
    })

    await s.step('private-window', async () => {
      const before = await s.windowCount()
      await s.press(PRIVATE_WINDOW_COMBO)
      await waitFor(async () => (await s.windowCount()) >= before + 1, 10000, 'private window')
      await waitFor(
        async () => {
          for (const p of s.chromePages()) {
            const kind = await p
              .locator('[data-testid="chrome-root"]')
              .getAttribute('data-window-kind')
              .catch(() => null)
            if (kind === 'private') return true
          }
          return false
        },
        10000,
        'a chrome page with data-window-kind=private'
      )
      await s.shot('05-three-windows')
      await closeExtraWindows(s)
      return { windows: await s.windowCount() }
    })

    // The private window's new tab page carries the "Block third-party cookies" switch (the
    // private-scoped setting of #218): the row is there once the page has its state, and a real
    // click on the switch flips `privacy.thirdPartyCookiesPrivate` – off writes `allow`, on writes
    // `block` – while the regular mode is left alone. The click goes through xdotool like the
    // pop-up step's: the served page is a WebContentsView, not a Playwright page.
    await s.step('private-cookies-switch', async () => {
      await s.reset()
      const windowsBefore = await s.windowCount()
      await s.press(PRIVATE_WINDOW_COMBO)
      await waitFor(
        async () => (await s.windowCount()) >= windowsBefore + 1,
        10000,
        'private window'
      )
      const privateWindowId = await waitFor(
        () =>
          s.app.evaluate(
            ({ BrowserWindow }, main) =>
              BrowserWindow.getAllWindows().find((w) => w.id !== main && !w.isDestroyed())?.id ??
              null,
            s.mainWindowId
          ),
        10000,
        'the private window'
      )
      try {
        return await privateCookiesSwitch(s, privateWindowId)
      } finally {
        await closeExtraWindows(s)
      }
    })

    // History, the bookmarks manager and Downloads are page tabs like Settings (design language
    // v2 §10.1, styling pass 6): the chord opens one `zenium://<page>` tab per window – a sidebar
    // row titled for the page, the pill on the `zenium://` address (the title where it cannot
    // fit), the address in the pill's tooltip – a second press refocuses that tab instead of
    // opening another, and Ctrl+W closes it like any tab. Escape does nothing to a tab.
    const pageTabStep = async (name, combo, testId, title, address, still) => {
      await s.reset()
      const page = s.chrome.locator(`[data-testid="${testId}"]`)
      const rowsBefore = await s.sidebarTabCount()
      await s.press(combo)
      await page.first().waitFor({ state: 'visible', timeout: 8000 })
      await waitFor(
        async () => (await s.sidebarTabCount()) === rowsBefore + 1,
        8000,
        `a sidebar row for the ${title} tab (${rowsBefore} rows before)`
      )
      await s.settle()
      const heading = await page
        .getByRole('heading', { name: title, exact: true })
        .first()
        .textContent()
      if ((heading ?? '').trim() !== title) {
        throw new Error(`the ${name} page's heading reads "${heading}", expected "${title}"`)
      }
      const activeTitle = await s.chrome
        .locator('[data-testid="tab"][data-active="true"] [data-testid="tab-title"]')
        .first()
        .textContent()
      if ((activeTitle ?? '').trim() !== title) {
        throw new Error(`the active sidebar row is "${activeTitle}", expected "${title}"`)
      }
      const pill = s.chrome.locator('[role="group"][aria-label="Address"]').first()
      const reads = await pill.locator('[data-reads]').first().getAttribute('data-reads')
      const shown = ((await pill.locator(':scope > button').first().textContent()) ?? '').trim()
      const expected = reads === 'title' ? title : address
      if (!['address', 'title'].includes(reads ?? '') || shown !== expected) {
        throw new Error(`the pill reads "${shown}" (${reads}), expected "${expected}"`)
      }
      // The pill's tooltip is the chrome's (`data-tooltip`, lib/tooltip.ts – a11y-26), no native
      // `title`.
      const tooltip = await pill.getAttribute('data-tooltip')
      if (tooltip !== address) {
        throw new Error(`the pill's tooltip is "${tooltip}", expected "${address}"`)
      }
      await s.shot(still)
      // The chord again: the one tab is refocused, no second row.
      await s.press(combo)
      await s.settle()
      const rowsAfterSecondPress = await s.sidebarTabCount()
      if (rowsAfterSecondPress !== rowsBefore + 1) {
        throw new Error(
          `a second ${combo} left ${rowsAfterSecondPress} sidebar rows, expected ${rowsBefore + 1} (one ${title} tab per window)`
        )
      }
      if (!(await page.first().isVisible())) {
        throw new Error(`a second ${combo} hid the ${name} page`)
      }
      await s.press(`${ACCEL}+w`)
      await page.first().waitFor({ state: 'hidden', timeout: 8000 })
      await waitFor(
        async () => (await s.sidebarTabCount()) === rowsBefore,
        8000,
        `the ${title} row gone (${rowsBefore} rows before)`
      )
      return { heading: heading.trim(), address: shown, reads, tooltip, rows: rowsBefore }
    }

    await s.step('history', () =>
      pageTabStep(
        'history',
        `${ACCEL}+h`,
        'history-page',
        'History',
        'zenium://history',
        '06-history'
      )
    )

    await s.step('bookmarks-manager', () =>
      pageTabStep(
        'bookmarks manager',
        `${ACCEL}+Shift+o`,
        'bookmarks-manager',
        'Bookmarks',
        'zenium://bookmarks',
        '07-bookmarks-manager'
      )
    )

    await s.step('settings', async () => {
      await s.reset()
      // Settings is a page tab (design language v2 §10): a view-less tab of the chrome's own
      // document, `zenium://settings` in the pill, the §10.5 two-pane inside it.
      const page = s.chrome.locator('[data-testid="settings-page"]')
      const rowsBefore = await s.sidebarTabCount()
      if (IS_MAC) {
        await s.press('Meta+,')
      } else {
        // No default Settings shortcut outside macOS: the toolbar "⋯" button opens the in-chrome
        // application menu – a `.zen-v2-menu` popover of the chrome document under the button
        // (design language v2 §6 "Menus"), not the OS's menu, so no native-menu hook here – and
        // its "Settings" row is a menuitem to click. The page under it stays undimmed (§9.20).
        const button = s.chrome.locator('[data-zen-app-menu-button]').first()
        await button.click({ timeout: 5000 })
        const menu = s.chrome.locator('.zen-v2-menu[role="menu"]').first()
        await menu.waitFor({ state: 'visible', timeout: 5000 })
        if ((await button.getAttribute('aria-expanded')) !== 'true') {
          throw new Error('the "⋯" button is not marked aria-expanded while its menu stands')
        }
        if (await s.chrome.locator('[data-testid="content-dim"]').first().isVisible()) {
          throw new Error('the page under the app menu is dimmed (§9.20: no scrim under a menu)')
        }
        await s.shot('07b-app-menu')
        await menu.getByRole('menuitem', { name: 'Settings', exact: true }).click({ timeout: 5000 })
        await menu.waitFor({ state: 'hidden', timeout: 5000 })
      }
      await page.first().waitFor({ state: 'visible', timeout: 10000 })
      await waitFor(
        async () => (await s.sidebarTabCount()) === rowsBefore + 1,
        8000,
        `a sidebar row for the Settings tab (${rowsBefore} rows before)`
      )
      await s.settle()
      const activeTitle = await s.chrome
        .locator('[data-testid="tab"][data-active="true"] [data-testid="tab-title"]')
        .first()
        .textContent()
      if ((activeTitle ?? '').trim() !== 'Settings') {
        throw new Error(`the active sidebar row is "${activeTitle}", expected "Settings"`)
      }
      // The pill: `zenium://settings` while its field fits the address, the page's title
      // "Settings" once it does not (the sidebar's default width, §10.1's chrome note); the
      // tooltip carries the `zenium://` address either way, never `zen://`.
      const pill = s.chrome.locator('[role="group"][aria-label="Address"]').first()
      const reads = await pill.locator('[data-reads]').first().getAttribute('data-reads')
      const address = ((await pill.locator(':scope > button').first().textContent()) ?? '').trim()
      const expected = reads === 'title' ? 'Settings' : 'zenium://settings'
      if (!['address', 'title'].includes(reads ?? '') || address !== expected) {
        throw new Error(`the pill reads "${address}" (${reads}), expected "${expected}"`)
      }
      const tooltip = await pill.getAttribute('data-tooltip')
      if (tooltip !== 'zenium://settings') {
        throw new Error(`the pill's tooltip is "${tooltip}", expected "zenium://settings"`)
      }
      await s.shot('08-settings')
      // Ctrl+F on the tab is "Find in Settings" (the page claims `find.open`), not the find bar;
      // Escape with nothing to clear leaves the field and the tab stays.
      await s.press(`${ACCEL}+f`)
      const owner = await waitFor(
        async () => {
          const o = await s.keyboardOwner()
          return o === 'chrome:settings-find' ? o : null
        },
        5000,
        'the keyboard in Find in Settings'
      )
      if (await s.chrome.locator('[data-testid="find-bar"]').first().isVisible()) {
        throw new Error('the find bar opened over the Settings tab')
      }
      await s.press('Escape')
      const after = await waitFor(
        async () => {
          const o = await s.keyboardOwner()
          return o !== 'chrome:settings-find' ? o : null
        },
        5000,
        'Escape leaving Find in Settings'
      )
      if (!(await page.first().isVisible())) throw new Error('Escape closed the Settings tab')
      // Ctrl+W closes the tab like any other.
      await s.press(`${ACCEL}+w`)
      await page.first().waitFor({ state: 'hidden', timeout: 8000 })
      await waitFor(
        async () => (await s.sidebarTabCount()) === rowsBefore,
        8000,
        `the Settings row gone (${rowsBefore} rows before)`
      )
      return { address, reads, tooltip, owner, after, rows: rowsBefore }
    })

    await s.step('settings-stacked-dialogs', async () => {
      await s.reset()
      // Two stacked desktop dialogs – a Settings item dialog and the Remove prompt over it – each
      // paint in a stacking context of their own, ranked by slot index (design language v2 §9.24;
      // the chassis rule `.zen-frame-dialogs-slot > * { isolation: isolate; z-index:
      // sibling-index() }`). `sibling-index()` is Chromium 138+'s, so the unit test can only pin
      // the rule's text; here the computed values are read – z-index 1 and 2, never `auto` – and
      // a hit test in the overlap has to land in the upper dialog, never in the lower one's
      // positioned children (the live bug the rule closes).
      const page = s.chrome.locator('[data-testid="settings-page"]')
      const rowsBefore = await s.sidebarTabCount()
      if (IS_MAC) {
        await s.press('Meta+,')
      } else {
        const button = s.chrome.locator('[data-zen-app-menu-button]').first()
        await button.click({ timeout: 5000 })
        const menu = s.chrome.locator('.zen-v2-menu[role="menu"]').first()
        await menu.waitFor({ state: 'visible', timeout: 5000 })
        await menu.getByRole('menuitem', { name: 'Settings', exact: true }).click({ timeout: 5000 })
        await menu.waitFor({ state: 'hidden', timeout: 5000 })
      }
      await page.first().waitFor({ state: 'visible', timeout: 10000 })
      await s.settle()
      await s.chrome.locator('.zen-settings-nav-item', { hasText: 'Search' }).first().click()
      // An engine to open a dialog on: the "Add search engine" form dialog adds one – its three
      // fields, the shortcut between the name and the URL (W4-10; it may be left empty when
      // adding, and a typed one is checked), the button held until the name and the URL are in.
      await s.chrome.locator('[data-row="add-search-engine"] button').first().click()
      const form = s.chrome.locator('[data-dialog="form:add-search-engine"]')
      await form.waitFor({ state: 'visible', timeout: 5000 })
      const name = 'Smoke Search'
      await form.locator('#search-engine-name').fill(name)
      await form.locator('#search-engine-shortcut').fill('@smoke')
      await form.locator('#search-engine-url').fill('https://example.com/search?q=%s')
      await form.getByRole('button', { name: 'Add', exact: true }).click()
      await form.waitFor({ state: 'hidden', timeout: 5000 })
      // The form's root leaves the slot with its fade; the ranks below count live roots only.
      await waitFor(
        () =>
          s.chrome.evaluate(
            () => !document.querySelector('.zen-frame-dialogs-slot > [data-leaving]')
          ),
        5000,
        'the form dialog’s root gone from the slot'
      )
      const item = s.chrome.locator('[data-row^="search-engine:"]', { hasText: name }).first()
      await item.waitFor({ state: 'visible', timeout: 5000 })
      const itemId = await item.getAttribute('data-row')
      await item.click()
      const dialog = s.chrome.locator(`[data-dialog="item:${itemId}"]`)
      await dialog.waitFor({ state: 'visible', timeout: 5000 })
      await s.settle()
      await dialog.locator(`[data-row="${itemId}:remove"]`).first().click()
      const prompt = s.chrome.locator(`[data-dialog="confirm:${itemId}:remove"]`)
      await prompt.waitFor({ state: 'visible', timeout: 5000 })
      // Past the prompt's pop (its transform would be a stacking context of its own making).
      await delay(400)
      await s.settle()
      const stack = await s.chrome.evaluate((id) => {
        const slot = document.querySelector('.zen-frame-dialogs[data-open] .zen-frame-dialogs-slot')
        if (!slot) return { error: 'no open dialog slot' }
        const roots = [...slot.children].map((root) => {
          const style = getComputedStyle(root)
          return {
            dialog: root.getAttribute('data-dialog'),
            zIndex: style.zIndex,
            isolation: style.isolation,
            leaving: root.hasAttribute('data-leaving'),
            inert: root.hasAttribute('inert')
          }
        })
        const upper = slot.lastElementChild
        const box = upper.getBoundingClientRect()
        // The overlap: the prompt is centred over the item dialog, so its centre and its title
        // corner both lie over the lower dialog's body.
        const probe = (x, y) => {
          const hit = document.elementFromPoint(x, y)
          return {
            x: Math.round(x),
            y: Math.round(y),
            inUpper: upper.contains(hit),
            inLower: [...slot.children].some((root) => root !== upper && root.contains(hit)),
            hit: hit
              ? `${hit.tagName.toLowerCase()}.${[...hit.classList].slice(0, 2).join('.')}`
              : null
          }
        }
        return {
          roots,
          probes: [
            probe(box.left + box.width / 2, box.top + box.height / 2),
            probe(box.left + 24, box.top + 24)
          ],
          expected: [`item:${id}`, `confirm:${id}:remove`]
        }
      }, itemId)
      if (stack.error) throw new Error(stack.error)
      const live = stack.roots.filter((root) => !root.leaving)
      const detail = { itemId, ...stack }
      const fail = (why) => {
        const err = new Error(`${why}: ${JSON.stringify(stack)}`)
        err.detail = detail
        throw err
      }
      if (live.map((root) => root.dialog).join(',') !== stack.expected.join(',')) {
        fail('the slot does not hold the item dialog and its prompt, in that order')
      }
      if (live[0].zIndex !== '1' || live[1].zIndex !== '2') {
        fail(
          'the stacked dialog roots’ computed z-index is not 1 and 2 (sibling-index() unresolved?)'
        )
      }
      if (!live.every((root) => root.isolation === 'isolate')) {
        fail('a stacked dialog root is not a stacking context of its own (isolation)')
      }
      if (!live[0].inert || live[1].inert) {
        fail('the lower dialog is not inert under the prompt (or the prompt is)')
      }
      if (!stack.probes.every((p) => p.inUpper && !p.inLower)) {
        fail('a hit test in the overlap did not land in the upper dialog')
      }
      await s.shot('08b-settings-stacked-dialogs')
      // The prompt's Remove takes the engine with it; both dialogs leave.
      await prompt.getByRole('button', { name: 'Remove', exact: true }).click({ timeout: 5000 })
      await prompt.waitFor({ state: 'hidden', timeout: 5000 })
      await dialog.waitFor({ state: 'hidden', timeout: 5000 })
      await item.waitFor({ state: 'hidden', timeout: 5000 })
      await s.press(`${ACCEL}+w`)
      await page.first().waitFor({ state: 'hidden', timeout: 8000 })
      await waitFor(
        async () => (await s.sidebarTabCount()) === rowsBefore,
        8000,
        `the Settings row gone (${rowsBefore} rows before)`
      )
      return detail
    })

    await s.step('horizontal-tabs', async () => {
      await s.reset()
      // Look and Feel's Layout row (design language v2 §9.37, §10.4): one image radio of four
      // cards – Only sidebar, Sidebar and top toolbar, Collapsed sidebar, Horizontal tabs – and
      // a click applies live. Horizontal tabs re-shells the window: the tab rows leave the
      // sidebar for the strip along the caption band and the sidebar becomes the rail beside
      // the frame; Only sidebar (the run's layout) puts them back. The rows are the same rows
      // either way (`data-testid="tab"`), so the count holds across the flip.
      const root = s.chrome.locator('[data-testid="chrome-root"]').first()
      const before = (await root.getAttribute('data-layout')) ?? 'single'
      const page = s.chrome.locator('[data-testid="settings-page"]')
      const rowsBefore = await s.sidebarTabCount()
      if (IS_MAC) {
        await s.press('Meta+,')
      } else {
        const button = s.chrome.locator('[data-zen-app-menu-button]').first()
        await button.click({ timeout: 5000 })
        const menu = s.chrome.locator('.zen-v2-menu[role="menu"]').first()
        await menu.waitFor({ state: 'visible', timeout: 5000 })
        await menu.getByRole('menuitem', { name: 'Settings', exact: true }).click({ timeout: 5000 })
        await menu.waitFor({ state: 'hidden', timeout: 5000 })
      }
      await page.first().waitFor({ state: 'visible', timeout: 10000 })
      await s.settle()
      const cards = s.chrome.locator('[data-layout-cards] [role="radio"]')
      // The radio carries its value and its checked state on itself: a card is the radio
      // matched, not a descendant of it.
      const card = (value) =>
        s.chrome.locator(`[data-layout-cards] [role="radio"][data-value="${value}"]`)
      const captions = await cards.locator('.zen-settings-icon-caption').allTextContents()
      const expected = [
        'Only sidebar',
        'Sidebar and top toolbar',
        'Collapsed sidebar',
        'Horizontal tabs'
      ]
      if (captions.join('|') !== expected.join('|')) {
        throw new Error(
          `the Layout cards read "${captions.join('|')}", expected "${expected.join('|')}"`
        )
      }
      const strip = s.chrome.locator('[data-testid="tab-strip"]').first()
      const sidebarRows = s.chrome.locator('aside:not([data-rail]) [data-testid="tab"]')
      let stripRows = 0
      let checked = null
      try {
        await card('horizontal').click({ timeout: 5000 })
        await strip.waitFor({ state: 'visible', timeout: 5000 })
        await waitFor(
          async () => (await root.getAttribute('data-layout')) === 'horizontal',
          5000,
          'the chrome root marked data-layout="horizontal"'
        )
        await s.settle()
        if ((await sidebarRows.count()) !== 0) {
          throw new Error('tab rows still stand in the sidebar under the horizontal layout')
        }
        stripRows = await strip.locator('[data-testid="tab"]').count()
        if (stripRows !== rowsBefore + 1) {
          throw new Error(
            `${stripRows} rows in the strip, expected ${rowsBefore + 1} (the Settings tab among them)`
          )
        }
        if (!(await s.chrome.locator('aside[data-rail]').first().isVisible())) {
          throw new Error('the sidebar did not become the rail beside the frame')
        }
        checked = await s.chrome
          .locator('[data-layout-cards] [role="radio"][aria-checked="true"]')
          .first()
          .getAttribute('data-value')
        if (checked !== 'horizontal') {
          throw new Error(`the checked Layout card is "${checked}", expected "horizontal"`)
        }
        await s.shot('08c-horizontal-tabs')
      } finally {
        // Back to the layout the run started with, whatever happened above.
        await card(before)
          .click({ timeout: 5000 })
          .catch(() => undefined)
      }
      await strip.waitFor({ state: 'hidden', timeout: 5000 })
      await waitFor(
        async () => (await sidebarRows.count()) === rowsBefore + 1,
        5000,
        `the ${rowsBefore + 1} tab rows back in the sidebar`
      )
      await s.press(`${ACCEL}+w`)
      await page.first().waitFor({ state: 'hidden', timeout: 8000 })
      await waitFor(
        async () => (await s.sidebarTabCount()) === rowsBefore,
        8000,
        `the Settings row gone (${rowsBefore} rows before)`
      )
      return { before, captions, stripRows, checked }
    })

    // A tab group's saved form (TAB-16's desktop half, tabs-15): a folder whose tabs were closed
    // as one keeps their pages and stays in the sidebar as a SAVED group – the folder's row with
    // "saved" in its description, its pages listed under the unfolded header – and its Open
    // brings them back as its tabs. Driven the way a user does it, through the native menus the
    // hook picks from: the second fixture tab's row menu puts the tab in a new folder (the group
    // editor bubble opens on the new folder and Escape closes it), the folder's own menu closes
    // the folder (the tab goes, the folder stays saved with the page), a press on the header
    // unfolds the kept page and a press on the page opens the folder again (the tab is back in
    // it); Unpack Folder then leaves the tab loose and the first fixture tab is made active
    // again, so the steps after find the sidebar with the rows it had.
    await s.step('saved-group', async () => {
      await s.reset()
      const second = bootSite.second
      const rowsBefore = await s.sidebarTabCount()
      const activeBefore = await s.activeTabId()
      const headers = s.chrome.locator('[data-tab-folder]')
      if (await headers.count()) {
        throw new Error(`${await headers.count()} folder(s) in the sidebar before the step`)
      }
      const row = sidebarRow(s, second.title)
      await row.waitFor({ state: 'visible', timeout: 5000 })
      const tabIdBefore = await row.getAttribute('data-tab-id')
      /** The folder as the app state has it: its live members and the pages it keeps. */
      const folderState = (folderId) =>
        s.chrome.evaluate(async (id) => {
          const state = await window.zen.invoke('app.getState')
          const folder = state.folders?.[id]
          if (!folder) return null
          const members = Object.values(state.tabs)
            .filter((t) => t.folderId === id)
            .map((t) => ({ id: t.id, url: t.url }))
          const space = state.spaces.find((sp) => sp.id === state.activeSpaceId)
          return {
            name: folder.name,
            collapsed: folder.collapsed,
            savedTabs: (folder.savedTabs ?? []).map((p) => ({ url: p.url, title: p.title })),
            members,
            activeTabId: space?.activeTabId ?? null
          }
        }, folderId)

      // 1. The row's menu: Add Tab to New Folder (the space has no folder yet, so the item is
      // the plain one; with folders it is Move to Folder › New Folder…).
      const added = await pickFromNextMenu(s, 'Add Tab to New Folder', () =>
        row.click({ button: 'right', timeout: 5000 })
      )
      const header = headers.first()
      await header.waitFor({ state: 'visible', timeout: 8000 })
      const folderId = await header.getAttribute('data-tab-folder')
      const editor = s.chrome.locator(`[data-group-editor="${folderId}"]`).first()
      await editor.waitFor({ state: 'visible', timeout: 5000 })
      await s.press('Escape')
      await editor.waitFor({ state: 'hidden', timeout: 5000 })
      const shell = s.chrome.locator('.zen-group-fold').filter({ has: header }).first()
      // The tab's row stands under the header, in the folder's own tablist.
      await waitFor(
        async () =>
          (await shell.locator(`[data-tab-id="${tabIdBefore}"]`).count()) === 1 ? true : null,
        5000,
        "the tab's row under the folder's header"
      )
      const open = await folderState(folderId)
      if (!open || open.members.length !== 1 || open.members[0].id !== tabIdBefore) {
        throw new Error(`the new folder does not hold the tab: ${JSON.stringify(open)}`)
      }
      const openDescription = await header.getAttribute('aria-description')
      if (openDescription !== 'Folder, 1 tab') {
        throw new Error(`the open folder's description reads "${openDescription}"`)
      }
      if (await header.getAttribute('data-saved')) {
        throw new Error('the folder reads as saved while its tab is open')
      }

      // 2. The folder's menu: Close Folder (1 Tab) – the tab closes, the folder stays SAVED
      // with the page, folded (Chrome's saved-group chip).
      await pickFromNextMenu(s, 'Close Folder (1 Tab)', () =>
        header.click({ button: 'right', timeout: 5000 })
      )
      await waitFor(
        async () => ((await header.getAttribute('data-saved')) !== null ? true : null),
        8000,
        'the folder header marked saved'
      )
      await waitFor(
        async () => ((await s.sidebarTabCount()) === rowsBefore - 1 ? true : null),
        8000,
        `the closed tab's row gone (${rowsBefore} rows before)`
      )
      const saved = await folderState(folderId)
      if (
        !saved ||
        saved.members.length !== 0 ||
        saved.savedTabs.length !== 1 ||
        saved.savedTabs[0].url !== second.url ||
        !saved.collapsed
      ) {
        throw new Error(`the closed folder is not saved with the page: ${JSON.stringify(saved)}`)
      }
      const savedDescription = await header.getAttribute('aria-description')
      if (savedDescription !== 'Folder, saved, 1 tab') {
        throw new Error(`the saved folder's description reads "${savedDescription}"`)
      }
      const kind = await shell.getAttribute('data-group-kind')
      if (kind !== 'saved') throw new Error(`the folder's row kind is "${kind}", expected "saved"`)
      if ((await s.tabs()).some((t) => t.url.startsWith(second.url))) {
        throw new Error("the folder's tab is still open after Close Folder")
      }
      await s.shot('08d-saved-group')

      // 3. The header unfolds the kept page; the page opens the folder: the tab is back in it,
      // active, the folder open again.
      await header.click({ timeout: 5000 })
      const pages = s.chrome.locator(`[data-saved-pages="${folderId}"] [data-saved-page]`)
      await pages.first().waitFor({ state: 'visible', timeout: 5000 })
      const pageTitle = (
        (await pages.first().locator('[data-testid="saved-page-title"]').textContent()) ?? ''
      ).trim()
      if ((await pages.count()) !== 1 || pageTitle !== second.title) {
        throw new Error(`the saved pages read ${await pages.count()} row(s), "${pageTitle}"`)
      }
      await s.shot('08e-saved-group-pages')
      await pages.first().click({ timeout: 5000 })
      const back = await s.waitForTab(second.url, 15000)
      await waitFor(
        async () => ((await header.getAttribute('data-saved')) === null ? true : null),
        8000,
        'the folder header open again'
      )
      await waitFor(
        async () => ((await s.sidebarTabCount()) === rowsBefore ? true : null),
        8000,
        `the page's row back (${rowsBefore} rows before)`
      )
      const reopened = await folderState(folderId)
      if (
        !reopened ||
        reopened.members.length !== 1 ||
        reopened.members[0].url !== second.url ||
        reopened.savedTabs.length !== 0 ||
        reopened.activeTabId !== reopened.members[0].id
      ) {
        throw new Error(
          `Open did not bring the page back as the folder's active tab: ${JSON.stringify(reopened)}`
        )
      }
      if ((await shell.locator(`[data-tab-id="${reopened.members[0].id}"]`).count()) !== 1) {
        throw new Error("the reopened tab's row is not under the folder's header")
      }

      // 4. Unpack Folder: the folder goes, the tab stays loose; the first fixture tab active
      // again, as the step found it.
      await pickFromNextMenu(s, 'Unpack Folder', () =>
        header.click({ button: 'right', timeout: 5000 })
      )
      await headers.first().waitFor({ state: 'hidden', timeout: 8000 })
      if ((await s.sidebarTabCount()) !== rowsBefore) {
        throw new Error(`${await s.sidebarTabCount()} rows after Unpack, ${rowsBefore} before`)
      }
      if (!(await s.tabs()).some((t) => t.url.startsWith(second.url))) {
        throw new Error('the unpacked tab is gone')
      }
      await sidebarRow(s, page.title).click({ timeout: 5000 })
      await waitFor(
        async () => {
          const active = await s.activeTabId()
          return active && active !== reopened.members[0].id ? active : null
        },
        8000,
        'the first fixture tab active again'
      )
      return {
        menu: added.labels,
        folderId,
        tabBefore: tabIdBefore,
        tabAfter: back.id,
        saved,
        reopened,
        activeBefore,
        activeAfter: await s.activeTabId()
      }
    })

    await s.step('context-menu', async () => {
      await s.reset()
      const tab = (await s.tabs()).find((t) => t.url.startsWith(page.url))
      if (!tab) throw new Error('the fixture tab is missing')
      const menusBefore = await s.app.evaluate(() => globalThis.__smoke.menus.length)
      await s.app.evaluate(() => {
        globalThis.__smoke.autoCloseMenuMs = 1200
      })
      await s.app.evaluate(({ webContents }, id) => {
        const wc = webContents.fromId(id)
        wc.focus()
        wc.sendInputEvent({ type: 'mouseDown', button: 'right', x: 200, y: 150, clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', button: 'right', x: 200, y: 150, clickCount: 1 })
      }, tab.id)
      const menu = await waitFor(
        () =>
          s.app.evaluate((_electron, n) => {
            const m = globalThis.__smoke.menus
            return m.length > n ? { items: m[m.length - 1].items.length } : null
          }, menusBefore),
        10000,
        'page context menu recorded'
      )
      await s.shot('09-context-menu')
      await waitFor(
        () => s.app.evaluate(() => globalThis.__smoke.menus.at(-1).closed),
        8000,
        'context menu closed by the hook'
      )
      await s.app.evaluate(() => {
        globalThis.__smoke.autoCloseMenuMs = 0
      })
      await s.press('Escape')
      return { items: menu.items }
    })

    await s.step('second-instance', async () => {
      await s.reset()
      const rowsBefore = await s.sidebarTabCount()
      const t = Date.now()
      const handoff = bootSite.handoff
      const child = spawn(opts.exe, [...s.launchArgs(), handoff.url], {
        stdio: 'ignore',
        env: s.launchEnv()
      })
      const childExit = new Promise((resolve) =>
        child.on('exit', (code, signal) => resolve({ code, signal, ms: Date.now() - t }))
      )
      child.on('error', (e) => log(`second instance spawn error: ${e.message}`))
      const tab = await s.waitForTab(handoff.url, 30000)
      await s.sidebarTab(handoff.title).first().waitFor({ state: 'visible', timeout: 15000 })
      await waitFor(
        async () => (await s.sidebarTabCount()) === rowsBefore + 1,
        15000,
        `a sidebar row for the handed-over URL (${rowsBefore} rows before)`
      )
      const exit = await Promise.race([childExit, delay(15000).then(() => null)])
      if (!exit) {
        child.kill()
        throw new Error('second instance still running after 15 s')
      }
      if (exit.code !== 0) throw new Error(`second instance exited with code ${exit.code}`)
      await s.shot('10-second-instance-tab')
      return { tab: tab.url, secondInstance: exit, windows: await s.windowCount() }
    })

    await s.step('close-window-question', async () => {
      await s.reset()
      const tabs = await s.sidebarTabCount()
      if (tabs < 2) throw new Error(`${tabs} tab open; the question needs several`)
      const prompt = s.chrome.locator('[data-window-prompt="close-tabs"]').first()
      await s.press(`${ACCEL}+Shift+w`)
      await prompt.waitFor({ state: 'visible', timeout: 8000 })
      const asked = await s.windowPrompt()
      await s.shot('11-close-tabs-question')
      if (asked.heading !== `Close ${tabs} tabs?`) {
        throw new Error(`question reads "${asked.heading}" with ${tabs} tabs open`)
      }
      const owner = await s.keyboardOwner()
      await prompt.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 5000 })
      await prompt.waitFor({ state: 'hidden', timeout: 8000 })
      await delay(500)
      const windows = await s.windowCount()
      if (windows !== 1) throw new Error(`${windows} windows after Cancel, expected 1`)
      const after = await s.sidebarTabCount()
      if (after !== tabs) throw new Error(`${after} tabs after Cancel, ${tabs} before`)
      return { ...asked, keyboard: owner, windows, tabs: after }
    })

    await s.step('close-tab', async () => {
      await s.reset()
      const before = await s.sidebarTabCount()
      const liveBefore = (await s.tabs()).map((t) => t.url)
      await s.press(`${ACCEL}+w`)
      const after = await waitFor(
        async () => {
          const n = await s.sidebarTabCount()
          return n === before - 1 ? n : null
        },
        8000,
        `sidebar rows ${before} → ${before - 1} after Ctrl+W`
      )
      await s.settle()
      const windows = await s.windowCount()
      if (windows !== 1) throw new Error(`${windows} windows after Ctrl+W, expected 1`)
      return { before, after, liveBefore, liveAfter: (await s.tabs()).map((t) => t.url) }
    })

    // The two pop-up regressions #142 fixed, on a local fixture shaped like "Sign in with
    // Google": a button inside a cross-origin (out-of-process) iframe opens `window.open(…,
    // 'width=500,height=600')` on a real click. The frame's gesture has to reach the pop-up
    // blocker (Electron reports input for the top document's widget only), and the pop-up's page
    // has to run the page preload (the adopted guest once came without its webPreferences).
    await s.step('popup-from-iframe', async () => {
      await s.reset()
      const fixture = await startPopupFixture()
      const detail = {
        fixture: { top: fixture.topUrl, frame: fixture.frameUrl, popup: fixture.popupUrl }
      }
      try {
        const rowsBefore = await s.sidebarTabCount()
        const windowsBefore = await s.windowCount()
        const { tab } = await openUrlInNewTab(s, fixture.topUrl)
        const frame = await waitFor(
          () => s.frameIn(tab.id, fixture.frameOrigin),
          15000,
          `the ${fixture.frameOrigin} frame in the fixture tab`
        )
        if (!frame.outOfProcess) {
          throw new Error(
            `the ${fixture.frameOrigin} frame shares the top document's process; the fixture is not out of process: ${JSON.stringify(frame)}`
          )
        }
        await waitFor(
          () =>
            s.frameEval(tab.id, fixture.frameOrigin, 'Boolean(window.__smoke)').catch(() => false),
          10000,
          "the frame's script"
        )
        detail.frame = frame

        // The button's place on the screen: the tab view in the window, the iframe in the page,
        // the button in the frame.
        const view = await s.tabViewScreenRect(tab.id)
        if (!view) throw new Error(`no view for tab ${tab.id} in window ${s.mainWindowId}`)
        const rectOf = (selector) =>
          `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`
        const frameRect = await s.tabEval(tab.id, rectOf('#frame'))
        const buttonRect = await s.frameEval(tab.id, fixture.frameOrigin, rectOf('#open'))
        const zoom = (await s.tabs()).find((t) => t.id === tab.id)?.zoomFactor ?? 1
        const point = buttonScreenPoint({
          view,
          frame: frameRect,
          button: buttonRect,
          zoom,
          scale: view.scale
        })
        detail.geometry = { view, frameRect, buttonRect, zoom, point }
        if (!point.inside) {
          throw new Error(
            `the frame's button is outside the tab view: ${JSON.stringify(detail.geometry)}`
          )
        }

        await s.bringToFront()
        await s.settle()
        xdotoolClick(point.x, point.y)
        // The frame saw the click (else the point was off, a harness matter, not a pop-up one)
        // and its handler ran to the end: `opened` is a boolean once window.open() has returned.
        // (It is null while the call is in its synchronous ask of the browser, during which the
        // frame still answers executeJavaScript – a read at that moment would say "no handle".)
        const clicked = await waitFor(
          async () => {
            const st = await s.frameEval(tab.id, fixture.frameOrigin, 'window.__smoke')
            return st.clicks > 0 && typeof st.opened === 'boolean' ? st : null
          },
          8000,
          `the frame's button clicked at ${point.x},${point.y} and its window.open() returned`
        )
        detail.frameAfterClick = clicked
        // (2) Inside the frame, window.open() returned a handle.
        if (clicked.opened !== true) {
          detail.windowsAfterClick = await s.windowCount()
          throw new Error(
            `window.open() from the cross-origin frame returned null on a real click (trusted: ${clicked.trusted}, windows: ${detail.windowsAfterClick}): the frame's gesture did not reach the pop-up blocker`
          )
        }

        // (1) A second window, its chrome the toolbar-only pop-up kind: no sidebar rows.
        await waitFor(
          async () => (await s.windowCount()) === windowsBefore + 1,
          10000,
          'the pop-up window'
        )
        const popupPage = await chromePageWithRoot(s, 'data-window-chrome', 'popup', 10000)
        const [popupWindowId] = await s.otherWindowIds()
        const popupWindow = await s.window(popupWindowId)
        await popupPage
          .locator('[data-testid="toolbar"]')
          .first()
          .waitFor({ state: 'visible', timeout: 5000 })
        const popupSidebarRows = await popupPage.locator('[data-testid="tab"]').count()
        if (popupSidebarRows) {
          throw new Error(`the pop-up window's chrome shows ${popupSidebarRows} sidebar tab rows`)
        }
        detail.popupWindow = { ...popupWindow, sidebarRows: popupSidebarRows, chrome: 'popup' }

        // (3) The pop-up's page kept its opener and its postMessage round trip resolves;
        // (4) the page preload ran there: Chrome's `chrome.app` / `chrome.csi` are in place.
        const popupTab = await s.waitForTab(fixture.popupUrl, 15000)
        const report = await s.tabEval(
          popupTab.id,
          `Promise.race([window.__roundTrip, new Promise((r) => setTimeout(() => r(null), 8000))])
            .then((pong) => ({
              ...window.__smoke,
              pong,
              chromeApp: typeof (window.chrome && window.chrome.app),
              chromeCsi: typeof (window.chrome && window.chrome.csi),
              chromeLoadTimes: typeof (window.chrome && window.chrome.loadTimes)
            }))`
        )
        detail.popupPage = report
        if (report.opener !== true) {
          throw new Error(`window.opener is null in the pop-up: ${JSON.stringify(report)}`)
        }
        if (!report.pong || report.pong.from !== fixture.frameOrigin) {
          throw new Error(
            `the pop-up's postMessage round trip to its opener did not resolve: ${JSON.stringify(report)}`
          )
        }
        if (report.chromeApp !== 'object' || report.chromeCsi !== 'function') {
          throw new Error(
            `the pop-up's page lacks the page preload's chrome members (chrome.app ${report.chromeApp}, chrome.csi ${report.chromeCsi}): the pop-up runs without the preload`
          )
        }
        await s.bringToFront(popupWindowId)
        await s.settle(popupPage)
        await shot(`${s.scenario}-12-popup-window`)

        // alert() from the pop-up's page: Zenium's tab-modal dialog in the pop-up window's chrome,
        // not the engine's native box. The page blocks in its synchronous ask until the dialog is
        // answered, so the call is not awaited; Escape in the pop-up's chrome dismisses it.
        await s.app.evaluate(({ webContents }, id) => {
          const wc = webContents.fromId(id)
          if (!wc || wc.isDestroyed()) throw new Error(`pop-up webContents ${id} is gone`)
          wc.executeJavaScript("alert('smoke')").catch(() => undefined)
          return true
        }, popupTab.id)
        const dialog = popupPage.locator('[data-page-dialog="alert"]').first()
        await dialog.waitFor({ state: 'visible', timeout: 10000 })
        const role = await dialog.getAttribute('role')
        const title = ((await dialog.getByRole('heading').first().textContent()) ?? '').trim()
        const text = ((await dialog.textContent()) ?? '').replace(/\s+/g, ' ').trim()
        if (role !== 'alertdialog' && role !== 'dialog') {
          throw new Error(`the pop-up's alert has role "${role}"`)
        }
        if (!title.endsWith(' says')) throw new Error(`the pop-up's alert is titled "${title}"`)
        if (!text.includes('smoke')) throw new Error(`the pop-up's alert reads "${text}"`)
        // The dialog belongs to the pop-up's tab: the main window's chrome shows none.
        const mainWindowDialogs = await s.chrome.locator('[data-page-dialog]').count()
        if (mainWindowDialogs) {
          throw new Error(`${mainWindowDialogs} page dialogs in the main window's chrome`)
        }
        detail.alert = { role, title, text }
        await shot(`${s.scenario}-13-popup-alert`)
        await s.press('Escape', popupWindowId)
        await dialog.waitFor({ state: 'hidden', timeout: 8000 })
        // Answered: the page's alert() returned and the page runs again.
        await withTimeout(
          s.tabEval(popupTab.id, '1 + 1'),
          8000,
          "the pop-up's page after the alert"
        )

        // (5) window.close() from the pop-up's page closes the pop-up window.
        await s.app.evaluate(({ webContents }, id) => {
          const wc = webContents.fromId(id)
          if (wc && !wc.isDestroyed()) wc.executeJavaScript('window.close()').catch(() => undefined)
          return true
        }, popupTab.id)
        await waitFor(
          async () => (await s.windowCount()) === windowsBefore,
          10000,
          'the pop-up window closed by window.close()'
        )
        const handleClosed = await waitFor(
          () =>
            s.frameEval(
              tab.id,
              fixture.frameOrigin,
              'window.__popup ? window.__popup.closed : null'
            ),
          5000,
          "the frame's handle reporting the pop-up closed"
        )
        detail.afterClose = { windows: await s.windowCount(), handleClosed }

        // The fixture tab goes too: the tabs are as they were before the step.
        await s.press(`${ACCEL}+w`)
        await waitFor(
          async () => (await s.sidebarTabCount()) === rowsBefore,
          8000,
          `sidebar rows back to ${rowsBefore} after closing the fixture tab`
        )
        detail.requests = fixture.requests
        return detail
      } catch (e) {
        // The failure keeps what was gathered up to it (geometry, the frame's state, the window).
        detail.windowsAtFailure = await s.windowCount().catch(() => null)
        detail.requests = fixture.requests
        if (e && typeof e === 'object') e.detail = detail
        throw e
      } finally {
        if ((await s.windowCount().catch(() => 1)) > 1) {
          await closeExtraWindows(s).catch(() => undefined)
        }
        await fixture.close()
      }
    })

    await s.step('quit', async () => {
      await s.reset()
      const r = await s.quitGracefully()
      out.stateAfterQuit = assertCleanState(userData, page.url)
      return { ...r, state: out.stateAfterQuit }
    })
  })
}

/**
 * The run that does not end well (#129): the profile from `boot` is killed while it runs, which
 * leaves the state file with `cleanExit: false`. The next launch lists the tabs but loads no
 * page, offers "Restore pages?", Restore brings the fixture's page back, and a graceful quit
 * marks the profile clean again.
 *
 * The state is read under the store's rule (profile-state.mjs): the store lands every write in
 * two renames (`state.json` → `state.json.bak`, then the temp file → `state.json`), so the
 * SIGKILL can leave a profile with no `state.json` and the version before the last in the
 * backup – the document the app's own reader takes at the next launch. The steps log which
 * file answered. A backup from that window is the write before the kill's, and every write of
 * the run from the first (the one `running-marker` waits for) carries `cleanExit: false`, so
 * the marker's assertions read the same on it; and the restore band counts the tabs of the very
 * document the smoke read, whichever file it was.
 */
async function scenarioCrash() {
  const userData = path.join(profileRoot, 'profile')
  const page = bootSite.first
  const stateBeforeCrash = readState(userData)
  const killed = await runScenario('crash', userData, {}, async (s, out) => {
    out.stateBefore = stateBeforeCrash
    await s.step('running-marker', async () => {
      await s.sidebarTab(page.title).first().waitFor({ state: 'visible', timeout: 15000 })
      await s.waitForTab(page.url, 30000)
      // The first write of the run carries the marker (the startup commit is debounced). A
      // poll that lands between a write's two renames reads the backup: the version that was
      // `state.json` a moment before, so its marker says the same about the run.
      const state = await waitFor(
        () => {
          const st = readState(userData)
          if (st.file !== STATE_FILE && !fromRenameWindow(st)) return null
          return st.cleanExit === false ? st : null
        },
        15000,
        'state.json with cleanExit: false while the app runs',
        250
      )
      log(`step running-marker: the marker read from ${stateSource(state)}`)
      return {
        before: out.stateBefore.cleanExit,
        running: state.cleanExit,
        tabs: state.tabs,
        file: state.file
      }
    })
    await s.step('kill', async () => {
      const exit = await s.kill()
      // The process is gone: what is on disk now is what the next launch reads. No
      // `state.json` means the kill landed between the store's two renames; the backup then
      // holds the write before it, a write of this run.
      out.stateAfterKill = stateAfterKill(readState(userData))
      log(
        `step kill: the state after the kill read from ${stateSource(out.stateAfterKill)}${fromRenameWindow(out.stateAfterKill) ? " – the kill landed between the store's two renames" : ''}, cleanExit ${JSON.stringify(out.stateAfterKill.cleanExit)}`
      )
      if (out.stateAfterKill.cleanExit !== false) {
        throw new Error(
          `killed run left cleanExit ${JSON.stringify(out.stateAfterKill.cleanExit)} in ${stateSource(out.stateAfterKill)}`
        )
      }
      return { exit, state: out.stateAfterKill }
    })
  })
  if (killed.fatal) return killed

  const stateAfterCrash = readState(userData)
  return runScenario('crash-restore', userData, {}, async (s, out) => {
    out.stateBefore = stateAfterCrash
    await s.step('restore-offer', async () => {
      // Read before this launch, as the app read it: `state.json`, or the backup a kill between
      // the renames left in its place (`stateAfterKill` refuses any other backup answer).
      const before = stateAfterKill(stateAfterCrash, 'before the launch after the kill')
      log(
        `step restore-offer: the profile's state before the launch read from ${stateSource(before)}, cleanExit ${JSON.stringify(before.cleanExit)}, ${before.tabs.length} tab(s)`
      )
      if (before.cleanExit !== false) {
        throw new Error(
          `profile not marked as crashed in ${stateSource(before)}: ${JSON.stringify(before)}`
        )
      }
      const bar = s.chrome.locator(CRASH_RESTORE_BAND).first()
      await bar.waitFor({ state: 'visible', timeout: 15000 })
      await s.sidebarTab(page.title).first().waitFor({ state: 'visible', timeout: 15000 })
      await s.settle()
      const text = ((await bar.textContent()) ?? '').replace(/\s+/g, ' ').trim()
      const m = /Restore (\d+) pages?/.exec(text)
      if (!m) throw new Error(`restore band reads "${text}"`)
      const offered = Number(m[1])
      const persisted = before.tabs.length
      if (offered !== persisted) {
        throw new Error(
          `band offers ${offered} pages, ${stateSource(before)} lists ${persisted} tabs: "${text}"`
        )
      }
      // Held back: the tabs are listed, no page of theirs is loaded yet.
      const loaded = (await s.tabs()).filter((t) => isWebPage(t.url))
      if (loaded.length) {
        throw new Error(`pages loaded before the answer: ${loaded.map((t) => t.url).join(', ')}`)
      }
      await s.shot('01-restore-offer')
      return { text, offered, persisted, file: before.file }
    })
    await s.step('restore', async () => {
      const bar = s.chrome.locator(CRASH_RESTORE_BAND).first()
      await bar
        .getByRole('button', { name: 'Restore', exact: true })
        .click({ timeout: FIRST_PAINT_CLICK_MS })
      const tab = await s.waitForTab(page.url, 45000)
      await bar.waitFor({ state: 'hidden', timeout: 8000 })
      await s.shot('02-restored-after-crash')
      return { url: tab.url, title: tab.title, sidebarTabs: await s.sidebarTabCount() }
    })
    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      return { ...r, state: assertCleanState(userData, page.url) }
    })
  })
}

// ---------------------------------------------------------------------------------------------
// Clear browsing data on exit (#310)
// ---------------------------------------------------------------------------------------------

/** What the quit run's profile clears on exit: the cookies (the jar and the site storage) and the cache. */
const CLEAR_ON_EXIT_TYPES = ['cookies', 'cache']

/**
 * The fixture's cookie in tab `tab`, read three ways that have to agree: the page's
 * (`window.__smoke.has`, what `document.cookie` held as the page loaded), the jar's (the tab's
 * session, asked from the main process) and the wire's (the fixture's requests for the cookie
 * page from watermark `from` on: did the browser send the Cookie header?).
 */
async function cookieReadings(s, fixture, tab, from) {
  const page = await waitFor(
    () => s.tabEval(tab.id, 'window.__smoke || null').catch(() => null),
    10000,
    `the cookie page's reading in tab ${tab.id}`
  )
  const jar = await s.tabCookies(tab.id, FIXTURE_COOKIE.name)
  const wire = cookieRequests(fixture.requests, COOKIE_PATH, FIXTURE_COOKIE.name, from)
  return { page, jar, wire }
}

/** The cookie is there, persistent, and went out on every request for the page. */
function assertCookiePresent({ page, jar, wire }) {
  const { name, value } = FIXTURE_COOKIE
  if (page.has !== true) {
    throw new Error(`the page reads no ${name} cookie: ${JSON.stringify(page)}`)
  }
  if (jar.cookies.length !== 1 || jar.cookies[0].value !== value) {
    throw new Error(
      `the jar holds ${JSON.stringify(jar.cookies)}, expected one ${name}=${value} (${jar.storagePath})`
    )
  }
  if (jar.cookies[0].session !== false) {
    throw new Error(
      `${name} is a session cookie (the jar would not write it to disk): ${JSON.stringify(jar.cookies[0])}`
    )
  }
  if (wire.total < 1 || wire.withCookie !== wire.total) {
    throw new Error(
      `the Cookie header went out on ${wire.withCookie} of ${wire.total} requests for ${COOKIE_PATH}: ${JSON.stringify(wire.cookies)}`
    )
  }
}

/** The cookie is gone from the page, the jar and every request for the page. */
function assertCookieGone({ page, jar, wire }) {
  const { name } = FIXTURE_COOKIE
  if (page.has !== false) {
    throw new Error(`the page still reads the ${name} cookie: ${JSON.stringify(page)}`)
  }
  if (jar.cookies.length) {
    throw new Error(`the jar still holds ${JSON.stringify(jar.cookies)} (${jar.storagePath})`)
  }
  if (wire.total < 1) {
    throw new Error(
      `no request for ${COOKIE_PATH} reached the fixture: the tab did not load from it`
    )
  }
  if (wire.withCookie) {
    throw new Error(
      `the Cookie header went out on ${wire.withCookie} of ${wire.total} requests for ${COOKIE_PATH}: ${JSON.stringify(wire.cookies)}`
    )
  }
}

/**
 * `/cookie-set.html` through the URL bar (a persistent first-party cookie from a Set-Cookie
 * header, the tab landing on `/cookie.html`, which reads it and sets nothing), then the three
 * readings, which have to find the cookie. The step's detail.
 */
async function setFixtureCookie(s, fixture, shotName) {
  const from = fixture.requests.length
  const { tab, sidebarTabs } = await openUrlInNewTab(s, fixture.cookieSetUrl, {
    landsOn: fixture.cookieUrl
  })
  const readings = await cookieReadings(s, fixture, tab, from)
  await s.shot(shotName)
  assertCookiePresent(readings)
  return { tab: { id: tab.id, url: tab.url }, sidebarTabs, ...readings }
}

/**
 * The tab restored on `/cookie.html` (loaded, no "Restore pages?" band) and the three readings
 * from the launch's watermark `from`, which have to find the cookie gone. The step's detail.
 */
async function restoredCookiePageWithoutCookie(s, fixture, from, shotName) {
  let tab
  try {
    tab = await s.waitForTab(fixture.cookieUrl, 30000)
  } catch (e) {
    // What the restore did instead: the tabs, the main-frame load failures, the fixture's log.
    e.detail = {
      tabs: await s.tabs().catch(() => null),
      failedLoads: s.readEvents().filter((ev) => ev.type === 'did-fail-load'),
      requests: fixture.requests.slice(from)
    }
    throw e
  }
  await s.settle()
  const restoreBar = await s.chrome.locator(CRASH_RESTORE_BAND).count()
  if (restoreBar) throw new Error('"Restore pages?" offered after a graceful quit')
  const readings = await cookieReadings(s, fixture, tab, from)
  await s.shot(shotName)
  assertCookieGone(readings)
  return { tab: { id: tab.id, url: tab.url }, sidebarTabs: await s.sidebarTabCount(), ...readings }
}

/**
 * The Linux job's clear browsing data on exit (#310): two profiles, four launches, one fixture
 * server for all of them (a tab restored on the cookie page needs its port back).
 *
 * The quit run. A profile seeded with `privacy.clearOnExit` = cookies + cache (through the
 * harness's state.json write) sets the fixture's cookie and the three readings agree it is
 * there. The quit chord (the preset's) and Quit: `Browser.requestQuit` runs
 * `SiteDataService.runOnExit` once the quit is agreed, ahead of `shutdown`'s final write, with
 * 3 s to spend – the marker written first, dropped on `done`. After the exit: within the 15 s
 * budget, `cleanExit: true`, sitedata.json there and owing nothing (the outcome `done`, read from
 * the file: the service is not reachable from the main process's globals), and the engine's
 * clears on the events log from the chord on – `clearStorageData` on the tab's partition, the
 * cache's – timed. The relaunch restores the tab on `/cookie.html` (a page that sets nothing):
 * the request carries no Cookie header, the page reads none, the jar holds none; a clean quit.
 *
 * The owed clear at launch. A profile without clear-on-exit sets the cookie and quits: nothing
 * cleared, no marker, and the partition's Cookies file names the cookie – it is in the profile.
 * The marker `readPendingClear` takes back is written into sitedata.json by hand; the launch
 * runs it from `start()` ahead of the windows: the field goes null (a debounced write, polled),
 * the restored page loads without the cookie, the jar is empty; a clean quit owing nothing.
 *
 * The `deferred` outcome (an engine clear slower than the 3 s budget) is not deterministic
 * under Xvfb and is left to the service's unit tests.
 */
async function scenarioClearOnExit() {
  const fixture = await startPopupFixture()
  const pages = { set: fixture.cookieSetUrl, read: fixture.cookieUrl, cookie: FIXTURE_COOKIE }
  try {
    // --- The quit run -------------------------------------------------------------------------
    const userData = freshProfile('profile-clear-on-exit', {
      onboardingDone: true,
      settings: { privacy: { clearOnExit: { types: CLEAR_ON_EXIT_TYPES } } }
    })
    const quitRun = await runScenario('clear-on-exit', userData, {}, async (s, out) => {
      out.fixture = pages
      out.clearOnExit = CLEAR_ON_EXIT_TYPES
      await s.step('cookie-set', async () => {
        const detail = await setFixtureCookie(s, fixture, '01-cookie-set')
        out.storagePath = detail.jar.storagePath
        return detail
      })
      await s.step('quit-runs-the-clear', async () => {
        const hooked = s.hookResult?.sessionClears ?? []
        if (!hooked.includes('clearStorageData')) {
          throw new Error(
            `the hook did not wrap session.clearStorageData (wrapped: ${JSON.stringify(hooked)}): the engine's clears cannot be read`
          )
        }
        const chordAt = Date.now()
        const r = await s.quitGracefully()
        const state = assertCleanState(userData, pages.read)
        const siteData = assertNoOwedClear(userData)
        const clears = sessionClearsSince(s.readEvents(), chordAt)
        const detail = { ...r, state, siteData, clears }
        const storage = clears.find(
          (c) => c.method === 'clearStorageData' && c.ok && c.storagePath === out.storagePath
        )
        if (!storage) {
          throw Object.assign(
            new Error(
              `no clearStorageData on ${out.storagePath} between the quit chord and the exit: ${JSON.stringify(clears)}`
            ),
            { detail }
          )
        }
        if (!clears.some((c) => c.method === 'clearCache' && c.ok)) {
          throw Object.assign(
            new Error(
              `no clearCache between the quit chord and the exit: ${JSON.stringify(clears)}`
            ),
            { detail }
          )
        }
        return detail
      })
    })
    if (quitRun.fatal) return quitRun

    // Read before the relaunch, after the quit run's graceful exit: `state.json` itself answers
    // (a backup would be the write before the quit's last).
    const stateBefore = readState(userData)
    const relaunchFrom = fixture.requests.length
    const relaunch = await runScenario('clear-on-exit-relaunch', userData, {}, async (s, out) => {
      out.stateBefore = stateBefore
      await s.step('cookie-gone', async () => {
        requireStateFile(stateBefore, 'before the relaunch, after the graceful quit')
        if (stateBefore.cleanExit !== true) {
          throw new Error(`profile not marked cleanly exited: ${JSON.stringify(stateBefore)}`)
        }
        return restoredCookiePageWithoutCookie(
          s,
          fixture,
          relaunchFrom,
          '02-cookie-gone-after-quit'
        )
      })
      await s.step('quit', async () => {
        const r = await s.quitGracefully()
        return {
          ...r,
          state: assertCleanState(userData, pages.read),
          siteData: assertNoOwedClear(userData)
        }
      })
    })
    if (relaunch.fatal) return relaunch

    // --- The owed clear at launch -------------------------------------------------------------
    const owedData = freshProfile('profile-owed-clear', { onboardingDone: true })
    let storagePath = null
    const seed = await runScenario('clear-on-exit-owed-seed', owedData, {}, async (s, out) => {
      out.fixture = pages
      await s.step('cookie-set', async () => {
        const detail = await setFixtureCookie(s, fixture, '03-owed-seed-cookie-set')
        storagePath = detail.jar.storagePath
        out.storagePath = storagePath
        return detail
      })
      await s.step('quit-keeps-the-cookie', async () => {
        const chordAt = Date.now()
        const r = await s.quitGracefully()
        const state = assertCleanState(owedData, pages.read)
        const siteData = assertNoOwedClear(owedData, { expectFile: false })
        const clears = sessionClearsSince(s.readEvents(), chordAt)
        if (clears.length) {
          throw new Error(
            `a quit without clear-on-exit cleared through the engine: ${JSON.stringify(clears)}`
          )
        }
        // The jar's file names the cookie: it is in the profile for the launch that clears it.
        const store = cookieStoreNames(storagePath, FIXTURE_COOKIE.name)
        if (!store.found) {
          throw new Error(
            `no Cookies file under ${storagePath} names ${FIXTURE_COOKIE.name} after the quit: ${JSON.stringify(store)}`
          )
        }
        return { ...r, state, siteData, clears, store }
      })
    })
    if (seed.fatal) return seed

    // By hand: the marker readPendingClear (src/core/siteData.ts) takes back, as the quit
    // writes it (`noteExiting`): the types, the site lists as they stood (none), when.
    const marker = owedClear({ types: CLEAR_ON_EXIT_TYPES })
    const seeded = writeOwedClear(owedData, marker)
    const launchFrom = fixture.requests.length
    // Awaited here: a `return` of the bare promise would run the `finally` (the fixture's
    // close) before the launch, and the restored tab would find the server gone.
    return await runScenario('clear-on-exit-owed-launch', owedData, {}, async (s, out) => {
      out.fixture = pages
      out.seeded = seeded
      await s.step('owed-clear-consumed', async () => {
        // start() ran the clear ahead of the windows; the marker goes with the run's end (a
        // debounced write, so the file is polled, never read once).
        const siteData = await waitFor(
          () => {
            const sd = readSiteData(owedData)
            return sd.owed === null ? sd : null
          },
          15000,
          `${SITE_DATA_FILE} with pendingClear: null (the owed clear consumed)`,
          250
        )
        // The engine's clears of the launch, when the hook was in place early enough to see them
        // (the run starts before Playwright attaches; recorded, not required).
        return { siteData: siteData.doc, clears: sessionClearsSince(s.readEvents(), 0) }
      })
      await s.step('cookie-gone', () =>
        restoredCookiePageWithoutCookie(s, fixture, launchFrom, '04-owed-clear-at-launch')
      )
      await s.step('quit', async () => {
        const r = await s.quitGracefully()
        return {
          ...r,
          state: assertCleanState(owedData, pages.read),
          siteData: assertNoOwedClear(owedData)
        }
      })
    })
  } finally {
    await fixture.close()
  }
}

async function scenarioScale() {
  const userData = freshProfile('profile-scale', { onboardingDone: true })
  return runScenario(
    'scale',
    userData,
    { args: ['--force-device-scale-factor=1.5'] },
    async (s) => {
      await s.step('scale-1.5', async () => {
        const dpr = await s.chrome.evaluate(() => ({
          devicePixelRatio: window.devicePixelRatio,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight
        }))
        if (Math.abs(dpr.devicePixelRatio - 1.5) > 0.01) {
          throw new Error(`devicePixelRatio is ${dpr.devicePixelRatio}, expected 1.5`)
        }
        await s.shot('01-scale-150')
        return { ...dpr, window: await s.window() }
      })
      await s.step('quit', async () => s.quitGracefully())
    }
  )
}

/**
 * `zenium <url>` on a fresh profile past onboarding (W8-F14): the default-browser path with
 * Zenium closed – another app's link, a dropped file – comes up as Chrome does, with the one tab
 * on the page and nothing over it. The main process starts the window with its fresh tab
 * (`ensureFirstTab`), then `openLaunch` carries the URL into that tab (`Browser.openLaunchUrls`),
 * and the fresh tab's announcement – armed for the tab, 150 ms after the chrome is ready – finds
 * a page in its place and stays silent. Since W5-F2 (#490) and until this slice the URL opened as
 * a SECOND tab beside the fresh `zen://newtab` one, and the bar armed for the window opened over
 * the page, bound to no tab (`data-attached="false"`; its layer took the pointer in the drives).
 * Read after the page has loaded and a quiet second past it, so a bar due at chrome-ready has had
 * its moment: the tabs through app.getState (one, the launched page, active), the sidebar rows
 * (one) and the URL bar's field (none), then a graceful quit that keeps the page.
 */
async function scenarioLaunchUrl() {
  const userData = freshProfile('profile-launch-url', { onboardingDone: true })
  const page = bootSite.first
  return runScenario('launch-url', userData, { args: [page.url] }, async (s, out) => {
    out.fixture = { origin: bootSite.origin, page: page.url }
    await s.step('one-tab-no-bar', async () => {
      const tab = await s.waitForTab(page.url, 30000)
      await s.sidebarTab(page.title).first().waitFor({ state: 'visible', timeout: 15000 })
      // Chrome-ready's 150 ms and the state broadcasts behind it: nothing due may still be due.
      await delay(1500)
      await s.settle()
      const state = await s.chrome.evaluate(() => window.zen.invoke('app.getState'))
      const activeIds = new Set((state.spaces ?? []).map((space) => space.activeTabId))
      const tabs = Object.values(state.tabs ?? {}).map((t) => ({
        url: t.url,
        active: activeIds.has(t.id)
      }))
      const bar = await s.urlbarState()
      const sidebarTabs = await s.sidebarTabCount()
      await s.shot('01-launched-page')
      if (tabs.length !== 1 || !tabs[0].url.startsWith(page.url) || !tabs[0].active) {
        throw new Error(
          `expected the one launched tab, active; state has ${JSON.stringify(tabs)} (W5-F2's fresh tab beside the page)`
        )
      }
      if (sidebarTabs !== 1) throw new Error(`${sidebarTabs} sidebar rows for the one launched tab`)
      if (bar.barVisible) {
        throw new Error(
          `the URL bar is open over the launched page (submit tab ${bar.submitTabId ?? 'none'}: the bar armed for the window, W8-F14)`
        )
      }
      return { loaded: tab.url, tabs, sidebarTabs, bar }
    })
    await s.step('window', () => assertMainWindow(s))
    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      return { ...r, state: assertCleanState(userData, page.url) }
    })
  })
}

// OS dark mode. Windows: the Personalize registry keys Chromium watches. macOS: System Events
// posts the theme-changed notification (`defaults write` alone would not reach running apps).
function setOsDarkMode(on) {
  if (IS_WIN) {
    const v = on ? '0' : '1'
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
    const a = sh('reg', ['add', key, '/v', 'AppsUseLightTheme', '/t', 'REG_DWORD', '/d', v, '/f'])
    const b = sh('reg', [
      'add',
      key,
      '/v',
      'SystemUsesLightTheme',
      '/t',
      'REG_DWORD',
      '/d',
      v,
      '/f'
    ])
    return {
      ok: a.status === 0 && b.status === 0,
      detail: a.stderr || b.stderr || 'registry updated'
    }
  }
  if (IS_MAC) {
    const r = osascript(
      `tell application "System Events" to tell appearance preferences to set dark mode to ${on ? 'true' : 'false'}`
    )
    return { ok: r.status === 0, detail: r.stderr || r.stdout || 'System Events accepted' }
  }
  return { ok: false, detail: 'no OS theme switch on this platform' }
}

async function scenarioDark() {
  const userData = freshProfile('profile-dark', { onboardingDone: true })
  const osSwitch = setOsDarkMode(true)
  log(`OS dark mode: ${JSON.stringify(osSwitch)}`)
  try {
    return await runScenario('dark', userData, {}, async (s, out) => {
      out.osSwitch = osSwitch
      await s.step('dark-mode', async () => {
        let source = 'os'
        if (osSwitch.ok) {
          // The OS accepted the switch; give Chromium a moment to pick the new theme up.
          const reached = await waitFor(
            () => s.app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors || null),
            8000,
            'OS dark mode reached nativeTheme'
          ).catch(() => false)
          if (!reached) source = 'nativeTheme.themeSource (OS switch did not reach the app)'
        } else {
          source = 'nativeTheme.themeSource'
        }
        if (source !== 'os') {
          // No effective OS-level switch (Linux under Xvfb, macOS runners without UI scripting
          // rights): drive Chromium's nativeTheme directly so the chrome still renders its dark
          // palette for the screenshot.
          log(`dark mode source: ${source}`)
          await s.app.evaluate(({ nativeTheme }) => {
            nativeTheme.themeSource = 'dark'
          })
        }
        const facts = await waitFor(
          async () => {
            const theme = await s.app.evaluate(({ nativeTheme }) => ({
              shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
              themeSource: nativeTheme.themeSource
            }))
            const chrome = await s.chrome.evaluate(() => {
              const root = document.querySelector('[data-testid="chrome-root"]')
              return {
                dataDark: root?.getAttribute('data-dark'),
                prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
                background: root ? getComputedStyle(root).backgroundColor : null
              }
            })
            return theme.shouldUseDarkColors && chrome.dataDark === 'true'
              ? { theme, chrome }
              : null
          },
          15000,
          'nativeTheme dark and chrome data-dark=true',
          300
        )
        await s.shot('01-dark-mode')
        return { source, ...facts }
      })
      await s.step('quit', async () => s.quitGracefully())
    })
  } finally {
    if (osSwitch.ok) log(`OS dark mode reset: ${JSON.stringify(setOsDarkMode(false))}`)
  }
}

// ---------------------------------------------------------------------------------------------
// mv3-worker: Zenium's chrome.* layer in an MV3 background worker – present with the OS sandbox
// on, and present under --no-sandbox too, by the app's own --enable-sandbox (in-house fix D).
// ---------------------------------------------------------------------------------------------

const MV3_FIXTURE_DIR = path.join(here, 'fixtures', 'mv3-worker')
const MV3_FIXTURE_NAME = 'Smoke: MV3 worker probe'
const WORKER_PROBE_PREFIX = 'ZENIUM_SMOKE_WORKER_PROBE '
// What the fixture's worker finds when its preload ran – the preload's namespaces: `permissions`
// and `windows` for every extension, `contextMenus` for the permission the manifest holds –
// and none of which Electron's engine defines in a worker on its own (its bare set there, for
// this manifest, is dom, extension, i18n, management, runtime, storage, tabs – Electron 44.4.5
// under --no-sandbox before the app's --enable-sandbox; `alarms` and the rest are the layer's).
const WORKER_LAYER_NAMESPACES = ['permissions', 'windows', 'contextMenus']
// The app's startup self-check, one main-process warning when a worker ran and its preload never
// spoke (src/main/platform/extensionApi/workerHandshake.ts); it fires this long after the worker
// runs, and must not on either leg.
const WORKER_PRELOAD_WARNING = 'the service-worker preload did not run'
const WORKER_PRELOAD_GRACE_MS = 5000

/** The fixture's probe, once its worker has logged it: the parsed line and the event it came in. */
async function workerProbe(s, timeoutMs) {
  const event = await waitFor(
    () =>
      s
        .readEvents()
        .find(
          (e) =>
            e.type === 'worker-console' &&
            typeof e.message === 'string' &&
            e.message.startsWith(WORKER_PROBE_PREFIX)
        ) || null,
    timeoutMs,
    "the fixture worker's probe line on the session's ServiceWorkers console",
    200
  )
  return { event, probe: JSON.parse(event.message.slice(WORKER_PROBE_PREFIX.length)) }
}

async function scenarioMv3Worker() {
  const userData = freshProfile('profile-mv3-worker', { onboardingDone: true })
  return runScenario('mv3-worker', userData, {}, async (s, out) => {
    out.sandboxed = SANDBOX
    out.hookedPartitions = s.hookResult?.workerPartitions ?? []
    await s.step('install-fixture', async () => {
      // The management page's drop path (extension.installFromDrop) from the chrome page: an
      // unpacked folder is confirmed like a store install, so the prompt's accepting button is
      // clicked; the engine then loads the folder into every persistent session and starts the
      // worker for runtime.onInstalled. The fixture's name is read back from the app state.
      const manifest = JSON.parse(
        fs.readFileSync(path.join(MV3_FIXTURE_DIR, 'manifest.json'), 'utf8')
      )
      if (manifest.name !== MV3_FIXTURE_NAME) {
        throw new Error(`fixtures/mv3-worker/manifest.json names "${manifest.name}"`)
      }
      if (!out.hookedPartitions.includes(DEFAULT_CONTAINER_PARTITION)) {
        throw new Error(
          `the hook listens to no ${DEFAULT_CONTAINER_PARTITION} service workers (${JSON.stringify(out.hookedPartitions)})`
        )
      }
      await s.chrome.evaluate(
        ([name, args]) => {
          void window.zen.invoke(name, args)
          return true
        },
        ['extension.installFromDrop', { paths: [MV3_FIXTURE_DIR] }]
      )
      const accept = s.chrome.locator('.zen-ext-dialog [data-accept]').first()
      await accept.waitFor({ state: 'visible', timeout: 10000 })
      const t0 = Date.now()
      await accept.click({ timeout: 5000 })
      const ext = await waitFor(
        async () => {
          const state = await s.chrome.evaluate(() => window.zen.invoke('app.getState'))
          return (state.extensions || []).find((e) => e.name === MV3_FIXTURE_NAME) || null
        },
        15000,
        'the fixture extension in the app state',
        200
      )
      if (!ext.enabled || ext.error) {
        throw new Error(
          `the fixture loaded ${ext.error ? `with an error: ${ext.error}` : 'but is disabled'}`
        )
      }
      await s.shot('01-mv3-fixture-installed')
      return { id: ext.id, version: ext.version, loadedMs: Date.now() - t0 }
    })
    await s.step('worker-probe', async () => {
      const { event, probe } = await workerProbe(s, 20000)
      const missing = WORKER_LAYER_NAMESPACES.filter((ns) => probe[ns] !== 'object')
      const { running, enableSandbox } = await s.app.evaluate(
        ({ app, session }, partition) => ({
          running: Object.values(
            session.fromPartition(partition).serviceWorkers.getAllRunning()
          ).map((w) => ({ scriptUrl: w.scriptUrl, versionId: w.versionId })),
          // The app's own switch (src/main/index.ts, src/main/platform/sandbox.ts): what puts
          // Electron's sandboxed renderer client – the one that runs service-worker preloads –
          // on under --no-sandbox. Off for root on Linux alone, where Electron refuses it.
          enableSandbox: app.commandLine.hasSwitch('enable-sandbox')
        }),
        DEFAULT_CONTAINER_PARTITION
      )
      const detail = {
        sandboxed: SANDBOX,
        enableSandbox,
        probe,
        source: event.sourceUrl,
        partition: event.partition,
        running
      }
      if (!enableSandbox) {
        throw Object.assign(
          new Error(
            'the app runs without --enable-sandbox: the switch was not appended before ready (src/main/index.ts), or the run is root on Linux'
          ),
          { detail }
        )
      }
      if (missing.length || probe.getAll !== 'function') {
        const where = SANDBOX
          ? 'the sandboxed worker'
          : 'the worker under --no-sandbox (the app asks for the sandboxed renderer client with --enable-sandbox; Electron runs service-worker preloads there alone)'
        throw Object.assign(
          new Error(
            `the worker preload's layer is missing from ${where}: ${missing.length ? missing.join(', ') : 'permissions.getAll'} undefined (chrome keys: ${probe.keys.join(', ')})`
          ),
          { detail }
        )
      }
      return detail
    })
    await s.step('preload-self-check-silent', async () => {
      // The app's one warning for a worker that ran without its preload comes a grace period
      // after the worker runs; with the layer just seen in the worker it must not come at all.
      await delay(WORKER_PRELOAD_GRACE_MS + 1500)
      const warnings = s.stderr
        .join('')
        .split(/\r?\n/)
        .filter((l) => l.includes(WORKER_PRELOAD_WARNING))
      if (warnings.length) {
        throw new Error(`the app warned that a worker preload did not run: ${warnings[0]}`)
      }
      return { warnings: warnings.length, waitedMs: WORKER_PRELOAD_GRACE_MS + 1500 }
    })
    await s.step('quit', async () => s.quitGracefully())
  })
}

// ---------------------------------------------------------------------------------------------
// pip: the media hub's Picture in picture button puts the page's video into its small window,
// the page.pip chord brings it back (pip-02).
// ---------------------------------------------------------------------------------------------

// The title Chromium gives a video's picture-in-picture window (its own top-level X11 window
// under Xvfb, not a BrowserWindow: read off the X server, `xwininfo -root -tree`).
const PIP_WINDOW_TITLE = 'Picture in picture'
// The page.pip toggle's chord in both presets (shared/shortcuts.ts key_togglePictureInPicture).
const PIP_COMBO = `${ACCEL}+Shift+]`

/**
 * The picture-in-picture windows on the X display right now – the ones on screen (`IsViewable`;
 * Chromium keeps the window's X handle around unmapped once the video has left it) – each with
 * its geometry in device pixels: `xwininfo -root -tree` lists every top-level window with its
 * title and `WxH+X+Y`, `xwininfo -id` says whether it is mapped. Linux only; null elsewhere,
 * where the run has no X server to ask.
 */
function pipWindows() {
  if (!IS_LINUX) return null
  const r = sh('xwininfo', ['-root', '-tree'], 15000)
  if (r.status !== 0) throw new Error(`xwininfo failed: ${r.error || r.stderr || r.stdout}`)
  const out = []
  for (const line of r.stdout.split('\n')) {
    if (!line.includes(`"${PIP_WINDOW_TITLE}"`)) continue
    const id = line.trim().split(' ')[0]
    const state = /Map State:\s+(\S+)/.exec(sh('xwininfo', ['-id', id], 15000).stdout)
    if (!state || state[1] !== 'IsViewable') continue
    const m = /(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s+\+(-?\d+)\+(-?\d+)\s*$/.exec(line)
    out.push({
      id,
      width: m ? Number(m[1]) : null,
      height: m ? Number(m[2]) : null,
      x: m ? Number(m[5]) : null,
      y: m ? Number(m[6]) : null
    })
  }
  return out
}

/** What the fixture's page says about its video (video-fixture.mjs `window.__smoke`, plus the element). */
const VIDEO_PROBE = `(() => {
  const v = document.getElementById('video')
  return {
    ...window.__smoke,
    readyState: v ? v.readyState : -1,
    paused: v ? v.paused : null,
    videoWidth: v ? v.videoWidth : 0,
    videoHeight: v ? v.videoHeight : 0,
    currentTime: v ? v.currentTime : null,
    inPip: document.pictureInPictureElement === v && v !== null
  }
})()`

async function scenarioPip() {
  // The hub's toolbar button needs the row's width: at the default 240 sidebar it folds into the
  // app menu's "Now Playing…" row (SidebarTop.tsx hubUp); at 320 it stands in the row.
  const userData = freshProfile('profile-pip', {
    onboardingDone: true,
    settings: { sidebarWidth: 320 }
  })
  return runScenario('pip', userData, {}, async (s, out) => {
    const fixture = await startVideoFixture()
    out.fixture = { origin: fixture.origin, url: fixture.url }
    let tab = null
    try {
      await s.step('video-playing', async () => {
        ;({ tab } = await openUrlInNewTab(s, fixture.url))
        const probe = () => s.tabEval(tab.id, VIDEO_PROBE).catch(() => null)
        const isPlaying = (st) =>
          st && st.played && !st.paused && st.readyState > 0 && st.videoWidth > 0
        // The page's own play() on load answers first: the views' autoplay policy refuses it
        // (document-user-activation-required; the detail keeps the refusal), so the page gets
        // one real click – its handler calls play() again with the gesture – and plays.
        const first = await waitFor(
          async () => {
            const st = await probe()
            return st && (st.played || st.playError) ? st : null
          },
          15000,
          "the fixture page's first play() answered",
          200
        )
        let clicked = false
        if (!isPlaying(first)) {
          const view = await s.tabViewScreenRect(tab.id)
          if (!view) throw new Error('no screen rect for the video tab to click into')
          await s.bringToFront()
          xdotoolClick(
            Math.round((view.x + view.width / 2) * view.scale),
            Math.round((view.y + 40) * view.scale)
          )
          clicked = true
        }
        const playing = await waitFor(
          async () => {
            const st = await probe()
            return isPlaying(st) ? st : null
          },
          15000,
          "the fixture's canvas video playing (played, frames, a width)",
          250
        )
        return {
          ...playing,
          autoplayRefused: first.firstPlayError,
          clickedToPlay: clicked,
          tab: tab.id
        }
      })
      await s.step('hub-card', async () => {
        // The page's media report reaches the chrome: the hub's toolbar button comes up, its
        // popover lists the tab's player as playing, video, with the Picture in picture button.
        const button = s.chrome.locator('[data-zen-media-hub-button]')
        await button.waitFor({ state: 'visible', timeout: 15000 })
        await button.click({ timeout: 5000 })
        const card = s.chrome.locator('[data-media-player]').first()
        await card.waitFor({ state: 'visible', timeout: 8000 })
        const pip = s.chrome.locator('[data-media-pip]').first()
        await pip.waitFor({ state: 'visible', timeout: 5000 })
        await s.settle()
        await s.shot('01-pip-hub')
        const detail = {
          players: await s.chrome.locator('[data-media-player]').count(),
          playing: (await card.getAttribute('data-playing')) !== null,
          title: await card.getAttribute('aria-label')
        }
        // Playing on the card is the engine's audibility (isCurrentlyAudible), measured on the
        // rendered tone: a card in its paused form means the page's audio never rendered.
        if (!detail.playing) {
          throw new Error(`the hub's card is in its paused form: ${JSON.stringify(detail)}`)
        }
        if (detail.title !== fixture.title) {
          throw new Error(`the hub's card is not the fixture tab's: ${JSON.stringify(detail)}`)
        }
        return detail
      })
      await s.step('pip-enter', async () => {
        const before = pipWindows()
        if (before && before.length) {
          throw new Error(
            `a ${PIP_WINDOW_TITLE} window is up before the click: ${JSON.stringify(before)}`
          )
        }
        await s.chrome.locator('[data-media-pip]').first().click({ timeout: 5000 })
        const t0 = Date.now()
        const st = await waitFor(
          async () => {
            const p = await s.tabEval(tab.id, VIDEO_PROBE).catch(() => null)
            return p && p.inPip ? p : null
          },
          10000,
          'document.pictureInPictureElement set to the video',
          200
        )
        const inPipMs = Date.now() - t0
        // The small window itself, on the X server: one, with a size (Linux; elsewhere the
        // element's state is all the run can read).
        const windows = IS_LINUX
          ? await waitFor(
              () => {
                const w = pipWindows()
                return w && w.length ? w : null
              },
              10000,
              `the ${PIP_WINDOW_TITLE} X11 window`,
              250
            )
          : null
        if (windows && windows.length !== 1) {
          throw new Error(
            `${windows.length} ${PIP_WINDOW_TITLE} windows: ${JSON.stringify(windows)}`
          )
        }
        if (windows && !(windows[0].width > 0 && windows[0].height > 0)) {
          throw new Error(`the ${PIP_WINDOW_TITLE} window has no size: ${JSON.stringify(windows)}`)
        }
        // The hub closes with the click (the window shrinks to the video): the button is back to rest.
        await s.chrome
          .locator('[data-media-player]')
          .first()
          .waitFor({ state: 'hidden', timeout: 5000 })
        await s.settle()
        await s.shot('02-pip-window')
        return { inPipMs, pipEvents: st.pipEvents, window: windows ? windows[0] : null }
      })
      await s.step('pip-exit', async () => {
        // The toggle (page.pip's chord): a video in the small window leaves it.
        await s.press(PIP_COMBO)
        const t0 = Date.now()
        const st = await waitFor(
          async () => {
            const p = await s.tabEval(tab.id, VIDEO_PROBE).catch(() => null)
            return p && !p.inPip && p.pipEvents.includes('leave') ? p : null
          },
          10000,
          'document.pictureInPictureElement cleared and leavepictureinpicture seen',
          200
        )
        const gone = IS_LINUX
          ? await waitFor(
              () => {
                const w = pipWindows()
                return w && w.length === 0 ? true : null
              },
              10000,
              `the ${PIP_WINDOW_TITLE} X11 window gone`,
              250
            )
          : null
        if (st.paused) throw new Error('the video paused on leaving picture-in-picture')
        return { outMs: Date.now() - t0, pipEvents: st.pipEvents, windowGone: gone }
      })
      await s.step('quit', async () => s.quitGracefully())
    } finally {
      out.fixture.requests = fixture.requests
      await fixture.close()
    }
  })
}

// ---------------------------------------------------------------------------------------------
// split: a split view's life on the chrome (ci-07) – made with the chord, a third tab dropped on
// the content's edge, one pane un-split from its header, the divider dragged, the split restored
// on relaunch with its ratio, unsplit with the chord.
// ---------------------------------------------------------------------------------------------

// The Chrome preset's chords for Zen's own features (shared/shortcuts.ts zenFeature): Ctrl+Alt
// on Windows and Linux, Cmd+Ctrl on macOS.
const ZEN_FEATURE_MODS = IS_MAC ? 'Meta+Control' : 'Control+Alt'
const SPLIT_VERTICAL_COMBO = `${ZEN_FEATURE_MODS}+v`
const UNSPLIT_COMBO = `${ZEN_FEATURE_MODS}+u`
// The un-split button on a pane's header strip (SplitChrome.tsx), by its title.
const UNSPLIT_BUTTON = 'button[data-tooltip^="Un-split this tab"]'
// A vertical split's divider (SplitChrome.tsx Gutter): the chrome's one element with the class.
const GUTTER = '.cursor-col-resize'
// The sidebar row a split's tabs share (SplitGroupRow.tsx).
const SPLIT_ROW = '[data-split-row]'
// How far along the content area the divider is dragged, as a share of the area's width.
const RESIZE_SHARE = 0.15

/** The split groups, the tabs and the active tab as the chrome's state has them. */
function splitState(s) {
  return s.chrome.evaluate(async () => {
    const st = await window.zen.invoke('app.getState')
    const space = st.spaces.find((sp) => sp.id === st.activeSpaceId)
    return {
      groups: Object.values(st.splitGroups || {}).map((g) => ({
        id: g.id,
        layout: g.layout,
        tabIds: g.tabIds,
        sizes: g.sizes
      })),
      activeTabId: space ? space.activeTabId : null,
      tabs: Object.values(st.tabs).map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title,
        splitGroupId: t.splitGroupId || null
      }))
    }
  })
}

/**
 * Where the panes of `group` are on the screen: each tab's view, by the tab's URL (the model's
 * tab ids and the views' webContents ids are two names for a tab), in the group's order.
 */
async function paneRects(s, group, tabs) {
  const views = await s.tabs()
  const out = []
  for (const id of group.tabIds) {
    const tab = tabs.find((t) => t.id === id)
    const view = tab ? views.find((v) => v.url === tab.url) : null
    const rect = view ? await s.tabViewScreenRect(view.id) : null
    out.push({ tabId: id, url: tab ? tab.url : null, webContentsId: view ? view.id : null, rect })
  }
  return out
}

/**
 * A vertical split's panes on screen as its sizes say: every pane has a view placed, they stand
 * in the group's order left to right on one row without overlapping, and each one's share of the
 * views' width is its size (within `tolerance`: the gaps and the outline's band between them are
 * a few pixels each). Returns the panes with their shares.
 */
function assertVerticalPanes(panes, sizes, tolerance = 0.04) {
  const missing = panes.filter((p) => !p.rect || !(p.rect.width > 0 && p.rect.height > 0))
  if (missing.length) {
    throw new Error(`panes without a view on screen: ${JSON.stringify(missing)}`)
  }
  const total = panes.reduce((sum, p) => sum + p.rect.width, 0)
  const shares = panes.map((p) => p.rect.width / total)
  for (let i = 0; i < panes.length; i++) {
    const r = panes[i].rect
    if (i > 0) {
      const prev = panes[i - 1].rect
      if (r.x < prev.x + prev.width) {
        throw new Error(`pane ${i} overlaps pane ${i - 1}: ${JSON.stringify(panes)}`)
      }
      if (Math.abs(r.y - prev.y) > 2 || Math.abs(r.height - prev.height) > 2) {
        throw new Error(`panes ${i - 1} and ${i} are not on one row: ${JSON.stringify(panes)}`)
      }
    }
    if (Math.abs(shares[i] - sizes[i]) > tolerance) {
      throw new Error(
        `pane ${i} takes ${shares[i].toFixed(3)} of the width, its size is ${sizes[i].toFixed(3)}: ${JSON.stringify(panes)}`
      )
    }
  }
  return panes.map((p, i) => ({ ...p, share: Number(shares[i].toFixed(3)) }))
}

/**
 * The chrome's layout report has the split's panes as the views stand: a placement for each of
 * the group's tabs and no other (a vertical split shows its panes and nothing else), side by
 * side in the group's order on one row, each one's share of the placements' width its size
 * (within `tolerance`), and each pane's view standing in the window at the rect its placement
 * names – the core sets the view's bounds to the placement's rounded rect (window.ts
 * applyLayout), so the two agree within a pixel. Returns the placements in the group's order.
 */
function assertReportedPanes(report, group, panes, sizes, tolerance = 0.04) {
  if (!report) throw new Error('no layout report from the chrome since the hook')
  if (report.report.contentHidden) {
    throw new Error("the chrome's last layout report hides the content")
  }
  const placements = report.report.placements
  const placed = placements.map((p) => p.tabId)
  if (JSON.stringify([...placed].sort()) !== JSON.stringify([...group.tabIds].sort())) {
    throw new Error(
      `the layout report places ${JSON.stringify(placed)}; the split's tabs are ${JSON.stringify(group.tabIds)}`
    )
  }
  const ordered = group.tabIds.map((id) => placements.find((p) => p.tabId === id))
  const total = ordered.reduce((sum, p) => sum + p.rect.width, 0)
  const near = (a, b, by) => Math.abs(a - b) <= by
  for (let i = 0; i < ordered.length; i++) {
    const r = ordered[i].rect
    if (i > 0) {
      const prev = ordered[i - 1].rect
      if (r.x < prev.x + prev.width) {
        throw new Error(
          `placement ${i} overlaps placement ${i - 1} in the layout report: ${JSON.stringify(ordered)}`
        )
      }
      if (!near(r.y, prev.y, 0.5) || !near(r.height, prev.height, 0.5)) {
        throw new Error(
          `placements ${i - 1} and ${i} are not on one row in the layout report: ${JSON.stringify(ordered)}`
        )
      }
    }
    if (!near(r.width / total, sizes[i], tolerance)) {
      throw new Error(
        `placement ${i} takes ${(r.width / total).toFixed(3)} of the reported width, its size is ${sizes[i].toFixed(3)}: ${JSON.stringify(ordered)}`
      )
    }
    const view = panes[i].rect ? panes[i].rect.local : null
    if (!view) throw new Error(`pane ${i} has no view bounds to hold against the report`)
    if (
      !near(view.x, r.x, 1) ||
      !near(view.y, r.y, 1) ||
      !near(view.width, r.width, 1) ||
      !near(view.height, r.height, 1)
    ) {
      throw new Error(
        `pane ${i}'s view stands at ${JSON.stringify(view)} in the window; the layout report places it at ${JSON.stringify(r)}`
      )
    }
  }
  return ordered
}

/**
 * The state once it holds exactly one vertical split of `n` panes, every one of its tabs pointing
 * back at it, the panes' views placed as its sizes say, and the chrome's last layout report
 * placing those panes where the views stand – a change of the model reaches the chrome's state
 * a broadcast later, the chrome's report follows its layout and the views that report, so all
 * of it is polled. The group, the state, the panes with their shares, the report's placements
 * in the group's order and the report's stamp; on the timeout, the last thing wrong.
 */
async function waitForVerticalPanes(s, n, what, timeoutMs = 10000) {
  let last = null
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const state = await splitState(s)
      const [group] = state.groups
      if (state.groups.length !== 1 || group.tabIds.length !== n) {
        throw new Error(
          `the split groups: ${JSON.stringify(state.groups)} (one of ${n} panes expected)`
        )
      }
      if (group.layout !== 'vertical') {
        throw new Error(`the split's layout is ${group.layout}, not vertical`)
      }
      const tabs = group.tabIds.map((id) => state.tabs.find((t) => t.id === id) ?? null)
      if (tabs.some((t) => !t || t.splitGroupId !== group.id)) {
        throw new Error(`the group's tabs do not all point back at it: ${JSON.stringify(state)}`)
      }
      const panes = assertVerticalPanes(await paneRects(s, group, state.tabs), group.sizes)
      const report = await s.lastLayoutReport()
      const placements = assertReportedPanes(report, group, panes, group.sizes)
      return { group, state, panes, placements, reportedAt: report.t }
    } catch (e) {
      last = e
    }
    if (Date.now() >= deadline) break
    await delay(250)
  }
  throw new Error(`${what} (not within ${timeoutMs} ms): ${last ? last.message : 'no reading'}`)
}

/**
 * A mouse drag on the chrome page: down at `from`, `steps` moves to `to`, a moment, up –
 * Playwright's mouse dispatches through CDP into the chrome's renderer as pointer events of type
 * mouse, which is what the sidebar's tab drag and the split's divider listen for. `before(up)`
 * runs with the button still down at `to`, for a check the drop depends on.
 */
async function mouseDrag(page, from, to, { steps = 12, before = null } = {}) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps })
  if (before) await before()
  await page.mouse.up()
}

const centre = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

async function scenarioSplit() {
  const userData = freshProfile('profile-split', { onboardingDone: true })
  const pages = { a: bootSite.first, b: bootSite.second, c: bootSite.handoff }
  const first = await runScenario('split', userData, {}, async (s, out) => {
    out.fixture = {
      origin: bootSite.origin,
      pages: { a: pages.a.url, b: pages.b.url, c: pages.c.url }
    }
    await s.step('two-tabs', async () => {
      // The fresh window past onboarding opens with no tab: two pages into two tabs, the second
      // one active, no split anywhere.
      await openUrlInNewTab(s, pages.a.url)
      const second = await openUrlInNewTab(s, pages.b.url)
      const st = await splitState(s)
      if (st.groups.length) throw new Error(`a split before any was made: ${JSON.stringify(st)}`)
      return { sidebarTabs: second.sidebarTabs, tabs: st.tabs.map((t) => t.url) }
    })
    await s.step('create', async () => {
      // Toggle Split View Vertical: the active tab with its neighbour in the list, side by side,
      // in equal halves; the sidebar shows the group's row.
      await s.press(SPLIT_VERTICAL_COMBO)
      const { group, panes, placements } = await waitForVerticalPanes(
        s,
        2,
        'one vertical split of the two tabs, its panes side by side in halves'
      )
      const urls = panes.map((p) => p.url)
      if (!urls.includes(pages.a.url) || !urls.includes(pages.b.url)) {
        throw new Error(`the split holds ${JSON.stringify(urls)}`)
      }
      const row = s.chrome.locator(SPLIT_ROW)
      await row.first().waitFor({ state: 'visible', timeout: 5000 })
      const rows = await row.count()
      const rowGroup = await row.first().getAttribute('data-split-row')
      const rowLayout = await row.first().getAttribute('data-split-layout')
      if (rows !== 1 || rowGroup !== group.id || rowLayout !== 'vertical') {
        throw new Error(
          `the sidebar's split rows: ${rows}, for group ${rowGroup} (${rowLayout}); the split is ${group.id}`
        )
      }
      await s.settle()
      await s.shot('01-split-created')
      return { group, panes, placements, sizes: group.sizes }
    })
    await s.step('drag-to-edge', async () => {
      // A third tab, opened (so shown alone), then the split brought back with a click on one
      // pane's row; the third tab's row dragged from the sidebar onto the content area's right
      // edge zone – the zones mount once the pointer is over the page, the zone under it lights
      // up – joins the split as its right pane, in thirds.
      await openUrlInNewTab(s, pages.c.url)
      const before = await splitState(s)
      const thirdTab = before.tabs.find((t) => t.url === pages.c.url)
      if (!thirdTab) throw new Error(`no tab on ${pages.c.url} in ${JSON.stringify(before.tabs)}`)
      if (thirdTab.splitGroupId) throw new Error('the new tab opened into the split')
      await s.sidebarTab(pages.a.title).first().click({ timeout: 5000 })
      await waitFor(
        async () => {
          const st = await splitState(s)
          const g = st.groups[0]
          return g && g.tabIds.includes(st.activeTabId) ? st : null
        },
        5000,
        'a pane of the split active again',
        200
      )
      const row = s.chrome.locator(`[data-tab-id="${thirdTab.id}"]`).first()
      const rowBox = await row.boundingBox()
      const page = await s.chrome.locator('[data-tear-zone]').first().boundingBox()
      if (!rowBox || !page) {
        throw new Error(
          `no box for the row (${JSON.stringify(rowBox)}) or the page (${JSON.stringify(page)})`
        )
      }
      // The right edge zone: the area's right 22 % inside a 16 px frame, its middle 60 % in height.
      const inner = page.width - 32
      const target = { x: page.x + 16 + inner - inner * 0.11, y: page.y + page.height / 2 }
      const zone = s.chrome.locator('[data-drop="split:right"]').first()
      let lit = null
      await mouseDrag(s.chrome, centre(rowBox), target, {
        steps: 16,
        before: async () => {
          await zone.waitFor({ state: 'visible', timeout: 5000 })
          // One more move with the zone there: the drag resolves it as the target.
          await s.chrome.mouse.move(target.x + 1, target.y)
          await waitFor(
            async () => ((await zone.getAttribute('class')) ?? '').includes('border-white') || null,
            5000,
            'the right edge zone lit under the pointer'
          )
          lit = await zone.textContent()
          await s.shot('02-drag-over-right-edge')
        }
      })
      const { group, panes, placements, state } = await waitForVerticalPanes(
        s,
        3,
        'the split with the third tab as its right pane, in thirds'
      )
      if (panes[2].url !== pages.c.url) {
        throw new Error(
          `the panes are ${JSON.stringify(panes.map((p) => p.url))}: the dropped tab is not the right one`
        )
      }
      if (state.activeTabId !== thirdTab.id) {
        throw new Error(`the dropped tab is not the active one: ${state.activeTabId}`)
      }
      const windows = await s.windowCount()
      if (windows !== 1) throw new Error(`${windows} windows after the drop: the tab tore off`)
      await s.settle()
      await s.shot('03-three-panes')
      return { zone: (lit ?? '').trim(), group, panes, placements, target, rowBox }
    })
    await s.step('close-pane', async () => {
      // The right pane's un-split button on its header, Shift held (the split keeps the focus):
      // the third tab leaves the split, stays open in the strip, the split is two halves again.
      const buttons = s.chrome.locator(UNSPLIT_BUTTON)
      const boxes = []
      for (let i = 0, n = await buttons.count(); i < n; i++) {
        const box = await buttons.nth(i).boundingBox()
        if (box) boxes.push({ i, box })
      }
      if (boxes.length !== 3)
        throw new Error(`${boxes.length} un-split buttons on the headers, not 3`)
      boxes.sort((p, q) => q.box.x - p.box.x)
      await buttons.nth(boxes[0].i).click({ modifiers: ['Shift'], timeout: 5000 })
      const { group, panes, placements, state } = await waitForVerticalPanes(
        s,
        2,
        'the split back to two panes in halves'
      )
      if (panes.some((p) => p.url === pages.c.url)) {
        throw new Error(`the third tab is still a pane: ${JSON.stringify(panes.map((p) => p.url))}`)
      }
      const thirdTab = state.tabs.find((t) => t.url === pages.c.url)
      if (!thirdTab || thirdTab.splitGroupId) {
        throw new Error(`the third tab after the un-split: ${JSON.stringify(thirdTab)}`)
      }
      if (!group.tabIds.includes(state.activeTabId)) {
        throw new Error(`the active tab left the split with Shift held: ${state.activeTabId}`)
      }
      const rows = await s.sidebarTabCount()
      if (rows !== 3) throw new Error(`${rows} sidebar rows, the third tab should stay open`)
      return { group, panes, placements, sidebarTabs: rows, buttons: boxes.length }
    })
    await s.step('resize', async () => {
      // The divider dragged right by RESIZE_SHARE of the area: the left pane grows by that
      // share (the gutter reads the pointer's travel against the area's width), the views follow.
      const gutters = s.chrome.locator(GUTTER)
      const count = await gutters.count()
      if (count !== 1) throw new Error(`${count} dividers for a two-pane split`)
      const gutter = await gutters.first().boundingBox()
      const page = await s.chrome.locator('[data-tear-zone]').first().boundingBox()
      if (!gutter || !page) throw new Error('no box for the divider or the page')
      const before = (await splitState(s)).groups[0]
      const dx = Math.round(page.width * RESIZE_SHARE)
      const from = centre(gutter)
      await mouseDrag(s.chrome, from, { x: from.x + dx, y: from.y }, { steps: 10 })
      const expected = [before.sizes[0] + dx / page.width, before.sizes[1] - dx / page.width]
      // The model's sizes first (the gutter commits them on the release), then the placement.
      await waitFor(
        async () => {
          const g = (await splitState(s)).groups[0]
          return g && Math.abs(g.sizes[0] - expected[0]) <= 0.02 ? g : null
        },
        10000,
        `the left pane at ${expected[0].toFixed(3)} of the split after the drag`,
        200
      )
      const { group, panes, placements } = await waitForVerticalPanes(
        s,
        2,
        'the split placed to the dragged ratio'
      )
      await s.settle()
      await s.shot('04-resized')
      return {
        dx,
        areaWidth: page.width,
        before: before.sizes,
        expected,
        after: group.sizes,
        panes,
        placements
      }
    })
    await s.step('swap', async () => {
      // The left pane's tab, dragged by its segment in the sidebar's split row onto the right
      // pane: a pane of the split shown is a drop target that reads "Swap panes" for a tab of
      // the same split (ContentArea.tsx SplitDropZones; the core's replaceTabInSplit), and the
      // two change places – the group's tabs reversed, the slots' sizes as the resize left them,
      // the layout report placing each tab where the other stood, the dragged tab active. (The
      // Swap panes command W5-12 is building is not on main: its chord's leg is pending.)
      const before = await waitForVerticalPanes(s, 2, 'the two-pane split before the swap')
      const [left, right] = before.group.tabIds
      const segment = s.chrome.locator(`${SPLIT_ROW} [data-tab-id="${left}"]`).first()
      const segBox = await segment.boundingBox()
      const page = await s.chrome.locator('[data-tear-zone]').first().boundingBox()
      if (!segBox || !page) {
        throw new Error(
          `no box for the left pane's segment (${JSON.stringify(segBox)}) or the page (${JSON.stringify(page)})`
        )
      }
      // A quarter into the right pane at mid height: inside its zone and clear of the edge zones
      // (the right one is the framed area's last 22 %, the top and bottom ones its first and
      // last 18 % in height), which win where they overlap a pane's.
      const s0 = before.group.sizes[0]
      const target = {
        x: page.x + page.width * (s0 + (1 - s0) * 0.25),
        y: page.y + page.height / 2
      }
      const zone = s.chrome.locator(`[data-drop="pane:${right}"]`).first()
      let label = null
      await mouseDrag(s.chrome, centre(segBox), target, {
        steps: 16,
        before: async () => {
          await zone.waitFor({ state: 'visible', timeout: 5000 })
          await s.chrome.mouse.move(target.x + 1, target.y)
          await waitFor(
            async () => ((await zone.getAttribute('class')) ?? '').includes('border-white') || null,
            5000,
            "the right pane's zone lit under the pointer"
          )
          label = ((await zone.textContent()) ?? '').trim()
          await s.shot('05-drag-over-right-pane')
        }
      })
      await waitFor(
        async () => {
          const st = await splitState(s)
          const g = st.groups[0]
          return g && g.tabIds[0] === right && g.tabIds[1] === left ? st : null
        },
        10000,
        `the split's tabs swapped in the model (${right} left, ${left} right)`,
        200
      )
      const { group, panes, placements, state } = await waitForVerticalPanes(
        s,
        2,
        'the swapped panes placed as the layout report says'
      )
      if (label !== 'Swap panes') {
        throw new Error(`the pane's zone read "${label}" under the pointer, not "Swap panes"`)
      }
      if (group.sizes.some((v, i) => Math.abs(v - before.group.sizes[i]) > 0.001)) {
        throw new Error(
          `the slots' sizes changed with the swap: ${JSON.stringify(group.sizes)} from ${JSON.stringify(before.group.sizes)}`
        )
      }
      if (state.activeTabId !== left) {
        throw new Error(
          `the dragged tab ${left} is not the active one after the swap: ${state.activeTabId}`
        )
      }
      // Each tab is placed where the other stood (the slots kept their sizes, so within a pixel).
      const was = Object.fromEntries(before.placements.map((p) => [p.tabId, p.rect]))
      const now = Object.fromEntries(placements.map((p) => [p.tabId, p.rect]))
      const same = (a, b) => ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) <= 1)
      if (!same(now[left], was[right]) || !same(now[right], was[left])) {
        throw new Error(
          `the layout report after the swap places ${JSON.stringify(now)}; before it placed ${JSON.stringify(was)}`
        )
      }
      await s.settle()
      await s.shot('06-swapped')
      return {
        label,
        before: before.group.tabIds,
        after: group.tabIds,
        sizes: group.sizes,
        placements,
        panes
      }
    })
    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      const state = assertCleanState(userData, pages.a.url)
      const raw = JSON.parse(fs.readFileSync(path.join(userData, 'zen', 'state.json'), 'utf8'))
      const groups = raw.splitGroups ?? []
      if (groups.length !== 1 || groups[0].tabIds.length !== 2) {
        throw new Error(`state.json holds the split as ${JSON.stringify(groups)}`)
      }
      out.persisted = { group: groups[0], tabs: state.tabs }
      return { ...r, state, split: groups[0] }
    })
  })
  if (first.fatal) return first

  const persisted = first.persisted
  return runScenario('split-restore', userData, {}, async (s, out) => {
    out.persisted = persisted
    await s.step('restored', async () => {
      // The relaunch shows the split as it was left: the same group, the same two tabs in the
      // same order, the dragged ratio; both pages loaded, the panes placed to the ratio.
      await s.waitForTab(pages.a.url, 30000)
      await s.waitForTab(pages.b.url, 30000)
      const { group, panes, placements, state } = await waitForVerticalPanes(
        s,
        2,
        'the split restored with its two panes placed to the persisted ratio'
      )
      if (group.id !== persisted.group.id) {
        throw new Error(`the split came back as ${group.id}, it was saved as ${persisted.group.id}`)
      }
      if (JSON.stringify(group.tabIds) !== JSON.stringify(persisted.group.tabIds)) {
        throw new Error(
          `the split's tabs came back as ${JSON.stringify(group.tabIds)}, saved as ${JSON.stringify(persisted.group.tabIds)}`
        )
      }
      if (group.sizes.some((v, i) => Math.abs(v - persisted.group.sizes[i]) > 0.001)) {
        throw new Error(
          `the split's ratio came back as ${JSON.stringify(group.sizes)}, saved as ${JSON.stringify(persisted.group.sizes)}`
        )
      }
      if (!group.tabIds.includes(state.activeTabId)) {
        throw new Error(`the active tab ${state.activeTabId} is not a pane of the restored split`)
      }
      const restoreBar = await s.chrome.locator(CRASH_RESTORE_BAND).count()
      if (restoreBar) throw new Error('"Restore pages?" offered after a clean quit')
      await s.settle()
      await s.shot('07-restored-split')
      return { group, panes, placements, sidebarTabs: await s.sidebarTabCount() }
    })
    await s.step('unsplit', async () => {
      // Unsplit View: the group is gone, both tabs stay open on their own, the active tab's view
      // has the whole area again, the sidebar's group row is gone.
      const before = await paneRects(s, persisted.group, (await splitState(s)).tabs)
      await s.press(UNSPLIT_COMBO)
      const st = await waitFor(
        async () => {
          const state = await splitState(s)
          return state.groups.length === 0 && state.tabs.every((t) => !t.splitGroupId)
            ? state
            : null
        },
        10000,
        'no split group left and no tab in one',
        200
      )
      await s.chrome.locator(SPLIT_ROW).first().waitFor({ state: 'hidden', timeout: 5000 })
      const active = st.tabs.find((t) => t.id === st.activeTabId)
      const view = active ? (await s.tabs()).find((v) => v.url === active.url) : null
      const rect = view ? await s.tabViewScreenRect(view.id) : null
      const wide = before.reduce((sum, p) => sum + (p.rect ? p.rect.width : 0), 0)
      if (!rect || rect.width < wide) {
        throw new Error(
          `the active tab's view after the unsplit: ${JSON.stringify(rect)}; the panes spanned ${wide}`
        )
      }
      const rows = await s.sidebarTabCount()
      if (rows !== 3)
        throw new Error(`${rows} sidebar rows after the unsplit, the tabs should stay`)
      await s.settle()
      await s.shot('08-unsplit')
      return { active: active?.url ?? null, view: rect, panesBefore: before, sidebarTabs: rows }
    })
    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      const state = assertCleanState(userData, pages.a.url)
      const raw = JSON.parse(fs.readFileSync(path.join(userData, 'zen', 'state.json'), 'utf8'))
      if ((raw.splitGroups ?? []).length) {
        throw new Error(`state.json still holds a split: ${JSON.stringify(raw.splitGroups)}`)
      }
      return { ...r, state }
    })
  })
}

// ---------------------------------------------------------------------------------------------
// features: the feature e2e legs (parity row ci-04)
// ---------------------------------------------------------------------------------------------

// The reader chip in the address pill (SidebarTop.tsx through PillChip.tsx): a toggle button
// whose `aria-pressed` is the Reader View state. Unlit it is a tool the pill folds away at a
// narrow width; lit, on the reader tab, it is never hidden.
const READER_CHIP = 'button[data-pill-chip][aria-label="Reader View"]'
// The Chrome preset's Toggle Reader View (shared/shortcuts.ts key_toggleReaderMode).
const READER_COMBO = `${ACCEL}+Alt+r`
// The star bubble Accel+D opens (StarDialog.tsx) and its Folder menulist (FolderField.tsx; the
// popup is the shared MenulistPopover, a listbox named Folder).
const STAR_DIALOG = '[role="dialog"][aria-labelledby="zen-bm-star-title"]'
const STAR_FOLDER = '#zen-bm-star-folder'
const FOLDER_LIST = '[role="listbox"][aria-label="Folder"]'
// The bookmarks bar (BookmarksBar.tsx) and a page's chip on it.
const BOOKMARKS_BAR = '[role="toolbar"][aria-label="Bookmarks bar"]'
const BAR_CHIP = 'button.zen-bm-chip[data-bm-chip="url"]'
// The omnibox's rows (Urlbar.tsx): the row carries the kind, its body is the option.
const OMNIBOX_ROW = 'li.zen-omnibox-row'
const OMNIBOX_SELECTED = '.zen-omnibox [role="option"][aria-selected="true"]'
// The `?row=` landings the leg asks of Settings: one row in each of three sections
// (sections.tsx: Look's Split view group, Tabs' Pinned tabs group, Resources' Never touch
// group). `?row=` lands the ROW itself (the lead's L2 on #578: the row's top flush under the
// column's scroll padding – the desktop's pinned find field; `?group=` lands the group), its
// group's heading scrolled above. Each section runs longer than the column, so the row can
// reach the column's top: a section shorter than the column (Search at 1600x1000) lands its
// row short by the difference – SettingsPage.tsx's landing pad reads the column's clamped
// scrollHeight – a product defect the W5-14 report routes, not a fact this leg gates on.
const SETTINGS_LANDINGS = [
  { section: 'look', row: 'split-edge-zones' },
  { section: 'tabs', row: 'pinned-close' },
  { section: 'resources', row: 'protect-pinned' }
]
// How far under the column's top (past its scroll padding) a landed row may sit, in px: the
// column's own rounding, and the row's outline.
const LANDING_SLACK = 8

/**
 * The tabs (with the reader detector's word on each), the active tab, the bookmarks and the
 * bar's mode as the chrome's state has them.
 */
function featureState(s) {
  return s.chrome.evaluate(async () => {
    const st = await window.zen.invoke('app.getState')
    const space = st.spaces.find((sp) => sp.id === st.activeSpaceId)
    return {
      activeTabId: space ? space.activeTabId : null,
      tabs: Object.values(st.tabs).map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title,
        readerable: Boolean(t.readerable)
      })),
      bookmarks: (st.bookmarks || []).map((b) => ({
        id: b.id,
        parentId: b.parentId ?? null,
        type: b.type,
        title: b.title,
        url: b.url ?? null
      })),
      bookmarksBar: st.settings ? st.settings.bookmarksBar : null
    }
  })
}

/** The active tab as the chrome's state has it (null: none). */
async function activeFeatureTab(s) {
  const st = await featureState(s)
  return st.tabs.find((t) => t.id === st.activeTabId) ?? null
}

/**
 * Where the Settings page put row `row` (SettingsPage.tsx: the row itself scrolled to the
 * column's top under its scroll padding, the row carrying `data-landing` and the page carrying
 * its own while a row is asked): the page's layout, the landing flags and the end pad, and the
 * column's, the group's and the row's boxes. `error` when the page or the row is not there.
 */
function settingsLanding(s, row) {
  return s.chrome.evaluate((row) => {
    const page = document.querySelector('.zen-settings-page')
    if (!page) return { error: 'no Settings page in the chrome' }
    const facts = {
      layout: page.dataset.layout ?? null,
      landing: page.hasAttribute('data-landing'),
      pad: page.style.getPropertyValue('--zen-settings-landing-pad') || null
    }
    const el = page.querySelector(`[data-row="${row}"]`)
    if (!el) return { ...facts, error: `no row ${row} on the page` }
    const group = el.closest('[data-group]')
    const column = group ? group.closest('.zen-settings-scroll, .zen-settings-content') : null
    if (!group || !column) return { ...facts, error: `row ${row} is in no group or no column` }
    const c = column.getBoundingClientRect()
    const g = group.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return {
      ...facts,
      group: group.getAttribute('data-group'),
      rowLanding: el.hasAttribute('data-landing'),
      groupLanding: group.hasAttribute('data-landing'),
      inset: parseFloat(getComputedStyle(column).scrollPaddingTop) || 0,
      columnTop: c.top,
      columnBottom: c.bottom,
      groupTop: g.top,
      rowTop: r.top,
      rowBottom: r.bottom,
      scrollTop: column.scrollTop,
      scrollHeight: column.scrollHeight,
      clientHeight: column.clientHeight
    }
  }, row)
}

/** The URL bar brought up over the active tab (Accel+L) with its field holding the keyboard. */
async function openUrlbarOverActiveTab(s) {
  await s.press(`${ACCEL}+l`)
  const input = s.urlbarInput()
  await input.waitFor({ state: 'visible', timeout: 8000 })
  await waitFor(
    async () => (await s.keyboardOwner()) === URLBAR_FIELD_OWNER || null,
    5000,
    'the keyboard in the URL bar'
  )
  return input
}

/**
 * The feature legs (ci-04), each a step of its own on one launch of a profile past onboarding
 * with search suggestions off (the omnibox asks no engine for anything, so nothing leaves the
 * loopback) and the bookmarks bar always shown (so the chip the bookmarks leg files has a bar
 * over a web page to appear on): the omnibox's rows and Enter, three Settings `?row=` landings,
 * Reader View on and off on the fixture's article with the chip's `aria-pressed`, and a
 * bookmark's life on the bar – added with Accel+D, filed to the bar, opened from another tab,
 * deleted from its own menu. The state read is the chrome's (`app.getState`), the views' the
 * main process's; screenshots go with each leg.
 */
async function scenarioFeatures() {
  const userData = freshProfile('profile-features', {
    onboardingDone: true,
    settings: { searchSuggestions: false, bookmarksBar: 'always' }
  })
  const pages = { first: bootSite.first, second: bootSite.second }
  const article = bootSite.article
  return runScenario('features', userData, {}, async (s, out) => {
    out.fixture = {
      origin: bootSite.origin,
      pages: { first: pages.first.url, second: pages.second.url, article: article.url }
    }
    await s.step('omnibox-suggestions', async () => {
      // Two pages into two tabs, the second closed again: it is history and no open tab (an
      // open tab's row would switch to it rather than navigate). Accel+L over the first page,
      // "second page" typed: a history row for the second page comes up among the rows; the
      // arrow key selects it and Enter navigates the first tab to it in place.
      await openUrlInNewTab(s, pages.first.url)
      await openUrlInNewTab(s, pages.second.url)
      await s.press(`${ACCEL}+w`)
      await waitFor(
        async () => (await s.sidebarTabCount()) === 1 || null,
        10000,
        'one sidebar row after Accel+W'
      )
      await waitFor(
        async () => {
          const t = await activeFeatureTab(s)
          return t && t.url === pages.first.url ? t : null
        },
        5000,
        'the first page active again'
      )
      const input = await openUrlbarOverActiveTab(s)
      await input.fill('')
      await input.pressSequentially('second page', { delay: 40 })
      const rows = s.chrome.locator(OMNIBOX_ROW)
      const readRows = () =>
        rows.evaluateAll((els) =>
          els.map((el) => `${el.dataset.kind}: ${(el.textContent ?? '').trim().slice(0, 80)}`)
        )
      const historyRow = s.chrome
        .locator(`${OMNIBOX_ROW}[data-kind="history"]`, { hasText: pages.second.title })
        .first()
      await historyRow.waitFor({ state: 'visible', timeout: 10000 }).catch(async (e) => {
        throw new Error(
          `no history row for "${pages.second.title}" under "second page"; the rows read ${JSON.stringify(
            await readRows()
          )} (${e.message.split('\n')[0]})`
        )
      })
      const seen = await readRows()
      await s.shot('01-omnibox-rows')
      // ArrowDown moves the selection a row at a time until the history row is the selected
      // option (the field's own key; the keyboard is in the field).
      const selected = s.chrome.locator(OMNIBOX_SELECTED).first()
      let picked = null
      for (let i = 0; i <= seen.length; i++) {
        const text = (await selected.count()) ? ((await selected.textContent()) ?? '') : ''
        if (text.includes(pages.second.title)) {
          picked = text.trim()
          break
        }
        await s.chrome.keyboard.press('ArrowDown')
        await s.settle()
      }
      if (!picked) {
        throw new Error(
          `the history row never took the selection through ${seen.length + 1} ArrowDowns; the rows: ${JSON.stringify(seen)}`
        )
      }
      await s.press('Enter')
      const view = await s.waitForTab(pages.second.url, 30000)
      await input.waitFor({ state: 'hidden', timeout: 8000 })
      const active = await activeFeatureTab(s)
      if (!active || active.url !== pages.second.url) {
        throw new Error(`the active tab after Enter is ${JSON.stringify(active)}`)
      }
      const sidebarTabs = await s.sidebarTabCount()
      if (sidebarTabs !== 1) {
        throw new Error(`${sidebarTabs} sidebar rows: Enter opened a tab instead of navigating`)
      }
      return { typed: 'second page', rows: seen, picked, landed: view.url, sidebarTabs }
    })
    let shotIndex = 2
    for (const landing of SETTINGS_LANDINGS) {
      await s.step(`settings-row-landing-${landing.section}`, async () => {
        // `zenium://settings/<section>?row=<id>` typed over the active tab: Settings opens (in
        // its own tab from a web page; the Settings tab moves for the next ones) with the row
        // itself scrolled to the column's top under its scroll padding – flush under the pinned
        // find field, its group's heading scrolled above (the lead's L2 on #578) – the row
        // within the column and carrying `data-landing` (its group not), the page carrying its
        // own `data-landing` – the deep link's landing.
        const url = `zenium://settings/${landing.section}?row=${landing.row}`
        const prefix = `zen://settings/${landing.section}`
        const tabsBefore = (await featureState(s)).tabs.length
        await openUrlbarOverActiveTab(s)
        await s.submitUrl(url)
        const tab = await waitFor(
          async () => {
            const t = await activeFeatureTab(s)
            return t && t.url.startsWith(prefix) && /[?&]row=/.test(t.url) ? t : null
          },
          10000,
          `the active tab on ${prefix}?row=${landing.row}`
        )
        const read = await waitFor(
          async () => {
            const r = await settingsLanding(s, landing.row)
            return r.error || !r.landing ? null : r
          },
          10000,
          `the Settings page landed on row ${landing.row}`
        ).catch(async (e) => {
          throw new Error(`${e.message}: ${JSON.stringify(await settingsLanding(s, landing.row))}`)
        })
        await s.settle()
        await s.shot(`0${shotIndex++}-settings-${landing.section}`)
        const floor = read.columnTop + read.inset
        if (read.rowTop < floor - 1 || read.rowTop > floor + LANDING_SLACK) {
          throw new Error(
            `the row sits at ${read.rowTop.toFixed(1)}; the column's top is ${read.columnTop.toFixed(1)} plus ${read.inset} of scroll padding: the landing did not bring the row flush under the field (${JSON.stringify(read)})`
          )
        }
        if (read.rowBottom > read.columnBottom + 1) {
          throw new Error(`the row is not within the column: ${JSON.stringify(read)}`)
        }
        if (read.groupTop > read.rowTop) {
          throw new Error(`the row's group starts under the row: ${JSON.stringify(read)}`)
        }
        if (!read.rowLanding || read.groupLanding) {
          throw new Error(
            `the data-landing mark is not the row's alone (row ${read.rowLanding}, group ${read.groupLanding}): ${JSON.stringify(read)}`
          )
        }
        return {
          url,
          tab: tab.url,
          tabsOpened: (await featureState(s)).tabs.length - tabsBefore,
          ...read
        }
      })
    }
    await s.step('reader-toggle', async () => {
      // The fixture's article into a tab of its own: the detector reads it as an article. The
      // Chrome preset's Toggle Reader View puts the tab on zen://reader for it – a reader
      // document of its own laid over the tab's page, which stays as it was beneath (reader-30:
      // Chrome's immersive reading mode overlay) – with the chip pressed and the reader document
      // carrying the article's words; pressed again, the cover comes down and the article shows
      // as it stood: its page never navigated (the same document, its history untouched), the
      // chip unpressed where the pill shows it.
      const opened = await openUrlInNewTab(s, article.url)
      const tab = await waitFor(
        async () => {
          const t = await activeFeatureTab(s)
          return t && t.url === article.url && t.readerable ? t : null
        },
        15000,
        'the article tab active and read as readerable'
      )
      const chip = s.chrome.locator(READER_CHIP).first()
      const chipBefore = (await chip.count()) ? await chip.getAttribute('aria-pressed') : null
      if (chipBefore !== null && chipBefore !== 'false') {
        throw new Error(`the reader chip reads aria-pressed=${chipBefore} on the article`)
      }
      const PAGE_IDENTITY =
        '({ historyLength: history.length, timeOrigin: performance.timeOrigin })'
      const pageBefore = await s.tabEval(opened.tab.id, PAGE_IDENTITY)
      await s.press(READER_COMBO)
      const readerTab = await waitFor(
        async () => {
          const t = (await featureState(s)).tabs.find((t) => t.id === tab.id)
          return t && t.url.startsWith('zen://reader') ? t : null
        },
        15000,
        'the tab on zen://reader'
      )
      const named = new URL(readerTab.url).searchParams.get('url')
      if (named !== article.url) {
        throw new Error(`the reader URL names ${named}, not the article ${article.url}`)
      }
      // The reader document is a web contents of its own over the page's, which stands on the
      // article beneath it.
      const readerView = await waitFor(
        async () =>
          (await s.tabs()).find(
            (v) => v.id !== opened.tab.id && v.url.startsWith('zen://reader') && !v.loading
          ) ?? null,
        15000,
        'the reader document loaded over the page'
      )
      const beneath = (await s.tabs()).find((v) => v.id === opened.tab.id) ?? null
      if (!beneath || beneath.url !== article.url) {
        throw new Error(
          `the page beneath the reader ${beneath ? `moved to ${beneath.url}` : 'is gone'}; it should stand on the article untouched`
        )
      }
      await chip.waitFor({ state: 'visible', timeout: 5000 })
      await waitFor(
        async () => (await chip.getAttribute('aria-pressed')) === 'true' || null,
        5000,
        'the reader chip pressed'
      )
      const text = String(
        await s.tabEval(readerView.id, 'document.body ? document.body.innerText : ""')
      )
      if (!text.includes(article.marker)) {
        throw new Error(
          `the reader document lacks the article's words ("${article.marker}"): ${text.slice(0, 200)}`
        )
      }
      await s.settle()
      await s.shot('05-reader-view')
      await s.press(READER_COMBO)
      const back = await waitFor(
        async () => {
          const t = (await featureState(s)).tabs.find((t) => t.id === tab.id)
          return t && t.url === article.url ? t : null
        },
        15000,
        'the tab back on the article'
      )
      // The cover goes a frame after the exit; the page beneath is the document it was: never
      // reloaded, no history entry spent on the reader.
      await waitFor(
        async () => ((await s.tabs()).some((v) => v.id === readerView.id) ? null : true),
        5000,
        'the reader document gone'
      )
      const pageAfter = await s.tabEval(opened.tab.id, PAGE_IDENTITY)
      if (
        pageAfter.timeOrigin !== pageBefore.timeOrigin ||
        pageAfter.historyLength !== pageBefore.historyLength
      ) {
        throw new Error(
          `the article beneath the reader was reloaded or its history grew: ${JSON.stringify({ pageBefore, pageAfter })}`
        )
      }
      const chipAfter = await waitFor(
        async () => {
          if (!(await chip.count())) return { shown: false }
          const pressed = await chip.getAttribute('aria-pressed')
          return pressed === 'false' ? { shown: true, pressed } : null
        },
        5000,
        'the reader chip unpressed (or folded away) back on the article'
      )
      return {
        tab: tab.id,
        readerable: tab.readerable,
        chipBefore,
        readerUrl: readerTab.url,
        readerView: readerView.url,
        beneath: beneath.url,
        readerTextLength: text.length,
        page: { before: pageBefore, after: pageAfter },
        chipAfter,
        back: back.url
      }
    })
    await s.step('bookmarks-bar', async () => {
      // Accel+D on the article: the star bubble ("Bookmark added") with the bookmark filed where
      // Chrome files it (Other bookmarks); the Folder menulist moves it to the Bookmarks bar and
      // its chip appears on the bar, named for the page. From the second page's tab a click on
      // the chip opens the article in that tab; "Delete" from the chip's menu takes the chip and
      // the bookmark away.
      const active = await activeFeatureTab(s)
      if (!active || active.url !== article.url) {
        throw new Error(`the active tab is ${JSON.stringify(active)}, not the article`)
      }
      // In the sidebar layouts nothing stands across the top at rest on Windows and Linux: the
      // bookmarks bar comes out with the window buttons only when the cursor touches the top
      // edge (`CaptionReveal`). The toolbar layout keeps its row, and the bar under it, showing.
      if (process.platform !== 'darwin') {
        await s.chrome.evaluate(() =>
          window.zen.invoke('settings.update', { toolbarLayout: 'multiple' })
        )
      }
      const bar = s.chrome.locator(BOOKMARKS_BAR).first()
      await bar.waitFor({ state: 'visible', timeout: 5000 })
      const chipsBefore = await bar.locator(BAR_CHIP).count()
      if (chipsBefore) throw new Error(`${chipsBefore} chips on the bar before any bookmark`)
      await s.press(`${ACCEL}+d`)
      const dialog = s.chrome.locator(STAR_DIALOG).first()
      await dialog.waitFor({ state: 'visible', timeout: 8000 })
      const title = ((await dialog.locator('#zen-bm-star-title').textContent()) ?? '').trim()
      if (!title.includes('Bookmark added')) throw new Error(`the star bubble is titled "${title}"`)
      const folder = dialog.locator(STAR_FOLDER).first()
      const folderBefore = ((await folder.textContent()) ?? '').trim()
      await folder.click({ timeout: 5000 })
      const list = s.chrome.locator(FOLDER_LIST).first()
      await list.waitFor({ state: 'visible', timeout: 5000 })
      const target = list.getByRole('option', { name: 'Bookmarks bar', exact: true })
      await target.waitFor({ state: 'visible', timeout: 5000 })
      // The pick is the keyboard's (MenulistPopover: the current option holds the focus as the
      // list comes up, ArrowDown moves it a row, Enter picks): a pointer cannot be relied on
      // here – the bubble's panel (z-index 70) paints over its own child popup, which has no
      // z-index of its own, so the option's pixels can belong to the bubble (a product defect
      // the W5-14 report routes). What the option's centre pixel belongs to goes into the
      // detail as evidence either way.
      const optionCover = await target.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        if (!hit) return { covered: true, by: 'nothing' }
        if (el.contains(hit)) return { covered: false, by: null }
        const owner = hit.closest('[role]')
        return {
          covered: true,
          by: owner
            ? `${owner.getAttribute('role')}${owner.id ? '#' + owner.id : ''}${
                owner.getAttribute('aria-labelledby')
                  ? ' ' + owner.getAttribute('aria-labelledby')
                  : ''
              }`
            : `${hit.tagName.toLowerCase()}.${String(hit.className).split(' ')[0]}`
        }
      })
      const focusedOption = () =>
        list.evaluate((el) => {
          const a = document.activeElement
          return a && el.contains(a) ? (a.textContent ?? '').trim() : null
        })
      const focusBefore = await focusedOption()
      const optionCount = await list.getByRole('option').count()
      let focused = focusBefore
      for (let i = 0; i < optionCount && focused !== 'Bookmarks bar'; i++) {
        await s.chrome.keyboard.press('ArrowDown')
        focused = await focusedOption()
      }
      if (focused !== 'Bookmarks bar') {
        throw new Error(
          `the Folder list's focus never reached "Bookmarks bar" through ${optionCount} ArrowDowns (it came up on ${JSON.stringify(focusBefore)}, ended on ${JSON.stringify(focused)})`
        )
      }
      await s.chrome.keyboard.press('Enter')
      await waitFor(
        async () => ((await folder.textContent()) ?? '').trim() === 'Bookmarks bar' || null,
        5000,
        'the Folder menulist reading Bookmarks bar after Enter on its option'
      )
      await list.waitFor({ state: 'hidden', timeout: 5000 })
      const chip = bar.locator(BAR_CHIP).first()
      await chip.waitFor({ state: 'visible', timeout: 8000 })
      await s.settle()
      await s.shot('06-bookmark-added')
      await dialog.getByRole('button', { name: 'Done', exact: true }).click({ timeout: 5000 })
      await dialog.waitFor({ state: 'hidden', timeout: 5000 })
      const filed = await waitFor(
        async () =>
          (await featureState(s)).bookmarks.find(
            (b) => b.type === 'url' && b.url === article.url && b.parentId === '1'
          ) ?? null,
        5000,
        'the bookmark in the Bookmarks bar folder'
      )
      const chipId = await chip.getAttribute('data-bm-id')
      const chipLabel = ((await chip.locator('.zen-bm-chip-label').textContent()) ?? '').trim()
      const chipTooltip = await chip.getAttribute('data-tooltip')
      if (chipId !== filed.id || chipTooltip !== article.url) {
        throw new Error(
          `the chip is ${chipId} for ${chipTooltip}; the bookmark is ${filed.id} for ${article.url}`
        )
      }
      if (chipLabel !== article.title) {
        throw new Error(`the chip is labelled "${chipLabel}", the page is "${article.title}"`)
      }
      await s
        .sidebarTab(pages.second.title)
        .first()
        .click({ timeout: 5000 })
        .catch((e) => {
          throw new Error(
            `no sidebar row for the second page "${pages.second.title}" to click: ${e.message.split('\n')[0]}`
          )
        })
      const other = await waitFor(
        async () => {
          const t = await activeFeatureTab(s)
          return t && t.url === pages.second.url ? t : null
        },
        5000,
        'the second page active'
      )
      await chip.click({ timeout: 5000 })
      const landed = await waitFor(
        async () => {
          const st = await featureState(s)
          const t = st.tabs.find((x) => x.id === other.id)
          return t && t.url === article.url ? t : null
        },
        15000,
        'the chip opening the article in the current tab'
      )
      await waitFor(
        async () =>
          (await s.tabs()).filter((v) => v.url === article.url && !v.loading).length === 2 || null,
        15000,
        'two views on the article, both loaded'
      )
      const activeAfter = (await featureState(s)).activeTabId
      if (activeAfter !== other.id) {
        throw new Error(
          `the chip moved the active tab to ${activeAfter}; it opens in the current tab ${other.id}`
        )
      }
      await s.settle()
      await s.shot('07-bookmark-opened')
      const menu = await pickFromNextMenu(s, 'Delete', () =>
        chip.click({ button: 'right', timeout: 5000 })
      )
      await chip.waitFor({ state: 'hidden', timeout: 8000 })
      await waitFor(
        async () =>
          (await featureState(s)).bookmarks.some((b) => b.id === filed.id) ? null : true,
        5000,
        'the bookmark gone from the model'
      )
      const chipsAfter = await bar.locator(BAR_CHIP).count()
      if (chipsAfter) throw new Error(`${chipsAfter} chips left on the bar after the delete`)
      await s.settle()
      await s.shot('08-bookmark-removed')
      return {
        title,
        folderBefore,
        folderList: { cameUpOn: focusBefore, options: optionCount, optionCover },
        bookmark: filed,
        chip: { id: chipId, label: chipLabel, tooltip: chipTooltip },
        openedIn: landed.id,
        menu: menu.labels,
        chipsAfter
      }
    })
    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      const state = assertCleanState(userData, article.url)
      return { ...r, state }
    })
  })
}

// ---------------------------------------------------------------------------------------------
// recaptcha: Google's reCAPTCHA v2 widget on Google's own demo page (W5-P1)
// ---------------------------------------------------------------------------------------------

/** Google's own reCAPTCHA v2 demo: the widget on a google.com page, as Google's sign-in embeds it. */
const RECAPTCHA_DEMO = 'https://www.google.com/recaptcha/api2/demo'
/** The mark a scenario that leaves the loopback fixture carries in its result. */
const ALLOW_NETWORK = 'allow-network'
/**
 * The challenge frame has to be there this soon after the page loaded. The widget's own timer
 * gives its anchor 15 s before `reCAPTCHA Timeout`; a healthy handshake makes the frame in ~1 s.
 */
const RECAPTCHA_BFRAME_BUDGET_MS = 10000
/** The click's outcome – the checkmark, or the image challenge put up – within this. */
const RECAPTCHA_OUTCOME_BUDGET_MS = 20000
/** How long after the page's load the widget's timer would have logged its failure. */
const RECAPTCHA_TIMEOUT_WINDOW_MS = 17000

/**
 * Whether the run can reach `url` (a HEAD answered within `timeoutMs`, whatever the status).
 * The recaptcha scenario is the one scenario that leaves the loopback fixture; a runner without
 * a way out to www.google.com skips it with the reason instead of failing it.
 */
async function reachable(url, timeoutMs = 8000) {
  const t = Date.now()
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs)
    })
    return { ok: true, status: res.status, ms: Date.now() - t }
  } catch (e) {
    const cause = e && typeof e === 'object' && e.cause ? e.cause.message || String(e.cause) : ''
    return {
      ok: false,
      error: `${e && e.message ? e.message : e}${cause ? ` (${cause})` : ''}`,
      ms: Date.now() - t
    }
  }
}

/**
 * What the demo page's document says of the widget: its frames (Google's `anchor`, the
 * checkbox's frame, and the challenge `bframe` the handshake creates), the checkbox's
 * `aria-checked` and where it is on the page (the anchor frame is on the demo page's own origin,
 * so its document is readable from the top one), whether the challenge box is shown (the widget
 * flips its positioned box's visibility) and the length of the response token.
 */
const RECAPTCHA_WIDGET = `(() => {
  const frames = [...document.querySelectorAll('iframe')].map((f) => ({
    src: (f.getAttribute('src') || '').split('?')[0],
    name: f.name || ''
  }))
  const anchorFrame = document.querySelector('iframe[src*="/recaptcha/api2/anchor"]')
  const bframe = document.querySelector('iframe[src*="/recaptcha/api2/bframe"]')
  let checkbox = null
  try {
    const doc = anchorFrame && anchorFrame.contentDocument
    const box = doc && doc.querySelector('#recaptcha-anchor')
    if (box) {
      const f = anchorFrame.getBoundingClientRect()
      const b = box.getBoundingClientRect()
      checkbox = {
        checked: box.getAttribute('aria-checked'),
        x: Math.round(f.left + b.left + b.width / 2),
        y: Math.round(f.top + b.top + b.height / 2)
      }
    }
  } catch (e) {
    checkbox = { error: String(e && e.message) }
  }
  let challenge = null
  if (bframe) {
    const box = bframe.closest('div[style*="visibility"]') || bframe.parentElement
    const cs = getComputedStyle(box)
    challenge = { visibility: cs.visibility, opacity: cs.opacity }
  }
  const response = document.getElementById('g-recaptcha-response')
  return {
    frames,
    anchor: !!anchorFrame,
    bframe: !!bframe,
    checkbox,
    challenge,
    token: response ? response.value.length : null
  }
})()`

/**
 * `recaptcha` (W5-P1): Google's reCAPTCHA v2 widget completes on Google's own demo page, in a
 * tab of a profile past onboarding. The widget's anchor frame asks the Storage Access API for
 * its cookies before it answers its own handshake, and a permission prompt left pending there
 * stalled the widget until its 15 s timer (the compat sweep's row 281: the anchor rendered, no
 * challenge frame ever, `reCAPTCHA Timeout`). The steps: `widget` – the demo page opened from
 * the URL bar, the anchor frame with its checkbox and then the challenge `bframe` within the
 * budget of the page's load; `checkbox` – one trusted click at the checkbox (mouse events into
 * the tab's view at the point the top document computes), after which the checkbox reads
 * aria-checked=true or the image challenge is put up (a fresh profile on an automated build gets
 * the challenge; either is the handshake at work); `console` – once the widget's timer window
 * has passed, no `reCAPTCHA Timeout` and no permissions-policy violation among the tab's console
 * lines; `quit`. Network-dependent (`allow-network`): the run reaches www.google.com first, and
 * a runner that cannot records the scenario as skipped with the reason instead of failing it.
 */
async function scenarioRecaptcha() {
  const reach = await reachable(RECAPTCHA_DEMO)
  if (!reach.ok) {
    const note = `www.google.com is unreachable from this runner (${reach.error}, ${reach.ms} ms): the widget cannot load, so the scenario did not run`
    result.scenarios.recaptcha = { skipped: 'network', note, network: ALLOW_NETWORK }
    log(`recaptcha: skipped: network (${note})`)
    writeJson(path.join(outDir, 'result.json'), result)
    return result.scenarios.recaptcha
  }
  log(`recaptcha: ${RECAPTCHA_DEMO} answered ${reach.status} in ${reach.ms} ms`)
  const userData = freshProfile('profile-recaptcha', {
    onboardingDone: true,
    settings: { searchSuggestions: false }
  })
  return runScenario('recaptcha', userData, {}, async (s, out) => {
    out.network = ALLOW_NETWORK
    out.demo = { url: RECAPTCHA_DEMO, reach }
    let tab = null
    let loadedAt = 0
    const widget = () => s.tabEval(tab.id, RECAPTCHA_WIDGET)
    await s.step('widget', async () => {
      const opened = await openUrlInNewTab(s, RECAPTCHA_DEMO)
      tab = opened.tab
      loadedAt = Date.now()
      const anchor = await waitFor(
        async () => {
          const w = await widget()
          return w.anchor && w.checkbox && !w.checkbox.error ? w : null
        },
        RECAPTCHA_BFRAME_BUDGET_MS,
        'the anchor frame with its checkbox on the demo page'
      )
      const anchorMs = Date.now() - loadedAt
      const seen = await waitFor(
        async () => {
          const w = await widget()
          return w.bframe ? w : null
        },
        Math.max(1000, RECAPTCHA_BFRAME_BUDGET_MS - anchorMs),
        `the challenge frame (bframe) created within ${RECAPTCHA_BFRAME_BUDGET_MS} ms of the load`
      ).catch(async (e) => {
        throw new Error(`${e.message}; the frames: ${JSON.stringify((await widget()).frames)}`)
      })
      const bframeMs = Date.now() - loadedAt
      await s.shot('01-widget')
      return {
        anchorMs,
        bframeMs,
        frames: seen.frames,
        ariaChecked: anchor.checkbox.checked,
        retried: opened.retried
      }
    })
    await s.step('checkbox', async () => {
      if (!tab) throw new Error('the demo page did not open')
      const before = await widget()
      if (!before.checkbox || before.checkbox.error) {
        throw new Error(`no checkbox to click: ${JSON.stringify(before)}`)
      }
      if (before.checkbox.checked !== 'false') {
        throw new Error(
          `the checkbox reads aria-checked=${before.checkbox.checked} before the click`
        )
      }
      const { x, y } = before.checkbox
      // Trusted input at the checkbox, into the tab's view (the anchor frame is on the page's
      // own origin, so the point the top document computed is where the checkbox is).
      await s.app.evaluate(
        async ({ webContents }, { id, x, y }) => {
          const wc = webContents.fromId(id)
          if (!wc || wc.isDestroyed()) throw new Error(`tab webContents ${id} is gone`)
          wc.focus()
          wc.sendInputEvent({ type: 'mouseMove', x, y })
          await new Promise((r) => setTimeout(r, 80))
          wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
          await new Promise((r) => setTimeout(r, 60))
          wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
        },
        { id: tab.id, x, y }
      )
      const clickedAt = Date.now()
      const outcome = await waitFor(
        async () => {
          const w = await widget()
          const checked = Boolean(w.checkbox && w.checkbox.checked === 'true')
          const challengeShown = Boolean(w.challenge && w.challenge.visibility === 'visible')
          return checked || challengeShown ? { ...w, checked, challengeShown } : null
        },
        RECAPTCHA_OUTCOME_BUDGET_MS,
        'the checkbox ticked (aria-checked=true) or the image challenge shown after the click'
      )
      const ms = Date.now() - clickedAt
      await s.settle()
      await s.shot('02-after-click')
      return {
        clickAt: { x, y },
        ms,
        ariaChecked: outcome.checkbox ? outcome.checkbox.checked : null,
        checked: outcome.checked,
        challengeShown: outcome.challengeShown,
        challenge: outcome.challenge,
        token: outcome.token
      }
    })
    await s.step('console', async () => {
      if (!tab) throw new Error('the demo page did not open')
      // The widget's timer would have logged by now: nothing of the sweep's two lines may be
      // among the tab's console messages (the anchor's and the page's own come through the
      // same webContents).
      const left = loadedAt + RECAPTCHA_TIMEOUT_WINDOW_MS - Date.now()
      if (left > 0) await delay(left)
      const lines = s
        .readEvents()
        .filter((e) => e.type === 'console' && e.wc === tab.id)
        .map((e) => e.message)
      const bad = lines.filter((m) => /reCAPTCHA Timeout|Permissions policy violation/i.test(m))
      if (bad.length) {
        throw new Error(
          `the widget logged ${bad.length} failure line(s): ${JSON.stringify(bad.slice(0, 5))}`
        )
      }
      return { consoleLines: lines.length, waitedMs: Math.max(0, left) }
    })
    await s.step('quit', async () => {
      const r = await s.quitGracefully()
      const state = assertCleanState(userData, RECAPTCHA_DEMO)
      return { ...r, state }
    })
  })
}

// ---------------------------------------------------------------------------------------------
// quit-hold (session-08, macOS): Chrome's "Warn Before Quitting (⌘Q)" – the application menu's
// checkbox, on by default, arming the hold. The quit chord held arms it and the chrome's state
// names it; a key up before its 1500 ms releases it and nothing quits; the checkbox picked off,
// the chord quits at the press and the setting is on disk after. The hold run to its end is
// every macOS scenario's quit (Session.quitGracefully), screen grab and all.
// ---------------------------------------------------------------------------------------------

const QUIT_HOLD_SCENARIO = 'quit-hold'

/** The application menu's first (application) submenu as the main process has it. */
function readApplicationMenu(s) {
  return s.app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()
    const first = menu?.items[0]
    if (!first) return null
    return {
      app: first.label,
      items: (first.submenu?.items ?? []).map((i) => ({
        label: i.label,
        type: i.type,
        role: i.role ?? null,
        checked: i.checked,
        enabled: i.enabled
      }))
    }
  })
}

/** The Warn Before Quitting row of the application menu, or null. */
async function warnBeforeQuittingRow(s) {
  const menu = await readApplicationMenu(s)
  return {
    menu,
    row: menu?.items.find((i) => i.label === WARN_BEFORE_QUITTING_LABEL) ?? null
  }
}

/**
 * One drive of the quit chord for `hold-release` (W8-F9): the keys down, and up again
 * HOLD_RELEASE_AT_MS later by the app's own clock (`Session.holdKeysFor`), the chrome's
 * `window.quitHold` polled every 50 ms meanwhile. Resolves with `{ held, polls }` – `held` what
 * the evaluate returned (`{ downAt, upAt, released, error }`), or null when it lost its target
 * before its timer fired (the app quit under the chord) – for `judgeHoldRelease`.
 */
async function driveHoldRelease(s) {
  const polls = []
  let polling = true
  const holding = unlessTargetClosed(s.holdKeysFor(QUIT_COMBO, HOLD_RELEASE_AT_MS), null)
  const polled = (async () => {
    while (polling) {
      const askedAt = Date.now()
      const quitHold = await s.appState().then(
        (st) => st.window.quitHold,
        (e) => ({ error: String(e && e.message ? e.message : e) })
      )
      polls.push({ askedAt, answeredAt: Date.now(), quitHold })
      if (polling) await delay(50)
    }
  })()
  const held = await holding
  polling = false
  await polled
  return { held, polls }
}

/**
 * Between two drives of the chord in `hold-release` (W8-H1), after one whose only problem was
 * the runner's key-up timer overshooting the hold (`attempts`, the verdicts so far, the last
 * theirs): the app must still be up with the hold cleared before the chord goes down again. The
 * late key up released the hold before the hold's own timer ran (Node fires two expired timers
 * in the order they were due, the key up's first) – or the hold fired and the app is quitting.
 * Resolves once the chrome's state reads no hold and no exit has come; throws, with every
 * attempt's verdict in `detail.attempts`, when the app went away under the chord (the read lost
 * its target, or an exit came) or the hold did not clear within its wait.
 */
async function holdClearedForRedrive(s, attempts) {
  const last = attempts[attempts.length - 1]
  const next = `${last.attempt + 1}/${HOLD_RELEASE_ATTEMPTS}`
  const fail = (message) => {
    const err = new Error(message)
    err.detail = { ...last, attempts }
    return err
  }
  let cleared
  try {
    cleared = await unlessTargetClosed(
      waitFor(
        async () => ((await s.appState()).window.quitHold === null ? { cleared: true } : null),
        2000,
        `the hold released before attempt ${next}`,
        50
      ),
      null
    )
  } catch (e) {
    throw fail(`${last.problems.join('; ')}; no re-drive: ${e && e.message ? e.message : e}`)
  }
  // The read lost its target, or the process is gone: the hold quit the app after all.
  const exit = await exitWithin(s.exitPromise, cleared ? 0 : 5000, Date.now())
  if (!cleared || exit) {
    throw fail(
      `the app went away under the chord: the keys came up ${last.heldForMs} ms after they went down, at or past the hold's ${QUIT_HOLD_MS} ms (attempt ${last.attempt}/${HOLD_RELEASE_ATTEMPTS}; exit ${JSON.stringify(exit)})`
    )
  }
  log(
    `hold-release attempt ${last.attempt}/${HOLD_RELEASE_ATTEMPTS} overshot the hold on the runner's timer (${last.lateByMs} ms of slack past the release at ${HOLD_RELEASE_AT_MS} ms), the app up and the hold cleared: driving the chord again (attempt ${next})`
  )
}

async function scenarioQuitHold() {
  if (!IS_MAC) {
    const note =
      'the hold and the application menu are the Mac’s; elsewhere the chord quits at the press, which every quit step runs'
    result.scenarios[QUIT_HOLD_SCENARIO] = { skipped: 'platform', note }
    log(`${QUIT_HOLD_SCENARIO}: skipped: platform (${note})`)
    return
  }
  const userData = freshProfile('profile-quit-hold', { onboardingDone: true })
  return runScenario(QUIT_HOLD_SCENARIO, userData, {}, async (s, out) => {
    out.fixture = { origin: bootSite.origin, page: bootSite.first.url }
    await s.step('menu-item', async () => {
      // A page in the front window: the hold's panel is the page-drawn one over it.
      await openUrlInNewTab(s, bootSite.first.url)
      const { menu, row } = await warnBeforeQuittingRow(s)
      if (!row) {
        throw new Error(
          `no "${WARN_BEFORE_QUITTING_LABEL}" in the ${menu?.app ?? '(no)'} menu: ${JSON.stringify(
            menu?.items.map((i) => i.label ?? i.type) ?? null
          )}`
        )
      }
      if (row.type !== 'checkbox' || row.checked !== true) {
        throw new Error(
          `"${WARN_BEFORE_QUITTING_LABEL}" is ${JSON.stringify(row)}, not a checkbox checked by default`
        )
      }
      const state = await s.appState()
      if (state.settings.warnBeforeQuitting !== true) {
        throw new Error(
          `settings.warnBeforeQuitting reads ${JSON.stringify(state.settings.warnBeforeQuitting)} on a fresh profile`
        )
      }
      // Quit Zenium keeps the host's role: a pick of the row quits at once, and with every
      // window closed the role's chord does.
      const quit = menu.items.find((i) => i.label === 'Quit Zenium') ?? null
      return { app: menu.app, row, quit, setting: state.settings.warnBeforeQuitting }
    })
    await s.step('hold-release', async () => {
      // The chord down, and up again half a second later BY THE APP'S OWN CLOCK (W8-F9): one
      // evaluate in the main process sends the key down, schedules the key up on a timer there
      // and returns both moments (Session.holdKeysFor), so the hold's length holds no round
      // trip. It used to be timed from here – key down, then app.getState polls, then the key
      // up – and on macos-x64 one poll's round trip outlasted the hold's 1500 ms: the app quit
      // on the hold before the release went out, the step read the state after the quit ("last
      // value null") and the two steps after it met a closed target. Meanwhile the chrome's
      // state is polled for the hold and judged by the polls' timestamps (quit.mjs
      // judgeHoldRelease): a poll that saw the hold proves the arming, a null read whose whole
      // round trip fell inside the hold disproves it, and a poll that answered after the
      // release proves nothing – recorded as `arming: 'unproven'`, not failed (every other
      // scenario's full hold proves the arming with a still, each run).
      //
      // The runner's timer slack is the one thing the app's clock does not take out (W8-H1):
      // the key up is a 500 ms setTimeout in the app's main process, and on a starved runner it
      // fires late – run 36359347441, macos-x64: "the keys were down 1507 ms by the app's clock
      // (release at 500 ms, 1007 ms of timer slack); arming armed", a 7 ms overshoot of the
      // hold's 1500 ms, the other four legs green. When the verdict's ONLY problem is that
      // overshoot (quit.mjs holdReleaseRedrives) the chord is driven again, up to
      // HOLD_RELEASE_ATTEMPTS times, once the app has shown it is still up with the hold cleared
      // (holdClearedForRedrive); every attempt is logged, any other problem fails at once, and
      // the last attempt's overshoot fails with every attempt's verdict in the detail. Then the
      // release's own checks: the state reads no hold, nothing quits by where the hold would
      // have, the main process answers.
      const attempts = []
      let held
      let judged
      for (let attempt = 1; ; attempt++) {
        const drive = await driveHoldRelease(s)
        held = drive.held
        if (!held) {
          // The evaluate lost its target before its timer fired: the app quit under the chord.
          const exit = await exitWithin(s.exitPromise, 5000, Date.now())
          const err = new Error(
            `the app went away under the chord before the key up at ${HOLD_RELEASE_AT_MS} ms (attempt ${attempt}/${HOLD_RELEASE_ATTEMPTS}; exit ${JSON.stringify(exit)}; polls ${JSON.stringify(drive.polls.map((p) => p.quitHold))})`
          )
          err.detail = { attempts: [...attempts, { attempt, polls: drive.polls }] }
          throw err
        }
        judged = judgeHoldRelease(
          { ...held, polls: drive.polls },
          { chord: QUIT_HOLD_CHORD, durationMs: QUIT_HOLD_MS }
        )
        attempts.push({ attempt, ...judged })
        log(
          `hold-release attempt ${attempt}/${HOLD_RELEASE_ATTEMPTS}: the keys were down ${judged.heldForMs} ms by the app's clock (release at ${HOLD_RELEASE_AT_MS} ms, ${judged.lateByMs} ms of timer slack); arming ${judged.arming}${judged.note ? ` (${judged.note})` : ''}`
        )
        if (!judged.problems.length) break
        if (!holdReleaseRedrives(judged) || attempt === HOLD_RELEASE_ATTEMPTS) {
          const earlier =
            attempt === 1
              ? ''
              : ` (attempt ${attempt}/${HOLD_RELEASE_ATTEMPTS}; ${attempts.every((a) => holdReleaseRedrives(a)) ? 'every attempt' : `the ${attempt - 1} before it`} overshot the hold on the runner's timer – the keys were down ${attempts.map((a) => a.heldForMs).join(', ')} ms by the app's clock)`
          const err = new Error(`${judged.problems.join('; ')}${earlier}`)
          err.detail = { ...judged, attempts }
          throw err
        }
        await holdClearedForRedrive(s, attempts)
      }
      if (attempts.length > 1) {
        const overshot = attempts.slice(0, -1)
        log(
          `hold-release: attempt ${attempts.length}/${HOLD_RELEASE_ATTEMPTS} passed; the ${overshot.length} before it overshot the hold on the runner's timer, not the app (the keys were down ${overshot.map((a) => a.heldForMs).join(', ')} ms by the app's clock, ${overshot.map((a) => a.lateByMs).join(', ')} ms of slack)`
        )
      }
      // The key up ended the hold: the state reads none.
      await waitFor(
        async () => ((await s.appState()).window.quitHold === null ? { cleared: true } : null),
        1000,
        'the hold released by the key up',
        50
      )
      // Past where the hold would have quit: still here, and answering.
      const exit = await exitWithin(s.exitPromise, QUIT_HOLD_MS + 500, held.downAt)
      if (exit) {
        const err = new Error(
          `the app quit (${JSON.stringify(exit)}) although the chord was released at ${judged.heldForMs} ms`
        )
        err.detail = { ...judged, attempts }
        throw err
      }
      const main = await mainProcessState(
        s.app.evaluate(() => 'ok'),
        3000
      )
      if (main !== 'responsive') throw new Error(`main process ${main} after the release`)
      return { ...judged, main, attempts }
    })
    await s.step('toggle-off', async () => {
      // The checkbox picked as a mouse picks it: the item's click flips its check and runs the
      // row's handler, which writes the setting; the menu is rebuilt on it and the row reads
      // unchecked.
      const clicked = await s.app.evaluate(({ Menu, BrowserWindow }, label) => {
        const item = Menu.getApplicationMenu()?.items[0]?.submenu?.items.find(
          (i) => i.label === label
        )
        if (!item) return null
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        item.click(undefined, win, win?.webContents)
        return { checkedAfterClick: item.checked }
      }, WARN_BEFORE_QUITTING_LABEL)
      if (!clicked) throw new Error(`no "${WARN_BEFORE_QUITTING_LABEL}" row to pick`)
      const state = await waitFor(
        async () => {
          const st = await s.appState()
          return st.settings.warnBeforeQuitting === false ? st : null
        },
        3000,
        'settings.warnBeforeQuitting off after the pick'
      )
      const row = await waitFor(
        async () => {
          const { row } = await warnBeforeQuittingRow(s)
          return row && row.checked === false ? row : null
        },
        3000,
        'the menu rebuilt with the row unchecked'
      )
      return { clicked, row, setting: state.settings.warnBeforeQuitting }
    })
    await s.step('quit-at-once', async () => {
      // With the checkbox off the chord quits at the press: quitGracefully reads the setting
      // and presses rather than holds, and expects the tab-count question as before. The
      // setting is on disk once the process has exited.
      const r = await s.quitGracefully()
      if (r.hold) throw new Error('the chord was held although Warn Before Quitting is off')
      const raw = JSON.parse(fs.readFileSync(path.join(userData, 'zen', 'state.json'), 'utf8'))
      if (raw.settings?.warnBeforeQuitting !== false) {
        throw new Error(
          `state.json holds warnBeforeQuitting ${JSON.stringify(raw.settings?.warnBeforeQuitting)} after the toggle`
        )
      }
      return {
        ...r,
        persisted: raw.settings.warnBeforeQuitting,
        state: requireStateFile(readState(userData), 'after the quit')
      }
    })
  })
}

// ---------------------------------------------------------------------------------------------

function finish(exitCode) {
  const failures = []
  for (const sc of Object.values(result.scenarios)) {
    if (sc.session) failures.push(...sc.session.failures)
    if (sc.fatal && !sc.session?.steps?.some((st) => !st.ok)) {
      failures.push({ kind: 'harness', message: sc.fatal })
    }
  }
  if (result.fatal) failures.push({ kind: 'harness', message: result.fatal })
  const gated = failures.filter((f) => !f.info)
  const info = failures.filter((f) => f.info)
  let entries = []
  try {
    entries = loadKnownFailures(allowlistFile)
  } catch (e) {
    gated.push({ kind: 'harness', message: `allowlist: ${e.message}` })
  }
  const verdict = classifyFailures(gated, entries, context)
  result.failures = failures
  result.verdict = {
    ok: verdict.ok,
    known: verdict.known.map((k) => ({ id: k.id, ...k.failure })),
    unexpected: verdict.unexpected,
    unusedAllowlist: verdict.unused,
    informational: info,
    allowlist: entries.map((e) => e.id)
  }
  // What the fixture served: the pages the run loaded came from 127.0.0.1, or the log says which
  // did not arrive.
  if (bootSite) result.fixture = { origin: bootSite.origin, requests: bootSite.requests }
  result.finishedAt = new Date().toISOString()
  writeJson(path.join(outDir, 'result.json'), result)

  log(`== ${opts.label} (${process.platform} ${process.arch}) ==`)
  for (const [name, sc] of Object.entries(result.scenarios)) {
    if (sc.skipped) {
      log(`${name.padEnd(8)} skipped: ${sc.skipped} (${sc.note})`)
      continue
    }
    const steps = sc.session?.steps ?? []
    const failed = steps.filter((st) => !st.ok).map((st) => st.name)
    const t = sc.session?.timings ?? {}
    log(
      `${name.padEnd(8)} steps ${steps.length} failed ${failed.length}${failed.length ? ` (${failed.join(', ')})` : ''}` +
        ` paint ${t.firstPaintMs ?? '-'} ms chrome ${t.chromeRenderedMs ?? '-'} ms` +
        (sc.session?.exit ? ` exit ${sc.session.exit.code}` : '') +
        (sc.note ? ` ${sc.note}` : '') +
        (sc.fatal ? ` FATAL ${sc.fatal.split('\n')[0]}` : '')
    )
  }
  for (const k of result.verdict.known) log(`known ${k.id}: ${formatFailure(k)}`)
  for (const f of result.verdict.unexpected) log(`UNEXPECTED ${formatFailure(f)}`)
  for (const f of info) log(`info ${formatFailure(f)}`)
  if (verdict.unused.length) log(`allowlist entries nothing matched: ${verdict.unused.join(', ')}`)
  log(
    `verdict: ${verdict.ok ? 'PASS' : 'FAIL'} (${result.verdict.unexpected.length} unexpected, ${result.verdict.known.length} known)`
  )
  process.exit(exitCode ?? (verdict.ok ? 0 : 1))
}

async function main() {
  log(`smoke ${opts.label}: exe=${opts.exe} scenarios=${scenarios.join(',')} out=${outDir}`)
  log(`allowlist ${allowlistFile}; profiles under ${profileRoot}`)
  log(`sandbox ${JSON.stringify(result.sandbox)}`)
  const watchdog = setTimeout(() => {
    const where = `${currentSession?.scenario ?? '-'}/${currentSession?.steps.at(-1)?.name ?? '-'}`
    result.fatal = `watchdog: run exceeded ${WATCHDOG_MS / 60000} min (at ${where})`
    log(result.fatal)
    if (currentSession && !result.scenarios[currentSession.scenario]) {
      currentSession.saveLogs()
      result.scenarios[currentSession.scenario] = {
        partial: true,
        session: currentSession.summary()
      }
    }
    killAppProcesses()
    finish(3)
  }, WATCHDOG_MS)
  watchdog.unref?.()

  if (!fs.existsSync(opts.exe)) {
    // Nothing to launch (an installer that did not write the executable): one "install" failure
    // the allowlist can name, no scenario runs.
    const message = `executable not found: ${opts.exe}`
    log(message)
    result.scenarios.install = {
      note: message,
      session: { steps: [], failures: [{ kind: 'install', scenario: 'install', message }] }
    }
    return finish()
  }
  // The pages every scenario loads, from this process on 127.0.0.1 for the whole run: `boot`
  // persists their URL, so the port has to hold until `restore` and `crash-restore` have loaded
  // it again (a server that cannot bind fails the run as a harness error).
  bootSite = await startBootFixture()
  result.fixture = { origin: bootSite.origin }
  log(
    `fixture on ${bootSite.origin}: ${[bootSite.first, bootSite.second, bootSite.handoff].map((p) => p.url).join(' ')}`
  )
  for (const name of scenarios) {
    const run = {
      boot: scenarioBoot,
      restore: scenarioRestore,
      walkthrough: scenarioWalkthrough,
      crash: scenarioCrash,
      'clear-on-exit': scenarioClearOnExit,
      scale: scenarioScale,
      'launch-url': scenarioLaunchUrl,
      dark: scenarioDark,
      'mv3-worker': scenarioMv3Worker,
      pip: scenarioPip,
      split: scenarioSplit,
      features: scenarioFeatures,
      recaptcha: scenarioRecaptcha,
      [QUIT_HOLD_SCENARIO]: scenarioQuitHold,
      [DOWNLOADS_SCENARIO]: () =>
        scenarioDownloads({
          freshProfile,
          runScenario,
          waitFor,
          delay,
          log,
          fixture: bootSite,
          isLinux: IS_LINUX
        }),
      [NOTIFICATIONS_SCENARIO]: () =>
        scenarioNotifications({
          freshProfile,
          runScenario,
          waitFor,
          delay,
          log,
          writeJson,
          grabScreen,
          ps,
          fixture: bootSite,
          label: opts.label,
          // The class key's IconUri has to be this build's (under the executable's directory),
          // not what the leg before or the seed left in it.
          exe: opts.exe,
          // The installed build's shortcuts carry the AUMID (the installer's WinShell); the
          // unpacked build has none and rides on the class key it registers for itself.
          expectShortcuts: IS_WIN && opts.label === 'installed',
          isWin: IS_WIN
        }),
      [RESTART_SCENARIO]: () =>
        scenarioRestartRegistration({
          freshProfile,
          runScenario,
          delay,
          log,
          ps,
          // For the `reg.exe query` cross-read when a RunOnce read comes up short (W8-F10).
          sh,
          isWin: IS_WIN
        }),
      [PRIVATE_TASKBAR_SCENARIO]: () =>
        scenarioPrivateTaskbar({
          freshProfile,
          runScenario,
          waitFor,
          log,
          grabScreen,
          ps,
          // The private ICO and the class key's PNG have to be this build's (under the
          // executable's directory).
          exe: opts.exe,
          isWin: IS_WIN
        }),
      [VISIBILITY_SCENARIO]: () =>
        scenarioVisibility({
          freshProfile,
          runScenario,
          waitFor,
          delay,
          log,
          fixture: bootSite,
          platform: process.platform
        }),
      [MENU_BAR_SCENARIO]: () =>
        scenarioMenuBar({
          freshProfile,
          runScenario,
          waitFor,
          delay,
          log,
          fixture: bootSite,
          isMac: IS_MAC
        }),
      [MCP_SCENARIO]: () =>
        scenarioMcp({
          freshProfile,
          runScenario,
          log,
          // The shim processes (`zenium --mcp`) are this build's, with the leg's switches
          // (--no-sandbox --disable-gpu under Xvfb); soak.json goes next to result.json.
          exe: opts.exe,
          extraArgs: EXTRA_ARGS,
          outDir,
          // The stage's hand-off is judged on the screen: its pixels where the tab's view is.
          screenPixels
        }),
      [AGENT_SPACE_SCENARIO]: () =>
        scenarioAgentSpace({
          freshProfile,
          runScenario,
          waitFor,
          log,
          // The seeded tabs are the boot fixture's pages; the agent's tab its hand-off page.
          fixture: bootSite,
          // The quit chord as this host's, for the question's count (Cancel, not Quit).
          quitCombo: QUIT_COMBO
        }),
      [DEFAULT_BROWSER_SCENARIO]: () =>
        scenarioDefaultBrowser({
          freshProfile,
          runScenario,
          waitFor,
          delay,
          log,
          writeJson,
          grabScreen,
          sh,
          osascript,
          ps,
          exe: opts.exe,
          outDir,
          // Windows: the installed build is the one the installer registered; the registration
          // has to point at this executable. The OS build decides which Settings page the
          // request opens.
          label: opts.label,
          osRelease: os.release(),
          isMac: IS_MAC,
          isWin: IS_WIN
        }),
      [OS_SETTINGS_SCENARIO]: () =>
        scenarioOsSettings({
          freshProfile,
          runScenario,
          waitFor,
          delay,
          log,
          grabScreen,
          sh,
          osascript,
          ps,
          // The Darwin major picks which macOS URL the door opens (Ventura's System Settings
          // extension or System Preferences'); the OS half of the door is read and closed
          // through the platform's tools.
          osRelease: os.release(),
          isMac: IS_MAC,
          isWin: IS_WIN
        })
    }[name]
    if (!run) {
      result.scenarios[name] = { fatal: `unknown scenario ${name}` }
      continue
    }
    // A scenario whose profile `boot` failed to leave past onboarding would only meet the
    // onboarding again and time out behind it: reported as skipped, the boot failure gates.
    const reason = skipReason(name, result.scenarios)
    if (reason) {
      for (const [session, entry] of skippedEntries(name, reason)) {
        result.scenarios[session] = entry
        log(`${session}: skipped: ${reason} (${entry.note})`)
      }
      writeJson(path.join(outDir, 'result.json'), result)
      continue
    }
    try {
      await run()
    } catch (e) {
      result.scenarios[name] = { fatal: String(e && (e.stack || e.message || e)) }
      log(`scenario ${name} crashed the harness: ${e.message}`)
    }
    // No instance may survive between scenarios (it would hold the single-instance lock).
    if (currentSession && !currentSession.exit) killAppProcesses()
  }
  clearTimeout(watchdog)
  await bootSite.close()
  finish()
}

main().catch((e) => {
  result.fatal = String(e && (e.stack || e.message || e))
  console.error(e)
  finish(1)
})
