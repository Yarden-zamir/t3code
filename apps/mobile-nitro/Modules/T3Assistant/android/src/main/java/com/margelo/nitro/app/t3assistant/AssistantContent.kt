package com.margelo.nitro.app.t3assistant

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.ByteArrayOutputStream
import java.io.InputStream
import kotlin.concurrent.thread

/**
 * What the panel offers to send. It stays in memory and is dropped when the panel closes. An image
 * reaches a file only in [CaptureImage], when the owner sends it. Never log any of it.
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
  var sharedImageType = ""
    private set
  // Android sends the pages and the screenshot in any order. Both wait here for the check.
  private var check = ScreenCheck()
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
    check = ScreenCheck()
    uncheckedText = ""
    uncheckedScreenshot = null
  }

  /** One page of the screen. [text] is read only when the page is clean. */
  fun addPage(
    index: Int,
    count: Int,
    isFocused: Boolean,
    packageName: String,
    name: String,
    roots: () -> List<ScreenNode?>?,
    text: () -> String,
  ) {
    if (!isPending || isShare) return
    if (isFocused || appPackage.isEmpty()) {
      appName = name
      appPackage = packageName
    }
    if (check.add(index, count, roots)) {
      val pageText = runCatching(text).getOrDefault("")
      uncheckedText = listOf(uncheckedText, pageText).filter(String::isNotBlank).joinToString("\n\n")
    }
    offerScreen()
  }

  fun addScreenshot(image: Bitmap) {
    if (!isPending || isShare) return
    uncheckedScreenshot = image
    offerScreen()
  }

  private fun offerScreen() {
    if (check.isRejected) {
      uncheckedText = ""
      uncheckedScreenshot = null
    }
    // Also takes back what was offered before a page too many came.
    screenText = if (check.isClean) uncheckedText.take(MAX_TEXT) else ""
    screenshot = if (check.isClean) uncheckedScreenshot else null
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
        sharedImageType = type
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

  private const val MAX_TEXT = 20_000
  private const val MAX_IMAGE_BYTES = 30 * 1024 * 1024
  private const val UNOPENED_LIMIT_MS = 10_000L
}
