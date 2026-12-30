package com.margelo.nitro.app.t3platform

import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.util.LruCache
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okio.Buffer
import org.json.JSONObject

/**
 * Fork: the request headers of a saved machine, such as a Cloudflare Access service token, on every
 * load that native code makes. JavaScript adds them to fetch and sockets itself.
 *
 * The rules are read from the encrypted connection catalog, so they need no copy and no bridge call.
 * Headers are added per network hop for the exact origin, so a redirect never carries them along.
 * Never log a rule or put one in an error: the values are secrets.
 */
object ForkRequestHeaders {
  /** Off: before JavaScript runs, nothing can tell a gate's login page from a machine's answer. */
  const val STARTUP_PREFETCH = false

  private const val CATALOG_KEY = "t3code.connection-catalog.v1"
  private const val MEDIA_BLOCK_BYTES = 512L * 1024
  private const val MEDIA_BLOCKS = 8
  private const val LOGIN_PAGE = "The machine answered with a login page."

  private class Rules(val source: String?, val byOrigin: Map<String, List<Pair<String, String>>>)

  @Volatile private var rules = Rules(null, emptyMap())

  private fun origin(url: HttpUrl) = "${url.scheme}://${url.host}:${url.port}"

  /** `ws` and `wss` count as their HTTP schemes. */
  private fun parse(url: String): HttpUrl? =
    url.replaceFirst(Regex("^ws(?=s?://)", RegexOption.IGNORE_CASE), "http").toHttpUrlOrNull()

  internal fun parseRules(catalog: String?): Map<String, List<Pair<String, String>>> =
    runCatching {
      val saved = catalog?.let { JSONObject(it).optJSONArray("requestHeaders") } ?: return emptyMap()
      (0 until saved.length()).associate { index ->
        val rule = saved.getJSONObject(index)
        val headers = rule.getJSONArray("headers")
        origin(checkNotNull(parse(rule.getString("origin")))) to
          (0 until headers.length()).map {
            headers.getJSONObject(it).run { getString("name") to getString("value") }
          }
      }
    }.getOrDefault(emptyMap())

  private fun headersFor(url: HttpUrl?): List<Pair<String, String>> {
    if (url == null) return emptyList()
    // The store keeps the decrypted catalog in memory, so an unchanged one is the same string.
    val catalog = AndroidSecureStore.get(CATALOG_KEY)
    if (catalog !== rules.source) rules = Rules(catalog, parseRules(catalog))
    return rules.byOrigin[origin(url)].orEmpty()
  }

  private fun hasHeaders(url: String) = headersFor(parse(url)).isNotEmpty()

  private fun withHeaders(request: Request): Request {
    val headers = headersFor(request.url)
    if (headers.isEmpty()) return request
    val builder = request.newBuilder()
    // OkHttp names the value in the error of a header it refuses, so that error stops here.
    for ((name, value) in headers) runCatching { builder.header(name, value) }
    return builder.build()
  }

  /** For loads. A network interceptor sees each hop of a redirect, with the URL of that hop. */
  @JvmStatic
  fun loads(builder: OkHttpClient.Builder = OkHttpClient.Builder()): OkHttpClient =
    builder.addNetworkInterceptor { it.proceed(withHeaders(it.request())) }.build()

  /** For uploads: a redirect would drop the file, and its login page would count as success. */
  @JvmStatic
  fun uploads(): OkHttpClient = loads(OkHttpClient.Builder().followRedirects(false))

  /** For sockets, which skip network interceptors. A redirected handshake is never valid. */
  @JvmStatic
  fun sockets(builder: OkHttpClient.Builder): OkHttpClient =
    builder
      .followRedirects(false)
      .addInterceptor { it.proceed(withHeaders(it.request())) }
      .build()

  /** The status of an upload. A page is no answer of a machine, so it counts as refused. */
  @JvmStatic
  fun uploadStatus(response: Response): Double =
    if (response.isSuccessful && response.isPage()) 403.0 else response.code.toDouble()

  private fun Response.isPage() = body?.contentType()?.subtype == "html"

