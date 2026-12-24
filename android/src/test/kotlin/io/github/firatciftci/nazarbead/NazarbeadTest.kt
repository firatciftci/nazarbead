package io.github.firatciftci.nazarbead

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.lang.reflect.InvocationTargetException
import java.time.Instant

class NazarbeadTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val at = Instant.parse("2026-12-01T10:00:00.000Z").toEpochMilli()

    private fun report(problem: Problem, causes: List<Problem> = emptyList()) =
        Report("shop-android", "3.2 (41)", "Android 16, Pixel 10", at, problem, causes)

    private fun problem(message: String) = Problem("Error", message, emptyList())

    private fun plain(value: Any): Any = when (value) {
        is JSONObject -> value.keys().asSequence().associateWith { plain(value.get(it)) }
        is JSONArray -> List(value.length()) { plain(value.get(it)) }
        else -> value
    }

    private fun outbox(folder: File, post: (ByteArray, String?) -> Int) =
        Outbox(lazyOf(folder), "https://shop.example/__errors", { "session=$it" }, post)

    private fun messages(folder: File) = folder.listFiles().orEmpty().sortedBy(File::getName).map {
        JSONObject(it.readText()).getString("message")
    }

    @Test
    fun anExceptionBecomesTheSharedSample() {
        val cause = IOException("closed").apply { stackTrace = emptyArray() }
        val error =
            IllegalStateException("No item", cause).apply {
                stackTrace =
                    arrayOf(
                        StackTraceElement("a.b", "c", "SourceFile", 12),
                        StackTraceElement("android.os.Looper", "loop", "Looper.java", 317),
                    )
            }
        val expected = JSONObject(File("../samples/android.json").readText())
        val actual = JSONObject(String(report(Problem.from(error), Problem.causesOf(error)).toBytes()))
        assertEquals(plain(expected), plain(actual))
    }

    @Test
    fun onlyLibrariesAreNotOwn() {
        fun own(name: String) = Frame.of(name, "run", null, -1).own
        assertEquals(listOf(true, true, true), listOf("com.shop.Cart", "a", "androidy.Cart").map(::own))
        assertEquals(
            listOf(false, false, false),
            listOf("java.lang.Thread", "com.google.Gson", "kotlin.Unit").map(::own),
        )
        assertEquals("Unknown Source", Frame.of("a", "b", null, -1).file)
        assertEquals(null, Frame.of("a", "b", null, -1).line)
    }

    @Test
    fun theSystemsWrappersAreSkipped() {
        fun <T : Throwable> T.at(className: String) = apply {
            stackTrace = arrayOf(StackTraceElement(className, "run", null, -1))
        }

        val own = IOException("closed").at("com.shop.Cart")
        assertEquals(own, Problem.unwrap(RuntimeException(own).at("android.app.ActivityThread")))
        val library = IOException("closed").at("okhttp3.Call")
        val wrapped = RuntimeException(InvocationTargetException(library).at("java.lang.reflect.Method"))
        assertEquals(library, Problem.unwrap(wrapped.at("com.android.internal.os.ZygoteInit")))
        val outer = RuntimeException(library).at("android.app.ActivityThread")
        assertEquals(outer, Problem.unwrap(outer))
    }

    @Test
    fun aHugeReportFitsTheServersLimit() {
        val frames = List(50) { Frame("x".repeat(300), "y".repeat(300), it, true) }
        val huge = Problem("Error", "ş".repeat(5000), frames)
        assertTrue(report(huge, List(4) { huge }).toBytes().size <= 32_768)
    }

    @Test
    fun aCrashIsSavedBeforeTheAppsOwnHandlerRuns() {
        val folder = temporary.newFolder()
        val original = Thread.getDefaultUncaughtExceptionHandler()
        var savedFirst = emptyList<String>()
        try {
            Thread.setDefaultUncaughtExceptionHandler { _, _ -> savedFirst = messages(folder) }
            Tracker("shop", "1", "Android", lazyOf(folder), outbox(folder) { _, _ -> 204 }).catchCrashes()
            Thread { error("fatal") }.apply { start() }.join()
        } finally {
            Thread.setDefaultUncaughtExceptionHandler(original)
        }

        assertEquals(listOf("fatal"), savedFirst)
    }

    @Test
    fun reportsWaitOnDiskUntilTheServerHasThem() {
        val folder = temporary.newFolder()
        val cookies = mutableListOf<String?>()
        var status = 503
        val outbox =
            outbox(folder) { _, cookie ->
                cookies.add(cookie)
                if (status == 0) throw IOException("offline")
                status
            }
        for (index in 1..25) {
            outbox.save(report(problem("$index")))
            Thread.sleep(2)
        }

        assertEquals((6..25).map(Int::toString), messages(folder))
        outbox.send()
        status = 0
        outbox.send()
        assertEquals(20, messages(folder).size)
        assertEquals(2, cookies.size)
        status = 400
        outbox.send()
        assertEquals(0, messages(folder).size)
        assertEquals("session=https://shop.example/__errors", cookies.last())
    }

    @Test
    fun theMainThreadIsReadFromAFreeze() {
        val trace =
            """
            ----- pid 1 at 2026-12-01 10:00:00 -----

            "Signal Catcher" daemon prio=10 tid=2 Runnable
              at com.shop.Other.run(Other.kt:1)

            "main" prio=5 tid=1 Sleeping
              | group="main" sCount=1
              at java.lang.Thread.sleep(Native method)
              - sleeping on <0x01> (a java.lang.Object)
              at com.shop.Cart.readTotal(SourceFile:12)
              at android.os.Looper.loop(Looper.java:317)

            "Late" prio=5 tid=3 Waiting
              at com.shop.Late.run(Late.kt:1)
            """.trimIndent()
        assertEquals(
            listOf(
                Frame("Native method", "java.lang.Thread.sleep", null, false),
                Frame("SourceFile", "com.shop.Cart.readTotal", 12, true),
                Frame("Looper.java", "android.os.Looper.loop", 317, false),
            ),
            readMainThread(trace.byteInputStream()),
        )
    }

    @Test
    fun aNativeCrashIsReadFromItsTombstone() {
        fun number(value: Long): ByteArray {
            var rest = value
            val bytes = mutableListOf<Byte>()
            do {
                val more = rest ushr 7 != 0L
                bytes.add(((rest and 0x7f) or if (more) 0x80 else 0).toByte())
                rest = rest ushr 7
            } while (more)
            return bytes.toByteArray()
        }

        fun field(id: Int, value: Long) = number(id * 8L) + number(value)

        fun field(id: Int, bytes: ByteArray) = number(id * 8L + 2) + number(bytes.size.toLong()) + bytes

        fun field(id: Int, text: String) = field(id, text.toByteArray())

        val app = "/data/app/~~x==/com.shop-y==/base.apk!libshop.so"
        val frames =
            field(4, field(1, 2052) + field(4, "readTotal(int)") + field(6, app) + field(8, "4f70d497")) +
                field(4, field(1, 300) + field(6, app) + field(8, "4f70d497aa")) +
                field(4, field(1, 9) + field(4, "abort") + field(6, "/apex/com.android.runtime/lib64/bionic/libc.so"))
        val tombstone =
            field(5, 70) + field(6, 71) + field(10, field(1, 11) + field(2, "SIGSEGV") + field(4, "SEGV_MAPERR")) +
                field(16, field(1, 70) + field(2, field(1, 70))) +
                field(16, field(1, 71) + field(2, field(1, 71) + frames))
        assertEquals(
            Problem(
                "SIGSEGV",
                "SEGV_MAPERR",
                listOf(
                    Frame("libshop.so", "readTotal(int)", null, true),
                    Frame("libshop.so", "4f70d497aa+300", null, true),
                    Frame("libc.so", "abort", null, false),
                ),
            ),
            readTombstone(tombstone, "com.shop"),
        )
    }
}
