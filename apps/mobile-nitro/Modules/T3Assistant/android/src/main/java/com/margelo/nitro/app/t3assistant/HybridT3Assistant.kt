package com.margelo.nitro.app.t3assistant

import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.view.WindowManager
import androidx.lifecycle.Lifecycle
import com.margelo.nitro.app.t3uikit.HybridComposerEditorView
import com.margelo.nitro.app.t3voice.ForkRecording
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.RuntimeResources
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.HybridViewController
import com.margelo.nitro.renderer.HybridViewControllerSpec
import com.margelo.nitro.renderer.TextInputColors
import com.margelo.nitro.renderer.TextInputTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** JavaScript owns the settings. They are kept here, because a press reads them before it starts. */
internal object AssistantSettings {
  private fun store(context: Context) = context.getSharedPreferences("fork-assistant", Context.MODE_PRIVATE)

  fun read(context: Context) = store(context).getString("settings", null).orEmpty()

  fun write(context: Context, json: String) = store(context).edit().putString("settings", json).apply()

  fun captures(context: Context, name: String) =
    runCatching { JSONObject(read(context)).optBoolean(name, true) }.getOrDefault(true)
}

/** Joins the open panel window and the JavaScript that draws it. Main thread only. */
internal object AssistantPanel {
  var panel: AssistantPanelActivity? = null
    private set

  val isInFront
    get() = panel?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true

  private var listener: Callback<(AssistantPanelState) -> Unit>? = null

  private class FieldColors(val colors: TextInputColors?)

  /** What the app had set, while the panel shows its own. */
  private var appFieldColors: FieldColors? = null

  fun setFieldColors(colors: TextInputColors) {
    if (panel == null) return
    if (appFieldColors == null) appFieldColors = FieldColors(TextInputTheme.colors)
    TextInputTheme.colors = colors
  }

  fun listen(next: Callback<(AssistantPanelState) -> Unit>?) {
    listener = next
    if (panel != null) publish()
  }

  fun opened(activity: AssistantPanelActivity) {
    panel?.takeIf { it !== activity }?.finish()
    panel = activity
  }

  fun closed(activity: AssistantPanelActivity) {
    if (panel !== activity) return
    panel = null
    appFieldColors?.let { TextInputTheme.colors = it.colors }
    appFieldColors = null
    AssistantContent.clear()
    AssistantSession.finishCurrent()
    publish()
  }

  fun publish() {
    val content = AssistantContent
    listener?.callAndForget(
      AssistantPanelState(
        isOpen = panel != null,
        isDark = panel?.isDark == true,
        id = content.id.toDouble(),
        isShare = content.isShare,
        appName = content.appName,
        appPackage = content.appPackage,
        screenText = content.screenText,
        hasScreenshot = content.screenshot != null,
        sharedText = content.sharedText,
        hasSharedImage = content.sharedImage != null,
        sharedImageFailed = content.sharedImageFailed,
      )
    )
  }
}

class HybridT3Assistant : HybridT3AssistantSpec(), AutoCloseable {
  private val context
    get() = AndroidHost.context.applicationContext

  init {
    RuntimeResources.register(this)
  }

  override fun setListener(onChange: Callback<(state: AssistantPanelState) -> Unit>) =
    AssistantPanel.listen(onChange)

  override fun showPanel(content: HybridViewControllerSpec) {
    AssistantPanel.panel?.show(content as HybridViewController)
  }

  override fun closePanel() {
    AssistantPanel.panel?.finish()
  }

  override fun setFieldColors(text: String, placeholder: String, cursor: String) {
    val parse = HybridComposerEditorView::parseColor
    val cursorColor = parse(cursor) ?: return
    val selection = (cursorColor and 0x00FFFFFF) or (0x52 shl 24)
    AssistantPanel.setFieldColors(
      TextInputColors(parse(text) ?: return, parse(placeholder) ?: return, cursorColor, selection)
    )
  }

  override fun openMainWindow(): Boolean {
    val panel = AssistantPanel.panel?.takeIf { AssistantPanel.isInFront } ?: return false
    if (panel.isPhoneLocked()) return false
    val intent = panel.packageManager.getLaunchIntentForPackage(panel.packageName) ?: return false
    panel.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    return true
  }

  override fun requestMicrophone(): Promise<Boolean> {
    val panel = AssistantPanel.panel ?: return Promise.resolved(false)
    val answer = Promise<Boolean>()
    panel.requestMicrophone { answer.resolve(it) }
    return answer
  }

  override fun keepScreenOn(on: Boolean) {
    val window = AssistantPanel.panel?.window ?: return
    if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  override fun stageImage(
    kind: String,
    maxEdge: Double,
    maxBytes: Double,
    types: Array<String>,
  ): Promise<StagedImage> {
    // Taken now, because the panel can close while the image is written.
    val image =
      CaptureImage(
        bitmap = AssistantContent.screenshot.takeIf { kind == "screenshot" },
        bytes = AssistantContent.sharedImage.takeIf { kind != "screenshot" },
        type = AssistantContent.sharedImageType,
      )
    val files = captureFiles()
    return Promise.async {
      withContext(Dispatchers.IO) { image.write(files, maxEdge.toInt(), maxBytes.toInt(), types) }
    }
  }

  override fun stageText(text: String): Promise<String> {
    val files = captureFiles()
    return Promise.async {
      withContext(Dispatchers.IO) { files.path(files.create("-screen-text.txt").apply { writeText(text) }) }
    }
  }

  override fun removeLeftFiles(): Promise<Unit> {
    val files = captureFiles()
    return Promise.async { withContext(Dispatchers.IO) { files.removeLeft() } }
  }

  private fun captureFiles() = CaptureFiles(context.cacheDir, context.filesDir)

  override fun isSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

  override fun isAssistant(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
      context.getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_ASSISTANT)

  override fun openAssistantChoice() {
    context.startActivity(
      Intent(Settings.ACTION_VOICE_INPUT_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
  }

  override fun readSettings(): String = AssistantSettings.read(context)

  override fun writeSettings(json: String) = AssistantSettings.write(context, json)

  /** The runtime ends, for example when the app is swiped away while the panel is open. */
  override fun close() {
    // React cannot stop it any more.
    ForkRecording.stopSince(0)
    AssistantPanel.listen(null)
    AssistantPanel.panel?.finish()
  }

  companion object : HybridT3AssistantSpec.Companion {
    override fun constructor() = HybridT3Assistant()
  }
}
