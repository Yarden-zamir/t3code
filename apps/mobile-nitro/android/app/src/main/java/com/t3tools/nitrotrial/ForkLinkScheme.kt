package com.t3tools.nitrotrial

/**
 * Fork: the fork app claims `t3nitro-fork://` (fork.gradle), so its links never open upstream's Nitro
 * app. The rest of the app knows only `t3nitro://`, so an incoming link becomes one here.
 */
internal object ForkLinkScheme {
  private val SCHEME = Regex("^t3nitro-fork(?=(-dev)?:)", RegexOption.IGNORE_CASE)

  /** A `t3-thread://v2/...` link. JS reads and checks the rest (navigation/forkThreadLink.ts). */
  fun isThreadLink(url: String): Boolean = url.startsWith("t3-thread://v2/")

  fun toAppLink(url: String?): String? = url?.replaceFirst(SCHEME, "t3nitro")
}
