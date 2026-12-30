package com.margelo.nitro.app.t3uikit

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.widget.MediaController
import android.widget.VideoView
import com.margelo.nitro.app.t3platform.ForkRequestHeaders

/**
 * Fork: a `VideoView` that plays a file of a machine with request headers through its own data
 * source, as audio does. The platform's player gets no address then, only bytes. Every other
 * address stays with `VideoView` itself.
 */
class ForkVideoView(context: Context) : VideoView(context) {
  private var source: String? = null
  private var player: MediaPlayer? = null
  private var prepared = false
  private var wantsToPlay = false
  private var resumeAt = 0
  private var buffered = 0
  private var videoWidth = 0
  private var videoHeight = 0
  private var surface: SurfaceHolder? = null
  private var controls: MediaController? = null
  private var onPrepared: MediaPlayer.OnPreparedListener? = null
  private var onCompletion: MediaPlayer.OnCompletionListener? = null
  private var onError: MediaPlayer.OnErrorListener? = null

  private val sound = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
    .build()
  private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(sound).build()
  private val audio = context.getSystemService(AudioManager::class.java)

  init {
    holder.addCallback(object : SurfaceHolder.Callback {
      override fun surfaceCreated(holder: SurfaceHolder) {
        surface = holder
        open()
      }

      override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

      override fun surfaceDestroyed(holder: SurfaceHolder) {
        surface = null
        if (source == null) return
        resumeAt = currentPosition
        release()
      }
    })
  }

  override fun setVideoURI(uri: Uri) {
    val url = uri.toString()
    release()
    resumeAt = 0
    if (!ForkRequestHeaders.needsHeaders(url)) {
      source = null
      return super.setVideoURI(uri)
    }
    super.stopPlayback()
    // Without its address, the platform player opens nothing when the surface comes back.
    super.setVideoURI(null)
    source = url
    open()
    requestLayout()
    invalidate()
  }

  private fun open() {
    val url = source ?: return
    val target = surface ?: return
    val play = wantsToPlay
    release()
    wantsToPlay = play
    val next = MediaPlayer()
    player = next
    next.setOnPreparedListener { mp ->
      prepared = true
      videoWidth = mp.videoWidth
      videoHeight = mp.videoHeight
      if (videoWidth > 0 && videoHeight > 0) target.setFixedSize(videoWidth, videoHeight)
      requestLayout()
      controls?.isEnabled = true
      val position = resumeAt
      val play = wantsToPlay
      onPrepared?.onPrepared(mp)
      // After the listener, which goes to the first picture. A return stays paused where it was.
      if (position > 0) seekTo(position)
      if (play) start()
    }
    next.setOnVideoSizeChangedListener { _, newWidth, newHeight ->
      if (newWidth <= 0 || newHeight <= 0) return@setOnVideoSizeChangedListener
      videoWidth = newWidth
      videoHeight = newHeight
      target.setFixedSize(newWidth, newHeight)
      requestLayout()
    }
    next.setOnBufferingUpdateListener { _, percent -> buffered = percent }
    next.setOnCompletionListener {
      wantsToPlay = false
      controls?.hide()
      audio.abandonAudioFocusRequest(focus)
      onCompletion?.onCompletion(it)
    }
    next.setOnErrorListener { mp, what, extra ->
      prepared = false
      wantsToPlay = false
      controls?.hide()
      onError?.onError(mp, what, extra)
      true
    }
    try {
      ForkRequestHeaders.play(next, url)
      next.setDisplay(target)
      next.setAudioAttributes(sound)
      next.setScreenOnWhilePlaying(true)
      next.prepareAsync()
      attachControls()
    } catch (_: Exception) {
      onError?.onError(next, MediaPlayer.MEDIA_ERROR_UNKNOWN, 0)
    }
  }

  private fun release() {
    player?.release()
    player = null
    prepared = false
    wantsToPlay = false
    buffered = 0
    audio.abandonAudioFocusRequest(focus)
  }

  private fun attachControls() {
    val controls = controls ?: return
    if (source == null) return
    controls.setMediaPlayer(this)
    controls.setAnchorView(parent as? android.view.View ?: this)
    controls.isEnabled = prepared
  }

  override fun setMediaController(controller: MediaController?) {
    controls?.hide()
    controls = controller
    super.setMediaController(controller)
    attachControls()
  }

  override fun setOnPreparedListener(listener: MediaPlayer.OnPreparedListener?) {
    onPrepared = listener
    super.setOnPreparedListener(listener)
  }

  override fun setOnCompletionListener(listener: MediaPlayer.OnCompletionListener?) {
    onCompletion = listener
    super.setOnCompletionListener(listener)
  }

  override fun setOnErrorListener(listener: MediaPlayer.OnErrorListener?) {
    onError = listener
    super.setOnErrorListener(listener)
  }

  override fun stopPlayback() {
    if (source == null) return super.stopPlayback()
    release()
    source = null
  }

  override fun start() {
    if (source == null) return super.start()
    wantsToPlay = true
    if (!prepared) return
    audio.requestAudioFocus(focus)
    player?.start()
  }

  override fun pause() {
    if (source == null) return super.pause()
    wantsToPlay = false
    if (prepared && player?.isPlaying == true) player?.pause()
  }

  override fun seekTo(position: Int) {
    if (source == null) return super.seekTo(position)
    if (prepared) player?.seekTo(position) else resumeAt = position
  }

  override fun isPlaying(): Boolean =
    if (source == null) super.isPlaying() else prepared && player?.isPlaying == true

  override fun getDuration(): Int =
    if (source == null) super.getDuration() else if (prepared) player?.duration ?: -1 else -1

  override fun getCurrentPosition(): Int =
    if (source == null) super.getCurrentPosition() else if (prepared) player?.currentPosition ?: 0 else resumeAt

  override fun getBufferPercentage(): Int =
    if (source == null) super.getBufferPercentage() else buffered

  override fun canPause(): Boolean = if (source == null) super.canPause() else true

  override fun canSeekBackward(): Boolean = if (source == null) super.canSeekBackward() else true

  override fun canSeekForward(): Boolean = if (source == null) super.canSeekForward() else true

  override fun getAudioSessionId(): Int =
    if (source == null) super.getAudioSessionId() else player?.audioSessionId ?: 0

  /** The largest size with the shape of the video that fits, as `VideoView` measures. */
  override fun onMeasure(widthSpec: Int, heightSpec: Int) {
    if (source == null || videoWidth <= 0 || videoHeight <= 0) return super.onMeasure(widthSpec, heightSpec)
    val room = getDefaultSize(videoWidth, widthSpec) to getDefaultSize(videoHeight, heightSpec)
    val scale = minOf(room.first.toFloat() / videoWidth, room.second.toFloat() / videoHeight)
    setMeasuredDimension((videoWidth * scale).toInt(), (videoHeight * scale).toInt())
  }

  private fun toggleControls(): Boolean {
    val controls = controls ?: return false
    if (!prepared) return false
    if (controls.isShowing) controls.hide() else controls.show()
    return true
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (source == null) return super.onTouchEvent(event)
    if (event.action == MotionEvent.ACTION_DOWN) toggleControls()
    return true
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (source == null) return super.onKeyDown(keyCode, event)
    when (keyCode) {
      KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SPACE ->
        if (isPlaying) pause() else start()
      KeyEvent.KEYCODE_MEDIA_PLAY -> start()
      KeyEvent.KEYCODE_MEDIA_STOP, KeyEvent.KEYCODE_MEDIA_PAUSE -> pause()
      else -> return super.onKeyDown(keyCode, event)
    }
    return true
  }
}
