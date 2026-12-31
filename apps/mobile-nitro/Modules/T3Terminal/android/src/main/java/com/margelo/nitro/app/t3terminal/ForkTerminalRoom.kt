package com.margelo.nitro.app.t3terminal

import android.view.View
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.max

// With the header hidden, a phone in landscape shows about five rows above the keyboard. Between
// the limits nothing changes, so the header does not flicker.
private const val TIGHT_AT_ROWS = 4
private const val ROOMY_ABOVE_ROWS = 14

/** Fork: tells the screen when the keyboard leaves the terminal almost no rows. */
internal class ForkTerminalRoom(private val view: View) {
  private var tight = false

  /** Without the keyboard there is always room, so the header with its controls comes back. */
  fun report(rows: Int, send: ((String) -> Unit)?) {
    if (send == null) return
    val keyboard =
      ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true
    val next = keyboard && rows in 1..(if (tight) ROOMY_ABOVE_ROWS else TIGHT_AT_ROWS)
    if (next == tight) return
    tight = next
    send(if (next) "fork-tight" else "fork-roomy")
  }

  /** Without the header above it, the text would run under the clock and the camera. */
  fun uncoveredEdges(insets: WindowInsetsCompat): Insets {
    val all = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    val bars = insets.getInsets(all)
    val (x, y) = IntArray(2).also(view::getLocationInWindow)
    val right = bars.right - (view.rootView.width - x - view.width)
    // Clamped, because the view is off its place while the screen slides in.
    return Insets.of(
      (bars.left - x).coerceIn(0, bars.left),
      max(0, bars.top - y),
      right.coerceIn(0, bars.right),
      0,
    )
  }
}
