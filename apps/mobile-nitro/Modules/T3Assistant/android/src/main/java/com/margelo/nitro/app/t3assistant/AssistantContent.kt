package com.margelo.nitro.app.t3assistant

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.util.UUID
import kotlin.concurrent.thread

/** What Android told about one window on the screen. */
internal class AssistantWindow(
  val isFocused: Boolean,
  val isPrivate: Boolean,
  val appName: String,
  val appPackage: String,
  val text: String,
)

/**
 * What the panel offers to send. It stays in memory and is dropped when the panel closes. An image
 * reaches a file only in [saveImage], when the owner sends it. Never log any of it.
 */
internal object AssistantContent {
  private val main = Handler(Looper.getMainLooper())
  private val dropUnopened = Runnable { if (AssistantPanel.panel == null) clear() }

  var id = 0
    private set
  var isPending = false
    private set
  var isShare = false
    private set
  var appName = ""
    private set
  var appPackage = ""
    private set
  var screenText = ""
    private set
  var sharedText = ""
    private set
  var sharedImageFailed = false
    private set
  var screenshot: Bitmap? = null
    private set
  var sharedImage: ByteArray? = null
    private set
  private var sharedImageExtension = ""
  // Nothing of the screen is offered before each window on it was checked: one with a password field,
  // or one that forbids screenshots, hides all of it. Android sends the parts in any order.
  private var windowsChecked = 0
  private var isChecked = false
  private var isPrivate = false
  private var uncheckedText = ""
  private var uncheckedScreenshot: Bitmap? = null

  private fun begin(share: Boolean) {
    clear()
    id += 1
    isPending = true
    isShare = share
    main.removeCallbacks(dropUnopened)
    main.postDelayed(dropUnopened, UNOPENED_LIMIT_MS)
  }

  fun beginAssist() = begin(share = false)

  fun clear() {
    isPending = false
    isShare = false
    appName = ""
    appPackage = ""
    screenText = ""
    sharedText = ""
    sharedImageFailed = false
    screenshot = null
    sharedImage = null
    windowsChecked = 0
    isChecked = false
    isPrivate = false
    uncheckedText = ""
    uncheckedScreenshot = null
  }

  fun addWindow(window: AssistantWindow, windowCount: Int) {
    if (!isPending || isShare) return
    if (window.isPrivate) isPrivate = true
    if (window.isFocused || appPackage.isEmpty()) {
      appName = window.appName
      appPackage = window.appPackage
    }
    uncheckedText = listOf(uncheckedText, window.text).filter(String::isNotBlank).joinToString("\n\n")
    windowsChecked += 1
    if (windowsChecked >= windowCount) isChecked = true
    offerScreen()
  }

  fun addScreenshot(image: Bitmap) {
    if (!isPending || isShare) return
    uncheckedScreenshot = image
    offerScreen()
  }

  private fun offerScreen() {
    if (isPrivate) {
      uncheckedText = ""
      uncheckedScreenshot = null
      return
    }
    if (!isChecked) return
    screenText = uncheckedText.take(MAX_TEXT)
    screenshot = uncheckedScreenshot
    AssistantPanel.publish()
  }

  /** False when the intent shares nothing that the panel can take. */
  fun beginShare(context: Context, intent: Intent): Boolean {
    if (intent.action != Intent.ACTION_SEND) return false
    val text =
      listOfNotNull(
        intent.getStringExtra(Intent.EXTRA_SUBJECT),
        intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(),
      ).filter(String::isNotBlank).distinct().joinToString("\n").take(MAX_TEXT)
    val image = imageOf(context, intent)
    if (text.isEmpty() && image == null) return false
    begin(share = true)
    sharedText = text
    if (image != null) readImage(context.applicationContext, image)
    return true
  }

  private fun imageOf(context: Context, intent: Intent): Uri? {
    val uri =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
      } ?: return null
    // The app reads the address with its own rights, so another app must not name the app's files.
    val authority = uri.authority?.substringAfterLast('@') ?: return null
    if (uri.scheme != "content" || authority.startsWith(context.packageName)) return null
    return uri
  }

  private fun readImage(context: Context, uri: Uri) {
    val share = id
    thread(name = "t3-assistant-share") {
      val type = runCatching { context.contentResolver.getType(uri) }.getOrNull().orEmpty()
      val bytes =
        if (!type.startsWith("image/")) null
        else runCatching { context.contentResolver.openInputStream(uri)?.use(::readLimited) }.getOrNull()
      main.post {
        if (id != share || !isPending) return@post
        sharedImage = bytes
        sharedImageExtension = type.substringAfter('/').filter(Char::isLetterOrDigit).take(8)
        sharedImageFailed = bytes == null
        AssistantPanel.publish()
      }
    }
  }

  private fun readLimited(input: InputStream): ByteArray? {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val count = input.read(buffer)
      if (count < 0) return output.toByteArray().takeIf { it.isNotEmpty() }
      output.write(buffer, 0, count)
      if (output.size() > MAX_IMAGE_BYTES) return null
    }
  }

  /** Writes an image that the owner sends where T3Platform.removeFileAtUri can delete it again. */
  fun saveImage(context: Context, kind: String, screenshot: Bitmap?, shared: ByteArray?): String {
    val folder = File(context.cacheDir, "t3code/incoming-share/assistant-${UUID.randomUUID()}")
    val file =
      if (kind == "screenshot") File(folder, "screenshot.jpg")
      else File(folder, "shared-image.${sharedImageExtension.ifEmpty { "jpg" }}")
    folder.mkdirs()
    file.outputStream().use { output ->
      if (kind == "screenshot") {
        checkNotNull(screenshot) { "There is no screenshot." }
          .compress(Bitmap.CompressFormat.JPEG, SCREENSHOT_QUALITY, output)
      } else output.write(checkNotNull(shared) { "There is no shared image." })
    }
    return Uri.fromFile(file).toString()
  }

  private const val MAX_TEXT = 20_000
  private const val MAX_IMAGE_BYTES = 30 * 1024 * 1024
  private const val SCREENSHOT_QUALITY = 85
  private const val UNOPENED_LIMIT_MS = 10_000L
}
