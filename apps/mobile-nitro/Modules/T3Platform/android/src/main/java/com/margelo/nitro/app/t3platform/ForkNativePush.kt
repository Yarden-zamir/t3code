package com.margelo.nitro.app.t3platform

import android.app.NotificationManager
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONException
import org.json.JSONObject

/**
 * Fork: pushes from the user's own servers, encrypted with a key that this phone made for that
 * server. `forkNativePush.ts` keeps the keys by machine in the secure store. A push without its key
 * is dropped.
 */
object ForkNativePush {
  private const val KIND = "agent_activity_enc"
  private const val MACHINES_KEY = "t3code.fork-native-push.v1"
  private const val MAX_MESSAGE_AGE_MS = 10 * 60 * 1000L

  @Volatile private var threadOnScreen: String? = null
  private var observing = false

  /** True when the message is a push of a fork server, shown or not. */
  fun receive(context: Context, message: Map<String, String>): Boolean {
    if (message["t3_kind"] != KIND) return false
    val data = open(context, message) ?: return true
    val updatedAt = data["updated_at"]?.toLongOrNull() ?: return true
    val fresh = System.currentTimeMillis() - updatedAt in -MAX_MESSAGE_AGE_MS..MAX_MESSAGE_AGE_MS
    if (fresh && NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      T3AgentNotifications.showForkAlert(context, data)
    }
    return true
  }

  private fun open(context: Context, message: Map<String, String>): Map<String, String>? = try {
    val deviceId = message["device_id"]
    val machines = AndroidSecureStore.getWithContext(context, MACHINES_KEY)?.let(::JSONObject)
    val identity = machines?.keys()?.asSequence()?.map(machines::getJSONObject)
      ?.firstOrNull { it.getString("deviceId") == deviceId }
    identity?.let {
      decrypt(it.getString("key"), message["iv"].orEmpty(), message["ct"].orEmpty())
        .takeIf { data -> data["device_id"] == deviceId }
    }
  } catch (_: GeneralSecurityException) {
    null
  } catch (_: IllegalArgumentException) {
    null
  } catch (_: JSONException) {
    null
  }

  private fun decrypt(key: String, iv: String, ct: String): Map<String, String> {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(
      Cipher.DECRYPT_MODE,
      SecretKeySpec(Base64.decode(key, Base64.NO_WRAP), "AES"),
      GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)),
    )
    val json = JSONObject(String(cipher.doFinal(Base64.decode(ct, Base64.NO_WRAP)), Charsets.UTF_8))
    return json.keys().asSequence().associateWith { json.getString(it) }
  }

  /** The thread in front, or null. Its notification goes away, also on a return to the app. */
  fun setThreadOnScreen(context: Context, path: String?) {
    if (path == threadOnScreen) return
    threadOnScreen = path
    if (path == null) return
    clear(context, path)
    if (observing) return
    observing = true
    val app = context.applicationContext
    Handler(Looper.getMainLooper()).post {
      ProcessLifecycleOwner.get().lifecycle.addObserver(
        object : DefaultLifecycleObserver {
          override fun onStart(owner: LifecycleOwner) {
            threadOnScreen?.let { clear(app, it) }
          }
        },
      )
    }
  }

  /** `/threads/<environment>/<thread>` is the alert group `<environment>/<thread>`. */
  private fun clear(context: Context, path: String) {
    val group = path.removePrefix("/threads/").split('/').joinToString("/") { Uri.decode(it) }
    context.getSystemService(NotificationManager::class.java)
      .cancel(T3AgentNotifications.alertTag(group), 0)
  }
}
