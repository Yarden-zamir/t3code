package com.margelo.nitro.app.t3assistant

import org.junit.Assert.assertEquals
import org.junit.Test

/** The screen is offered only after a complete page of each window was found clean. */
class ScreenCheckTest {
  private class View(
    vararg val children: ScreenNode?,
    override val isBlocked: Boolean = false,
    override val isVisible: Boolean = true,
    override val isPassword: Boolean = false,
    override val hasText: Boolean = false,
    override val isWebPage: Boolean = false,
    override val childCount: Int = children.size,
  ) : ScreenNode {
    override fun child(index: Int) = children[index]
  }

  private class Page(val index: Int, val count: Int, val roots: () -> List<ScreenNode?>?)

  private fun page(vararg roots: ScreenNode?, index: Int = 0, count: Int = 1) =
    Page(index, count) { roots.toList() }

  private val text = View(hasText = true)
  private val plain = View(text)
  private val password = View(View(text, View(isPassword = true)))

  @Test
  fun offersOnlyCleanScreens() {
    val endless = object : ScreenNode {
      override val isBlocked = false
      override val isVisible = true
      override val isPassword = false
      override val hasText = false
      override val isWebPage = false
      override val childCount = 1

      override fun child(index: Int) = this
    }
    val cases =
      listOf(
        Triple("a plain page", true, listOf(page(plain))),
        Triple("a page with a second window", true, listOf(page(plain, plain))),
        Triple("a hidden password", true, listOf(page(View(text, View(password, isVisible = false))))),
        Triple("a web page with content", true, listOf(page(View(View(text, isWebPage = true))))),
        Triple("two pages in any order", true, listOf(page(plain, index = 1, count = 2), page(plain, count = 2))),
        Triple("nothing yet", false, emptyList()),
        Triple("no structure", false, listOf(Page(0, 1) { null })),
        Triple("a structure without windows", false, listOf(page())),
        Triple("a window without a view", false, listOf(page(null))),
        Triple("a plain and an unreadable window", false, listOf(page(plain, null))),
        Triple("a view without content", false, listOf(page(View()))),
        Triple("a page that has no words yet", false, listOf(page(View(View(), View(View()))))),
        Triple("words only in a hidden view", false, listOf(page(View(View(text, isVisible = false))))),
        Triple("only hidden windows", false, listOf(page(View(text, isVisible = false)))),
        Triple("a view that is missing", false, listOf(page(View(text, null)))),
        Triple("fewer views than announced", false, listOf(page(View(text, childCount = 2)))),
        Triple("a failure while reading", false, listOf(Page(0, 1) { error("broken") })),
        Triple("views without an end", false, listOf(page(endless))),
        Triple("a web page that tells nothing", false, listOf(page(View(text, View(isWebPage = true))))),
        Triple("a password", false, listOf(page(password))),
        Triple("a password in a second window", false, listOf(page(plain, password))),
        Triple("a window that forbids screenshots", false, listOf(page(View(isBlocked = true, isVisible = false)))),
        Triple("one page of two", false, listOf(page(plain, count = 2))),
        Triple("the same page twice", false, listOf(page(plain, count = 2), page(plain, count = 2))),
        Triple("an empty page of two", false, listOf(page(plain, count = 2), page(index = 1, count = 2))),
        Triple("an empty page, then a clean one", false, listOf(page(), page(plain))),
        Triple("a clean page, then a password", false, listOf(page(plain), page(password))),
        Triple("no count", false, listOf(page(plain, count = 0))),
        Triple("a page outside of the count", false, listOf(page(plain, index = 1))),
        Triple("a count that changes", false, listOf(page(plain, count = 2), page(plain, index = 1, count = 3))),
      )
    val wrong =
      cases.filter { (_, isOffered, pages) ->
        val check = ScreenCheck()
        for (page in pages) check.add(page.index, page.count, page.roots)
        check.isClean != isOffered
      }
    assertEquals(emptyList<String>(), wrong.map { it.first })
  }
}
