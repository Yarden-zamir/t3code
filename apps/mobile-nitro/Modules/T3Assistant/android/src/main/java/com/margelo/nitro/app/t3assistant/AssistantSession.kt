package com.margelo.nitro.app.t3assistant

import android.app.assist.AssistStructure
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.text.InputType
import androidx.annotation.RequiresApi
import java.lang.ref.WeakReference

/** Lets the owner pick the app under Default apps > Digital assistant app. */
class AssistantInteractionService : VoiceInteractionService()

@RequiresApi(Build.VERSION_CODES.Q)
class AssistantSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = AssistantSession(this)
}

/** Android refuses an assistant without a recognition service. This one only declines. */
class AssistantRecognitionService : RecognitionService() {
  override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
    listener?.error(SpeechRecognizer.ERROR_CLIENT)
  }

  override fun onCancel(listener: Callback?) = Unit

  override fun onStopListening(listener: Callback?) = Unit
}

/** One press of the assistant button: collects the screen and opens the panel. */
@RequiresApi(Build.VERSION_CODES.Q)
class AssistantSession(context: Context) : VoiceInteractionSession(context) {
  override fun onCreate() {
    super.onCreate()
    // The panel is an activity. The session's own window would lie above it and take its touches.
    setUiEnabled(false)
  }

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    // An open panel keeps its text, and would only capture itself.
    if (context.isPhoneLocked() || AssistantPanel.isInFront) {
      finish()
      return
    }
    // Android can stop a panel that was left a while later.
    AssistantPanel.panel?.finish()
    current = WeakReference(this)
    AssistantContent.beginAssist()
    startAssistantActivity(
      Intent(context, AssistantPanelActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
  }

  override fun onHandleAssist(state: AssistState) {
    if (context.isPhoneLocked() || current?.get() !== this) return
    val structure = state.assistStructure ?: return
    val packageName = structure.activityComponent?.packageName.orEmpty()
    AssistantContent.addScreen(
      focused = state.isFocused,
      // Set by Android for a window that forbids screenshots. The picture of it is black.
      blocked =
        (0 until structure.windowNodeCount).any {
          structure.getWindowNodeAt(it).rootViewNode.isAssistBlocked
        },
      name = appName(packageName),
      packageName = packageName,
      text = if (AssistantSettings.captures(context, "screenText")) screenText(structure) else "",
    )
  }

  override fun onHandleScreenshot(screenshot: Bitmap?) {
    if (screenshot == null || context.isPhoneLocked() || current?.get() !== this) return
    if (AssistantSettings.captures(context, "screenshot")) AssistantContent.addScreenshot(screenshot)
  }

  private fun appName(packageName: String): String =
    runCatching {
        val manager = context.packageManager
        manager.getApplicationLabel(manager.getApplicationInfo(packageName, 0)).toString()
      }
      .getOrDefault("")

  private fun screenText(structure: AssistStructure): String {
    val lines = LinkedHashSet<String>()
    fun visit(node: AssistStructure.ViewNode) {
      if (isPassword(node)) return
      node.text?.toString()?.trim()?.takeIf(String::isNotEmpty)?.let(lines::add)
      node.contentDescription?.toString()?.trim()?.takeIf(String::isNotEmpty)?.let(lines::add)
      for (index in 0 until node.childCount) visit(node.getChildAt(index))
    }
    for (index in 0 until structure.windowNodeCount) visit(structure.getWindowNodeAt(index).rootViewNode)
    return lines.joinToString("\n")
  }

  private fun isPassword(node: AssistStructure.ViewNode): Boolean {
    val variation = node.inputType and InputType.TYPE_MASK_VARIATION
    val passwordType =
      when (node.inputType and InputType.TYPE_MASK_CLASS) {
        InputType.TYPE_CLASS_TEXT ->
          variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
        else -> false
      }
    if (passwordType) return true
    if (node.autofillHints?.any { it.contains("password", ignoreCase = true) } == true) return true
    return node.htmlInfo?.attributes?.any { it.first == "type" && it.second == "password" } == true
  }

  companion object {
    private var current: WeakReference<AssistantSession>? = null

    /** The panel closed, so the session has nothing left to show. */
    fun finishCurrent() {
      current?.get()?.finish()
      current = null
    }
  }
}
