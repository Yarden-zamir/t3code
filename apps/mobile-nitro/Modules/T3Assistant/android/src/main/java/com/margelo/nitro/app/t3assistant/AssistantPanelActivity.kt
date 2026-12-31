package com.margelo.nitro.app.t3assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnLayout
import androidx.core.view.doOnPreDraw
import com.margelo.nitro.app.t3voice.ForkRecording
import com.margelo.nitro.renderer.HybridViewController

/** Android locks a moment after the screen goes off, so a dark screen counts too. */
internal fun Context.isPhoneLocked() =
  getSystemService(KeyguardManager::class.java).isKeyguardLocked ||
    !getSystemService(PowerManager::class.java).isInteractive

@Suppress("DEPRECATION")
internal fun WindowManager.currentWindowMetricsCompat(): Rect =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) currentWindowMetrics.bounds
  else Rect().also(defaultDisplay::getRectSize)

/** After a cold start, the app colors the window of its host, which is this one. It stays see-through. */
private class Dim : ColorDrawable() {
  init {
    super.setColor(0x33000000)
  }

  override fun setColor(color: Int) = Unit

  override fun mutate() = this
}

/**
 * The see-through window over the app in front. JavaScript draws what it shows. It closes as soon as
 * it leaves the screen, so what it captured never waits in the background.
 */
class AssistantPanelActivity : AppCompatActivity() {
  private lateinit var overlay: FrameLayout
  private var openedAt = 0L
  private var wasWarm = false
  private var isClosed = false
  private var onMicrophoneAnswer: ((Boolean) -> Unit)? = null
  private val askForMicrophone =
    registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
      onMicrophoneAnswer?.invoke(granted)
      onMicrophoneAnswer = null
    }

  val isDark
    get() =
      resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
        Configuration.UI_MODE_NIGHT_YES

  override fun onCreate(savedInstanceState: Bundle?) {
    openedAt = SystemClock.elapsedRealtime()
    // The panel always starts fresh. Android restores one without content after its process ended.
    super.onCreate(null)
    enableEdgeToEdge()
    if (savedInstanceState != null || !acceptIntent(intent)) {
      isClosed = true
      super.finish()
      return
    }
    AssistantPanel.opened(this)
    ContextCompat.registerReceiver(
      this,
      screenOff,
      IntentFilter(Intent.ACTION_SCREEN_OFF),
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
    window.setBackgroundDrawable(Dim())
    // AndroidHost takes the only child as the root of the app. It stays empty here.
    setContentView(FrameLayout(this))
    overlay = FrameLayout(this)
    ViewCompat.setOnApplyWindowInsetsListener(overlay) { view, insets ->
      val bars =
        insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or
            WindowInsetsCompat.Type.displayCutout() or
            WindowInsetsCompat.Type.ime()
        )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
    wasWarm = RuntimeHandover.isWarm
    val root = findViewById<ViewGroup>(android.R.id.content)
    // AndroidHost needs the size of the window. JavaScript takes a moment to start, so the window
    // gets its first frame before that.
    root.doOnLayout { if (wasWarm) root.post(::start) else root.postOnAnimation { root.post(::start) } }
  }

  private fun start() {
    if (isClosed) return
    RuntimeHandover.ensureRuntime(
      this,
      onReady = {
        if (!isClosed) {
          addContentView(overlay, ViewGroup.LayoutParams(-1, -1))
          // The window gave out its insets before this view was there.
          ViewCompat.requestApplyInsets(overlay)
          AssistantPanel.publish()
        }
      },
      onFailed = ::finish,
    )
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    if (acceptIntent(intent)) AssistantPanel.publish()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (!isClosed) AssistantPanel.publish()
  }

  /** The assistant session prepared the content already; another app can only share. */
  private fun acceptIntent(intent: Intent): Boolean {
    if (isPhoneLocked()) return false
    if (intent.component?.className != javaClass.name) return AssistantContent.beginShare(this, intent)
    return AssistantContent.isPending
  }

  fun show(content: HybridViewController) {
    val view = RuntimeHandover.viewOf(content)
    if (isClosed || view.parent === overlay) return
    (view.parent as? ViewGroup)?.removeView(view)
    overlay.addView(view, FrameLayout.LayoutParams(-1, -1))
    view.doOnPreDraw {
      val start = if (wasWarm) "warm" else "cold"
      Log.i("T3Assistant", "panel shown after ${SystemClock.elapsedRealtime() - openedAt} ms, $start")
    }
    overlay.post(::showKeyboard)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && !isClosed) showKeyboard()
  }

  // JavaScript focuses the field before the view is in the window or the window has the focus.
  private fun showKeyboard() {
    val field = overlay.findFocus() ?: return
    if (hasWindowFocus()) WindowCompat.getInsetsController(window, field).show(WindowInsetsCompat.Type.ime())
  }

  fun requestMicrophone(answer: (Boolean) -> Unit) {
    onMicrophoneAnswer?.invoke(false)
    onMicrophoneAnswer = answer
    askForMicrophone.launch(Manifest.permission.RECORD_AUDIO)
  }

  override fun onStop() {
    super.onStop()
    if (!isChangingConfigurations) finish()
  }

  @SuppressLint("MissingSuperCall")
  override fun finish() {
    close()
    super.finish()
  }

  override fun onDestroy() {
    close()
    super.onDestroy()
  }

  /** The screen goes off before Android stops the window. */
  private val screenOff =
    object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) = finish()
    }

  // At finish, not at onDestroy: Android can take seconds to destroy a closed window.
  private fun close() {
    if (isClosed) return
    isClosed = true
    ForkRecording.stopSince(openedAt)
    unregisterReceiver(screenOff)
    onMicrophoneAnswer?.invoke(false)
    onMicrophoneAnswer = null
    if (::overlay.isInitialized) overlay.removeAllViews()
    AssistantPanel.closed(this)
    RuntimeHandover.panelClosed(this)
  }
}
