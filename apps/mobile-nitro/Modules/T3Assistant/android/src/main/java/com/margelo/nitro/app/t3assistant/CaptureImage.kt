package com.margelo.nitro.app.t3assistant

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.os.Build
import androidx.annotation.RequiresApi
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import kotlin.math.max

/** The screenshot as [bitmap], or a shared image as [bytes], that the owner sends. */
@RequiresApi(Build.VERSION_CODES.Q)
internal class CaptureImage(
  private val bitmap: Bitmap?,
  private val bytes: ByteArray?,
  private val type: String,
) {
  fun write(files: CaptureFiles, maxEdge: Int, maxBytes: Int, types: Array<String>): StagedImage {
    if (bytes != null && bytes.size <= maxBytes && type in types && isUpright(bytes)) {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outWidth > 0 && max(bounds.outWidth, bounds.outHeight) <= maxEdge) {
        val file = files.create(".${type.substringAfter('/')}")
        file.writeBytes(bytes)
        return staged(files, file, type, bounds.outWidth, bounds.outHeight, decode(bytes, THUMBNAIL_EDGE))
      }
    }
    var image = bitmap?.let { fit(it, maxEdge) } ?: decode(checkNotNull(bytes) { "There is no image." }, maxEdge)
    var jpeg = encode(image)
    while (jpeg.size > maxBytes) {
      image = fit(image, max(image.width, image.height) * 3 / 4)
      jpeg = encode(image)
    }
    val file = files.create(".jpg")
    file.writeBytes(jpeg)
    return staged(files, file, "image/jpeg", image.width, image.height, fit(image, THUMBNAIL_EDGE))
  }

  private fun staged(
    files: CaptureFiles,
    file: File,
    type: String,
    width: Int,
    height: Int,
    thumbnail: Bitmap,
  ): StagedImage {
    val small = files.create("-thumb.jpg")
    small.writeBytes(encode(thumbnail))
    return StagedImage(
      path = files.path(file),
      mimeType = type,
      sizeBytes = file.length().toDouble(),
      width = width.toDouble(),
      height = height.toDouble(),
      thumbnailPath = files.path(small),
    )
  }

  private fun isUpright(bytes: ByteArray) =
    runCatching { ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, 0) }
      .getOrDefault(0) <= ExifInterface.ORIENTATION_NORMAL

  /** Turned as its camera held it, and not larger than [maxEdge]. */
  private fun decode(bytes: ByteArray, maxEdge: Int): Bitmap =
    ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      val longest = max(info.size.width, info.size.height)
      if (longest > maxEdge) {
        decoder.setTargetSize(
          max(1, (info.size.width.toLong() * maxEdge / longest).toInt()),
          max(1, (info.size.height.toLong() * maxEdge / longest).toInt()),
        )
      }
    }

  private fun fit(image: Bitmap, maxEdge: Int): Bitmap {
    val longest = max(image.width, image.height)
    if (longest <= maxEdge) return image
    val width = max(1, (image.width.toLong() * maxEdge / longest).toInt())
    val height = max(1, (image.height.toLong() * maxEdge / longest).toInt())
    return Bitmap.createScaledBitmap(image, width, height, true)
  }

  private fun encode(image: Bitmap): ByteArray {
    val output = ByteArrayOutputStream()
    check(image.compress(Bitmap.CompressFormat.JPEG, QUALITY, output)) { "The image was not written." }
    return output.toByteArray()
  }

  private companion object {
    const val QUALITY = 85
    const val THUMBNAIL_EDGE = 256
  }
}
