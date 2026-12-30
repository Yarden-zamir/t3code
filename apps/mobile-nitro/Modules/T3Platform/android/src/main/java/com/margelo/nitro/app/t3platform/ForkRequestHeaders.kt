package com.margelo.nitro.app.t3platform

import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.widget.VideoView
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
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
  private fun get(url: String, headers: Map<String, String> = emptyMap()): Response {
    val request = Request.Builder().url(url)
    for ((name, value) in headers) request.header(name, value)
    val response = client.newCall(request.build()).execute()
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

  /** Reads a media file in ranges, because the platform's own HTTP reader follows redirects. */
  private class Media(private val url: String) : MediaDataSource() {
    private var response: Response? = null
    private var stream: InputStream? = null
    private var position = -1L
    private var length = -1L

    private fun seek(target: Long) {
      close()
      val next = get(url, mapOf("Range" to "bytes=$target-", "Accept-Encoding" to "identity"))
      response = next
      if (!next.isSuccessful || next.isPage()) throw IOException("HTTP ${next.code}")
      val body = checkNotNull(next.body)
      stream = body.byteStream()
      // A server without ranges sends the whole file.
      if (next.code == 206) {
        if (body.contentLength() >= 0) length = target + body.contentLength()
      } else {
        length = body.contentLength()
        var left = target
        while (left > 0) {
          val skipped = body.byteStream().skip(left)
          if (skipped <= 0) throw IOException("The file ended early.")
          left -= skipped
        }
      }
      position = target
    }

    @Synchronized
    override fun readAt(target: Long, buffer: ByteArray, offset: Int, size: Int): Int {
      if (size == 0) return 0
      if (length in 0..target) return -1
      if (target != position) seek(target)
      val read = checkNotNull(stream).read(buffer, offset, size)
      if (read > 0) position += read
      return read
    }

    @Synchronized
    override fun getSize(): Long {
      if (length < 0 && response == null) seek(0)
      return length
    }

    @Synchronized
    override fun close() {
      response?.close()
      response = null
      stream = null
      position = -1L
    }
  }

  @JvmStatic
  fun play(player: MediaPlayer, url: String) =
    if (hasHeaders(url)) player.setDataSource(Media(url)) else player.setDataSource(url)

  @JvmStatic
  fun inspect(retriever: MediaMetadataRetriever, url: String) =
    if (hasHeaders(url)) retriever.setDataSource(Media(url))
    else retriever.setDataSource(url, HashMap())

  private val main = Handler(Looper.getMainLooper())
  private val probes = Executors.newCachedThreadPool()

  /**
   * `VideoView` takes no data source, only a URL with headers. The probe proves first that this URL
   * itself answers, and the player may not follow a redirect to another host after it.
   */
  @JvmStatic
  fun play(view: VideoView, url: String, isCurrent: () -> Boolean) {
    val headers = headersFor(parse(url))
    if (headers.isEmpty()) return view.setVideoURI(Uri.parse(url))
    probes.execute {
      val direct = runCatching {
        client.newBuilder().followRedirects(false).build()
          .newCall(Request.Builder().url(url).header("Range", "bytes=0-0").build())
          .execute().use { it.isSuccessful && !it.isPage() }
      }.getOrDefault(false)
      main.post {
        if (!isCurrent()) return@post
        // Without headers the player reports the failure through its own listener.
        val sent = if (direct) headers.toMap() else emptyMap()
        view.setVideoURI(Uri.parse(url), sent + ("android-allow-cross-domain-redirect" to "0"))
      }
    }
  }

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
        response.headers.toMap(),
        response.body?.byteStream(),
      )
    } catch (_: Exception) {
      WebResourceResponse("text/plain", "utf-8", 502, "Bad Gateway", emptyMap(), null)
    }
  }
}
