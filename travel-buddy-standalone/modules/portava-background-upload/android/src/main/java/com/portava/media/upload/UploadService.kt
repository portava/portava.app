package com.portava.media.upload

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.LocaleList
import android.os.Looper

internal object UploadRuntime {
  @Volatile var running = false
  @Volatile var onUserCancel: ((String) -> Unit)? = null
  private var instance: UploadEngine? = null
  fun wasCancelled(context: Context, key: String): Boolean = context.getSharedPreferences("portava_upload_cancellations", Context.MODE_PRIVATE).contains(key)
  @Synchronized fun rememberCancellation(context: Context, key: String) {
    val prefs = context.getSharedPreferences("portava_upload_cancellations", Context.MODE_PRIVATE)
    val edit = prefs.edit()
    prefs.all.entries.sortedByDescending { (it.value as? Long) ?: 0L }.drop(99).forEach { edit.remove(it.key) }
    // Only opaque queue job IDs and timestamps; never URLs, tokens, filenames or account identifiers.
    edit.putLong(key, System.currentTimeMillis()).commit()
  }
  @Synchronized fun engine(context: Context): UploadEngine = instance ?: UploadEngine(listOf(context.cacheDir, context.filesDir)).also { instance = it }
}

/** The language and the channel of the notice. */
internal object UploadNotice {
  const val CHANNEL = "portava_media_uploads"
  private fun stored(context: Context) = context.getSharedPreferences("portava_upload_notice", Context.MODE_PRIVATE)
  private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)
  /** In the app's own language once the app has told it; until then in the phone's, chosen as the app chooses it. */
  fun words(context: Context): UploadWords {
    val app = stored(context).getString("language", null)
    return UploadWords.of(if (app != null) listOf(app) else LocaleList.getDefault().toLanguageTags().split(','))
  }
  /** Of a channel that is there already, only the name changes: what a person has set for it stays. */
  fun createChannel(context: Context) {
    if (Build.VERSION.SDK_INT >= 26) manager(context).createNotificationChannel(
      NotificationChannel(CHANNEL, words(context).channel, NotificationManager.IMPORTANCE_LOW))
  }
  /** Told at every start of the app, and kept because this service can also start without JavaScript. */
  fun setLanguage(context: Context, language: String) {
    stored(context).edit().putString("language", language).apply()
    // Android's settings show the name, also while nothing uploads.
    if (Build.VERSION.SDK_INT >= 26 && manager(context).getNotificationChannel(CHANNEL) != null) createChannel(context)
  }
}

/** Visible, bounded dataSync service; never restarts with an old account's signed URLs. */
class UploadService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private val update = Runnable {
    val (count, _) = engine.snapshot()
    if (count == 0) stopSelf() else getSystemService(NotificationManager::class.java).notify(ID, notification())
  }
  private val engine get() = UploadRuntime.engine(this)
  override fun onCreate() {
    super.onCreate()
    UploadNotice.createChannel(this)
    UploadRuntime.running = true
    engine.changed = { handler.removeCallbacks(update); handler.postDelayed(update, 200) }
  }
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == CANCEL) {
      // A notification can outlive its transfer or even the app process. Never infer
      // the tapped job from the current binding, including for older untagged actions.
      val job = intent.data?.takeIf { it.scheme == CANCEL_SCHEME }?.schemeSpecificPart
      if (job != null && job.length in 1..200) {
        UploadRuntime.rememberCancellation(this, job)
        if (engine.ownerKey() == job) {
          engine.clear(job)
          UploadRuntime.onUserCancel?.invoke(job)
        }
      }
      if (engine.snapshot().first == 0) stopSelf(startId)
      return START_NOT_STICKY
    }
    try {
      if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      else startForeground(ID, notification())
    } catch (_: Exception) {
      engine.cancelAll(); stopSelf(); return START_NOT_STICKY
    }
    engine.start()
    return START_NOT_STICKY
  }
  private fun notification(): Notification {
    val (count, progress) = engine.snapshot()
    val words = UploadNotice.words(this)
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, UploadNotice.CHANNEL) else Notification.Builder(this)
    builder.setSmallIcon(android.R.drawable.stat_sys_upload).setContentTitle(words.title)
      .setContentText(words.transfers(count))
      .setOnlyAlertOnce(true).setOngoing(true).setProgress(100, progress, count == 0)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
    engine.ownerKey()?.let { job ->
      // Intent data participates in PendingIntent identity. The key is an opaque
      // queue job ID and contains no account, path or upload URL.
      val action = Intent(this, UploadService::class.java).setAction(CANCEL)
        .setData(Uri.fromParts(CANCEL_SCHEME, job, null))
      val cancel = PendingIntent.getService(this, 1, action, PendingIntent.FLAG_IMMUTABLE)
      builder.addAction(Notification.Action.Builder(null, words.cancel, cancel).build())
    }
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }
    return builder.build()
  }
  override fun onTimeout(startId: Int, fgsType: Int) { engine.cancelAll(); stopSelf() }
  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    engine.changed = null
    engine.cancelAll()
    UploadRuntime.running = false
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
  override fun onBind(intent: Intent?): IBinder? = null
  companion object {
    private const val ID = 20741
    private const val CANCEL_SCHEME = "portava-upload"
    const val CANCEL = "com.portava.media.upload.CANCEL"
  }
}
