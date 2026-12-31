package com.margelo.nitro.app.t3assistant

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CaptureFilesTest {
  @get:Rule val folder = TemporaryFolder()

  private lateinit var cache: File
  private lateinit var kept: File
  private lateinit var files: CaptureFiles

  @Before
  fun setUp() {
    cache = File(folder.root, "cache/t3code/composer-attachments").apply { mkdirs() }
    kept = File(folder.root, "files/composer-attachments").apply { mkdirs() }
    files = CaptureFiles(File(folder.root, "cache"), File(folder.root, "files"))
  }

  private fun add(parent: File, vararg names: String) = names.forEach { File(parent, it).writeText("x") }

  private fun document(name: String, text: String) = File(folder.root, "files/$name").writeText(text)

  private fun names(parent: File) = parent.list().orEmpty().sorted()

  @Test
  fun deletesWhatAKilledAppLeft() {
    add(cache, "capture-left.jpg", "capture-left-thumb.jpg", "capture-draft.jpg", "photo.jpg")
    add(kept, "capture-old.jpg", "capture-old.jpg.partial", "capture-draft.jpg", "capture-queued.jpg", "photo.jpg")
    document("composer-drafts.json", """{"path":"composer-attachments/capture-draft.jpg"}""")
    document("thread-outbox.json", """{"path":"composer-attachments/capture-queued.jpg"}""")
    val staged = files.create(".jpg").apply { writeText("x") }
    files.removeLeft()
    // The pictures of the other composers are not its business, and a message is on its way.
    assertEquals(listOf("capture-draft.jpg", staged.name, "photo.jpg").sorted(), names(cache))
    assertEquals(listOf("capture-draft.jpg", "capture-queued.jpg", "photo.jpg"), names(kept))
  }

  @Test
  fun keepsAllWhenADraftCannotBeRead() {
    add(cache, "capture-left.jpg")
    // A folder in the place of the document fails to read.
    File(folder.root, "files/composer-drafts.json").mkdirs()
    assertThrows(Exception::class.java) { files.removeLeft() }
    assertTrue(File(cache, "capture-left.jpg").exists())
  }
}
