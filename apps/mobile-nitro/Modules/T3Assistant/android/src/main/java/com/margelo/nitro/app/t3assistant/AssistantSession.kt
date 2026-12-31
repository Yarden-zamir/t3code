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
import android.view.View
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
    // Without a structure nobody can tell what the window shows, so the screen stays unchecked.
    val structure = state.assistStructure ?: return
    val packageName = structure.activityComponent?.packageName.orEmpty()
    val isPrivate = isPrivate(structure)
    val takesText = !isPrivate && AssistantSettings.captures(context, "screenText")
    AssistantContent.addWindow(
      AssistantWindow(
        isFocused = state.isFocused,
        isPrivate = isPrivate,
        appName = appName(packageName),
        appPackage = packageName,
        text = if (takesText) screenText(structure) else "",
      ),
      windowCount = state.count,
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
    visit(structure) { node ->
      node.text?.toString()?.trim()?.takeIf(String::isNotEmpty)?.let(lines::add)
      node.contentDescription?.toString()?.trim()?.takeIf(String::isNotEmpty)?.let(lines::add)
      false
    }
    return lines.joinToString("\n")
  }

  /** A window with a password field on it, or one that Android marks because it forbids screenshots. */
  private fun isPrivate(structure: AssistStructure) =
    visit(structure) { it.isAssistBlocked || isPassword(it) }

  /** Goes through the visible views until [found] says yes. */
  private fun visit(structure: AssistStructure, found: (AssistStructure.ViewNode) -> Boolean): Boolean {
    fun search(node: AssistStructure.ViewNode): Boolean {
      if (node.isAssistBlocked) return found(node)
      if (node.visibility != View.VISIBLE) return false
      return found(node) || (0 until node.childCount).any { search(node.getChildAt(it)) }
    }
    return (0 until structure.windowNodeCount).any { search(structure.getWindowNodeAt(it).rootViewNode) }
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
    if (node.htmlInfo?.attributes?.any { it.first == "type" && it.second == "password" } == true) return true
    // Compose and web pages report a password only as its dots.
    val text = node.text?.trim()
    return !text.isNullOrEmpty() && text.all { it in "•●∙" }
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
