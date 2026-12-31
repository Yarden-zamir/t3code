package com.margelo.nitro.app.t3assistant

import java.io.File
import java.util.Collections
import java.util.UUID

/**
 * The files of what the panel attaches. They lie with the app's other attachments, whose copies and
 * previews know only that folder, and their names begin with [PREFIX]. So whatever a killed app left
 * behind can be told apart from the start.
 */
class CaptureFiles(cacheDir: File, private val filesDir: File) {
  private val folder = File(cacheDir, "t3code/$FOLDER")

  fun create(ending: String): File {
    val name = "$PREFIX${UUID.randomUUID()}$ending"
    // Before the file exists, so that [removeLeft] cannot meet it unknown.
    fromThisProcess += name
    folder.mkdirs()
    return File(folder, name)
  }

  fun path(file: File) = "$FOLDER/${file.name}"

  /**
   * Deletes the files of an earlier process that no saved draft and no waiting message names. When a
   * document cannot be read, it throws and all files stay.
   */
  fun removeLeft() {
    val files =
      listOf(folder, File(filesDir, FOLDER))
        .flatMap { it.listFiles { _, name -> name.startsWith(PREFIX) }.orEmpty().toList() }
        .filter { it.name !in fromThisProcess }
    if (files.isEmpty()) return
    // In the order of their names, because a message goes from composer-drafts to thread-outbox.
    val saved =
      filesDir.listFiles { _, name -> name.endsWith(".json") }.orEmpty().sorted().map(File::readText)
    for (file in files) {
      // T3Platform copies a file as `.partial` first.
      val name = file.name.removeSuffix(".partial")
      if (saved.none { name in it }) file.delete()
    }
  }

  companion object {
    const val FOLDER = "composer-attachments"
    const val PREFIX = "capture-"
    private val fromThisProcess: MutableSet<String> = Collections.synchronizedSet(HashSet())
  }
}