  private val client by lazy {
    loads(
      OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS),
    )
  }

  /** Loads from a machine with headers. An answer from another origin is the gate's, not its own. */
  private fun get(
    url: String,
    headers: Map<String, String> = emptyMap(),
    onCall: (Call) -> Unit = {},
  ): Response {
    val request = Request.Builder().url(url)
    for ((name, value) in headers) request.header(name, value)
    val response = client.newCall(request.build()).also(onCall).execute()
    if (origin(response.request.url) != parse(url)?.let(::origin)) {
      response.close()
      throw IOException(LOGIN_PAGE)
    }
    return response
  }

  /** `URL.openConnection()`, with the headers of the machine. */
  @JvmStatic
  fun open(url: String): HttpURLConnection =
    if (hasHeaders(url)) Connection(url) else URL(url).openConnection() as HttpURLConnection

  private class Connection(private val address: String) : HttpURLConnection(URL(address)) {
    private val response by lazy {
      get(address).also {
        if (!it.isPage()) return@also
        it.close()
        throw IOException(LOGIN_PAGE)
      }
    }

    override fun connect() {
      response
    }

    override fun disconnect() {
      runCatching { response.close() }
    }

    override fun usingProxy() = false

    override fun getResponseCode() = response.code

    override fun getInputStream(): InputStream {
      if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
      return checkNotNull(response.body).byteStream()
    }
  }

  /**
   * Reads a media file in blocks, because the platform's own HTTP reader would need the headers. A
   * player jumps between sound and picture all the time, so the last blocks stay in memory.
   */
  private class Media(private val url: String) : MediaDataSource() {
    private val blocks = LruCache<Long, ByteArray>(MEDIA_BLOCKS)
    private var length = -1L
    @Volatile private var call: Call? = null
    @Volatile private var closed = false

    private fun block(index: Long): ByteArray {
      blocks.get(index)?.let { return it }
      val start = index * MEDIA_BLOCK_BYTES
      val range = mapOf("Range" to "bytes=$start-${start + MEDIA_BLOCK_BYTES - 1}", "Accept-Encoding" to "identity")
      val bytes = get(url, range) { call = it; if (closed) it.cancel() }.use { response ->
        if (!response.isSuccessful || response.isPage()) throw IOException("HTTP ${response.code}")
        val source = checkNotNull(response.body).source()
        if (response.code == 206) {
          val total = response.header("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
          if (total != null) length = total
        } else {
          // A server without ranges sends the whole file.
          length = checkNotNull(response.body).contentLength()
          source.skip(start)
        }
        val buffer = Buffer()
        while (buffer.size < MEDIA_BLOCK_BYTES) {
          if (source.read(buffer, MEDIA_BLOCK_BYTES - buffer.size) == -1L) break
        }
        buffer.readByteArray()
      }
      blocks.put(index, bytes)
      return bytes
    }

    @Synchronized
    override fun readAt(target: Long, buffer: ByteArray, offset: Int, size: Int): Int {
      if (size == 0) return 0
      if (length in 0..target) return -1
      val bytes = block(target / MEDIA_BLOCK_BYTES)
      val from = (target % MEDIA_BLOCK_BYTES).toInt()
      if (from >= bytes.size) return -1
      val count = minOf(size, bytes.size - from)
      bytes.copyInto(buffer, offset, from, from + count)
      return count
    }

    @Synchronized
    override fun getSize(): Long {
      if (length < 0) block(0)
      return length
    }

    /** Takes no lock: it ends a read that waits for the network. */
    override fun close() {
      closed = true
      call?.cancel()
    }
  }

  @JvmStatic
  fun play(player: MediaPlayer, url: String) =
    if (hasHeaders(url)) player.setDataSource(Media(url)) else player.setDataSource(url)

  @JvmStatic
  fun inspect(retriever: MediaMetadataRetriever, url: String) =
    if (hasHeaders(url)) retriever.setDataSource(Media(url))
    else retriever.setDataSource(url, HashMap())

  /** Whether a player must read this address through [play], which keeps the headers to itself. */
  @JvmStatic
  fun needsHeaders(url: String): Boolean = hasHeaders(url)

  /**
   * A page's own requests for the signed files of a machine. Only those paths: a page that an agent
   * wrote must not reach the rest of a machine through the gate. Null leaves a request to the page.
   * Limit: a page's sockets and uploads cannot be intercepted, so they get no headers.
   */
  @JvmStatic
  fun intercept(request: WebResourceRequest): WebResourceResponse? {
    val url = request.url.toString()
    val parsed = parse(url) ?: return null
    if (request.method != "GET" || headersFor(parsed).isEmpty()) return null
    if (!parsed.encodedPath.startsWith("/api/assets/")) return null
    return try {
      // OkHttp unpacks only what it asked to be packed itself.
      val headers = request.requestHeaders.filterKeys { !it.equals("Accept-Encoding", true) }
      val response = get(url, headers)
      val type = response.body?.contentType()
      WebResourceResponse(
        type?.let { "${it.type}/${it.subtype}" },
        type?.charset()?.name(),
        response.code,
        response.message.ifEmpty { "HTTP ${response.code}" },
        // A cookie of the gate is for this app's own requests, not for the page.
        response.headers.newBuilder().removeAll("Set-Cookie").build().toMap(),
        response.body?.byteStream(),
      )
    } catch (_: Exception) {
      WebResourceResponse("text/plain", "utf-8", 502, "Bad Gateway", emptyMap(), null)
    }
  }
}
