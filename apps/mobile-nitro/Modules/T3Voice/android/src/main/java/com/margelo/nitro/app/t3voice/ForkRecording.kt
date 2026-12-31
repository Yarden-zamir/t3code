package com.margelo.nitro.app.t3voice

import android.os.SystemClock
import java.io.File

/**
 * Fork: stops the microphone without JavaScript, for a panel that closes, a phone that locks or a
 * runtime that ends. Main thread only.
 */
object ForkRecording {
  private var startedAt = 0L
  private var stop: (() -> Unit)? = null

  /** [stopRecorder] has to be safe to call after the recording ended. */
  fun started(file: File, stopRecorder: () -> Unit) {
    startedAt = SystemClock.elapsedRealtime()
    stop = {
      stopRecorder()
      file.delete()
    }
  }

  /** Leaves a recording alone that began before [time], such as one of the app's own composer. */
  fun stopSince(time: Long) {
    if (startedAt < time) return
    stop?.invoke()
    stop = null
  }
}
