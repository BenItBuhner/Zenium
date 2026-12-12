package app.zen.chromium

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import android.view.Choreographer
import android.view.HapticFeedbackConstants
import android.view.Surface
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.inputmethod.InputMethodManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.Toast
import androidx.annotation.RequiresApi
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebViewRenderProcess
import androidx.webkit.WebViewRenderProcessClient
import app.zen.chromium.ext.Extensions
import app.zen.chromium.blocking.Blocking
import app.zen.chromium.ext.ExtensionPromptFallback
import app.zen.chromium.ext.ExtensionStore
import app.zen.chromium.privacy.Privacy
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import java.util.concurrent.Executors

/**
 * Implements every native method the JS core can call (`window.__zenNative.call`), and owns the
 * platform services the tab WebViews report into. One instance per activity.
 */
class Host(override val activity: MainActivity, private val root: FrameLayout, private val fullscreenLayer: FrameLayout) : PageHost {
    /**
     * This host's documents, and the process's one profile lease with them: claimed here, before
     * anything of this host reads a document, so a host this one replaces (the Activity
     * relaunched or recreated while its core still runs) cannot publish a write over what this
     * host's core boots from; closed in [destroy], after which this host writes nothing either.
     */
    val storage = Storage(activity, Storage.hostLease) { Log.w(STORAGE_TAG, it) }
    /** The file-backed handoffs to the chrome: the big boot documents and the big fetched bodies (`BootHandoff.kt`). */
    override val handoff = BootHandoff(storage, File(activity.cacheDir, BootHandoff.SPILL_DIR))
    /** The process's request engine, built from the rule sets the core persists, before any tab exists. */
    override val blocking = Blocking.shared(activity)
    /** The process's privacy host: the policy the core pushes, the Safe Browsing tables it writes. */
    override val privacy = Privacy.shared(activity)
    override val keys = Keys()
    override val permissions = Permissions(this)
    /** "<site> is using your microphone" while a page captures, on a camera / microphone service (`capture.*`, NOT-13). */
    override val capture = CaptureNotifications(this)
    override val security = Security(this)
    override val downloads = Downloads(activity, this)
    /**
     * How the shared renderer went, for the pages that were on screen, across the chrome's
     * rebuild (ERR-15); and whether it is answering, for the unresponsive-page prompt (ERR-16).
     * Both before the chrome: its WebView hooks into them as it is built.
     */
    val rendererExits = RendererExits { SystemClock.elapsedRealtime() }
    val unresponsive = UnresponsivePolicy { SystemClock.elapsedRealtime() }
    private var unresponsivePrompt: UnresponsivePrompt? = null
    /**
     * Every WebView of the app reports the one renderer (`WebViewRenderProcessClient`, API 29+
     * WebView 78+): the callbacks arrive on the main thread, each view's for the same moment.
     */
    private val rendererClient = if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_VIEW_RENDERER_CLIENT_BASIC_USAGE)) {
        object : WebViewRenderProcessClient() {
            override fun onRenderProcessUnresponsive(view: WebView, renderer: WebViewRenderProcess?) = onRendererUnresponsive(view)
            override fun onRenderProcessResponsive(view: WebView, renderer: WebViewRenderProcess?) = onRendererResponsive()
        }
    } else null
    var chrome = ChromeWebView(activity, this)
        private set
    override val tabs = TabHost(root, this)
    /**
     * The history navigation bubble (GN-04), drawn natively above the pages – the chrome's disc
     * could not show through them – where the chrome's machine puts it each frame
     * (`chrome.historyNavBubble`), in a layer that clips it to the page frame as the DOM disc is;
     * the activity lays the layer over [root].
     */
    val historyNavBubbleLayer = HistoryNavBubbleLayer(activity)
    /** The bubble's disc, for whoever reads where it stands (the gestures demo). */
    val historyNavBubble: HistoryNavBubbleView get() = historyNavBubbleLayer.disc
    /**
     * The tab hover card (TABLET-05), drawn natively above the pages – the chrome's card could
     * not show through them, and the page keeps playing under this one – where the chrome's
     * machine puts it (`chrome.hoverCard`, lib/hoverCard.ts). Made on the first frame, never at
     * boot (the cold-start rule), into the activity's shell under the fullscreen layer.
     */
    private var tabHoverCardLayer: TabHoverCardLayer? = null
    /** Frames of the card in flight to a picture read: the one that lands last wins. */
    private var tabHoverCardSeq = 0
    /** The card as it stands, for whoever reads it (the tablet hover card demo); null before the first frame. */
    val tabHoverCard: TabHoverCardLayer? get() = tabHoverCardLayer
    /**
     * Page-to-chrome Tab traversal for a hardware keyboard (A11Y-09): the chrome's WebView and
     * every page's are wired into it ([TabHost.create]); a Tab run off one document lands in
     * the other, [onFocusLanding].
     */
    override val focusHandoff = FocusHandoff(root) { landing -> onFocusLanding(landing) }
    val agentServer = AgentServer(this)
    val updates = Updates(activity, this)
    /** The updates' card on the shade – available, ready – from the core's `update.notify` (NOT-17). */
    val updateNotifications = UpdateNotifications(activity)
    val translate = Translate(activity, this)
    val siteData = SiteData()
    private val accessibility: AccessibilityManager? = activity.getSystemService(AccessibilityManager::class.java)
    private val touchExplorationListener = AccessibilityManager.TouchExplorationStateChangeListener { enabled ->
        Log.d(TAG, "touch exploration ${if (enabled) "on: the bar stays put" else "off: the bar may hide on scroll again"}")
        chrome.barTouchExploration(enabled)
        // The menu's list variant (A11Y-04) hears the same change with the font scale beside it.
        chrome.hostEvent("accessibility", accessibilityState())
    }

    /** An accessibility service explores the screen by touch right now (TalkBack). */
    val touchExploration: Boolean get() = accessibility?.isTouchExplorationEnabled == true

    /**
     * Touch exploration and the system font scale as one payload (`AccessibilityState`): in the
     * boot payload, and again as the `accessibility` host event on either's change.
     */
    fun accessibilityState(): JSONObject =
        AccessibilityState.payload(touchExploration, activity.resources.configuration.fontScale)

    init {
        focusHandoff.wireChrome(chrome)
        // A private session the last run did not get to end (a crash, the system killing the app)
        // ends now, before any tab exists and while its profile is free to be deleted; the card
        // that offered to close its tabs goes with the PrivateSession below.
        Profiles.wipePrivate(activity)
        // Accessibility focus (TalkBack's swipe, or a service's focus action) landing in the
        // chrome while the bar that hides on scroll is off its edge: the bar comes back, as
        // Chrome's controls do, so what was focused is on screen. Chromium raises the event
        // through the WebView's parent; with the bar off nothing else of the chrome is up to land
        // on (a sheet or a panel keeps the bar shown), so the pill and its buttons are the only
        // way here. Not while a finger is on the page: a service's focus never comes with one
        // (TalkBack's swipe is its own gesture and explore by touch is hover), and Chromium
        // re-raises the event for the node it already has as it restores its state, which under a
        // drag would snap a bar the finger is moving one to one. The event goes on unchanged.
        root.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onRequestSendAccessibilityEvent(host: ViewGroup, child: View, event: AccessibilityEvent): Boolean {
                if (child === chrome && event.eventType == AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED) {
                    val frame = tabs.barHide
                    val touching = tabs.touchingPage()
                    val shows = frame?.away == true && !touching
                    if (shows) chrome.barShow()
                    Log.d(TAG, "accessibility focus in the chrome: bar ${frame?.let { "${it.edge} ${it.offsetPx}/${it.travelPx}px" } ?: "at rest"}, finger on the page $touching: ${if (shows) "the bar comes back" else "left as it is"}")
                }
                return super.onRequestSendAccessibilityEvent(host, child, event)
            }
        }
        // Touch exploration (TalkBack) on: the bar does not hide on scroll at all, and comes back
        // if it was off – Chrome never hides its controls while an accessibility service is on. The
        // chrome starts from the state in the boot payload and hears each change from here.
        accessibility?.addTouchExplorationStateChangeListener(touchExplorationListener)
    }

    /** The launcher icon colour (one enabled `activity-alias`), driven by Settings → Look and Feel. */
    val launcherIcon = LauncherIcon(activity)
    override val pageToken: String = SecureRandom().let { r -> ByteArray(16).also(r::nextBytes).joinToString("") { "%02x".format(it) } }
    override val pageScript: String = activity.assets.open("page.js").bufferedReader().readText().replace("__ZEN_TOKEN__", pageToken)
    /** The extension runtime's Kotlin half: created before the tabs so their WebViews can attach. */
    override val extensions: Extensions = Extensions(this)
    /** The core's page-controls policy (desktop site, dark theme for sites, zoom), mirrored per navigation. */
    override var pageRules: PageRules = PageRules.NONE
        private set
    /** The same rules as the core sent them, handed to every page's document-start script. */
    override var pageRulesJson: JSONObject = JSONObject()
        private set
    /** The core's per-site content settings (images, JavaScript, insecure content, the page guards), mirrored per navigation. */
    override var contentRules: ContentRules = ContentRules.NONE
        private set
    override var contentRulesJson: JSONObject = JSONObject()
        private set
    /** True from the core's first push: its rules service has started and answers `resolveRules`. */
    override var contentRulesResolvable: Boolean = false
        private set
    /**
     * Rotate-to-fullscreen is the phone's alone (§9.36, Chrome's `device_is_phone`): the screen
     * under Android's tablet line ([ScreenClass.rotateToFullscreen], read live from the same
     * configuration [MainActivity.largeScreen] gives the page controls' desktop default – the
     * display's class through split screen, the window's through a fold or a floating window; the
     * chrome's own layout classifies its window, `classifyViewport`, on the same number, pinned).
     * The page script's half hears it at document start ([TabWebView]'s start script) and the
     * host's half ([rotation]'s hand-over) reads it at each word from the device.
     */
    override val rotateToFullscreen: Boolean
        get() = ScreenClass.rotateToFullscreen(activity.resources.configuration.smallestScreenWidthDp)
    /**
     * The page fonts the core last pushed (`fonts.apply`, at its start and on every change of
     * `Settings.fonts`), every page WebView's `WebSettings`; from the last run's document until the
     * core's first push, so a tab restored ahead of it is laid out with the same fonts (PageFonts).
     */
    override var pageFonts: PageFonts = PageFonts.load(storage)
        private set
    private val io = Executors.newCachedThreadPool { r -> Thread(r, "zen-io") }
    private val main = Handler(Looper.getMainLooper())
    /**
     * The thread the bridge's asynchronous channel is received on ([BridgePort]): started when the
     * chrome first asks for a port, so a WebView without the ports (or a chrome that never asks)
     * never pays for it. The messages only cross it – the storage calls go straight on to the
     * storage thread from here, the way [JsBridge.Calls] routes them, and every other string (a
     * call, a post, a batch: the port is the bridge since services perf pass 4, [JsBridge.route]
     * telling them apart by shape) is parsed here, a line of JSON or a layout report's array, and
     * posted to the main thread as one task, where [dispatch] runs it as the hop's task did – so
     * it never runs anything long; it exists so that no message is ever parsed on the main thread.
     */
    private var bridgePortThread: HandlerThread? = null
    private fun bridgePortHandler(): Handler {
        val thread = bridgePortThread ?: HandlerThread("zen-bridge-port").also { it.start(); bridgePortThread = it }
        return Handler(thread.looper)
    }

    /** Run `block` on the main thread after `delayMs`; what comes back cancels it ([FullscreenRotation], [FullscreenHintCue]). */
    private fun postDelayed(delayMs: Long, block: () -> Unit): () -> Unit {
        val run = Runnable { block() }
        main.postDelayed(run, delayMs)
        return { main.removeCallbacks(run) }
    }

    init {
        // Spilled bodies the last chrome document never released (it, or the process, went away).
        io.execute(handoff::sweep)
    }
    /**
     * The device's online / offline word for the chrome's banner, toast and self-reloading
     * error pages (ERR-06 / ERR-07): the `connectivity` host event, and `online` in the boot payload.
     */
    val connectivity = Connectivity(activity, main) { online -> chrome.hostEvent("connectivity", json("online" to online)) }

    init {
        connectivity.start()
    }
    /** The share sheet, in both directions (after `io`: it fetches on it). */
    val share = Share(this, io)
    /** Screenshots to the gallery and the long screenshot held for its editor (`screenshot.*`; SH-07, SH-08). */
    val screenshots = Screenshots(this, io)
    /** The pages' media on the OS controls: the media notification, the lock screen, picture-in-picture (`media.*`). */
    val media = MediaSessions(this, io)
    /** The pages' Web Notifications on the shade, one channel per site (`notification.*`). */
    val webNotifications = WebNotifications(this, io)
    /** The private session's card while private tabs are open (`private.*`). */
    val privateSession = PrivateSession(this)
    /**
     * "Lock private tabs when you leave Zenium" (`private.setLockOnLeave`, `private.unlock`; the
     * `private.lock` event): armed as the window leaves the screen ([onStop]), in memory only.
     */
    val privateLock = PrivateLock()
    /**
     * The opaque veil over the chrome from the lock's arming until the chrome's first masked
     * frame is on the display (`private.masked`), so the window's first frame back never shows
     * the chrome's stale one with the departure's private titles on it ([raiseVeil], [lowerVeil]).
     */
    val lockVeil = LockVeil()
    /** Links that leave the web: held here while the core (and the user) decide. */
    override val externalProtocols = ExternalProtocols(this)
    /**
     * Device credential and biometric prompts, and the Keystore-wrapped password vault key. Every
     * prompt's answer reaches the private lock first: a stop seen under the prompt, not passed,
     * was a departure ([onStop], [onPromptAnswered]).
     */
    val reauth = Reauth(activity) { ok -> onPromptAnswered(ok) }
    val vault = VaultKeystore(activity, reauth, io, main)
    /**
     * Test hook, debug builds only: where every core fetch goes instead of its own origin
     * (`net.fetch`: the checkup's range queries, search suggestions, filter lists), the path and
     * query kept and the meant origin in an `x-zen-origin` header ([NetOrigin]) – the desktop's
     * `ZEN_NET_ORIGIN`, so a demo driver's page server answers deterministically (a fixture
     * sign-in judged against a stand-in range API, never the real one). Null in every normal run;
     * a release build never reads it. An instrumentation driver sets it on the activity's host.
     */
    @Volatile var netOriginOverride: String? = null

    /**
     * End the demo harness's hold on the core's startup sweeps ([BackgroundWorkHold]): the held
     * filter-list and Safe Browsing refreshes run now. Main thread; idempotent, and nothing where
     * nothing was held. An instrumentation driver calls it once its measured scenes are over.
     */
    fun releaseBackgroundWork() = chrome.hostEvent(BackgroundWorkHold.RELEASE_EVENT, null)
    /**
     * Test hook, debug builds only: the document tree behind a sync folder string, in place of
     * the granted SAF tree ([syncOp]). A driver cannot be granted a document tree without a
     * finger in the system picker (the shell may not issue the grant, and neither may root), so
     * the tab-search / Recent demo hands the engine a plain directory under the app's files and
     * seeds another device's documents into it. Null in every normal run; a release build never
     * reads it. An instrumentation driver sets it on the activity's host.
     */
    @Volatile var syncTreeOverride: ((String) -> SyncTree)? = null
    /**
     * The WebDAV transport's HTTP verbs (SyncFetch.kt) and its app password's store (Secrets.kt).
     * Both null until the engine's first call – a field read at boot, nothing built: no OkHttp
     * class loads and the Keystore is not opened until the user connects a WebDAV server.
     */
    private var syncFetch: SyncFetch? = null
    private var secrets: Secrets? = null
    /** The extension store's files and downloads (installs live under `files/zen/extensions`). */
    val extStore = ExtensionStore(this, io, main)
    /** The store's install and permission prompt when no live window can show the chrome's sheet (the native chassis). */
    val extPrompt = ExtensionPromptFallback(this)
    /** Home-screen shortcuts; the launcher's confirmations reach it through `ShortcutPinnedReceiver`. */
    val shortcuts = Shortcuts(activity, io)
    /** Voice search: the device's speech recogniser behind the chrome's mic buttons (OMN-19). */
    val voice = Voice(this)
    /** QR scanning: the back camera behind the chrome's camera buttons, its preview laid over the scan sheet (OMN-22). */
    val qrScan = QrScan(this, root)
    /** Read aloud: the device's speech engine behind the core's `SpeechHost`, and the speech stream's audio focus (A11Y-06). */
    val readAloud = ReadAloud(this)
    override var fullscreenTab: TabWebView? = null
        private set
    /** The page's fullscreen element as the WebView renders it (the view in the fullscreen layer), while there is one. */
    val fullscreenView: View? get() = fullscreenLayer.getChildAt(0)
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    /**
     * The fullscreen video's natural size as its page last reported it ([fullscreenVideo]), the
     * tab it is in, and whether one of the page's frames (an embed's document) reported it rather
     * than the main document: the screen turns by it (MED-01). The page's `fullscreenchange`
     * follows the engine's `onShowCustomView`, so the report usually finds [fullscreenTab] set
     * and turns the screen at once; kept here for the other order, and dropped when the page says
     * fullscreen ended or the fullscreen exits ([exitFullscreen]).
     */
    private var fullscreenVideoTab: TabWebView? = null
    private var fullscreenVideoSize: Pair<Int, Int>? = null
    private var fullscreenVideoFromFrame = false
    /** The device's own orientation, read while the screen is held for a video ([rotation]); speaks through [deviceTurned]. */
    private val orientationSensor = DeviceOrientationSensor(activity) { angle -> deviceTurned(angle) }
    /**
     * The activity's orientation is the fullscreen video's ([FullscreenOrientation]) until the
     * device turns to match it, then the device's again ([FullscreenRotation], MED-02); given back
     * on exit. The sensor speaks through [deviceTurned] while the screen is held in a phone's
     * window ([rotateToFullscreen]: a tablet's hold never follows the device, so its sensor is
     * never read). The sensor is switched at the hold, the hand-over and the release alone, so a
     * hold begun on a tablet's screen never starts it: a screen that narrows under the line
     * mid-hold (a fold closed on a fullscreen video) hands nothing over and stays held until the
     * exit – the safe direction, MED-01's – while a phone's hold whose screen widens past the line
     * keeps its sensor and drops every word ([FullscreenRotation.onDevice]), handing over again if
     * it narrows back. The apply lambda runs only from [FullscreenRotation]'s methods, after this
     * initializer: its reads of [orientationSensor] (declared above) and of `rotation` itself are
     * deferred, and the type is stated so the self-reference infers.
     */
    private val rotation: FullscreenRotation = FullscreenRotation(
        schedule = ::postDelayed,
        apply = { orientation ->
            activity.requestedOrientation = orientation
            orientationSensor.follow(rotateToFullscreen && rotation.phase == FullscreenRotation.Phase.HELD)
        },
        handsOver = { rotateToFullscreen }
    )
    /**
     * The exit hint's cue to the chrome (`fullscreen.entered`): after the view's reveal, with the
     * page's word on whether the fullscreen element shows a video – the first time for a video
     * (GN-20), every time for an element without one (MED-03; [FullscreenHintCue]) – and again,
     * `late`, when a `false` trails a cue that went out without the word.
     */
    private val hintCue = FullscreenHintCue(
        schedule = ::postDelayed,
        cue = { tabId, video, late -> chrome.hostEvent("fullscreen.entered", json("tabId" to tabId, "video" to video, "late" to late)) }
    )
    /**
     * The bars' way back after a fullscreen: the chrome holds its return fade while they settle
     * (MED-01, v2 §11.5). [MainActivity] carries its word on every `insets`.
     */
    val landing = FullscreenLanding()
    /** The fullscreen layer's way up over the chrome: its clip grows from the page's frame as the chrome's bar leaves (MOT-32). */
    private val reveal = FullscreenReveal(fullscreenLayer)
    override var immersive = false
        private set
    /**
     * The chrome's last word on the private surface (`window.setSecure`): a private tab is in
     * view, or the overview shows its private pane. The window's screenshot guard follows it
     * (`PrivateBrowsing.guard`).
     */
    var privateSurface = false
        private set
    /** The chrome's colour scheme, so native pieces (the back preview) match it. */
    override var themeDark = false
        private set
    /** The chrome's `--zen-scrim` token (ARGB): the space-tinted dim under its sheets. */
    override var themeScrim = parseColor(DEFAULT_SCRIM)
        private set
    /** The colour `chrome.setTheme` last painted on the root (ARGB): the window's tone, the lock veil's ink ([LockVeil]). */
    private var themeBackground = parseColor("#f2f1f5")
    /** Settings → Look and Feel → Pull to refresh, mirrored by the chrome (on until it says otherwise). */
    override var pullToRefresh = true
        private set
    /**
     * Settings → Accessibility → "Swipe between pages using a touchpad", mirrored by the chrome
     * (on until it says otherwise); read at each touchpad swipe's down (`TabWebView.historyNavEligible`).
     */
    override var touchpadSwipeToNavigate = true
        private set
    /** The core's word on the pages' forms script (`view.forms` config), kept for new documents. */
    override var formsEnabled = true
        private set
    /** Settings → Passwords → autofill provider, applied to every page WebView (`autofill.setProvider`). */
    override var autofillProvider = SystemAutofill.PROVIDER_SYSTEM
        private set
    /** The pages' dialogs and their "Leave site?" are Zenium's own sheet (PUI-27, PUI-28); a custom tab keeps the WebView's. */
    override val pageDialogs: Boolean get() = true
    /** The chrome's `--v2-accent` / `--v2-on-accent` (ARGB) for a native primary control, once it has sent them. */
    override var themeAccent = ContextCompat.getColor(activity, R.color.v2_accent_light)
        private set
    override var themeOnAccent = ContextCompat.getColor(activity, R.color.v2_on_accent_light)
        private set
    /** Previews of the pages a back gesture would return to. */
    override val snapshots = HistorySnapshots(activity)
    /** The tab cards' pictures, one JPEG per tab under the cache dir (`thumbnail.*`, [TabWebView.captureThumbnail]). */
    override val thumbnails = Thumbnails(File(activity.cacheDir, Thumbnails.DIR))
    /**
     * The restored tab's card picture over its page view from the boot's `view.load` to the
     * page's first paint (OS-26, `RestoredPictures`): while the boot's restore is in flight,
     * before the chrome's READY – and over a sleeping tab shown again, whose list is restored
     * under a fresh view (OS-37).
     */
    val restoredPictures = RestoredPictures(thumbnails, main) { activity.restoringAtBoot }
    /**
     * The platform's memory readings graded for the core (OS-37, [MemoryPressure]): every trim
     * beside its `MemoryInfo` reading ([onTrimMemory]), and the reading on its own every half
     * minute while the window is up. Created at its first use – the chrome's READY – so the cold
     * start's own path gains nothing.
     */
    private val memoryPressureMonitor = lazy { MemoryPressureMonitor(activity, main) { level, why -> onMemoryPressure(level, why) } }
    val memoryPressure: MemoryPressureMonitor by memoryPressureMonitor
    /** Whether the core booted in the current chrome (`chrome.ready`); false again across a rebuild. */
    private var coreUp = false
    /**
     * Each tab's last pushed list and the `hostState` behind it, for the synchronous
     * `view.navigationEntries` and `view.navigationHostState` the core makes from the bridge
     * thread, where the WebView cannot be asked (see [NavigationMirror]).
     */
    val navigation = NavigationMirror(SystemClock::uptimeMillis)
    /**
     * Page views go behind the chrome no earlier than with the chrome's next drawn frame, and the
     * chrome hears when the frame carrying each change is on screen (`view.drawn`, [reportDrawn]).
     */
    private val pageVisibility = PageVisibility { tabId, visible, change ->
        tabs.setVisible(tabId, visible)
        reportDrawn(tabId, visible, change)
    }
    /** Serial of the visual-state callbacks [placementAnswer] posts (a request id per ask). */
    private var shownSeq = 0L
    /**
     * Q1, the observable landing: `view.shown`'s answer – the chrome's stand-in for a page a
     * layout just brought back leaves on it, not on a clock of the chrome's ([PlacementAnswer]
     * has the rule). The ask follows the placement batch through the port, so the view is
     * already `VISIBLE` (or refused, [PrivateLock.refusesShow]) when it is read here; the frame
     * is the view's own, counted as [reportDrawn] counts `view.drawn`'s; the bound is that one's.
     */
    private val placementAnswer = PlacementAnswer(
        showing = { tabId -> tabs.get(tabId)?.visibility == View.VISIBLE },
        armFrame = { tabId, onFrame ->
            val view = tabs.get(tabId)
            if (view == null) {
                onFrame()
            } else {
                view.postVisualStateCallback(++shownSeq, object : WebView.VisualStateCallback() {
                    override fun onComplete(requestId: Long) {
                        // Flag-gated, the motion profile's (BridgeLatency.SHOWN): the frame the
                        // callback names, and the reply two frames on; 0 and nothing when off.
                        val drawnUs = BridgeLatency.stamp()
                        afterFrames(2) {
                            onFrame()
                            BridgeLatency.arrived(BridgeLatency.SHOWN, BridgeLatency.FRAME, drawnUs, "view.shown:$tabId")?.dispatched()
                        }
                    }
                })
            }
        },
        armDeadline = { tabId, onDeadline ->
            val deadline = Runnable {
                onDeadline()
                BridgeLatency.arrived(BridgeLatency.SHOWN, BridgeLatency.DEADLINE, BridgeLatency.stamp(), "view.shown:$tabId")?.dispatched()
            }
            main.postDelayed(deadline, PageVisibility.DRAWN_DEADLINE_MS)
            val disarm: () -> Unit = { main.removeCallbacks(deadline) }
            disarm
        }
    )
    /**
     * NTP-35, the second and third halves of #563's mitigation (1): the boot's served new tab page
     * is MADE, LOADED and PLACED after the FULLY DRAWN frame. The core tags the served tab's
     * `view.create` (`newTabPage`, `views.ts` – the tag follows the URL, so a restored `zen://newtab`
     * tab carries it on any chassis); on the tablet chassis alone ([MainActivity.largeScreen], the
     * conjunct the phone fails: its chrome draws its own page, and a tagged tab it restores is
     * made at once) the host admits that tab to the hold, and every `view.*` message of an
     * admitted tab – the create itself, its background and visibility, the page-controls ops, the
     * `loadHtml` that would parse the document and run its script, the layout's `setBounds` /
     * `setVisible` / `shown` – is kept in arrival order and re-dispatched once the frame after
     * `chrome.ready` is drawn ([BootPlacementHold] has the rule and the why;
     * [releaseBootHoldAfterReadyFrame] arms the frame). A `view.load` of a URL into the tab (an
     * intent's) or its `view.destroy` ends its hold at once (LEAVE / DROP). Every other tab, and
     * every tab once the gate is open, takes its path unchanged: the read is one set lookup by
     * tabId ([heldAtBoot]). The rule's default for a `view.*` it does not name (one added to the
     * `when` since, `view.imageThumbnail` say) is HOLD, while the gate is closed and for an
     * admitted tab alone – re-dispatched at the release; nothing is held once the gate is open.
     */
    private val bootHold = BootPlacementHold()
    private var bootHoldDeadline: Runnable? = null

    /**
     * Hold `op` for the boot's served tab (`onDrop` answers it instead if the tab is destroyed
     * first); the first hold arms the deadline a chrome that never draws its READY frame runs into.
     */
    private fun holdAtBoot(tabId: String, onDrop: () -> Unit = {}, op: () -> Unit) {
        if (!bootHold.hold(tabId, onDrop, op)) return
        val deadline = Runnable {
            bootHoldDeadline = null
            val applied = bootHold.release()
            Log.w(TAG, "boot hold: no FULLY DRAWN frame within ${BootPlacementHold.DEADLINE_MS} ms of the first held message; $applied ops applied")
        }
        bootHoldDeadline = deadline
        main.postDelayed(deadline, BootPlacementHold.DEADLINE_MS)
    }

    /**
     * A held message dispatched again at the release ([BootPlacementHold.release], or
     * [BootPlacementHold.leave]'s ops), wrapped as the bridge wraps every dispatch
     * ([JsBridge.Calls]): one that fails is logged and answered with the rejection the bridge
     * would have sent, and the held messages after it still run – the release's loop runs in a
     * posted Runnable, which an exception would leave with the rest unapplied and the process
     * down. One try around the call; nothing else on the path.
     */
    private fun dispatchHeld(method: String, args: JSONObject, reply: (Any?) -> Unit) {
        try {
            dispatch(method, args, reply)
        } catch (e: Exception) {
            Log.w(TAG, "boot hold: native $method failed at the release", e)
            reply(Rejection(e.message ?: e.javaClass.simpleName))
        }
    }

    /**
     * A `view.*` message of a tab the hold admitted, while the gate is closed: held in its order
     * (the rule's default; answers true, the message is dispatched again at the release), or the
     * tab's hold ended first – LEAVE for a load that makes it a page READY waits for, its held
     * messages dispatched now in their order; DROP for its destroy, the held messages answered
     * and forgotten – and false: the caller dispatches the message as any other. False for every
     * message of every other tab, at one set lookup.
     */
    private fun heldAtBoot(method: String, tabId: String?, args: JSONObject, reply: (Any?) -> Unit): Boolean {
        if (tabId == null || !method.startsWith("view.") || !bootHold.holds(tabId)) return false
        return when (bootHold.way(method, args.strOrNull("url"))) {
            BootPlacementHold.Way.HOLD -> {
                holdAtBoot(tabId, onDrop = { reply(null) }) { dispatchHeld(method, args, reply) }
                true
            }
            BootPlacementHold.Way.LEAVE -> {
                val applied = bootHold.leave(tabId)
                Log.i(StartupSplash.TAG, "boot hold: $method into the served tab before the FULLY DRAWN frame; its $applied held ops applied first")
                false
            }
            BootPlacementHold.Way.DROP -> {
                bootHold.drop(tabId)
                false
            }
        }
    }

    /**
     * `chrome.ready` heard: the gate opens with the frame after READY's – the chrome's visual-state
     * callback for the frame carrying the DOM as it stood at READY, the frame
     * [MainActivity.onChromeReady] marks (`frame`) and reports fully drawn from – and the held
     * messages are dispatched in their order on the main thread's next turn, so the activity's own
     * callback (the mark, `reportFullyDrawn`, the splash's lift) has run first. Every boot arms it,
     * held tab or none: a served tab the core makes between READY and its frame (a restored
     * session's) is admitted until the gate opens; the phone's boot holds nothing and opens.
     */
    private fun releaseBootHoldAfterReadyFrame() {
        if (bootHold.open) return
        chrome.postVisualStateCallback(BOOT_HOLD_FRAME, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                main.post {
                    bootHoldDeadline?.let { main.removeCallbacks(it) }
                    bootHoldDeadline = null
                    val applied = bootHold.release()
                    if (applied > 0) Log.i(StartupSplash.TAG, "boot hold: the served page made, loaded and placed after the FULLY DRAWN frame ($applied ops)")
                }
            }
        })
    }
    /** Last: it reads the tabs and fullscreen state above when it decides what back would do. */
    val back = PredictiveBack(activity, this, chrome = { chrome }, onLeave = { activity.moveTaskToBack(true) })
    val lifecycle = HostLifecycle()

    // --- what the pages report into (PageHost): all of it goes to the core in the chrome ------------

    override fun viewEvent(tabId: String, name: String, payload: Any?) {
        when (name) {
            "historyChanged" -> (payload as? JSONObject)?.let { navigation.listChanged(tabId, it) }
            "destroyed" -> navigation.forget(tabId)
        }
        chrome.viewEvent(tabId, name, payload)
    }
    /** A page's share call: its files to the cache first, their addresses on to the core (SH-14). */
    override fun preparePageMessage(message: JSONObject, then: (JSONObject) -> Unit) = share.spillPageShare(message, then)
    override fun navigationStateChanged(tabId: String, hostState: String?) = navigation.stateChanged(tabId, hostState)
    override fun viewBound(viewId: String, tabId: String) = navigation.forget(viewId)
    override fun hostEvent(name: String, payload: Any?) = chrome.hostEvent(name, payload)
    override fun onKey(tabId: String?, input: JSONObject) = chrome.onKey(tabId, input)
    override fun pullEvent(tabId: String, phase: String, payload: JSONObject?) = chrome.pullEvent(tabId, phase, payload)
    override fun historyNavEvent(tabId: String, phase: String, payload: JSONObject?) = chrome.historyNavEvent(tabId, phase, payload)
    /**
     * Read off the window's `systemGestures` insets as they arrive ([MainActivity.applyInsets]):
     * a left inset says the system takes the edges for its back gesture (Chrome's
     * `UiUtils.isGestureNavigationMode`); none says the three buttons are up.
     */
    override var threeButtonNavigation = false
        private set

    /** The window's insets changed: `systemGestureLeft` is the `systemGestures` inset on the left, device px. */
    fun navigationModeFromInsets(systemGestureLeft: Int) {
        threeButtonNavigation = systemGestureLeft == 0
    }
    override fun selectionMenu(tabId: String, text: String, reply: (String?) -> Unit) = chrome.selectionMenu(tabId, text, reply)
    override fun barScroll(tabId: String, phase: String, payload: JSONObject?) = chrome.barScroll(tabId, phase, payload)
    override fun progress(tabId: String, percent: Int) = chrome.viewEvent(tabId, "progress", json("progress" to percent / 100.0))
    override val underlay: View get() = chrome
    override fun backChanged() = back.refresh()
    override fun onPageTransitionEnded(transition: PageBackTransition) = back.onPageTransitionEnded(transition)

    /**
     * A hardware keyboard's Tab ran off one WebView's document ([FocusHandoff], A11Y-09). Into
     * the chrome: its WebView takes the keyboard the way Chromium's own Tab into a document
     * does – `needInitialFocus` on for the one `requestFocus()`, so Blink's initial focus lands
     * on the document's first tabbable *as a keyboard focus* (`FocusThroughTabTraversal`): that
     * is what makes the landing match `:focus-visible` and draw the ring; a focus placed by
     * script after a touch would not, since Blink counts a document's last user focus type and
     * keydowns, never a script's `focus()`. Then the `focus.fromPage` event (`lib/panes.ts`)
     * confirms the first control forward or moves to the last one backward – WebView has no
     * reverse traversal to offer, so a backward landing rests on the first control for the one
     * frame before the chrome moves it. Into the page: the core is asked (`focus.toPage`) – it
     * knows which tab is the active one – and answers with `view.focusEdge` for it
     * ([TabWebView.focusEdge]).
     */
    private fun onFocusLanding(landing: FocusHandoff.Landing) {
        val forward = landing == FocusHandoff.Landing.CHROME_FIRST || landing == FocusHandoff.Landing.PAGE_FIRST
        val direction = if (forward) "forward" else "backward"
        val toChrome = landing == FocusHandoff.Landing.CHROME_FIRST || landing == FocusHandoff.Landing.CHROME_LAST
        Log.d(TAG, "keyboard Tab $direction off the ${if (toChrome) "page: the chrome takes it" else "chrome: the active page takes it"}")
        if (toChrome) {
            chrome.settings.setNeedInitialFocus(true)
            chrome.requestFocus()
            chrome.settings.setNeedInitialFocus(false)
            chrome.hostEvent("focus.fromPage", json("direction" to direction))
        } else {
            chrome.hostEvent("focus.toPage", json("direction" to direction))
        }
    }

    // --- the shared renderer: gone (ERR-15), or not answering (ERR-16) -------------------------------

    /** The tabs whose pages are on screen right now: the ones a renderer exit is about. */
    private fun visibleTabIds(): List<String> = tabs.all().filter { it.visibility == View.VISIBLE }.map { it.tabId }

    /**
     * The lifecycle gate on a renderer exit: the activity's window is on screen (at least
     * STARTED). Stopped, the app is away and the exit is nobody's crash – the system reclaiming
     * a background renderer, the commonest exit – so the pages come back quietly; neither the
     * tabs' `View.VISIBLE` (which does not know the activity stopped) nor the renderer's priority
     * at exit (IMPORTANT under the default policy, WebView showing or not) can tell that.
     */
    private fun windowUp(): Boolean = activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    // --- memory pressure (OS-37) ------------------------------------------------------------------
    //
    // The one renderer every WebView shares – the chrome's (the UI and the core) and the pages' –
    // keeps the platform's default priority policy, IMPORTANT and not waived when no view shows:
    // at the app's own priority behind other apps, it dies only as the app would. Waiving it would
    // make the whole renderer the system's cheapest kill and every return after one a chrome
    // booting blank; Chrome's UI is native and outlives its renderers, ours is one. So the memory
    // this row gives back is the discards' (`WebView.destroy` of the sleeping pages), and OS-37's
    // "hidden renderers waived" is not applicable under WebView's one-renderer model (the
    // coordinator's ruling, round 2).

    /**
     * `ComponentCallbacks2.onTrimMemory` (MainActivity, the one hunk there): the trim graded with
     * the `MemoryInfo` reading beside it ([MemoryPressure.ofTrimWith]) and the core told
     * ([onMemoryPressure]); BACKGROUND, UI_HIDDEN and the levels the table does not know are not
     * pressure on their own – their arrival reads the device once, and the reading grades. The
     * back previews are the activity's own to drop, as before.
     */
    fun onTrimMemory(level: Int) {
        memoryPressure.onTrim(level)
    }

    /**
     * Memory pressure graded (a trim, or the poll's reading): the core sleeps the hidden pages
     * shown longest ago at the level's share (`Tabs.unloadForMemoryPressure`, never the page in
     * front, one playing or capturing, one with a form in progress, one shown in the last
     * minute) – a few at a time while the window is up, in one pass while it is away (`background`:
     * nothing draws, and the hidden chrome's timers run throttled) – and a restored tab's picture
     * still up is a bitmap the page beneath will replace anyway.
     */
    private fun onMemoryPressure(level: MemoryPressure.Level, why: String) {
        val background = !windowUp()
        Log.i(TAG, "memory pressure ${level.wire}${if (background) ", window away" else ""} ($why)")
        chrome.hostEvent("memoryPressure", json("level" to level.wire, "background" to background))
        restoredPictures.releaseAll("memory pressure")
        // A page view built ahead of a wake is memory spent on a guess: given back first.
        if (tabs.dropSpare()) Log.d(TAG, "spare page view dropped under memory pressure")
    }

    override fun rendererGone(tab: TabWebView, didCrash: Boolean, priorityAtExit: Int): JSONObject? {
        val exit = rendererExits.gone(didCrash, priorityAtExit, windowUp(), visibleTabIds())
        if (exit != null) Log.w(TAG, "renderer exit: $exit (first report from ${tab.tabId})")
        // Whatever the prompt was about is over with the renderer.
        endUnresponsivePrompt()
        // So is a picture-in-picture window showing the page (Chrome's CRASH).
        media.onRendererGone(tab.tabId)
        return rendererExits.peek(tab.tabId)?.let { json("reason" to it.reason, "repeat" to it.repeat) }
    }

    // A new document in the tab, or the tab going: a picture-in-picture window showing it ends (MOT-30, MediaSessions.kt).
    override fun documentStarted(tab: TabWebView) = media.onDocumentStarted(tab.tabId)
    override fun tabRemoved(tab: TabWebView) = media.onTabRemoved(tab.tabId)
    // A page view over the chrome in the small window, or back: the chrome's tree follows ([readChrome]).
    override fun windowFillChanged(tabId: String?) = readChrome()

    override fun watchRenderer(view: WebView) {
        val client = rendererClient ?: return
        runCatching { WebViewCompat.setWebViewRenderProcessClient(view, client) }
            .onFailure { Log.w(TAG, "no renderer client on this WebView: ${it.javaClass.simpleName}") }
    }

    /**
     * The renderer left an input or a navigation unanswered for the platform's delay: the prompt
     * (ERR-16 / OS-36), once, for the page in front – the one the user was working, whichever
     * WebView reported first – while the window is up to show it; the callbacks keep coming
     * while the renderer stays hung, so one missed here is asked again.
     */
    private fun onRendererUnresponsive(view: WebView) {
        if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        if (unresponsive.unresponsive() != UnresponsivePolicy.Action.SHOW) return
        val front = tabs.all().firstOrNull { it.visibility == View.VISIBLE }
        val site = UnresponsiveSite.of(front?.url)
        Log.w(TAG, "renderer unresponsive (reported by ${tabs.tabIdOf(view) ?: "the chrome"}); asking about $site")
        val prompt = UnresponsivePrompt(activity, themeDark, site, front?.favicon,
            onWait = {
                unresponsivePrompt = null
                unresponsive.waited()
            },
            onExit = {
                unresponsivePrompt = null
                unresponsive.ended()
                exitHungPage()
            })
        unresponsivePrompt = prompt
        prompt.show()
    }

    private fun onRendererResponsive() {
        if (unresponsive.responsive() == UnresponsivePolicy.Action.DISMISS) {
            Log.i(TAG, "renderer responsive again; the prompt goes")
            unresponsivePrompt?.dismiss()
            unresponsivePrompt = null
        }
    }

    /** The prompt, if up, without an answer: the renderer went, or the chrome is being rebuilt. */
    private fun endUnresponsivePrompt() {
        unresponsive.ended()
        unresponsivePrompt?.dismiss()
        unresponsivePrompt = null
    }

    /**
     * Exit page: the renderer is ended, as Chrome ends a hung page's, with the pages on screen
     * recorded as ended for not responding – the rebooted core shows each the crash page's
     * `hung` variant with Reload – and the chrome is rebuilt around a fresh renderer.
     */
    private fun exitHungPage() {
        Log.w(TAG, "exit page: ending the hung renderer")
        endRenderer(RendererExits.Exit.HUNG)
    }

    /** End the renderer with the pages on screen recorded as gone the way `exit` says (Exit page: [RendererExits.Exit.HUNG]). */
    private fun endRenderer(exit: RendererExits.Exit) {
        rendererExits.ending(exit, visibleTabIds())
        terminateRenderer(chrome)
    }

    /**
     * The demo harness's hook ([DebugHooks]; the plan's `zen.debug.endRenderer`): end the shared
     * renderer with the pages on screen recorded as gone the way `exit` says – as
     * [RendererExits.Exit.CRASH] for the crash page, since a WebView has no `chrome://crash` and
     * `WebViewRenderProcess.terminate()` alone reads as the system's kill (the memory page).
     * Debuggable builds alone act (`BuildConfig.DEBUG`, decided as the boot payload's
     * `holdBackgroundWork` is); the answer says whether it did. A Kotlin method for the
     * instrumentation in the app's process: not a bridge method, not on any `window`.
     */
    fun debugEndRenderer(exit: RendererExits.Exit): Boolean {
        if (!DebugHooks.enabled(BuildConfig.DEBUG)) {
            Log.w(TAG, "debugEndRenderer: not a debuggable build; nothing done")
            return false
        }
        Log.w(TAG, "debugEndRenderer: ending the renderer as $exit")
        endRenderer(exit)
        return true
    }

    /** The tab whose next `view.loadHtml` waits, and for how long ([debugHoldLoadHtml]); null when none. Main thread. */
    private var heldLoadHtml: Pair<String, Long>? = null

    /**
     * The demo harness's hook ([DebugHooks]): the next `view.loadHtml` for `tabId` – the crash
     * page's document, after [debugEndRenderer] and the rebuild – starts `delayMs` late, so a
     * load the core set up ahead of it (the page's own, its fallback for a list not restored)
     * commits first for certain: the order the crash page's mark has to survive
     * (`crashPagePending`, `src/core/tabs.ts`), forced rather than left to the race. Debuggable
     * builds alone act; the answer says whether it did. In-process, like [debugEndRenderer].
     */
    fun debugHoldLoadHtml(tabId: String, delayMs: Long): Boolean {
        if (!DebugHooks.enabled(BuildConfig.DEBUG)) {
            Log.w(TAG, "debugHoldLoadHtml: not a debuggable build; nothing done")
            return false
        }
        heldLoadHtml = tabId to delayMs
        return true
    }

    /** The hold on `tabId`'s next `view.loadHtml`, taken (it holds one load), or null. */
    private fun debugLoadHtmlHold(tabId: String): Long? {
        val held = heldLoadHtml ?: return null
        if (held.first != tabId) return null
        heldLoadHtml = null
        return held.second
    }

    /**
     * The word recorded for `tabId`'s page as the rebooted core loads it again: its `crashed`
     * event, after the load the core set up, so the crash page it answers with supersedes that
     * load (over the restored list, whose entries the page keeps).
     */
    private fun deliverRendererExit(tabId: String) {
        val report = rendererExits.take(tabId) ?: return
        Log.w(TAG, "the page of $tabId comes back as the crash page (${report.reason}${if (report.repeat) ", again within the minute" else ""})")
        viewEvent(tabId, "crashed", json("reason" to report.reason, "repeat" to report.repeat))
    }

    // ---------------------------------------------------------------------------------------------
    // Dispatch
    // ---------------------------------------------------------------------------------------------

    /** Synchronous methods (bridge thread!). Only cheap, thread-safe work belongs here. */
    fun dispatchSync(method: String, args: JSONObject): Any? = when (method) {
        "boot" -> {
            BootMarks.mark("boot")
            // The core's documents: the small ones inline, the big ones listed for the chrome to
            // fetch through the document handler (`BootHandoff.kt`, `src/android/handoff.ts`).
            val documents = storage.bootDocuments(BootHandoff.BOOT_INLINE_LIMIT)
            json(
                "version" to BuildConfig.VERSION_NAME,
                // The OS release decides a few capabilities (the clipboard chip, the share sheet's row).
                "sdkInt" to Build.VERSION.SDK_INT,
                "signer" to Updates.signerSha256(activity),
                // The applicationId; a release whose APK carries another one installs as a new app.
                "packageName" to activity.packageName,
                // Multi-profile WebView: what makes a private tab private (and containers separate).
                "profiles" to Profiles.supported,
                "appIcon" to launcherIcon.current(),
                "files" to documents.files,
                "deferred" to documents.deferred,
                "downloadsDir" to (Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)?.absolutePath ?: ""),
                // Where the extension store installs; its presence turns the extensions capability on.
                "extensionsRoot" to extStore.root.absolutePath,
                // Whether content scripts get real isolated worlds (decided once, when the runtime was built).
                "isolatedWorlds" to extensions.isolatedWorlds,
                "insets" to activity.currentInsets(),
                // A foldable's pose as last seen (`Posture.kt`); changes follow as `posture` host events.
                "posture" to activity.currentPosture(),
                "fullscreen" to immersive,
                "environment" to activity.environment(),
                "pinShortcuts" to shortcuts.supported,
                // A speech recogniser on the device: the mic buttons show (voice search, OMN-19).
                "voiceSearch" to voice.available,
                // A back camera on the device: the camera buttons show (QR scanning, OMN-22).
                "qrScan" to qrScan.available,
                // A speech engine on the device: Listen to this page and Read aloud show (A11Y-06).
                "readAloud" to readAloud.available,
                // This host answers `view.printPdf` (`PdfPrint.kt`): the PDF viewer's Print row shows (CT-44).
                "pdfPrint" to true,
                // TalkBack (or another service) explores by touch: the bar does not hide on scroll.
                "touchExploration" to touchExploration,
                // The same flag with the font scale, the menu's list variant's state (A11Y-04);
                // changes follow as `accessibility` host events.
                "accessibility" to accessibilityState(),
                // The device's connectivity at boot; changes follow as `connectivity` host events.
                "online" to connectivity.online,
                // What sync calls this device until the user renames it (Chrome names a phone by its model).
                "deviceModel" to Build.MODEL,
                // The device's country (network, SIM, then the locale; `DeviceRegion.kt`): what the
                // EEA's search-engine choice screen is gated on (OMN-26). A debuggable build reads
                // `debug.zenium.region` first. Null when the device names none.
                "region" to DeviceRegion.read(activity, BuildConfig.DEBUG),
                // A screen lock (or biometric) the device can verify the user with: the "Lock
                // private tabs when you leave Zenium" switch is enabled (`PrivateLock`); the lock
                // itself is never on at boot (it lives in memory).
                "screenLock" to reauth.available(),
                // The demo harness's hold on the startup sweeps (`BackgroundWorkHold`): the launch
                // intent's extra, honoured by debuggable builds alone; false in every normal run.
                "holdBackgroundWork" to BackgroundWorkHold.requested(
                    activity.intent?.getBooleanExtra(BackgroundWorkHold.EXTRA_HOLD, false) == true,
                    BuildConfig.DEBUG
                ),
                // The search widget's or a launcher shortcut's landing state on a cold start
                // (`Landing.kt`, WID-07): the launch intent's extra, stashed by
                // `MainActivity.handleIntent` through `chrome.land`; the boot applies it in its
                // own run, before the chrome's first frame (`boot.ts`). Null in every other start.
                "landing" to chrome.takeLanding()
            )
        }
        // Answers `true` once the file is replaced; a failure throws, which the bridge reports as
        // no answer, and the chrome keeps its mirror as it was (`AndroidStoreIO.writeSync`).
        "storage.writeSync" -> {
            storage.writeSync(args.str("name"), args.str("text"), args.bool("backup"))
            true
        }
        // Documents outside the boot payload (the rule-set files under blocking/, the extension
        // storage under ext-storage/), and a boot document the core reads before its fetched file
        // has arrived: the text whole up to Storage.INLINE_READ_BYTES, a bigger one as { token } to
        // be read in pieces (storage.readChunk until null), one piece on the Java heap at a time.
        "storage.read" -> storage.readOrBegin(args.str("name"), Storage.INLINE_READ_BYTES)
        "storage.exists" -> storage.exists(args.str("name"))
        "storage.readChunk" -> storage.readChunk(args.num("token").toLong(), args.num("maxChars").toInt())
        "storage.readEnd" -> {
            storage.endRead(args.num("token").toLong())
            null
        }
        // The last-chance write of a large document, in pieces on this thread (true: the piece landed).
        "storage.writeBegin" -> storage.beginWrite(args.str("name"), args.bool("backup")) ?: throw IllegalArgumentException("cannot write ${args.str("name")}")
        "storage.writeChunk" -> storage.writeChunk(args.num("token").toLong(), args.str("text")).takeIf { it } ?: throw IllegalStateException("no write ${args.num("token").toLong()}")
        "storage.writeEnd" -> storage.endWrite(args.num("token").toLong()).takeIf { it } ?: throw IllegalStateException("write ${args.num("token").toLong()} did not land")
        "storage.writeAbort" -> {
            storage.abortWrite(args.num("token").toLong())
            null
        }
        // The tab's back/forward stack, from the last `historyChanged` its view pushed (the
        // core reads it synchronously when it remembers a tab's navigation and for the back
        // list); `{ entries: [], index: -1 }` for a tab without a view.
        "view.navigationEntries" -> navigation.entries(args.str("tabId"))
        // The opaque state behind that stack (the string itself; null when there is none: a
        // private tab, no list, over the cap), from the mirror the view refreshes with each push.
        "view.navigationHostState" -> navigation.hostState(args.str("tabId"))
        // zen://version's rows (SET-66), asked when the page is opened – never at boot: Chrome's
        // chrome://version facts as this host knows them, laid out by `src/android/versionFacts.ts`.
        "app.versionFacts" -> versionFacts()
        else -> throw IllegalArgumentException("Unknown sync method: $method")
    }

    /**
     * The facts of zen://version – cheap reads, all of them (the bridge thread): the APK's
     * version and code, the build's kind, the process's bitness, `Build.*` for Chrome's OS row,
     * the WebView package, the tab's user agent (the WebView's default in Chrome's shape,
     * `UserAgent.normalize`), the APK and the profile directory. What cannot be read is null.
     */
    private fun versionFacts(): JSONObject {
        val webView = runCatching { WebViewCompat.getCurrentWebViewPackage(activity) }.getOrNull()
        return json(
            "version" to BuildConfig.VERSION_NAME,
            "versionCode" to BuildConfig.VERSION_CODE,
            "debug" to BuildConfig.DEBUG,
            "targetSdk" to activity.applicationInfo.targetSdkVersion,
            "is64Bit" to android.os.Process.is64Bit(),
            "release" to Build.VERSION.RELEASE,
            "sdkInt" to Build.VERSION.SDK_INT,
            "codename" to Build.VERSION.CODENAME,
            "model" to Build.MODEL,
            "buildId" to Build.ID,
            "webViewPackage" to webView?.packageName,
            "webViewVersion" to webView?.versionName,
            "userAgent" to runCatching { UserAgent.normalize(WebSettings.getDefaultUserAgent(activity)) }.getOrNull(),
            "apkPath" to activity.applicationInfo.sourceDir,
            "profilePath" to storage.root.absolutePath
        )
    }

    /**
     * The storage calls (`JsBridge.STORAGE_CALLS`), which the bridge dispatches ON THE STORAGE
     * THREAD: it hands them over as the raw string and parses them there, off the thread the
     * chrome's JS waits on (`JsBridge.Calls`; the overview's fold on thirty tabs, #349: the
     * `state.json` write's bridge call was 143 ms of the frame). Every branch touches nothing of
     * the host but [storage] – whose one executor is the thread the bridge runs this on, so a
     * write queued from here lands behind every storage call parsed before it, in the order the
     * chrome sent them – and [main], for the reply; it runs on whichever thread calls it. Call
     * `reply` exactly once, on the main thread.
     */
    fun dispatchStorage(method: String, args: JSONObject, reply: (Any?) -> Unit) {
        when (method) {
            // A write that failed rejects the call: the chrome must not remember it as made.
            "storage.write" -> storage.write(args.str("name"), args.str("text"), args.bool("backup")) { failure ->
                main.post { reply(if (failure == null) null else Rejection(failure.message ?: failure.javaClass.simpleName)) }
            }
            "storage.remove" -> storage.remove(args.str("name")) { failure ->
                main.post { reply(if (failure == null) null else Rejection(failure.message ?: failure.javaClass.simpleName)) }
            }
            // A large document in pieces, each landing on the storage thread before the next is sent.
            "storage.writeBegin" -> {
                val name = args.str("name")
                val backup = args.bool("backup")
                storage.execute { val token = storage.beginWrite(name, backup); main.post { reply(token ?: Rejection("cannot write $name")) } }
            }
            "storage.writeChunk" -> {
                val token = args.num("token").toLong()
                val text = args.str("text")
                storage.execute { val ok = storage.writeChunk(token, text); main.post { reply(if (ok) true else Rejection("no write $token")) } }
            }
            "storage.writeEnd" -> {
                val token = args.num("token").toLong()
                storage.execute { val ok = storage.endWrite(token); main.post { reply(if (ok) true else Rejection("write $token did not land")) } }
            }
            "storage.writeAbort" -> {
                val token = args.num("token").toLong()
                storage.execute { storage.abortWrite(token); main.post { reply(null) } }
            }
            else -> throw IllegalArgumentException("Not a storage call: $method")
        }
    }

    /** Asynchronous methods (main thread). Call `reply` exactly once. */
    fun dispatch(method: String, args: JSONObject, reply: (Any?) -> Unit) {
        val tabId = args.strOrNull("tabId")
        // The boot's served new tab page (NTP-35): its tab's messages wait for the FULLY DRAWN frame.
        if (heldAtBoot(method, tabId, args, reply)) return
        val tab = tabId?.let { tabs.get(it) }
        when (method) {
            // The storage calls come through `dispatchStorage` on the storage thread ([JsBridge.Calls]);
            // one sent another way (a one-way `post`, say) still lands there, from here.
            in JsBridge.STORAGE_CALLS -> dispatchStorage(method, args, reply)

            // --- request blocking (the BlockingHost contract and diagnostics) ----------------------
            "blocking.bundled" -> reply(blocking.bundledLists())
            "blocking.install" -> blocking.installBundled(args.obj("set"), args.str("file")) { main.post { reply(it) } }
            "blocking.stats" -> reply(blocking.stats())

            // --- privacy (the PrivacyHost contract) ----------------------------------------------
            "privacy.apply" -> {
                privacy.apply(args.obj("flags"))
                for (view in tabs.all()) view.applyPrivacy()
                reply(null)
            }
            "privacy.bundledFeed" -> reply(privacy.bundledFeed(args.str("id")))
            // The tables' word on a URL for the core (a download's verdict: `PrivacyHost.lookupSafeBrowsing`),
            // under the guard's own switch and bypasses, as the request engine would answer; null for
            // nothing listed. Not a navigation: it never waits for the first load.
            "privacy.lookup" -> reply(privacy.unsafe(args.str("url"), navigation = false)?.toJson())

            // --- page fonts (the PageFontsHost contract, CT-25) ---------------------------------
            "fonts.apply" -> { setPageFonts(PageFonts.fromJson(args)); reply(null) }

            // --- tab card thumbnails (the ThumbnailHost contract; `Thumbnails.kt` is the file layer) ---
            "thumbnail.configure" -> { thumbnails.width = args.num("width").toInt(); reply(null) }
            // A read per card the chrome shows (it keeps a few in flight at a time), off the main
            // thread; the file's bytes go over as a data URL with their size, so the chrome can
            // count them against its budget. Nothing for a picture of another page than the tab's.
            "thumbnail.load" -> io.execute {
                val picture = thumbnails.loadPicture(args.str("tabId"), args.str("url"))
                main.post { reply(picture?.let { json("data" to it.dataUrl, "width" to it.width, "height" to it.height) }) }
            }
            // Drops and the sweep queue behind the writes on the pictures' own thread: a drop the
            // chrome sends on a navigation lands after the save of the page before it – and, with
            // the URL the tab left, spares a save of the page after it that got in first. The
            // tab's last picture no longer stands either way: its next hide takes one.
            "thumbnail.drop" -> {
                val tabId = args.str("tabId")
                val left = args.strOrNull("url")
                thumbnails.stale(tabId)
                thumbnails.disk.execute { thumbnails.drop(tabId, left) }
                reply(null)
            }
            "thumbnail.sweep" -> {
                val keep = args.arr("keep").let { ids -> (0 until ids.length()).mapTo(HashSet()) { ids.optString(it) } }
                thumbnails.disk.execute { thumbnails.sweep(keep) }
                reply(null)
            }

            // --- views -----------------------------------------------------------------------
            // The tab the core makes for the served new tab page at boot (`newTabPage`, its tag on
            // the create; NTP-35): on the tablet chassis it is admitted to the boot hold, so this
            // create and every message of the tab's after it wait for the FULLY DRAWN frame
            // ([heldAtBoot]). The tag follows the URL (`views.ts`), not the chassis: on a phone-class
            // screen – the phone's fresh boot sends none (its chrome draws its own page); a restored
            // `zen://newtab` tab's would carry one – `largeScreen()` is false and the tab is made at
            // once, as is a tab made once the gate is open, or one that left the hold.
            "view.create" -> {
                val id = args.str("tabId")
                if (args.optBoolean("newTabPage") && activity.largeScreen() && bootHold.admit(id)) {
                    holdAtBoot(id, onDrop = { reply(null) }) { dispatchHeld(method, args, reply) }
                    return
                }
                tabs.create(id, args.str("containerId", Profiles.DEFAULT_CONTAINER))
                reply(null)
            }
            "view.destroy" -> {
                val tabId = args.str("tabId")
                tabs.destroy(tabId)
                // The page went with its view, and any capture it held or was granted with the
                // page: its card comes down now, not at the confirm window's end (NOT-13).
                capture.ended(tabId)
                // A view the lock held hidden is gone with its tab: the guard follows what is left.
                if (privateLock.forget(tabId)) refreshGuard()
                reply(null)
            }
            "view.bind" -> { tabs.bind(args.str("viewId"), args.str("tabId")); reply(null) }
            // A load the rebooted core sets up for a page whose renderer went with it in front
            // (`deliverRendererExit`): the crash page's word follows the reply and supersedes it.
            "view.load" -> {
                val url = args.str("url")
                // The core's content-settings answer for the destination rides with the load
                // (`rules`; absent before its rules service started): the view sets the page's
                // WebSettings and document-start guards from it, not from the pushed document.
                tab?.presetResolvedRules(url, args.optJSONObject("rules"))
                tab?.loadUrl(url)
                reply(null)
                if (tab != null) {
                    // At boot, the restored tab's last picture over the blank page until it paints.
                    restoredPictures.offer(tab, url)
                    deliverRendererExit(tab.tabId)
                }
            }
            "view.loadHtml" -> {
                val hold = tab?.let { debugLoadHtmlHold(it.tabId) }
                if (tab != null && hold != null) {
                    Log.w(TAG, "debugHoldLoadHtml: the document of ${tab.tabId} starts in $hold ms")
                    postDelayed(hold) {
                        tabs.get(tab.tabId)?.loadHtml(args.str("url"), args.str("html"), args.strOrNull("baseUrl"), args.optJSONObject("document")?.let(PdfViewer::documentOf))
                    }
                } else {
                    tab?.loadHtml(args.str("url"), args.str("html"), args.strOrNull("baseUrl"), args.optJSONObject("document")?.let(PdfViewer::documentOf))
                }
                reply(null)
                if (tab != null) deliverRendererExit(tab.tabId)
            }
            "view.back" -> { if (tab?.canGoBack() == true) tab.goBack(); reply(null) }
            "view.forward" -> { if (tab?.canGoForward() == true) tab.goForward(); reply(null) }
            // --- the back/forward stack (NavigationState.kt; the core uses the sync forms in dispatchSync) ---
            "view.navigationEntries" -> reply(tab?.navigationEntries() ?: NavigationState.emptySnapshot())
            "view.navigationHostState" -> reply(tab?.hostState())
            "view.goToIndex" -> { tab?.goToIndex(args.optInt("index", -1)); reply(null) }
            // `{ restored: false }` leaves the load to the core (one path for every fallback, the
            // internal pages' document included): a `loadUrl` here would load the page twice.
            "view.restoreNavigation" -> {
                // A page that comes back as the crash page (`deliverRendererExit` below) gets no
                // list restored under it: `restoreState` starts loading the list's current entry,
                // which can commit ahead of the crash page and pass for a load of the page's own.
                // The crash page stands alone in the view, as after a first crash; the entries
                // stay the core's.
                val hostState = if (tab != null && rendererExits.willTake(tab.tabId)) {
                    Log.i(TAG, "the list of ${tab.tabId} is not restored: its page comes back as the crash page")
                    null
                } else args.strOrNull("hostState")
                val entries = args.arr("entries")
                val index = args.optInt("index", -1)
                val restored = tab?.restoreNavigation(entries, index, hostState) ?: false
                reply(json("restored" to restored))
                // A restored list is loading its current entry; a refused one has the core load
                // it next. Either way the crash page's word, when there is one, comes after.
                if (tab != null) {
                    // The session's tabs come back this way at boot (their lists kept), and a
                    // sleeping tab shown again at any time (OS-37): the tab's last picture over
                    // the entry the list is loading, as at `view.load` for a boot tab without a list.
                    if (restored) NavigationState.currentUrl(entries, index)?.let { restoredPictures.offer(tab, it, restoredList = true) }
                    deliverRendererExit(tab.tabId)
                }
            }
            "view.reload" -> {
                // The reloaded page's answer comes along too (`url`, `rules`): the reload's
                // document reads what the core resolves now, an extension's rule included.
                args.strOrNull("url")?.let { tab?.presetResolvedRules(it, args.optJSONObject("rules")) }
                if (args.bool("ignoreCache")) tab?.clearCache(false)
                tab?.reload()
                reply(null)
            }
            // The core's answer to a view's `resolveRules` question (TabWebView.onRulesResolved):
            // `rules` is every row's word for `url`'s site, or null when the core could not tell
            // (its rules service not started) – the view then reads the pushed document.
            "view.rulesResolved" -> {
                tab?.onRulesResolved(args.optInt("token"), args.str("url"), args.optJSONObject("rules"))
                reply(null)
            }
            "view.stop" -> { tab?.stopLoading(); reply(null) }
            // --- the page's beforeunload (PUI-28; `TabWebView.confirmUnload`) ---
            // Whether the page may be unloaded (the core's `TabView.confirmUnload`, before a tab
            // close or the app's exit): true once its `beforeunload` handlers let it go or an
            // objection was overruled (a close path never asks on a touch host, §9.23; the close is
            // undoable). A view already gone may go.
            "view.confirmUnload" -> if (tab == null) reply(true) else tab.confirmUnload { leave -> reply(leave) }
            "view.setMuted" -> { tab?.setMuted(args.bool("muted")); reply(null) }
            "view.setZoom" -> { tab?.setZoom(args.num("factor", 1.0)); reply(null) }
            "view.setDesktopMode" -> { tab?.setDesktopMode(args.bool("on")); reply(null) }
            "view.setDarkening" -> { tab?.setDarkening(args.bool("on")); reply(null) }
            // The agent's word on driving the page while the layout hides it (OS-40; `TabWebView.agentDriven`).
            "view.setAgentDriven" -> { tab?.agentDriven = args.bool("driven"); reply(null) }
            // The agent's dialog policy for the tab, resolved by the core, or null when none
            // covers it (`TabWebView.dialogPolicy`, `DialogPolicyAnswer.parse`): a hidden
            // agent-driven page's dialogs are answered from it at once and reported.
            "view.setDialogPolicy" -> {
                tab?.dialogPolicy = DialogPolicyAnswer.parse(args.optJSONObject("policy"))
                reply(null)
            }
            // The image-search upload (CT-32): an urlencoded body through `postUrl`, a multipart
            // one as the self-submitting form document the core built (`ImagePostNavigation`).
            "view.post" -> {
                val url = args.str("url")
                tab?.presetResolvedRules(url, args.optJSONObject("rules"))
                tab?.postForImageSearch(url, args.optString("body", null), args.optString("html", null))
                reply(null)
            }
            "view.setPageRules" -> { setPageRules(args); reply(null) }
            "view.setContentRules" -> { setContentRules(args); reply(null) }
            "view.find" -> { tab?.find(args.str("text"), args.bool("forward", true), args.bool("newSession", true)); reply(null) }
            "view.stopFind" -> { tab?.stopFind(); reply(null) }
            "view.eval" -> {
                if (tab == null) reply(null)
                else tab.evaluate(args.str("code")) { result ->
                    // JSON text of the value; a thrown/rejected error rejects the bridge call,
                    // which is what the core expects from Electron's executeJavaScript.
                    val error = result?.let { r -> runCatching { JSONObject(r).strOrNull("__zenError") }.getOrNull() }
                    if (error != null) reply(Rejection(error)) else reply(RawJson(result ?: "null"))
                }
            }
            // The image search's thumbnail from the frame that holds the image (the frame-owner
            // protocol, ImageOwner): the ImageFetchResult's JSON text, `unsupported` at once on
            // the legacy bridge; a view already gone answers null, as `view.eval` does.
            "view.imageThumbnail" ->
                if (tab == null) reply(null)
                else tab.imageThumbnail(
                    args.str("src"), args.obj("bounds"), args.num("quality", 0.4), args.num("maxBytes", 20_971_520.0).toLong()
                ) { reply(RawJson(it)) }
            "view.input" -> if (tab == null) reply(null) else tab.sendAgentInput(args.obj("event")) { reply(null) }
            "view.setFlags" -> { tab?.setFlags(args.obj("flags")); reply(null) }
            "view.setZap" -> { tab?.setZap(args.bool("on")); reply(null) }
            "view.forms" -> {
                val command = args.obj("command")
                // The on/off configuration is the same for every page: remember it for the next document.
                if (command.str("type") == "config") formsEnabled = command.bool("enabled", true)
                tab?.sendForms(command)
                reply(null)
            }
            "view.setPopupsAllowed" -> { tab?.setPopupsAllowed(args.bool("allowed")); reply(null) }
            // An AI agent's native prompts (AgentPrompts.kt): while on, the page's file choosers
            // and the view's client-certificate requests are held for the core's answer.
            "view.interceptAgentPrompts" -> { tab?.setInterceptAgentPrompts(args.bool("on")); reply(null) }
            "view.fileChooserAnswer" -> { tab?.answerFileChooser(args.str("requestId"), args); reply(null) }
            "view.postMessage" -> { tab?.postToPage(args.obj("message").toString()); reply(null) }
            "view.setBackground" -> {
                tab?.setBackgroundColor(parseColor(args.str("color", "#ffffff")))
                reply(null)
            }
            "view.focus" -> { tab?.requestFocus(); reply(null) }
            "view.focusEdge" -> { tab?.focusEdge(args.str("edge", "first")); reply(null) }
            "view.setBounds" -> { tabs.setBounds(args.str("tabId"), args.obj("rect")); reply(null) }
            "view.setRadius" -> { tabs.setRadius(args.str("tabId"), args.num("radius")); reply(null) }
            "view.setPullOffset" -> { tab?.setPullOffset(args.num("offset")); reply(null) }
            // The page-edge band's seat for a document under it (`lib/band/androidHost.ts`): the
            // view laid out that much lower and shorter at rest, the offset less it translated.
            "view.setBandSeat" -> { tabs.setBandSeat(args.str("tabId"), args.num("seat")); reply(null) }
            "view.setCover" -> { tabs.setCover(args.str("tabId"), args.obj("cover")); reply(null) }
            "view.setVisible" -> { setTabVisible(args.str("tabId"), args.bool("visible"), args.bool("switched")); reply(null) }
            // Q1: asked after the placement batch; answered from the view's drawn frame ([PlacementAnswer]).
            "view.shown" -> placementAnswer.answer(args.str("tabId")) { shown -> reply(shown) }
            "view.bringToFront" -> { tabs.bringToFront(args.str("tabId")); reply(null) }
            // `saveAs`: the menu's Save Link As… / Save Image As… – that one download asks where it
            // goes, whatever the setting (HB-40; `Downloads.bind`).
            "view.download" -> {
                if (tab != null) downloads.start(args.str("url"), tab.settings.userAgentString, null, null, -1, tab.tabId, saveAs = args.bool("saveAs"))
                reply(null)
            }
            "view.print" -> { tab?.let(::print); reply(null) }
            // The PDF viewer's Print (CT-44): the document's bytes to the system print dialog
            // (`PdfPrint.kt`); true once the dialog has the job, false for a job the verb refuses.
            "view.printPdf" -> reply(PdfPrint.parse(args)?.let { job -> PdfPrint.print(activity, job, io) { main.post(it) } } == true)
            "view.savePage" -> if (tab == null) reply(null) else savePage(tab, args.str("name"), reply)
            "view.snapshot" -> if (tab == null) reply(null) else tab.snapshot(reply)
            "view.screenshot" -> if (tab == null) reply(null) else tab.screenshot(args.bool("fullPage")) { png -> saveToDownloads(args.str("name"), "image/png", png, reply) }
            "view.capture" -> if (tab == null) reply(null) else tab.capture(args.str("mode", "viewport"), args.optJSONObject("region"), args.str("format", "jpeg"), args.optInt("quality", -1), reply)
            // The chrome's capture overlay maps its drag rectangle with this (`shared/capture.ts`).
            "view.viewport" -> if (tab == null) reply(null) else tab.viewport(reply)
            "view.certificate" -> reply(tab?.certificateInfo())

            // --- site information (cookies and storage of a site, per container) -------------------
            "site.cookies" -> reply(siteData.cookies(args.str("containerId", Profiles.DEFAULT_CONTAINER), args.str("url")))
            "site.storage" -> siteData.storage(args.str("containerId", Profiles.DEFAULT_CONTAINER), args.str("site"), reply)
            "site.clearCookies" -> siteData.clearCookies(args.str("containerId", Profiles.DEFAULT_CONTAINER), args.str("url"), reply)
            "site.cookieInfo" -> siteData.cookieInfo(args.str("containerId", Profiles.DEFAULT_CONTAINER), args.arr("hosts"), reply)
            "site.setCookies" -> siteData.setCookies(args.str("containerId", Profiles.DEFAULT_CONTAINER), args.arr("cookies"), reply)
            "site.clearStorage" -> siteData.clearStorage(
                args.str("containerId", Profiles.DEFAULT_CONTAINER), args.str("site"), args.arr("origins"), reply
            )
            "site.listOrigins" -> siteData.listOrigins(args.str("containerId", Profiles.DEFAULT_CONTAINER), args.arr("probe"), reply)

            // --- chrome / window / app -----------------------------------------------------------
            "chrome.focus" -> { chrome.requestFocus(); reply(null) }
            "chrome.showKeyboard" -> {
                chrome.requestFocus()
                val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
                imm.showSoftInput(chrome, InputMethodManager.SHOW_IMPLICIT)
                reply(null)
            }
            "chrome.hideKeyboard" -> {
                val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
                imm.hideSoftInputFromWindow(chrome.windowToken, 0)
                reply(null)
            }
            "chrome.haptic" -> { haptic(args.str("kind")); reply(null) }
            // The chrome's first real frame (boot.ts `ChromeReady`): the splash lifts and the launch's mark is set (OS-26, OS-27).
            "chrome.ready" -> {
                activity.onChromeReady()
                reply(null)
                // The core is up: the memory poll starts (OS-37) – after the READY mark, a
                // service lookup and a post; nothing the frame mark waits for (the P0 pair in
                // the PR body).
                coreUp = true
                if (windowUp()) memoryPressure.start()
                // The served page's held tab lands after the FULLY DRAWN frame (NTP-35).
                releaseBootHoldAfterReadyFrame()
            }
            "chrome.setTheme" -> { applyTheme(args.bool("dark"), args.str("scheme", "system"), args.str("background"), args.str("scrim"), args.str("accent"), args.str("onAccent")); reply(null) }
            // The chrome asks for the bridge's asynchronous channel once its boot is answered
            // (`openBridgePort` in src/android/bridge.ts): the port travels back to the document
            // in a message carrying this token, and the answer says whether one is coming at all.
            "bridge.port" -> reply(chrome.openBridgePort(args.str("token"), bridgePortHandler()))
            "chrome.setPullToRefresh" -> {
                pullToRefresh = args.bool("enabled", true)
                for (view in tabs.all()) view.applyPullToRefreshMode()
                reply(null)
            }
            // Nothing to apply per view: the swipe reads the switch at its down.
            "chrome.setTouchpadSwipeToNavigate" -> {
                touchpadSwipeToNavigate = args.bool("enabled", true)
                reply(null)
            }
            // The bar that hides on scroll says where it is (per frame while it moves) or that it
            // may not hide: every page's edge on the bar's side follows (see `TabHost.place`).
            "chrome.setBarHide" -> { tabs.setBarHide(BarHideFrame.parse(args, activity.resources.displayMetrics.density)); reply(null) }
            "chrome.historyNavBubble" -> { historyNavBubbleLayer.apply(HistoryNavBubbleFrame.parse(args, activity.resources.displayMetrics.density)); reply(null) }
            // The tab hover card the chrome's machine raises on the tablet's rows (TABLET-05), drawn
            // above the pages where it says; `{ visible: false }` takes it down (see `applyTabHoverCard`).
            "chrome.hoverCard" -> { applyTabHoverCard(TabHoverCardFrame.parse(args, activity.resources.displayMetrics.density)); reply(null) }
            "back.update" -> { back.update(args.bool("chrome"), args.strOrNull("tabId"), args.optBoolean("root")); reply(null) }
            "window.setFullscreen" -> { setImmersive(args.bool("fullscreen")); reply(null) }
            "window.setSecure" -> { setPrivateSurface(args.bool("secure")); reply(null) }
            "app.quit" -> { activity.finishAndRemoveTask(); reply(null) }
            "app.background" -> { activity.moveTaskToBack(true); reply(null) }
            "app.openExternal" -> { openExternal(args.str("url")); reply(null) }
            "app.openPath" -> { downloads.open(args.str("path"), ""); reply(null) }
            "app.setIcon" -> { launcherIcon.apply(args.str("id"), activity); reply(null) }
            "app.share" -> share.share(args, reply)
            "share.panelAction" -> share.onPanelAction(args, reply)
            "screenshot.capture" -> screenshots.capture(args.str("tabId"), reply)
            "screenshot.captureLong" -> screenshots.captureLong(args.str("tabId"), reply)
            "screenshot.saveLong" -> screenshots.saveLong(args.str("id"), args.num("top").toInt(), args.num("bottom").toInt(), args.bool("share"), reply)
            "screenshot.discardLong" -> { screenshots.discardLong(args.str("id")); reply(null) }
            "screenshot.share" -> screenshots.share(args.str("uri"), reply)
            "screenshot.delete" -> screenshots.delete(args.str("uri"), reply)
            "screenshot.open" -> screenshots.open(args.str("uri"), reply)
            "app.openAppLinkSettings" -> { openAppLinkSettings(); reply(null) }
            "app.openNotificationSettings" -> { openNotificationSettings(); reply(null) }
            // The link menu's phone and email items (PUI-22): the dialer, the messaging app, the
            // contacts app's new-contact form, the mail app – the link's URL as the data.
            "link.call" -> { startFirst(listOf(SystemIntents.call(args.str("url"))), "No phone app on this device"); reply(null) }
            "link.message" -> { startFirst(listOf(SystemIntents.message(args.str("url"))), "No messaging app on this device"); reply(null) }
            "link.addContact" -> { startFirst(listOf(SystemIntents.addContact(args.str("url"))), "No contacts app on this device"); reply(null) }
            "link.email" -> { startFirst(listOf(SystemIntents.email(args.str("url"))), "No email app on this device"); reply(null) }
            "app.openPrivateDnsSettings" -> { openPrivateDnsSettings(); reply(null) }
            "app.openKeyboardSettings" -> { openKeyboardSettings(); reply(null) }
            "externalProtocol.respond" -> { externalProtocols.respond(args.str("requestId"), args.bool("allow")); reply(null) }
            "app.isDefaultBrowser" -> reply(DefaultBrowser.isDefault(activity))
            "app.appLinkState" -> reply(DefaultBrowser.appLinkState(activity))
            "app.requestDefaultBrowser" -> activity.requestDefaultBrowser(reply)
            "keys.setShortcuts" -> { keys.setShortcuts(args.arr("bindings"), args.arr("shortcuts")); reply(null) }

            // --- services --------------------------------------------------------------------------
            "dialog.confirm" -> confirm(args, reply)
            "dialog.openText" -> activity.pickTextFiles(args.arr("extensions"), if (args.has("maxBytes")) args.num("maxBytes") else null) { files -> reply(files) }
            "dialog.saveText" -> activity.saveTextFile(args.str("defaultName"), args.str("mimeType"), args.str("text")) { ok -> reply(ok) }

            // --- passwords: vault key protection and re-authentication ---------------------------
            "vault.available" -> io.execute { val ok = vault.available(); main.post { reply(ok) } }
            // The app-restrictions bundle behind the "Managed Browser" row (TB-13): read here, on
            // the core's first ask, off the main thread; nothing is read or held at boot.
            "managed.read" -> io.execute { val status = ManagedRestrictions.read(activity); main.post { reply(status) } }
            "vault.wrap" -> vault.wrap(args.str("key"), reply)
            "vault.unwrap" -> vault.unwrap(args.str("blob"), args.bool("interactive"), reply)
            "reauth.available" -> reply(reauth.available())
            "reauth.verify" -> reauth.authenticate(args.str("reason"), strong = false) { ok -> reply(ok) }
            "clipboard.writeText" -> {
                SecretClipboard.write(activity, args.str("text"), args.bool("sensitive"))
                reply(null)
            }
            "clipboard.clearText" -> reply(SecretClipboard.clear(activity, args.str("expected")))
            "clipboard.writeImage" -> copyImage(args.str("url"), reply)
            // The URL bar's clipboard row: the peek reads the clip's description only (no Android 12+
            // toast); the read takes the content once, on the user's reveal or pick; markUsed
            // remembers the clip the user opened through the row, so it is not offered again.
            // `clipboard.read` with `image: true` is a page's `navigator.clipboard.read()` (MW-38):
            // the same read, answered as `{text, image?}` with the clip's image beside the text.
            "clipboard.peek" -> reply(ClipboardPeek.peek(activity))
            "clipboard.read" -> if (args.bool("image")) readClipboardItems(reply) else reply(ClipboardPeek.read(activity))
            "clipboard.markUsed" -> { ClipboardPeek.markUsed(activity); reply(null) }

            // --- autofill: the system framework's status, and which provider owns the pages -----------
            "autofill.status" -> reply(SystemAutofill.status(activity))
            "autofill.setProvider" -> {
                autofillProvider = SystemAutofill.provider(args.strOrNull("provider"))
                for (view in tabs.all()) view.applyAutofillProvider()
                reply(null)
            }
            "net.fetch" -> fetchText(args.str("url"), args.obj("headers"), args.num("timeoutMs").toInt(), args.num("maxBytes").toLong(), args.str("method", "GET"), args.strOrNull("body"), reply)
            // The chrome has read a spilled body (`BootHandoff.readBody`): its file goes.
            "net.release" -> { io.execute { handoff.release(args.str("token")) }; reply(null) }
            "download.bind" -> { downloads.bind(args.str("token"), args.str("id"), args.obj("destination"), args.bool("private"), args.bool("insecureAccepted")); reply(null) }
            // The core refused the announced transfer (`insecure-blocked`): nothing is written for the token.
            "download.refuse" -> { downloads.refuse(args.str("token")); reply(null) }
            "download.cancel" -> { downloads.cancel(args.str("id")); reply(null) }
            "download.pause" -> { downloads.pause(args.str("id")); reply(null) }
            "download.resume" -> { downloads.resume(args); reply(null) }
            "download.retry" -> { downloads.retry(args); reply(null) }
            "download.release" -> downloads.release(args, reply)
            "download.discard" -> downloads.discard(args, reply)
            "download.exists" -> downloads.exists(args.str("savePath"), reply)
            "download.deleteFile" -> downloads.deleteFile(args.str("savePath"), reply)
            "download.chooseDirectory" -> downloads.chooseDirectory(reply)
            // A web capture the core saves (`capture.save`): the bytes into the public Downloads
            // collection, the path back for the downloads list – Take Screenshot's path.
            "download.saveFile" -> saveToDownloads(args.str("name"), args.str("mimeType", "image/png"), runCatching { android.util.Base64.decode(args.str("data"), android.util.Base64.DEFAULT) }.getOrNull(), reply)
            "download.open" -> { downloads.open(args.str("savePath"), args.str("mimeType")); reply(null) }
            "download.openWith" -> { downloads.openWith(args.str("savePath"), args.str("mimeType")); reply(null) }
            "download.share" -> { downloads.share(args.str("savePath"), args.str("mimeType"), args.str("name")); reply(null) }
            "download.showAll" -> { downloads.showAll(); reply(null) }
            "profile.clear" -> {
                val containerId = args.str("containerId")
                security.forgetCertificates(containerId)
                // A spare page view built for the container still uses its profile, and the
                // profile cannot be deleted under a live WebView: the spare goes first.
                if (tabs.spareContainerId == containerId && tabs.dropSpare()) Log.d(TAG, "spare page view dropped with the profile of $containerId")
                Profiles.clear(activity, containerId) { reply(null) }
            }
            // Clear browsing data: the engine's kinds (cookies, storage, cache) per container, and the
            // preview's counts. A live tab of a container clears its cache; otherwise a throwaway view.
            "profile.clearBrowsingData" -> {
                val containerIds = BrowsingData.strings(args.arr("containerIds"))
                val kinds = BrowsingData.strings(args.arr("kinds")).toSet()
                // Certificate decisions go with the cookies, as the core's do.
                if ("cookies" in kinds) containerIds.forEach(security::forgetCertificates)
                BrowsingData.clear(
                    activity,
                    containerIds,
                    kinds,
                    { containerId -> tabs.all().firstOrNull { it.containerId == containerId } }
                ) { reply(null) }
            }
            "profile.browsingDataCounts" -> BrowsingData.counts(BrowsingData.strings(args.arr("containerIds"))) { reply(it) }
            "permission.respond" -> { permissions.respond(args.str("requestId"), args.bool("allow")); reply(null) }
            "auth.respond" -> {
                security.respondAuth(args.str("requestId"), args.strOrNull("username"), args.strOrNull("password"))
                reply(null)
            }
            "certificate.respond" -> { security.respondClientCertificate(args.str("requestId"), args); reply(null) }
            "security.forgetSession" -> { security.forgetSession(); reply(null) }
            "security.allowCertificate" -> {
                security.allowCertificate(args.str("containerId"), args.str("url"), args.str("fingerprint"))
                reply(null)
            }
            "shortcut.pin" -> shortcuts.pin(args, reply)

            // --- cross-device sync's folder (SyncFolder.kt; the contract is `SyncTransport` in
            //     src/core/platform.ts, the caller `AndroidSyncTransport` in src/android/sync.ts) --------
            "sync.chooseFolder" -> activity.pickFolder { uri ->
                if (uri != null) SafTree.persist(activity, uri)
                reply(uri?.toString())
            }
            "sync.folderName" -> syncOp(args, reply) { it.folderName() }
            "sync.list" -> syncOp(args, reply) { JSONArray(it.list()) }
            "sync.read" -> syncOp(args, reply) { it.read(args.str("name")) }
            "sync.write" -> syncOp(args, reply) { it.write(args.str("name"), args.str("text")); null }
            "sync.remove" -> syncOp(args, reply) { it.remove(args.str("name")); null }
            "sync.removeAll" -> syncOp(args, reply) { it.removeAll(); null }

            // --- the WebDAV transport's HTTP verbs and app password (SyncFetch.kt, Secrets.kt; the
            //     contracts are `SyncFetch` and `SecretStore` in src/core/platform.ts, the callers
            //     src/android/syncFetch.ts and src/android/secrets.ts) ------------------------------
            "sync.fetch" -> syncFetch(args, reply)
            // --- pairing nearby with no QR code (Nearby.kt; the contract is `SyncPairingHost`) -----
            "sync.nearbyAddresses" -> reply(Nearby.addresses())
            "sync.nearbyBrowse" -> Nearby.browse(activity, args.optLong("timeoutMs", 2_500L), reply)
            "sync.fetchAbort" -> reply(syncFetch?.abort(args.str("id")) == true)
            "secrets.get" -> secretsOp(reply) { it.get(args.str("key")) }
            "secrets.set" -> secretsOp(reply) { it.set(args.str("key"), args.str("value")); null }
            "secrets.delete" -> secretsOp(reply) { it.delete(args.str("key")); null }

            // --- voice search (Voice.kt; the contract is `VoiceHost` in src/core/platform.ts) ----------
            "voice.start" -> voice.start(reply)
            "voice.cancel" -> { voice.cancel(); reply(null) }
            "voice.openSettings" -> { voice.openSettings(); reply(null) }

            // --- QR scanning (QrScan.kt; the contract is `QrScanHost` in src/core/platform.ts) --------
            "qr.start" -> qrScan.start(reply)
            "qr.cancel" -> { qrScan.cancel(); reply(null) }
            "qr.layout" -> { qrScan.layout(args); reply(null) }
            "qr.setTorch" -> { qrScan.setTorch(args.bool("on")); reply(null) }
            "qr.openSettings" -> { qrScan.openSettings(); reply(null) }
            // The QR code sheet's Download (Share.kt; SH-06): the link's code as a picture in Downloads.
            "qr.download" -> share.downloadQrCode(args.str("url"), reply)

            // --- read aloud (ReadAloud.kt; the contract is `SpeechHost` in src/core/platform.ts) -------
            "speech.voices" -> readAloud.voices(reply)
            "speech.speak" -> { readAloud.speak(args); reply(null) }
            "speech.stop" -> { readAloud.stop(); reply(null) }

            // Android's details page for Zenium (its permissions): the Open settings of a toast the
            // host raised itself (`toast` host event: the file chooser's camera refused for good).
            "app.openSettings" -> { openAppDetails(); reply(null) }
            // --- the OS media controls, the pages' notifications, the private session -------------
            "media.update" -> { media.update(args.optJSONObject("session")); reply(null) }
            "media.pip" -> media.enterPictureInPicture(args.obj("session"), reply)
            "notification.show" -> webNotifications.show(args, reply)
            "notification.close" -> { webNotifications.close(args.str("id")); reply(null) }
            "notification.forgetOrigin" -> { webNotifications.forgetOrigin(args.str("origin")); reply(null) }
            "notification.ensureAllowed" -> webNotifications.ensureAllowed(reply)
            // A tab's capture as the core folds it from the page's reports (NOT-13): the card
            // and the service follow it; a tab gone reports nothing held.
            "capture.update" -> { capture.reported(args); reply(null) }
            "private.setOpenTabs" -> {
                val count = args.num("count").toInt()
                privateSession.setOpenTabs(count)
                // The last private tab closed: nothing is left to lock (the session's wipe is the core's).
                if (privateLock.setOpenTabs(count)) onPrivateLockReleased()
                reply(null)
            }
            // The chrome's mirror of the Settings switch; off releases a lock that is on.
            "private.setLockOnLeave" -> {
                if (privateLock.setEnabled(args.bool("enabled"))) onPrivateLockReleased()
                reply(null)
            }
            // The cover's Unlock: the system's prompt (fingerprint or face where enrolled, else the
            // device PIN, pattern or password); a pass lifts the lock, a cancel or an error leaves
            // it (the prompt carried its own message). Answers the lock as it stands after.
            "private.unlock" -> unlockPrivateTabs(args.str("reason")) { reply(json("locked" to privateLock.locked)) }
            // The chrome's masked tree is committed: the veil over it falls with the frame that
            // carries the mask ([LockVeil]).
            "private.masked" -> { onPrivateMasked(); reply(null) }

            // --- AI agents (MCP server) ------------------------------------------------------------
            "agent.start" -> reply(agentServer.start(args.num("port", 41735.0).toInt(), args.bool("lan")))
            "agent.stop" -> { agentServer.stop(); reply(null) }
            "agent.reply" -> { agentServer.reply(args.optInt("id"), args); reply(null) }

            // --- automatic updates -----------------------------------------------------------------
            "update.download" -> updates.download(
                args.str("token"), args.str("url"), args.str("name"), args.num("size").toLong(), args.str("sha256"), reply
            )
            "update.cancel" -> { updates.cancel(args.str("token")); reply(null) }
            "update.install" -> reply(updates.install(args.str("path")))
            "update.notify" -> { updateNotifications.notify(args.optJSONObject("notice")); reply(null) }

            // --- extension store (ext/ExtensionStore.kt; the contract is src/android/extensionStoreIo.ts).
            //     The runtime that runs extensions has its own methods, in its own block. -------------
            "extStore.fetch" -> extStore.fetch(args.str("url"), args.num("maxBytes").toLong(), reply)
            "extStore.unpack" -> extStore.unpack(args, reply)
            "extStore.discard" -> { extStore.discard(args.str("token")); reply(null) }
            "extStore.remove" -> extStore.remove(args.str("id"), reply)
            "extStore.prune" -> extStore.prune(args.str("id"), args.str("keep"), reply)
            "extStore.sweep" -> extStore.sweep(reply)
            "extStore.pick" -> extStore.pick(reply)
            "extStore.takeSideloads" -> extStore.takeSideloads(reply)
            "extStore.prompt" -> extPrompt.show(args, reply)
            // --- end of the extension store block -------------------------------------------------------

            // --- page translation models ----------------------------------------------------------
            "translate.list" -> translate.list(reply)
            "translate.download" -> translate.download(
                args.str("token"), args.str("url"), args.str("name"), args.num("size").toLong(), args.str("sha256"), reply
            )
            "translate.cancel" -> { translate.cancel(args.str("token")); reply(null) }
            "translate.delete" -> translate.delete(args.arr("names"), reply)

            // The extension runtime's methods (ext/Extensions.kt; the contract is src/android/extensionRuntime.ts).
            else -> if (method.startsWith("ext.")) extensions.handle(method, args, reply) else throw IllegalArgumentException("Unknown method: $method")
        }
    }

    /**
     * One operation on the sync folder, off the main thread (SAF round-trips are slow). A tree
     * whose permission is gone rejects with `folder-lost:`, which the chrome turns into
     * `SyncStatus.folderLost`; any other failure rejects with its message.
     */
    private fun syncOp(args: JSONObject, reply: (Any?) -> Unit, op: (SyncFolder) -> Any?) {
        val folder = args.str("folder")
        val override = if (BuildConfig.DEBUG) syncTreeOverride else null
        io.execute {
            val result = try {
                op(SyncFolder(override?.invoke(folder) ?: SafTree(activity, Uri.parse(folder))))
            } catch (e: SyncFolder.FolderLostException) {
                Rejection("${SyncFolder.LOST_PREFIX} ${e.message}")
            } catch (e: Exception) {
                Log.w(TAG, "sync folder operation failed", e)
                Rejection(e.message ?: e.javaClass.simpleName)
            }
            main.post { reply(result) }
        }
    }

    /**
     * One HTTP request for the WebDAV transport (`sync.fetch { id, url, method, headers, body?,
     * cache? }` → `{ status, headers, body }`), off the main thread. The ticket is taken here, on
     * the main thread, so a `sync.fetchAbort` that arrives before the worker starts still lands.
     * No response means a `fetch-<kind>:` rejection; a 3xx, a 4xx and a 5xx are responses (the
     * transport classes them). Nothing of the request is logged: its headers carry the credential.
     */
    private fun syncFetch(args: JSONObject, reply: (Any?) -> Unit) {
        val fetch = syncFetch ?: SyncFetch().also { syncFetch = it }
        val ticket = fetch.begin(args.str("id"))
        val url = args.str("url")
        val method = args.str("method", "GET")
        val headers = args.obj("headers").let { given -> given.keys().asSequence().associateWith { given.str(it) } }
        val body = args.strOrNull("body")
        val noStore = args.strOrNull("cache") == "no-store"
        io.execute {
            val result = when (val outcome = fetch.run(ticket, url, method, headers, body, noStore)) {
                is SyncFetch.Outcome.Response -> json(
                    "status" to outcome.status,
                    "headers" to JSONObject(outcome.headers),
                    "body" to outcome.body
                )
                is SyncFetch.Outcome.Failure -> Rejection("${SyncFetch.REJECTION_PREFIX}${outcome.kind}: ${outcome.message}")
            }
            main.post { reply(result) }
        }
    }

    /**
     * One operation on the secret store, off the main thread (the Keystore and the preferences
     * file are opened on the first call, there). A store that cannot seal rejects with
     * `secrets-unavailable:`, which the engine turns into its typed refusal for the chrome to
     * word; a read never rejects for that – it reads as no value. The value itself is never logged.
     */
    private fun secretsOp(reply: (Any?) -> Unit, op: (Secrets) -> Any?) {
        val store = secrets ?: Secrets.onDevice(activity).also { secrets = it }
        io.execute {
            val result = try {
                op(store)
            } catch (e: Secrets.Unavailable) {
                Rejection("${Secrets.UNAVAILABLE_PREFIX} ${e.message}")
            } catch (e: Exception) {
                Log.w(TAG, "secret store operation failed: ${e.javaClass.simpleName}")
                Rejection(e.message ?: e.javaClass.simpleName)
            }
            main.post { reply(result) }
        }
    }

    /**
     * Keep a WebView alive without showing it (extension background pages). It sits behind the
     * chrome at one pixel: a view that is not attached, or invisible, counts as hidden to the
     * renderer and gets background timer throttling, which a background page must not. The view
     * itself records no draw (`ExtensionWebView.onDraw`), so it costs the chrome's frames nothing.
     */
    fun attachHidden(view: View) {
        root.addView(view, 0, FrameLayout.LayoutParams(1, 1))
    }

    fun detachHidden(view: View) {
        root.removeView(view)
    }

    /** Marker so `encodeResult` passes pre-encoded JSON through untouched. */
    class RawJson(val json: String) {
        override fun toString(): String = json
    }

    /** Answering with this rejects the bridge call instead of resolving it. */
    class Rejection(val message: String)

    // ---------------------------------------------------------------------------------------------
    // Fullscreen (HTML element fullscreen and Zen's F11-style fullscreen)
    // ---------------------------------------------------------------------------------------------

    override fun enterFullscreen(tab: TabWebView, view: View, callback: WebChromeClient.CustomViewCallback) {
        if (fullscreenTab != null) exitFullscreen(fullscreenTab!!)
        // Where the page stood inline, before the core lays its view over the window: the
        // layer's reveal starts there (MOT-32), and the view draws nothing of its own meanwhile
        // ([TabWebView.onDraw]) – the reveal uncovers the chrome under it, whose bar is leaving.
        val inline = tabs.frameOf(tab.tabId)
        fullscreenTab = tab
        fullscreenCallback = callback
        // A fullscreen entered while the last one's exit is still landing ends that landing's
        // hold on the chrome's frames ([TabHost.landingOn]); the layer is over the page anyway.
        tabs.landed()
        tab.invalidate()
        fullscreenLayer.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        fullscreenLayer.visibility = View.VISIBLE
        reveal.begin(inline, Rect(0, 0, root.width, root.height))
        // The window the exit comes back to: the bars as they stand before they hide.
        landing.onEnter(activity.landingWindow())
        setSystemBarsHidden(true)
        // The fullscreen layer covers the picture-in-picture window as it is; the tab's view need not.
        if (tabs.filling == tab.tabId) tabs.fillWindow(null)
        // The page's size report came ahead of the engine's view: the screen turns now.
        if (fullscreenVideoTab === tab) fullscreenVideoSize?.let { (width, height) -> turnForVideo(width, height) }
        // The exit hint's cue (GN-20, MED-03): the layer's, after its reveal, with the page's word
        // on whether a video is what went fullscreen ([fullscreenVideo]).
        hintCue.entered(tab.tabId)
        chrome.viewEvent(tab.tabId, "enterFullscreen", null)
        back.refresh()
        media.onFullscreenChanged()
    }

    override fun exitFullscreen(tab: TabWebView) {
        if (fullscreenTab !== tab) return
        // The screen the exit lands on is the fullscreen's own ([landing]'s window) when the host
        // turned the screen for the video and the release turns it back: the device still the
        // other way (HELD), or followed under the user's rotation lock (FOLLOWING, auto-rotate
        // off). The system's turn comes some hundred ms after the release, and the chrome's
        // frames until then – its layout under the layer, its first inline one – are the turned
        // screen's and fit the container as it still stands: the tab host holds them to the
        // landing's screen while the bars settle (BH-32, [TabHost.landingOn]). One edge: HELD with
        // auto-rotate on and the device already turned landscape for less than the hand-over's
        // 400 ms – the screen stays landscape, so the held landscape frame waits for the settle's
        // quiet (500 ms) before [TabHost.landed] applies it; bounded and cosmetic, no frame lost.
        val turnsBack = rotation.phase == FullscreenRotation.Phase.HELD ||
            (rotation.phase == FullscreenRotation.Phase.FOLLOWING && !autoRotate())
        val landsOnPortrait = landing.landsOnPortrait()
        if (turnsBack && landsOnPortrait != null) {
            val short = minOf(root.width, root.height)
            val long = maxOf(root.width, root.height)
            tabs.landingOn(if (landsOnPortrait) PageFrameFit.Screen(short, long) else PageFrameFit.Screen(long, short))
        }
        // The orientation goes back to the system's as the layer goes, so the chrome that returns
        // is laid out for the screen the system settles on.
        releaseFullscreenOrientation()
        reveal.end()
        fullscreenLayer.removeAllViews()
        fullscreenLayer.visibility = View.GONE
        fullscreenCallback?.onCustomViewHidden()
        fullscreenCallback = null
        fullscreenTab = null
        // The page draws in its own view again ([TabWebView.onDraw]).
        tab.invalidate()
        // The size was this fullscreen's. A navigation, a renderer crash or a close ends fullscreen
        // without the page's `active: false`; a size kept past that would turn the tab's next
        // fullscreen before its own report and hold a destroyed view.
        if (fullscreenVideoTab === tab) clearFullscreenVideo()
        hintCue.exited(tab.tabId)
        if (!immersive) setSystemBarsHidden(false)
        // Out of fullscreen while the window is the small one: the tab's own view takes it over
        // from the layer that is gone – the window's ordinary entry from a fullscreen video, the
        // engine ending the element's fullscreen as the window shrinks (MOT-30, MediaSessions.kt).
        media.onFullscreenExited(tab)
        // A hint standing over the page (the exit hint, GN-20 / MED-03) leaves with the fullscreen.
        tab.postToPage(json("type" to "hint", "hint" to null).toString())
        // The bars are on their way back: said before the exit itself, so the chrome's return
        // fade waits for the page's landing rather than starting over its first inline layout.
        activity.onFullscreenExit()
        chrome.viewEvent(tab.tabId, "leaveFullscreen", null)
        back.refresh()
        media.onFullscreenChanged()
    }

    /**
     * The page's `fullscreenchange` with the fullscreen video's natural size, from the page
     * script's reporter (`installFullscreenReporter`; the media report of #223 is debounced and
     * describes the playing element, which a video going fullscreen before its first play is
     * not). A landscape video turns the activity to `SENSOR_LANDSCAPE`, rotation lock or not,
     * as Chrome's orientation lock does; a portrait or square one, or an element without a
     * video, turns nothing ([FullscreenOrientation]).
     *
     * The main document's report stands for the tab. A frame's (an embed's document, the one
     * that knows its video's size where the main document sees the `<iframe>` alone, 0 × 0) is
     * taken only for the fullscreen under way, and only while the main document has named no
     * video of its own: a frame that lies about a video can at most turn a screen that is
     * already fullscreen on an element without one. Its `active: false` says nothing the main
     * document's `fullscreenchange` does not say too.
     *
     * Whether the element shows a video at all (`video`) is the exit hint's word ([hintCue]):
     * told every time for an element without one (MED-03), once for a video (GN-20).
     */
    override fun fullscreenVideo(tab: TabWebView, active: Boolean, video: Boolean, videoWidth: Int, videoHeight: Int, mainFrame: Boolean) {
        hintCue.reported(tab.tabId, active, video, mainFrame)
        if (!active) {
            if (mainFrame && fullscreenVideoTab === tab) clearFullscreenVideo()
            return
        }
        // No video, or a size not known yet (the script reports again at loadedmetadata).
        if (videoWidth <= 0 || videoHeight <= 0) return
        if (!mainFrame) {
            if (fullscreenTab !== tab) return
            if (fullscreenVideoTab === tab && fullscreenVideoSize != null && !fullscreenVideoFromFrame) return
        }
        fullscreenVideoTab = tab
        fullscreenVideoSize = videoWidth to videoHeight
        fullscreenVideoFromFrame = !mainFrame
        if (fullscreenTab === tab) turnForVideo(videoWidth, videoHeight)
    }

    private fun clearFullscreenVideo() {
        fullscreenVideoTab = null
        fullscreenVideoSize = null
        fullscreenVideoFromFrame = false
    }

    private fun turnForVideo(videoWidth: Int, videoHeight: Int) {
        val orientation = FullscreenOrientation.forVideo(videoWidth, videoHeight)
        if (orientation == FullscreenOrientation.RELEASED) releaseFullscreenOrientation()
        else rotation.hold(orientation)
    }

    private fun releaseFullscreenOrientation() = rotation.release()

    /**
     * The device's way up in the sensor's degrees ([DeviceOrientationSensor]; -1 flat): while a
     * fullscreen video holds the screen, the device turning to match releases the screen to the
     * device, so a turn back turns the screen and the page leaves the fullscreen (MED-02,
     * [FullscreenRotation]). A demo stands in for the sensor here: an emulator never turns.
     */
    fun deviceTurned(angle: Int) {
        rotation.onDevice(FullscreenRotation.deviceLandscape(angle, naturalLandscape()))
    }

    /** Whether the screen follows the device (the system's auto-rotate on); off, an orientation given back goes to the user's rotation. */
    private fun autoRotate(): Boolean =
        runCatching { Settings.System.getInt(activity.contentResolver, Settings.System.ACCELEROMETER_ROTATION, 0) == 1 }.getOrDefault(false)

    /** Whether the device's natural way up is landscape (a tablet's): the display's rotation against the configuration. */
    private fun naturalLandscape(): Boolean {
        val displayRotation = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching { activity.display?.rotation }.getOrNull() ?: Surface.ROTATION_0
        } else {
            @Suppress("DEPRECATION")
            activity.windowManager.defaultDisplay.rotation
        }
        val upright = displayRotation == Surface.ROTATION_0 || displayRotation == Surface.ROTATION_180
        val landscapeNow = activity.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        return if (upright) landscapeNow else !landscapeNow
    }

    /** Whether the fullscreen video holds the screen in landscape right now – or has handed it to the device (the demos read it). */
    val fullscreenLandscape: Boolean get() = rotation.phase != FullscreenRotation.Phase.OFF

    /** Whether the screen, turned for the fullscreen video, follows the device again (the demos read it). */
    val fullscreenFollowsDevice: Boolean get() = rotation.phase == FullscreenRotation.Phase.FOLLOWING

    /** The user is leaving for Home or Recents ([MainActivity.onUserLeaveHint]): Android 8-11's way into picture-in-picture. */
    fun onUserLeaveHint() = media.onUserLeaveHint()

    /** The window entered or left picture-in-picture ([MainActivity.onPictureInPictureModeChanged]). */
    fun onPictureInPictureModeChanged(active: Boolean) = media.onPictureInPictureModeChanged(active)

    /**
     * The window left the screen (launcher, another app, the lock screen). Fullscreen is a way of
     * looking at a page, not a setting: the app comes back with its bars, like Chrome does, rather
     * than in the fullscreen it was left in – a relaunch from the launcher is a new start to the
     * user, whether or not the process survived.
     */
    fun onStop() {
        if (immersive) setImmersive(false)
        // Away, the trims are the memory signal; the poll waits for the window (OS-37).
        if (memoryPressureMonitor.isInitialized()) memoryPressure.stop()
        // A recogniser listening to a screen that is gone: the session ends, the sheet with it.
        voice.abort()
        // A camera scanning a screen that is gone: the session ends, the sheet with it (#187).
        qrScan.abort()
        // "Lock private tabs when you leave Zenium": the lock goes on as the window leaves. Under
        // a prompt of ours the stop is only noted and the prompt's answer decides – on Android 11
        // and later the system's prompt never stops us, so a stop then is a departure with the
        // prompt open (Home, a call, the screen off) and the system takes the prompt down as the
        // task leaves; a pass means the user was there (PrivateLock, onPromptAnswered).
        // The tab hover card pictures a page above the chrome (TABLET-05): the pointer that
        // raised it is gone with the window, and it is never the first frame back.
        applyTabHoverCard(null)
        // The window away draws no frame: a veil's frame wait and its deadline are the next start's.
        lockVeil.windowStopped()
        main.removeCallbacks(veilDeadline)
        if (privateLock.onLeave(reauth.available(), prompting = reauth.prompting)) onPrivateLockArmed()
    }

    /** A prompt of ours answered ([Reauth]): a stop seen under it, not passed, was a departure – the lock goes on now. */
    private fun onPromptAnswered(ok: Boolean) {
        if (privateLock.onPromptAnswered(ok, reauth.available())) onPrivateLockArmed()
    }

    /**
     * The lock went on: the private page views on screen go now, so the app's first frame back
     * shows the chrome's cover and never the page ahead of the chrome's own report of it hidden;
     * the veil goes over the chrome itself while a private surface is in view, so that first
     * frame back does not show the chrome's stale one either ([LockVeil]); the guard follows and
     * the chrome hears.
     */
    private fun onPrivateLockArmed() {
        // A private page's element fullscreen leaves with the lock: its layer sits above `root`
        // (MainActivity), where the chrome's cover could not cover it, and the page's view under
        // the layer is what the cover is for.
        fullscreenTab?.takeIf { Profiles.isPrivate(it.containerId) }?.let(::exitFullscreen)
        // The tab hover card's layer sits there too, and its picture is a page's: down with the lock.
        applyTabHoverCard(null)
        for (tab in tabs.all()) {
            if (!Profiles.isPrivate(tab.containerId) || tab.visibility != View.VISIBLE) continue
            tabs.setVisible(tab.tabId, false)
            privateLock.hide(tab.tabId)
        }
        // Ahead of the announcement: the chrome's masked report finds the veil it answers for.
        if (lockVeil.arm(privateSurface)) raiseVeil()
        refreshGuard()
        announcePrivateLock()
    }

    /**
     * The lock came off – the screen lock passed, the last private tab closed, the switch turned
     * off: the views this host hid on its own come back (the core's next layout brings back the
     * ones it asked hidden itself), the veil falls (what is under is the chrome as it may be
     * seen), the guard follows and the chrome hears.
     */
    private fun onPrivateLockReleased() {
        for (tabId in privateLock.takeHidden()) tabs.setVisible(tabId, true)
        lowerVeil("released")
        refreshGuard()
        announcePrivateLock()
    }

    // --- The lock veil (LockVeil): the opaque view over the chrome from arming to the first masked frame ---

    private var veilView: View? = null
    /** The view the veil is drawn with once one has been raised – in `root` while raised, parentless after; the harness's veil watch reads it (`Primitives5Demo`). */
    val lockVeilView: View? get() = veilView
    private val veilDeadline = Runnable {
        if (!lockVeil.raised) return@Runnable
        Log.w(TAG, "private lock veil: no masked frame within ${LockVeil.DEADLINE_MS} ms of the window's start")
        lowerVeil("deadline")
    }

    /**
     * The veil goes up: an opaque view over everything in `root` – the chrome and the page views –
     * in the window's tone (the colour the chrome last painted on the root, the private theme's
     * near-black while a private surface is up). Its touches reach nothing, as its frames show
     * nothing. It stands over its siblings by height ([LockVeil.Z_PX]), not by order: `root`
     * draws and dispatches touches by Z first, and a page view [TabHost] appends or fronts while
     * the veil is up stands at 0. With the window on screen the deadline runs from now; away,
     * from the next start.
     */
    private fun raiseVeil() {
        val view = veilView ?: View(activity).also {
            it.isClickable = true
            it.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            // The height orders it; no outline, so it casts no shadow for it.
            it.elevation = LockVeil.Z_PX
            it.outlineProvider = null
            veilView = it
        }
        view.setBackgroundColor(themeBackground)
        if (view.parent == null) root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        // Last among the siblings at 0 too, for a reader of the order (the harness's veil watch).
        view.bringToFront()
        // What the veil hides from the eye it hides from a screen reader too: the chrome's tree
        // under it is the frame before the lock – a private page's title in the bar, its card in
        // the overview – until the masked frame; the veil itself is no stop (A11Y-03). The
        // private page views went with the arming ([onPrivateLockArmed], [TabHost.setVisible]).
        readChrome()
        Log.d(TAG, "private lock veil raised")
        if (lockVeil.windowVisible) main.postDelayed(veilDeadline, LockVeil.DEADLINE_MS)
    }

    /**
     * The veil falls (`why`: the masked frame, the release, the deadline); nothing when none is up.
     * The view in `root` is what "up" means here: [LockVeil.frameDrawn] has lowered the state
     * already when the masked frame's callback lands, so the state's `lower()` is not asked
     * whether the veil was up – the first run's veil stuck on exactly that (`Primitives5Demo`).
     */
    private fun lowerVeil(why: String) {
        lockVeil.lower()
        val view = veilView?.takeIf { it.parent != null } ?: return
        main.removeCallbacks(veilDeadline)
        root.removeView(view)
        // The chrome under it is the masked one (or the released one) now: read again.
        readChrome()
        Log.d(TAG, "private lock veil lowered: $why")
    }

    /**
     * Whether a screen reader is handed the chrome's tree: not while the veil stands over it
     * ([raiseVeil]; the view in `root` is what "up" means, as [lowerVeil] reads it), and not while
     * a page view fills the picture-in-picture window over it ([TabHost.fillWindow]) – the small
     * window shows nothing but the page and is to read as nothing but the page; its bar and what
     * it had up are covered, not gone, and read again as the view goes back (MED-06, A11Y-03).
     * One rule for both holds, so neither's end uncovers the other's.
     */
    private fun readChrome() {
        val covered = veilView?.parent != null || tabs.filling != null
        chrome.importantForAccessibility = if (covered) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    }

    /** `private.masked`: the chrome's masked tree is committed; with the window on screen its frame is waited for now. */
    private fun onPrivateMasked() {
        if (lockVeil.masked()) awaitMaskedFrame()
    }

    /**
     * The chrome's next draw after its visual-state callback reflects the masked tree the renderer
     * reported; as for a page view coming back ([reportDrawn]), the second frame callback from
     * there is the first to run with that frame submitted, and the veil falls on it. A callback
     * from a wait the window's stop voided is not this wait's ([LockVeil.frameDrawn]).
     */
    private fun awaitMaskedFrame() {
        val serial = lockVeil.waitSerial
        chrome.postVisualStateCallback(serial, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                afterFrames(2) { if (lockVeil.frameDrawn(serial)) lowerVeil("masked frame") }
            }
        })
    }

    /** The cover's Unlock, `reason` the prompt's subtitle (the chrome's words, as `reauth.verify`). `done` runs once, after the prompt closed and the lock updated. */
    private fun unlockPrivateTabs(reason: String, done: () -> Unit) {
        if (!privateLock.locked) {
            done()
            return
        }
        reauth.authenticate(reason, strong = false) { ok ->
            if (ok && privateLock.release()) onPrivateLockReleased()
            done()
        }
    }

    /** `private.lock`: the lock as it stands and whether a screen lock is set to pass it with. */
    private fun announcePrivateLock() {
        chrome.hostEvent("private.lock", json("locked" to privateLock.locked, "screenLock" to reauth.available()))
    }

    /** The one call on the window's screenshot guard: the chrome's word, and the lock's hidden views. */
    private fun refreshGuard() {
        PrivateBrowsing.guard(activity.window, privateSurface, lockedContent = privateLock.holdsHiddenViews)
    }

    /** Back while in Zenium's own fullscreen (and nothing is fullscreen on the page) leaves it. */
    override fun leaveImmersive() = setImmersive(false)

    private fun setImmersive(on: Boolean) {
        if (immersive == on) return
        immersive = on
        setSystemBarsHidden(on || fullscreenTab != null)
        chrome.hostEvent("fullscreen", json("fullscreen" to on))
        back.refresh()
    }

    private fun setSystemBarsHidden(hidden: Boolean) {
        val controller = WindowInsetsControllerCompat(activity.window, root)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (hidden) controller.hide(WindowInsetsCompat.Type.systemBars()) else controller.show(WindowInsetsCompat.Type.systemBars())
    }

    // ---------------------------------------------------------------------------------------------
    // Services
    // ---------------------------------------------------------------------------------------------

    override fun openExternal(url: String) {
        val intent = try {
            if (url.startsWith("intent:")) Intent.parseUri(url, Intent.URI_INTENT_SCHEME) else Intent(Intent.ACTION_VIEW, Uri.parse(url))
        } catch (e: Exception) {
            return
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        // Never bounce http(s) back to ourselves.
        if (intent.data?.scheme in setOf("http", "https") && intent.action == Intent.ACTION_VIEW) {
            chrome.openUrl(url)
            return
        }
        try {
            activity.startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            val fallback = intent.getStringExtra("browser_fallback_url")
            if (fallback != null) chrome.openUrl(fallback)
            else Toast.makeText(activity, "No app can open this link", Toast.LENGTH_SHORT).show()
        }
    }

    /**
     * Android's "Open by default" screen for Zenium (which links open in it, Android 12+); older
     * releases have it inside the app's details page.
     */
    private fun openAppLinkSettings() {
        val app = Uri.parse("package:${activity.packageName}")
        val screens = ArrayList<Intent>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) screens.add(Intent(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS, app))
        screens.add(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))
        for (screen in screens) {
            try {
                activity.startActivity(screen)
                return
            } catch (e: ActivityNotFoundException) {
                // The next screen down is on every device.
            }
        }
    }

    /**
     * Android's notification settings for Zenium (Settings › Security › Notifications, SET-26):
     * the app's channels – downloads, sites, updates, the private-tabs card – each turned on or
     * off there, as Chrome's Notifications row opens it. The details page is the fallback.
     */
    private fun openNotificationSettings() {
        startFirst(SystemIntents.notificationSettings(activity.packageName), "No notification settings on this device")
    }

    /**
     * The first of the plans an app on this device answers to; a toast when none does (a tablet
     * without a dialer, a device without a contacts app). Pure plans: `SystemIntentsTest`.
     */
    private fun startFirst(plans: List<SystemIntents.Plan?>, failure: String) {
        for (plan in plans) {
            if (plan == null) continue
            try {
                activity.startActivity(plan.toIntent())
                return
            } catch (e: ActivityNotFoundException) {
                // The next plan down, or the toast.
            }
        }
        Toast.makeText(activity, failure, Toast.LENGTH_SHORT).show()
    }

    /**
     * Android's details page for Zenium, where a permission refused for good is turned back on
     * (the Open settings of the camera toasts: the QR sheet's through `qr.openSettings`, the file
     * chooser's through `app.openSettings`).
     */
    fun openAppDetails() {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}"))
        try {
            activity.startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            Log.w(TAG, "no application details screen")
        }
    }

    /**
     * Android's Private DNS setting (encrypted DNS for every app, Android 9+) lives in the
     * Network & internet screen; there is no intent for the row itself. The main Settings screen
     * is the fallback on devices that lack even that action.
     */
    private fun openPrivateDnsSettings() {
        for (action in listOf(Settings.ACTION_WIRELESS_SETTINGS, Settings.ACTION_SETTINGS)) {
            try {
                activity.startActivity(Intent(action))
                return
            } catch (e: ActivityNotFoundException) {
                // The next screen down is on every device.
            }
        }
    }

    /**
     * Android's keyboard settings: the WebView has no spellchecker of the browser's own – its text
     * fields are checked by the system's spell checker service, which is chosen (and switched on)
     * next to the keyboards – so that is where "Spell check" in Settings leads (CT-07's limit).
     * The main Settings screen is the fallback on devices that lack the action.
     */
    private fun openKeyboardSettings() {
        for (action in listOf(Settings.ACTION_INPUT_METHOD_SETTINGS, Settings.ACTION_SETTINGS)) {
            try {
                activity.startActivity(Intent(action))
                return
            } catch (e: ActivityNotFoundException) {
                // The next screen down is on every device.
            }
        }
    }

    private fun confirm(args: JSONObject, reply: (Any?) -> Unit) {
        var answered = false
        val done = { ok: Boolean -> if (!answered) { answered = true; reply(ok) } }
        MaterialAlertDialogBuilder(activity)
            .setTitle(args.str("message"))
            .setMessage(args.strOrNull("detail"))
            .setPositiveButton(args.str("okLabel", "OK")) { _, _ -> done(true) }
            .setNegativeButton(args.str("cancelLabel", "Cancel")) { _, _ -> done(false) }
            .setOnCancelListener { done(false) }
            .show()
    }

    /**
     * The system's own haptics for the chrome's gestures – the long-press pick-up, a notch as the
     * dragged address bar passes the middle of the screen, and the click of it docking – so they
     * feel like every other long-press and snap on the device.
     */
    private fun haptic(kind: String) {
        val constant = when (kind) {
            "lift" -> HapticFeedbackConstants.LONG_PRESS
            "tick" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) HapticFeedbackConstants.SEGMENT_TICK
                else HapticFeedbackConstants.CLOCK_TICK
            "dock" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM
                else HapticFeedbackConstants.CONTEXT_CLICK
            else -> return
        }
        chrome.performHapticFeedback(constant)
    }

    /** The private surface came or went: the window's screenshot guard goes up or down with it. */
    fun setPrivateSurface(on: Boolean) {
        privateSurface = on
        refreshGuard()
    }

    /**
     * One frame of the tab hover card from the chrome (`chrome.hoverCard`), or null for the card
     * down. The layer is made on the first frame that shows something and laid into the shell
     * under the fullscreen layer (above the bubble's layer and every page). A frame that pictures
     * the page (a background tab, `preview`) waits for the tab's own picture – the JPEG the
     * chrome's thumbnail store holds for that document, read and decoded off the main thread at
     * about the box's size – and shows the card whole once it is read, with the box when the
     * store had one, without when it had none (a page the tab has left, a tab never hidden);
     * a frame for another row, or the card going down, meanwhile drops the read's result. No
     * page is captured for the card: the live page plays on under it.
     */
    private fun applyTabHoverCard(frame: TabHoverCardFrame?) {
        val seq = ++tabHoverCardSeq
        if (frame == null) {
            tabHoverCardLayer?.apply(null, null)
            return
        }
        val layer = tabHoverCardLayer ?: TabHoverCardLayer(activity, V2Ink(activity, themeDark, themeAccent, themeOnAccent)).also { made ->
            val shell = fullscreenLayer.parent as? FrameLayout
            if (shell != null) {
                shell.addView(made, shell.indexOfChild(fullscreenLayer), FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            } else {
                root.addView(made, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
            tabHoverCardLayer = made
        }
        if (!frame.preview) {
            layer.apply(frame, null)
            return
        }
        val density = activity.resources.displayMetrics.density
        val boxWidth = ((TabHoverCardSpec.WIDTH_DP - 2 * TabHoverCardSpec.PADDING_DP) * density).toInt()
        io.execute {
            val picture = thumbnails.loadPicture(frame.tabId, frame.url)
            val bitmap = picture?.let { p ->
                val options = BitmapFactory.Options()
                var sample = 1
                while (p.width / (sample * 2) >= boxWidth) sample *= 2
                options.inSampleSize = sample
                runCatching { BitmapFactory.decodeByteArray(p.jpeg, 0, p.jpeg.size, options) }.getOrNull()
            }
            main.post {
                if (seq != tabHoverCardSeq) {
                    bitmap?.recycle()
                    return@post
                }
                layer.apply(frame, bitmap)
            }
        }
    }

    private fun applyTheme(dark: Boolean, scheme: String, background: String, scrim: String, accent: String, onAccent: String) {
        themeDark = dark
        if (scrim.isNotEmpty()) themeScrim = parseColor(scrim)
        // The primary control's colours for what is drawn natively (the page dialog sheet's OK):
        // the chrome's own, or the draft's defaults for the scheme when it sent none.
        themeAccent = if (accent.isNotEmpty()) parseColor(accent) else ContextCompat.getColor(activity, if (dark) R.color.v2_accent_dark else R.color.v2_accent_light)
        themeOnAccent = if (onAccent.isNotEmpty()) parseColor(onAccent) else ContextCompat.getColor(activity, if (dark) R.color.v2_on_accent_dark else R.color.v2_on_accent_light)
        historyNavBubbleLayer.retint(V2Ink(activity, dark, themeAccent, themeOnAccent))
        tabHoverCardLayer?.retint(V2Ink(activity, dark, themeAccent, themeOnAccent))
        val color = parseColor(background.ifEmpty { if (dark) "#16161b" else "#f2f1f5" })
        themeBackground = color
        root.setBackgroundColor(color)
        activity.window.decorView.setBackgroundColor(color)
        // A veil up while the tone changes stays the window's tone.
        veilView?.takeIf { lockVeil.raised }?.setBackgroundColor(color)
        // Through the activity: while the cold start's splash is up the bars wear its tone, and
        // the chrome's is applied as it lifts (StartupSplash).
        activity.setSystemBarsLight(!dark)
        // Pages see Zenium's colour scheme, not only the system's: the app's night mode drives
        // `prefers-color-scheme` and the algorithmic darkening in every page WebView (the manifest
        // handles `uiMode` in place, so nothing reloads). The chrome hands `scheme` over as its
        // own paint crosses to that side (`boot.ts`, `pageScheme.ts`), so the pages flip with it.
        val night = PageTheme.nightMode(scheme)
        if (AppCompatDelegate.getDefaultNightMode() == night) return
        val uiModeBefore = activity.resources.configuration.uiMode
        AppCompatDelegate.setDefaultNightMode(night)
        // AppCompat rewrote the activity's configuration in place; no view heard of it. The pages
        // learn their colour scheme in WebView's own `onConfigurationChanged`, which only a real
        // system `uiMode` change would send – so send it now, to every page and to the chrome
        // (whose `prefers-color-scheme` under the `system` scheme is this same reading), and every
        // open page flips with the chrome instead of at the next system flip (PageTheme).
        val configuration = activity.resources.configuration
        if (!PageTheme.nightFlipped(uiModeBefore, configuration.uiMode)) return
        val pages = tabs.all()
        for (tab in pages) tab.dispatchConfigurationChanged(configuration)
        chrome.dispatchConfigurationChanged(configuration)
        Log.i(TAG, "theme flip to $scheme: the configuration change dispatched to ${pages.size} page(s) and the chrome")
    }

    /**
     * The core's page fonts: every open page's `WebSettings` take them (WebView restyles the
     * document in place), the next page is created with them, and the document is kept for a
     * process that starts without the core (a custom tab reads it: `PageFonts.load`).
     */
    private fun setPageFonts(fonts: PageFonts) {
        if (fonts == pageFonts) return
        pageFonts = fonts
        for (tab in tabs.all()) tab.applyFonts()
        storage.write(PageFonts.FILE, fonts.toJson().toString()) {}
        Log.i(TAG, "page fonts: ${fonts.standardFamily} ${fonts.size}px, floor ${fonts.minimumSize}px, applied to ${tabs.all().size} page(s)")
    }

    /** The core's page-controls policy: every tab re-registers its document-start script. */
    private fun setPageRules(rules: JSONObject) {
        pageRulesJson = rules
        pageRules = PageRules.fromJson(rules)
        for (tab in tabs.all()) tab.onPageRulesChanged()
    }

    /**
     * The core's per-site content settings changed (or an extension's rules did, the document
     * unchanged): every open page drops the answers it remembered and re-reads its document's.
     */
    private fun setContentRules(rules: JSONObject) {
        contentRulesJson = rules
        contentRules = ContentRules.fromJson(rules)
        contentRulesResolvable = true
        for (tab in tabs.all()) tab.onContentRulesChanged()
    }

    private fun print(tab: TabWebView) {
        val manager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
        val name = tab.title?.ifEmpty { null } ?: "Zenium page"
        // Through PrintRelay: the WebView's PDF write must never wait on the spooler (BH-01).
        val adapter = PrintRelay(tab.createPrintDocumentAdapter(name), File(activity.cacheDir, "print"), io)
        manager.print(name, adapter, PrintAttributes.Builder().build())
    }

    /**
     * Save Page As, the phone's Download Page (CT-27): the page as one MHTML archive – the format
     * the WebView writes (`saveWebArchive`), whatever the core asked in; [SavePageLogic] names it –
     * into the public Downloads, where the system's Files and Downloads apps list it beside the
     * downloads and the core's list finds it again (`downloads.addCompleted` with the path this
     * answers; `Downloads.open` opens the row from it). Until this the archive went into the
     * app's own Downloads folder, which no other app lists.
     *
     * On Q+ a `MediaStore.Downloads` row ([insertDownload], the screenshots' way): the WebView
     * writes to a path of the file system alone, so the archive goes to a scratch file in the
     * cache first and is copied into the pending row off the main thread. Below Q the public
     * folder itself, under the downloader's unique name, `WRITE_EXTERNAL_STORAGE` asked for the
     * way the first download asks ([withStoragePermission]); refused, the app's own folder as before.
     */
    private fun savePage(tab: TabWebView, name: String, reply: (Any?) -> Unit) {
        val archive = SavePageLogic.archiveName(name)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val scratch = File(File(activity.cacheDir, "savepage").apply { mkdirs() }, "${System.nanoTime()}.${SavePageLogic.EXTENSION}")
            tab.saveWebArchive(scratch.absolutePath, false) { written ->
                if (written == null) {
                    scratch.delete()
                    reply(null)
                    return@saveWebArchive
                }
                io.execute {
                    val result = runCatching {
                        insertDownload(archive, SavePageLogic.MIME_TYPE) { out -> scratch.inputStream().use { it.copyTo(out) } }
                    }.getOrNull()
                    scratch.delete()
                    main.post { reply(result) }
                }
            }
            return
        }
        withStoragePermission { granted ->
            // Refused (or no external storage at all): the app's own folder, under a directory the
            // FileProvider exports (`file_paths.xml`), so the listed row still opens from the sheet.
            val dir = if (granted) DownloadSink.publicDownloads(activity)
            else (activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: File(activity.filesDir, "Download")).apply { mkdirs() }
            val file = File(dir, SavePageLogic.uniqueArchiveName(archive) { File(dir, it).exists() })
            tab.saveWebArchive(file.absolutePath, false) { path -> reply(path) }
        }
    }

    /**
     * Below Q a file in a public folder wants `WRITE_EXTERNAL_STORAGE`, a runtime permission,
     * asked for here as the first download asks (`Downloads.ensurePermissions`); Q+ writes through
     * MediaStore with none. `then` hears whether the folder can be written.
     */
    private fun withStoragePermission(then: (Boolean) -> Unit) {
        val permission = Manifest.permission.WRITE_EXTERNAL_STORAGE
        val granted = { ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q || granted()) then(true)
        else activity.requestRuntimePermissions(listOf(permission)) { then(granted()) }
    }

    /**
     * Store bytes as a file in the public Downloads collection; resolves with the file's path. The
     * core names the download after the last segment of what it gets back, so the path it is –
     * the MediaStore row's URI ends in the row's id, and a screenshot listed as "1000000025" was
     * that id. `Downloads.open` finds the row again from the path.
     */
    fun saveToDownloads(name: String, mimeType: String, bytes: ByteArray?, reply: (Any?) -> Unit) {
        if (bytes == null) {
            reply(null)
            return
        }
        io.execute {
            val result: String? = runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    insertDownload(name, mimeType) { it.write(bytes) }
                } else {
                    val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir
                    val file = File(dir, name)
                    file.writeBytes(bytes)
                    file.absolutePath
                }
            }.getOrNull()
            main.post { reply(result) }
        }
    }

    /**
     * A file in the public Downloads collection from what `write` puts out: a `MediaStore.Downloads`
     * row, pending while the bytes are written so no other app lists a half file, then published;
     * the row's path (its URI when it names none – see [saveToDownloads]), or null when the row
     * could not be made. Off the main thread; throws what the resolver throws.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun insertDownload(name: String, mimeType: String, write: (OutputStream) -> Unit): String? {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mimeType)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val resolver = activity.contentResolver
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
        resolver.openOutputStream(uri)?.use(write)
        values.clear()
        values.put(MediaStore.Downloads.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
        return pathOf(uri) ?: uri.toString()
    }

    /**
     * Where MediaStore put the file behind one of its Downloads rows: its `DATA` column (still
     * filled in on Q+, where the row may have renamed the file to keep names unique), or the
     * display name under the public Downloads folder; null when the row says neither.
     */
    @Suppress("DEPRECATION") // DATA, see above
    private fun pathOf(uri: Uri): String? = runCatching {
        val columns = arrayOf(MediaStore.MediaColumns.DATA, MediaStore.MediaColumns.DISPLAY_NAME)
        activity.contentResolver.query(uri, columns, null, null, null)?.use { c ->
            if (!c.moveToFirst()) return@use null
            c.getString(0)?.takeIf { it.isNotEmpty() }
                ?: c.getString(1)?.takeIf { it.isNotEmpty() }?.let { name ->
                    File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), name).absolutePath
                }
        }
    }.getOrNull()

    /**
     * `clipboard.read` with `image: true` – a page's `navigator.clipboard.read()` behind the
     * core's `clipboard-read` decision (MW-38; the plain call is the URL bar's text read, which
     * never asks for the image): the primary clip read ONCE, here on the main thread as the text
     * read is (one Android 12+ toast), and answered as `{text, image?: {png, width, height}}` –
     * the image, when the clip carries one, decoded and PNG-encoded on the io executor within
     * `ClipboardPeek`'s bounds (the longer edge 2048 px, the PNG 8 MiB; a bigger clip scaled
     * down). A clip without an image, or one whose image will not decode, answers the text alone;
     * nothing thrown past the text.
     */
    private fun readClipboardItems(reply: (Any?) -> Unit) {
        val clip = ClipboardPeek.readClip(activity)
        val uri = clip.imageUri
        if (uri == null) {
            reply(json("text" to clip.text))
            return
        }
        io.execute {
            val image = ClipboardPeek.encodeImage(activity, uri)
            main.post { reply(json("text" to clip.text).apply { if (image != null) put("image", image) }) }
        }
    }

    /**
     * `clipboard.writeImage` (the Copy Image row, a shared picture's Copy image, a capture's
     * copy): the image's bytes – fetched, or a `data:` URL's – onto the system clipboard as a
     * `content://` URI of the app's `FileProvider` over `cacheDir/clipboard`. The file is named
     * and the clip typed by what the BYTES are (`ImageBytes.sniff`, the declared type the
     * fallback; PUI-38): WebView's `ClipboardImpl.getPng()` hands a `content://` image to
     * Blink's paste as the bytes it finds when `ContentResolver.getType` says `image/png` and
     * decodes and PNG-encodes it when it says anything else, so the real type on the file (the
     * provider types by extension) is what makes the page's `image/png` promise true, and
     * every other reader of the clipboard gets the bytes as they are with an honest type. The
     * clip's description carries the sniffed type itself rather than the provider's, which an
     * older release's `MimeTypeMap` may not know (`avif` before API 31). Bytes that are no
     * image – a hot-link protected server's HTML page, an empty body behind an image type –
     * fail the copy (false: the chrome's "Could not copy image") before anything is written,
     * instead of going on the clipboard as a picture. The cache dir keeps the newest
     * `ImageBytes.CACHE_KEPT` copies.
     */
    private fun copyImage(url: String, reply: (Any?) -> Unit) {
        io.execute {
            val ok = runCatching {
                val (bytes, declared) = if (url.startsWith("data:", ignoreCase = true)) {
                    val data = ImageBytes.decodeDataUrl(url) ?: return@runCatching false
                    data.bytes to data.mediaType
                } else {
                    val connection = (URL(url).openConnection() as HttpURLConnection).apply { connectTimeout = 8000; readTimeout = 8000 }
                    connection.inputStream.use { it.readBytes() } to connection.contentType
                }
                val type = ImageBytes.decide(bytes, declared) ?: return@runCatching false
                val dir = File(activity.cacheDir, "clipboard").apply { mkdirs() }
                val file = File(dir, "image-${System.currentTimeMillis()}.${type.extension}")
                file.writeBytes(bytes)
                ImageBytes.prune(dir)
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
                val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData(ClipDescription("Image", arrayOf(type.mime)), ClipData.Item(uri)))
                true
            }.getOrDefault(false)
            main.post { reply(ok) }
        }
    }

    /**
     * `timeoutMs` ≤ 0 keeps the short default meant for suggestions and Live Folders. A body
     * over `BootHandoff.NET_INLINE_LIMIT` is not answered inline (JSON-quoted into a script the
     * chrome's main thread parses) but spilled to a file the chrome fetches by token
     * (`body: {token, bytes}`; `fetchText` in `src/android/platform.ts` reads it and releases it).
     * `maxBytes` > 0 caps the body: the read stops there and the fetch fails (`ok: false`), so a
     * caller's cap (an OpenSearch description's 64 KB) bounds the download, not just the parse;
     * ≤ 0 is `BootHandoff.NET_BODY_LIMIT`. `method` is a GET, or a POST carrying `requestBody`
     * (the network location query).
     */
    private fun fetchText(url: String, headers: JSONObject, timeoutMs: Int, maxBytes: Long, method: String, requestBody: String?, reply: (Any?) -> Unit) {
        io.execute {
            val result = runCatching {
                val timeout = if (timeoutMs > 0) timeoutMs else 2500
                val cap = if (maxBytes > 0) maxBytes else BootHandoff.NET_BODY_LIMIT
                val redirected = NetOrigin.redirect(url, if (BuildConfig.DEBUG) netOriginOverride else null)
                val conn = (URL(redirected.url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = timeout
                    readTimeout = timeout
                    requestMethod = if (method == "POST") "POST" else "GET"
                    for (key in headers.keys()) setRequestProperty(key, headers.str(key))
                    redirected.origin?.let { setRequestProperty("x-zen-origin", it) }
                    if (method == "POST") {
                        doOutput = true
                        outputStream.use { it.write((requestBody ?: "").toByteArray()) }
                    }
                }
                val status = conn.responseCode
                val ok = status in 200..299
                val body = if (ok) conn.inputStream.use { handoff.readBody(it, maxBytes = cap) } else BootHandoff.Body.Inline("")
                // The validators a later conditional fetch sends back (`If-None-Match`, `If-Modified-Since`).
                val responseHeaders = JSONObject()
                conn.getHeaderField("ETag")?.let { responseHeaders.put("etag", it) }
                conn.getHeaderField("Last-Modified")?.let { responseHeaders.put("last-modified", it) }
                val result = json("ok" to ok, "status" to status, "headers" to responseHeaders)
                when (body) {
                    is BootHandoff.Body.Inline -> result.put("text", body.text)
                    is BootHandoff.Body.Spilled -> result.put("text", "").put("body", json("token" to body.token, "bytes" to body.bytes))
                }
            }.getOrElse { json("ok" to false, "status" to 0, "text" to "") }
            main.post { reply(result) }
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Lifecycle: coming back on screen, and a lost renderer
    // ---------------------------------------------------------------------------------------------

    /**
     * The window is about to be shown again after being hidden (screen turned back on, back from
     * the launcher or the lock screen). Nothing was paused on the way out (see [HostLifecycle]),
     * so nothing is resumed; what comes back needs a fresh frame from every WebView on screen –
     * a compositor may have dropped its last one under a memory trim while hidden – and the
     * chrome gets to lay itself out against the window it returns to. `resumeTimers` is a global
     * no-op unless something paused them; it costs nothing to be certain.
     */
    fun onStart() {
        chrome.resumeTimers()
        // The window is up again: the memory poll runs while it is, once the core is there to hear it.
        if (coreUp) memoryPressure.start()
        // The lock as the app comes back, ahead of the layout the chrome re-applies on `resume`:
        // a screen lock removed while the app was away leaves nothing to pass, and the lock
        // comes off rather than cover the private tabs for good; the switch follows the device.
        val screenLock = reauth.available()
        if (privateLock.onReturn(screenLock)) onPrivateLockReleased() else announcePrivateLock()
        // A veil still up waits for the chrome's masked frame from here – a report that came
        // while the window was away is answered now, the announcement above brings a fresh one –
        // and its deadline runs from the window's start ([LockVeil]).
        if (lockVeil.windowStarted()) awaitMaskedFrame()
        if (lockVeil.raised) main.postDelayed(veilDeadline, LockVeil.DEADLINE_MS)
        chrome.hostEvent("resume", null)
        repaint()
    }

    /** Back in the foreground after being hidden: check, a moment later, that the chrome paints. */
    fun onResume() {
        scheduleProbe(attempt = 0, delayMs = HostLifecycle.PROBE_DELAY_MS)
    }

    /**
     * Leaving the foreground: a probe answered while hidden would only mislead. The pages on
     * screen have their card pictures taken while the window still shows them – the tab the app
     * comes back to in the overview, or is restored with, is the one it was left on.
     */
    fun onPause() {
        cancelProbe()
        for (tab in tabs.all()) tab.captureThumbnail()
    }

    /** Ask every WebView on screen for a fresh frame at its current size. */
    fun repaint() {
        root.requestLayout()
        chrome.invalidate()
        for (tab in tabs.all()) if (tab.visibility == View.VISIBLE) tab.invalidate()
    }

    /**
     * `view.setVisible`: a show happens now; a hide waits for the chrome to draw the frame that
     * carries the layout it was reported from – the chrome lies under the pages, and that frame
     * holds the page's stand-in picture – or for [PageVisibility.DEADLINE_MS] (see [PageVisibility]).
     *
     * The private lock's invariant: while the lock holds, no private page view is shown, whatever
     * the chrome's layout says – a locked private tab brought to the front (the media
     * notification's tap, a card under the cover) is kept hidden here and held by the lock
     * ([PrivateLock.refusesShow]), so the release brings it back; the chrome's cover is over it
     * meanwhile, and the guard stays up. The chrome's own hide of such a view is the same word as
     * the host's.
     *
     * `switched` is the core's reason for a hide: the tab overview over the page, a switch away
     * from it (`LayoutReport.switchedAway`, OS-39) rather than a sheet or a field over it. It
     * goes to the views ahead of the hide, which waits for the chrome's frame ([TabHost.switched]).
     */
    private fun setTabVisible(tabId: String, visible: Boolean, switched: Boolean = false) {
        val view = tabs.get(tabId)
        if (visible && view != null && privateLock.refusesShow(tabId, Profiles.isPrivate(view.containerId))) {
            Log.d(TAG, "show of private $tabId refused under the lock")
            // The core believes it shown: the release is what brings it back.
            refreshGuard()
            return
        }
        // The core's word on a view this host hid under the private lock replaces the host's: the
        // core now brings it back itself (its layout, once the lock is off), or asks it hidden as
        // the lock cover is up – then it is the core's to bring back, not the release's.
        if (privateLock.forget(tabId)) refreshGuard()
        // Another tab coming on screen under the picture-in-picture window ends it (Chrome's NEW_TAB).
        if (visible) media.onTabShown(tabId)
        // The hide's reason, recorded now: the hide itself waits for the frame, and may be one
        // the core sends again for the reason alone, to a view that is gone already.
        if (!visible) tabs.switched(tabId, switched)
        val ticket = pageVisibility.request(tabId, visible) ?: return
        // What covers the page is up in the chrome already: out of a screen reader's tree from
        // the ask, not from the frame the hide waits for (A11Y-03, [TabHost.hideRequested]).
        tabs.hideRequested(tabId)
        // A page on its way off the screen has its card picture taken while it is still there. The
        // chrome may have just captured its cover for the same frame: the copy is shared, and a
        // fresh cover stands as the picture ([TabWebView.captureThumbnail]). Its list's state goes
        // to the mirror with the scroll it is left at, for the sleep that may take it while hidden
        // ([TabWebView.refreshHostState], OS-37).
        tabs.get(tabId)?.let {
            it.captureThumbnail()
            it.refreshHostState()
            // The user has left the page for the chrome: the next thing they may do is wake a tab.
            warmSpareLater(it.containerId)
        }
        val deadline = Runnable {
            if (pageVisibility.complete(ticket)) Log.d(TAG, "hide of $tabId: chrome drew no frame within the deadline")
        }
        main.postDelayed(deadline, PageVisibility.DEADLINE_MS)
        chrome.postVisualStateCallback(ticket.id, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (pageVisibility.complete(ticket)) main.removeCallbacks(deadline)
            }
        })
    }

    // ---------------------------------------------------------------------------------------------
    // The spare page view (W6-S26-b): built on an idle moment with the pages covered
    // ---------------------------------------------------------------------------------------------

    /** The container the next spare is for, while a warm is pending; null with none. */
    private var spareWarmFor: String? = null
    /** The pending quiet check ([warmSpareLater]); null with none. */
    private var spareWatch: Runnable? = null
    /** When the window last began a traversal, while a warm is pending. */
    private var lastTraversal = 0L
    private val traversalListener = ViewTreeObserver.OnPreDrawListener {
        lastTraversal = SystemClock.uptimeMillis()
        true
    }

    /**
     * Have [TabHost.warm] build the page view for the next wake, once the screen is still: a page
     * was just hidden under the chrome (any hide the core asks for – the overview opening, a
     * sheet, a swipe between tabs), so the user may tap a sleeping tab's card next, and the view's
     * construction (some fifteen milliseconds of UI thread) is better spent now than inside the
     * morph's first frames. Not before the core is up with the window showing (never on the boot
     * path); not while a spare for this container stands – one of another container's counts as
     * none and is dropped as this one is built, so a session that has moved on (a private page's
     * spare after the private tabs closed, another space's) never pins the old one and turns the
     * next wakes cold; and never inside an animation: the build waits until the window has drawn
     * nothing for [SPARE_QUIET_MS] – the overview's spring at rest – and then for the looper's
     * next idle moment, where the quiet is read once more before the build, the pre-draw
     * listener kept until then, because an idle moment falls between the frames of a running
     * animation too. One container at a time: the latest hide's.
     */
    private fun warmSpareLater(containerId: String) {
        if (!coreUp || !windowUp() || tabs.spareContainerId == containerId) return
        spareWarmFor = containerId
        if (spareWatch != null) return
        lastTraversal = SystemClock.uptimeMillis()
        root.viewTreeObserver.takeIf { it.isAlive }?.addOnPreDrawListener(traversalListener)
        val check = object : Runnable {
            override fun run() {
                val watch = this
                val forContainer = spareWarmFor
                if (forContainer == null || !coreUp || !windowUp() || tabs.spareContainerId == forContainer) {
                    endSpareWatch()
                    return
                }
                if (SystemClock.uptimeMillis() - lastTraversal < SPARE_QUIET_MS) {
                    main.postDelayed(watch, SPARE_QUIET_MS)
                    return
                }
                Looper.myQueue().addIdleHandler {
                    // The watch ended meanwhile (a teardown): nothing to build.
                    if (spareWatch !== watch) return@addIdleHandler false
                    val target = spareWarmFor
                    if (target == null || !coreUp || !windowUp() || tabs.spareContainerId == target) {
                        endSpareWatch()
                        return@addIdleHandler false
                    }
                    // An animation began between the check and this idle: back to waiting.
                    if (SystemClock.uptimeMillis() - lastTraversal < SPARE_QUIET_MS) {
                        main.postDelayed(watch, SPARE_QUIET_MS)
                        return@addIdleHandler false
                    }
                    endSpareWatch()
                    if (tabs.dropSpare()) Log.d(TAG, "spare page view of another container dropped for $target")
                    val started = SystemClock.uptimeMillis()
                    if (tabs.warm(target)) Log.d(TAG, "spare page view built for $target in ${SystemClock.uptimeMillis() - started} ms")
                    false
                }
            }
        }
        spareWatch = check
        main.postDelayed(check, SPARE_QUIET_MS)
    }

    private fun endSpareWatch() {
        spareWatch?.let(main::removeCallbacks)
        spareWatch = null
        spareWarmFor = null
        root.viewTreeObserver.takeIf { it.isAlive }?.removeOnPreDrawListener(traversalListener)
    }

    /**
     * Tell the chrome once the frame carrying `change` – `tabId`'s view now `visible` or gone – is
     * on screen (`view.drawn`; the renderer's `lib/pageView.ts` times the swap between the live page
     * and its picture from it). A visibility change takes effect with the next traversal, which
     * runs after the frame callbacks of that frame, so the second frame callback from here is the
     * first to run with the frame submitted. A view coming back must have content to draw in that
     * frame: its own visual-state callback says when it has (the next draw after it reflects the
     * page), and the frames are counted from there. A renderer that never answers (gone, or the
     * window on its way out) is not waited on past [PageVisibility.DRAWN_DEADLINE_MS]; the change
     * is reported once whichever comes first, and not at all when a newer change to the same tab
     * has overtaken it – that one's frame is the one that matters.
     */
    private fun reportDrawn(tabId: String, visible: Boolean, change: Long) {
        val report = Runnable {
            if (pageVisibility.drawn(tabId, change)) chrome.hostEvent("view.drawn", json("tabId" to tabId, "visible" to visible))
        }
        main.postDelayed(report, PageVisibility.DRAWN_DEADLINE_MS)
        val onFrame = {
            afterFrames(2) {
                main.removeCallbacks(report)
                report.run()
            }
        }
        val view = if (visible) tabs.get(tabId) else null
        if (view == null) {
            onFrame()
            return
        }
        view.postVisualStateCallback(change, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) = onFrame()
        })
    }

    /** Per tab: the serial of the last size change whose frame the chrome has not been told of yet. */
    private val unreportedSizes = HashMap<String, Long>()
    private var sizeSeq = 0L

    /**
     * `tab`'s view was laid out at a new size: tell the chrome once the frame showing the page at
     * that size is on screen (`view.sized`, CSS px; the renderer's `lib/fullscreenLanding.ts`
     * starts the chrome's return fade from it). As for a view coming back in [reportDrawn], the
     * page's own visual-state callback says when it has content at the size, and the frames are
     * counted from there; a renderer that never answers is not waited on past
     * [PageVisibility.DRAWN_DEADLINE_MS]. A newer size for the same view overtakes the report.
     */
    override fun viewSized(tab: TabWebView, widthPx: Int, heightPx: Int) {
        val tabId = tab.tabId
        val change = ++sizeSeq
        unreportedSizes[tabId] = change
        val d = activity.resources.displayMetrics.density
        val payload = json("tabId" to tabId, "width" to widthPx / d, "height" to heightPx / d)
        val report = Runnable {
            if (unreportedSizes[tabId] == change) {
                unreportedSizes.remove(tabId)
                chrome.hostEvent("view.sized", payload)
            }
        }
        main.postDelayed(report, PageVisibility.DRAWN_DEADLINE_MS)
        tab.postVisualStateCallback(change, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                afterFrames(2) {
                    main.removeCallbacks(report)
                    report.run()
                }
            }
        })
    }

    /** Run `then` at the start of the `count`-th frame from now. */
    private fun afterFrames(count: Int, then: () -> Unit) {
        val choreographer = Choreographer.getInstance()
        var left = count
        choreographer.postFrameCallback(object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                if (--left <= 0) then() else choreographer.postFrameCallback(this)
            }
        })
    }

    private var probeRun: Runnable? = null
    private var probeDeadline: Runnable? = null
    private var pendingRepair: Runnable? = null

    private fun scheduleProbe(attempt: Int, delayMs: Long) {
        cancelProbe()
        val run = Runnable { probe(attempt) }
        probeRun = run
        main.postDelayed(run, delayMs)
    }

    private fun cancelProbe() {
        probeRun?.let(main::removeCallbacks)
        probeRun = null
        probeDeadline?.let(main::removeCallbacks)
        probeDeadline = null
        pendingRepair?.let(main::removeCallbacks)
        pendingRepair = null
    }

    /**
     * The wake watchdog. A WebView whose window is resumed but whose contents the platform left
     * hidden paints nothing; a renderer whose main thread is wedged answers nothing; a chrome
     * whose UI unmounted itself paints its background and nothing else. All three look the same
     * from the outside – a blank browser – and none reports itself. So the chrome document is
     * asked how it is doing ([HostLifecycle.PROBE_SCRIPT]), and [HostLifecycle.repairAfterProbe]
     * decides what that calls for.
     */
    private fun probe(attempt: Int) {
        probeRun = null
        val target = chrome
        // A chrome still booting (fresh from a rebuild) has nothing to answer with yet; its load
        // is the repair in progress.
        if (!target.ready) return
        var settled = false
        val deadline = Runnable {
            if (settled) return@Runnable
            settled = true
            probeDeadline = null
            onProbeAnswer(target, null, attempt)
        }
        probeDeadline = deadline
        main.postDelayed(deadline, HostLifecycle.PROBE_TIMEOUT_MS)
        target.evaluateJavascript(HostLifecycle.PROBE_SCRIPT) { result ->
            if (settled) return@evaluateJavascript
            settled = true
            main.removeCallbacks(deadline)
            probeDeadline = null
            onProbeAnswer(target, result?.trim('"'), attempt)
        }
    }

    private fun onProbeAnswer(target: ChromeWebView, answer: String?, attempt: Int) {
        if (target !== chrome || !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        when (lifecycle.repairAfterProbe(answer, attempt)) {
            HostLifecycle.Repair.NONE -> Log.i(TAG, "wake probe: chrome $answer")
            HostLifecycle.Repair.RETRY -> {
                Log.w(TAG, "wake probe: ${if (answer == null) "no answer from the chrome renderer" else "chrome document $answer"}; asking once more")
                scheduleProbe(attempt + 1, 0)
            }
            HostLifecycle.Repair.REATTACH -> {
                Log.w(TAG, "wake probe: chrome document is $answer while resumed; re-attaching the WebViews")
                reattach(target)
                for (tab in tabs.all()) if (tab.visibility == View.VISIBLE) reattach(tab)
                scheduleProbe(attempt + 1, HostLifecycle.PROBE_DELAY_MS)
            }
            HostLifecycle.Repair.REBUILD -> {
                Log.e(TAG, "wake probe: chrome document still $answer; rebuilding the chrome")
                rebuildChrome(target)
            }
            HostLifecycle.Repair.TERMINATE -> {
                Log.e(TAG, "wake probe: chrome renderer unresponsive; ending the renderer process")
                // The host's own doing, not a crash: the pages come back as themselves.
                rendererExits.ending(RendererExits.Exit.BACKGROUND, emptyList())
                terminateRenderer(target)
            }
        }
    }

    /**
     * End the renderer process behind the chrome (and, with it, every tab's): its
     * `onRenderProcessGone` then rebuilds the chrome around a fresh renderer, which is the only way
     * out when the process no longer answers – a new WebView would land in the same wedged
     * process. Where the platform cannot end it (an old WebView), the rebuild happens directly and
     * the wedged process is left to the system; and should the `onRenderProcessGone` not follow,
     * the rebuild happens anyway after a grace period.
     */
    private fun terminateRenderer(target: ChromeWebView) {
        val process = if (WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_VIEW_RENDERER)) {
            WebViewCompat.getWebViewRenderProcess(target)
        } else null
        val ended = process != null &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_VIEW_RENDERER_TERMINATE) &&
            runCatching { process.terminate() }.getOrDefault(false)
        if (!ended) {
            Log.w(TAG, "the renderer process could not be ended; rebuilding the chrome in place")
            // No onRenderProcessGone is coming for an exit that did not happen.
            rendererExits.expectationOver()
            rebuildChrome(target)
            return
        }
        val fallback = Runnable {
            pendingRepair = null
            rendererExits.expectationOver()
            if (chrome === target) {
                Log.w(TAG, "no onRenderProcessGone after ending the renderer; rebuilding the chrome anyway")
                rebuildChrome(target)
            }
        }
        pendingRepair = fallback
        main.postDelayed(fallback, HostLifecycle.TERMINATE_GRACE_MS)
    }

    /**
     * A new document started loading in the chrome WebView (the chrome reloaded itself). The core
     * that owned the tab views went with the old document; the one booting recreates every tab
     * from the persisted state, so the views here are orphans and go.
     */
    fun onChromeDocumentReplaced() {
        cancelProbe()
        tabs.dropAll()
        navigation.clear()
        // The old core's unread spilled bodies went with its document.
        io.execute(handoff::sweep)
    }

    /**
     * Take a WebView off the window and put it straight back where it was: the WebView drops and
     * re-creates its hardware renderer and re-announces its visibility to the renderer, the
     * platform's own way of re-attaching compositing that was lost while the window was away.
     */
    private fun reattach(view: View) {
        val index = root.indexOfChild(view)
        if (index < 0) return
        val params = view.layoutParams
        val focused = view.hasFocus()
        root.removeView(view)
        root.addView(view, index, params)
        if (focused) view.requestFocus()
        view.invalidate()
    }

    /**
     * The chrome WebView lost its renderer (killed in the background under memory pressure, or a
     * crash). The browser core ran inside it, so every tab page is orphaned – they share the
     * renderer, and their own `onRenderProcessGone` may arrive before or after this one. Drop them
     * without a word to a chrome that is gone, swap in a fresh chrome WebView in the same place
     * and let it boot the core again from the persisted profile: the same path as a cold start,
     * which recreates every tab from `state.json` and reloads the pages on screen. A chrome that
     * dies again right away is retried with a growing delay rather than in a tight loop. How the
     * renderer went is recorded first (a tab's report may have got in before this one): the
     * pages that were on screen come back as the crash page's variant (ERR-15).
     */
    fun onChromeGone(dead: ChromeWebView, didCrash: Boolean, priorityAtExit: Int) {
        if (dead === chrome) {
            val exit = rendererExits.gone(didCrash, priorityAtExit, windowUp(), visibleTabIds())
            if (exit != null) Log.w(TAG, "renderer exit: $exit (first report from the chrome)")
        }
        rebuildChrome(dead)
    }

    /**
     * Replace the chrome WebView (and every tab, which shares its renderer) with a fresh one that
     * boots the core again – for a renderer that is gone, and for one that is there but not
     * painting or answering. Destroying every WebView releases the renderer process; the fresh
     * chrome starts a new one.
     */
    private fun rebuildChrome(dead: ChromeWebView) {
        if (dead !== chrome || activity.isFinishing || activity.isDestroyed) return
        cancelProbe()
        endUnresponsivePrompt()
        // The core that boots in the fresh chrome says READY again; until then no poll (OS-37).
        coreUp = false
        if (memoryPressureMonitor.isInitialized()) memoryPressure.stop()
        tabs.dropAll()
        // The exit recorded for the pages on screen is for the core that boots in the fresh chrome.
        rendererExits.chromeRebuilt()
        navigation.clear()
        // Spilled bodies the dead chrome never released would otherwise stay for the process lifetime.
        io.execute(handoff::sweep)
        val index = root.indexOfChild(dead)
        val params = dead.layoutParams ?: FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        root.removeView(dead)
        runCatching { dead.destroy() }
        val fresh = ChromeWebView(activity, this)
        root.addView(fresh, if (index >= 0) index else 0, params)
        focusHandoff.wireChrome(fresh)
        chrome = fresh
        val delay = lifecycle.chromeRebuildDelayMs()
        if (delay > 0) Log.w(TAG, "the rebuilt chrome died again (${lifecycle.consecutiveRapidRebuilds}x in a row); loading it in $delay ms")
        val load = Runnable {
            if (chrome !== fresh || activity.isFinishing || activity.isDestroyed) return@Runnable
            fresh.load()
            if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) fresh.requestFocus()
        }
        if (delay > 0) main.postDelayed(load, delay) else load.run()
    }

    fun destroy() {
        accessibility?.removeTouchExplorationStateChangeListener(touchExplorationListener)
        bootHoldDeadline?.let { main.removeCallbacks(it) }
        bootHoldDeadline = null
        bootHold.abandon()
        restoredPictures.releaseAll("host destroyed")
        if (memoryPressureMonitor.isInitialized()) memoryPressure.stop()
        connectivity.stop()
        extensions.destroy()
        cancelProbe()
        media.destroy()
        webNotifications.destroy()
        privateSession.destroy()
        capture.destroy()
        voice.destroy()
        qrScan.destroy()
        readAloud.destroy()
        shortcuts.destroy()
        agentServer.stop()
        downloads.destroy()
        updates.shutdown()
        security.shutdown()
        translate.shutdown()
        // The core in the chrome runs on for a moment after the WebView is destroyed (its replies
        // still arrive here, on a destroyed view, a second later), and the Activity that replaces
        // this one – a relaunch while this one finishes, a configuration change the manifest
        // does not handle – boots its own core in the same process meanwhile. So the pages go
        // without a word: a `destroyed` per tab would read, in that core, as a page closing
        // itself, and it would close every tab and write the tab-less state over the profile the
        // new core is booting from (#344 finding 5). `teardown` tells it first, and last: its
        // views die with the host, and it writes nothing more.
        chrome.hostEvent("teardown", null)
        // A spare's pending quiet check or idle build would keep this host reachable: ended with its views.
        endSpareWatch()
        tabs.dropAll()
        orientationSensor.follow(false)
        // Not the request engine: it is the process's, and a custom tab may still be using it.
        // The chrome too: a WebView that outlives its activity keeps its document – and the
        // browser core inside it – running against a host that is gone, and would even rebuild
        // itself if its renderer died.
        (chrome.parent as? ViewGroup)?.removeView(chrome)
        runCatching { chrome.destroy() }
        // The port died with the chrome (`ChromeWebView.destroy`); its thread has nothing left to receive.
        bridgePortThread?.quitSafely()
        // Whatever that core still asks to write is refused from here (`ZenStorage` logs it).
        storage.close()
        io.shutdownNow()
    }

    companion object {
        private const val TAG = "ZenHost"
        /** The storage's refusals: a write from a destroyed or superseded host (`Storage.close`, `Storage.Lease`). */
        private const val STORAGE_TAG = "ZenStorage"
        /** The one visual-state request of the boot hold ([releaseBootHoldAfterReadyFrame]: the FULLY DRAWN frame); the id is the callback's, nothing reads it. */
        private const val BOOT_HOLD_FRAME = 2L
        /**
         * How long the window has to have drawn nothing, after a page was hidden under the chrome,
         * before the spare page view is built ([warmSpareLater]): longer than any gap between the
         * frames of a running spring, on the emulator's software GPU included, so the build never
         * lands inside one.
         */
        const val SPARE_QUIET_MS = 600L

        /** The chrome's base light scrim (`--zen-scrim` before any space theme is applied). */
        private const val DEFAULT_SCRIM = "#49484a47"

        fun parseColor(css: String): Int = runCatching {
            // #rrggbbaa (Electron style) → Android ARGB.
            if (css.length == 9 && css.startsWith("#")) {
                val rgb = css.substring(1, 7)
                val a = css.substring(7, 9)
                Color.parseColor("#$a$rgb")
            } else Color.parseColor(css)
        }.getOrDefault(Color.WHITE)
    }
}
