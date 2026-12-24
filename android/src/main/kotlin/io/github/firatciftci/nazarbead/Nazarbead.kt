package io.github.firatciftci.nazarbead

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.system.exitProcess

/** Reports an app's crashes and handled errors to your own server. */
public object Nazarbead {
    @Volatile
    private var tracker: Tracker? = null

    /**
     * Starts catching crashes, and sends the reports that earlier launches could not.
     *
     * @param app The app's name, which the server must accept.
     * @param version The version and build, such as `3.2 (41)`.
     * @param endpoint The address that receives reports, such as `https://shop.example/__errors`.
     * @param cookies Returns the `Cookie` header for a URL, so that the server can tell who is signed in.
     * It runs in the background.
     */
    @JvmStatic
    @JvmOverloads
    @Synchronized
    public fun start(
        context: Context,
        app: String,
        version: String,
        endpoint: String,
        cookies: ((url: String) -> String?)? = null,
    ) {
        if (tracker != null) return

        val system = "Android ${Build.VERSION.RELEASE}, ${Build.MODEL}"
        val folder = lazy { File(context.noBackupFilesDir, "nazarbead") }
        val started = Tracker(app, version, system, folder, Outbox(folder, endpoint, cookies))
        tracker = started
        started.catchCrashes()
        started.send(context.applicationContext ?: context)
    }

    /** Reports an error that the app handled. Does nothing before `start`, and stops after 20 errors per launch. */
    @JvmStatic
    public fun capture(error: Throwable) {
        tracker?.capture(error)
    }
}

internal class Tracker(
    private val app: String,
    private val version: String,
    private val system: String,
    private val folder: Lazy<File>,
    private val outbox: Outbox,
) {
    private val captured = AtomicInteger()
    private val background =
        Executors.newSingleThreadExecutor { work ->
            Thread(work, "nazarbead").apply {
                isDaemon = true
                priority = Thread.MIN_PRIORITY
            }
        }

    fun catchCrashes() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()

        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching { outbox.save(describe(error, System.currentTimeMillis())) }
            previous?.uncaughtException(thread, error) ?: exitProcess(10)
        }
    }

    fun capture(error: Throwable) {
        if (captured.incrementAndGet() > MAX_CAPTURED) return

        val now = System.currentTimeMillis()
        inBackground {
            outbox.save(describe(error, now))
            outbox.send()
        }
    }

    fun send(context: Context) {
        val now = System.currentTimeMillis()

        inBackground {
            runCatching { saveExits(context, now) }
            outbox.send()
        }
    }

    private fun saveExits(
        context: Context,
        now: Long,
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return

        val file = File(folder.value.apply { mkdirs() }, "last-start")
        val last = runCatching { file.readLines() }.getOrNull()
        file.writeText("$now\n$version")

        val since = last?.getOrNull(0)?.toLongOrNull() ?: return
        val manager = context.getSystemService(ActivityManager::class.java) ?: return
        for (exit in manager.getHistoricalProcessExitReasons(null, 0, 0)) {
            val error = if (exit.timestamp > since) describeExit(exit, context.packageName) else null
            if (error != null) {
                outbox.save(Report(app, last.getOrNull(1) ?: version, system, exit.timestamp, error))
            }
        }
    }

    private fun describe(
        error: Throwable,
        at: Long,
    ): Report {
        val reported = Problem.unwrap(error)

        return Report(app, version, system, at, Problem.from(reported), Problem.causesOf(reported))
    }

    private fun inBackground(work: () -> Unit) {
        runCatching { background.execute { runCatching(work) } }
    }

    private companion object {
        const val MAX_CAPTURED = 20
    }
}
