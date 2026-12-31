package com.margelo.nitro.app.t3assistant

import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.ViewGroup
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.HybridApplication
import com.margelo.nitro.renderer.HybridViewController
import com.margelo.nitroui.runtime.JSRuntime
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer
import java.lang.ref.WeakReference

/**
 * The one place that uses Nitro UI's internals. Nitro UI allows one Activity per process, so the
 * panel borrows a view from the main window's runtime. Without a main window, the panel starts the
 * runtime, and the next main window takes it over instead of starting the app a second time.
 * `forkAssistantRuntime.test.ts` fails when a framework update changes what this relies on.
 */
internal object RuntimeHandover {
  /** A runtime that a panel started and no main window owns yet. It outlives the panel. */
  private var owned: JSRuntime? = null
  private var mainWindow: WeakReference<NitroActivity>? = null

  private val hostActivity
    get() = runCatching { AndroidHost.activity }.getOrNull()

  /** Whether JavaScript runs already, so the panel can draw without waiting for it. */
  val isWarm
    get() = hostActivity != null || owned != null

  /** Runs [onReady] once JavaScript runs; [onFailed] when the starting main window never gets there. */
  fun ensureRuntime(panel: AssistantPanelActivity, onReady: () -> Unit, onFailed: () -> Unit) {
    val main = mainWindow?.get()?.takeUnless { it.isDestroyed || it.isFinishing }
    if (hostActivity == null && main != null) {
      waitForMainWindow(panel, SystemClock.elapsedRealtime() + MAIN_WINDOW_WAIT_MS, onReady, onFailed)
      return
    }
    if (hostActivity == null) {
      AndroidHost.attach(panel) {}
      if (owned == null) {
        // Same order as MainActivity: the linker needs this library before the runtime's.
        System.loadLibrary("ghostty-vt")
        owned = JSRuntime(panel).also { it.evaluateAsset(panel.applicationContext.assets, "main.js") }
        Log.i("T3Assistant", "JavaScript started")
      }
    }
    onReady()
  }

  // The app was opened a moment ago and starts its runtime at its first layout.
  private fun waitForMainWindow(
    panel: AssistantPanelActivity,
    deadline: Long,
    onReady: () -> Unit,
    onFailed: () -> Unit,
  ) {
    panel.window.decorView.postDelayed(
      {
        when {
          panel.isFinishing || panel.isDestroyed -> Unit
          hostActivity != null -> onReady()
          SystemClock.elapsedRealtime() > deadline -> onFailed()
          else -> waitForMainWindow(panel, deadline, onReady, onFailed)
        }
      },
      16,
    )
  }

  fun viewOf(content: HybridViewController): ViewGroup = content.rootState.view as ViewGroup

  /** The runtime stays, for messages that still wait and for the next window. */
  fun panelClosed(panel: AssistantPanelActivity) {
    AndroidHost.detach(panel, true)
  }

  fun mainWindowCreated(activity: NitroActivity) {
    mainWindow = WeakReference(activity)
    // A new main window, for example after a rotation, takes every view of the app. The panel's too.
    AssistantPanel.panel?.finish()
    if (owned == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    activity.application.registerActivityLifecycleCallbacks(
      object : Application.ActivityLifecycleCallbacks {
        // After NitroActivity.onCreate made its empty session, and before its first layout, where
        // it starts a runtime of its own only if the session has no window.
        override fun onActivityPostCreated(created: Activity, savedInstanceState: Bundle?) {
          if (created !== activity) return
          activity.application.unregisterActivityLifecycleCallbacks(this)
          takeOver(activity)
        }

        override fun onActivityCreated(created: Activity, savedInstanceState: Bundle?) = Unit
        override fun onActivityStarted(started: Activity) = Unit
        override fun onActivityResumed(resumed: Activity) = Unit
        override fun onActivityPaused(paused: Activity) = Unit
        override fun onActivityStopped(stopped: Activity) = Unit
        override fun onActivitySaveInstanceState(saved: Activity, outState: Bundle) = Unit
        override fun onActivityDestroyed(destroyed: Activity) = Unit
      },
    )
  }

  private fun takeOver(activity: NitroActivity) {
    val runtime = owned ?: return
    // The app draws its first screen here, before the first layout, so it needs the size now.
    val content = activity.findViewById<ViewGroup>(android.R.id.content)
    val screen = activity.windowManager.currentWindowMetricsCompat()
    content.right = screen.width()
    content.bottom = screen.height()
    AndroidHost.attach(activity) {}
    activity.session.runtime = runtime
    activity.session.window = HybridApplication.createWindow()
    owned = null
    Log.i("T3Assistant", "main window took over")
  }

  private const val MAIN_WINDOW_WAIT_MS = 2_000L
}

/** Named in this module's package.json; Nitro UI calls it for each new main window. */
object AssistantMainWindowInitializer : NitroActivityInitializer {
  override fun onCreate(activity: NitroActivity) = RuntimeHandover.mainWindowCreated(activity)
}
