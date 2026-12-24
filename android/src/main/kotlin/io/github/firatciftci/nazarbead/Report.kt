package io.github.firatciftci.nazarbead

import org.json.JSONArray
import org.json.JSONObject
import java.lang.reflect.InvocationTargetException
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

private const val MAX_BYTES = 30_000
private const val MAX_CAUSES = 4
private const val MAX_TEXT = 300
private const val MAX_MESSAGE = 1000

private val FRAME_LIMITS = listOf(50, 25, 10, 5)

private val TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

private val LIBRARY =
    Regex(
        """^(?:java|javax|jdk|sun|libcore|dalvik|android|androidx|kotlin|kotlinx|com\.android|com\.google|""" +
            """com\.facebook\.(?:react|hermes|jni|soloader|yoga)|org\.(?:json|apache|chromium|jetbrains|intellij)|""" +
            """okhttp3|okio|retrofit2|io\.ktor|com\.squareup)\.""",
    )

internal data class Frame(val file: String, val function: String?, val line: Int?, val own: Boolean) {
    fun toJson(): JSONObject = JSONObject()
        .put("file", file.take(MAX_TEXT))
        .putOpt("function", function?.take(MAX_TEXT))
        .putOpt("line", line)
        .put("own", own)

    companion object {
        fun of(
            className: String,
            method: String,
            file: String?,
            line: Int?,
        ) = Frame(
            file = file ?: "Unknown Source",
            function = "$className.$method",
            line = line?.takeIf { it > 0 },
            own = !LIBRARY.containsMatchIn("$className."),
        )
    }
}

internal data class Problem(val type: String, val message: String, val stack: List<Frame>) {
    fun toJson(maxFrames: Int): JSONObject = JSONObject()
        .put("type", type.take(128))
        .put("message", message.take(MAX_MESSAGE))
        .put("stack", JSONArray(stack.take(maxFrames).map(Frame::toJson)))

    companion object {
        fun from(error: Throwable) = Problem(
            type = error.javaClass.name,
            message = error.message.orEmpty(),
            stack =
                error.stackTrace.take(FRAME_LIMITS.first()).map {
                    Frame.of(it.className, it.methodName, it.fileName, it.lineNumber)
                },
        )

        /** Goes past wrappers that show only the system's code, such as the ones around a failed `onCreate`. */
        fun unwrap(error: Throwable): Throwable {
            val chain = generateSequence(error) { it.cause }.take(MAX_CAUSES + 1).toList()

            return chain.firstOrNull { from(it).stack.any(Frame::own) }
                ?: chain.getOrElse(chain.indexOfLast { it is InvocationTargetException } + 1) { error }
        }

        fun causesOf(error: Throwable): List<Problem> =
            generateSequence(error.cause) { it.cause }.take(MAX_CAUSES).map(::from).toList()
    }
}

internal class Report(
    private val app: String,
    private val version: String,
    private val system: String,
    private val at: Long,
    private val problem: Problem,
    private val causes: List<Problem> = emptyList(),
) {
    fun toBytes(): ByteArray {
        var bytes = ByteArray(0)
        for (limit in FRAME_LIMITS) {
            bytes = toJson(limit).toString().toByteArray()
            if (bytes.size <= MAX_BYTES) break
        }

        return bytes
    }

    private fun toJson(maxFrames: Int): JSONObject = problem
        .toJson(maxFrames)
        .put("format", 1)
        .put("app", app)
        .put("platform", "android")
        .put("version", version)
        .put("at", TIME.format(Instant.ofEpochMilli(at)))
        .put("count", 1)
        .put("system", system)
        .apply {
            if (causes.isNotEmpty()) put("causes", JSONArray(causes.map { it.toJson(maxFrames) }))
        }
}
