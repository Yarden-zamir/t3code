package com.margelo.nitro.app.t3assistant

/** One view, as its app describes it to the assistant. */
interface ScreenNode {
  /** Its window forbids screenshots. */
  val isBlocked: Boolean
  val isVisible: Boolean
  val isPassword: Boolean

  /** It has a text or a description. */
  val hasText: Boolean

  /** It draws a page that only its children describe. */
  val isWebPage: Boolean
  val childCount: Int

  fun child(index: Int): ScreenNode?
}

/**
 * Whether the screen may be offered to the owner. The answer is no until a complete page of every
 * window was read and found clean. Whatever is missing, late, empty or broken leaves it at no.
 */
class ScreenCheck {
  private val clean = HashSet<Int>()
  private var windowCount = 0

  /** Final: a page that comes later cannot make up for it. */
  var isRejected = false
    private set

  val isClean
    get() = !isRejected && windowCount > 0 && clean.size == windowCount

  /** Takes page [index] of [count]. [roots] reads the top view of each window on it. */
  fun add(index: Int, count: Int, roots: () -> List<ScreenNode?>?): Boolean {
    val isExpected = index in 0 until count && (windowCount == 0 || windowCount == count)
    val isCleanPage = isExpected && runCatching { isClean(roots()) }.getOrDefault(false)
    windowCount = count
    if (isCleanPage) clean += index else isRejected = true
    return isCleanPage
  }

  private fun isClean(roots: List<ScreenNode?>?): Boolean =
    roots != null && roots.all(::isClean) && roots.any { it != null && showsSomething(it) }

  private fun isClean(node: ScreenNode?): Boolean =
    when {
      node == null || node.isBlocked -> false
      !node.isVisible -> true
      node.isPassword || (node.isWebPage && node.childCount == 0) -> false
      else -> (0 until node.childCount).all { isClean(node.child(it)) }
    }

  /** A page without a word is still loading, or draws itself and tells nothing. */
  private fun showsSomething(node: ScreenNode): Boolean =
    node.isVisible &&
      (node.hasText ||
        (0 until node.childCount).any { index -> node.child(index)?.let(::showsSomething) == true })
}
