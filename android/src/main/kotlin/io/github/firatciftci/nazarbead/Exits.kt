package io.github.firatciftci.nazarbead

import android.app.ApplicationExitInfo
import android.os.Build
import java.io.InputStream

private const val MAX_TRACE_BYTES = 4_000_000

private val JAVA_FRAME = Regex("""^\s+at (\S+)\.([^.\s(]+)\(([^:)]*)(?::(\d+))?\)$""")

/** Describes an exit that no exception handler sees: a freeze, or a crash in native code. */
internal fun describeExit(
    exit: ApplicationExitInfo,
    packageName: String,
): Problem? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null

    fun <T> read(parse: (InputStream) -> T) = runCatching { exit.traceInputStream?.use(parse) }.getOrNull()

    return when (exit.reason) {
        ApplicationExitInfo.REASON_ANR ->
            Problem("ANR", exit.description.orEmpty(), read(::readMainThread).orEmpty())

        ApplicationExitInfo.REASON_CRASH_NATIVE ->
            read { readTombstone(it.readBytes(), packageName) }
                ?: Problem("NativeCrash", exit.description.orEmpty(), emptyList())

        else -> null
    }
}

internal fun readMainThread(trace: InputStream): List<Frame> = trace
    .bufferedReader()
    .lineSequence()
    .dropWhile { !it.startsWith("\"main\"") }
    .takeWhile(String::isNotBlank)
    .mapNotNull(JAVA_FRAME::find)
    .map { match ->
        val (className, method, file, line) = match.destructured
        Frame.of(className, method, file, line.toIntOrNull())
    }.toList()

/** Reads the parts of a crash that Android stores as a `Tombstone` protocol buffer. */
internal fun readTombstone(
    bytes: ByteArray,
    packageName: String,
): Problem? {
    if (bytes.size > MAX_TRACE_BYTES) return null

    var crashed = 0L
    var signal = "NativeCrash"
    var message = ""
    val threads = mutableMapOf<Long, List<Frame>>()
    for (field in ProtoReader(bytes)) {
        when (field.number) {
            6 -> crashed = field.value
            10 ->
                for (part in field.message()) {
                    if (part.number == 2) signal = part.text()
                    if (part.number == 4 && message.isEmpty()) message = part.text()
                }
            14 -> message = field.text()
            16 -> {
                val entry = field.message().associateBy(ProtoField::number)
                threads[entry[1]?.value ?: 0] =
                    entry[2]
                        ?.message()
                        ?.filter { it.number == 4 }
                        ?.map { readNativeFrame(it.message(), packageName) }
                        .orEmpty()
            }
        }
    }

    return Problem(signal, message, threads[crashed].orEmpty())
}

private fun readNativeFrame(
    fields: ProtoReader,
    packageName: String,
): Frame {
    val parts = fields.associateBy(ProtoField::number)
    val path = parts[6]?.text().orEmpty()
    val build = parts[8]?.text().orEmpty()

    return Frame(
        file = path.substringAfterLast('/').substringAfterLast('!').ifEmpty { "unknown" },
        function =
            parts[4]?.text()?.ifEmpty { null } ?: build.ifEmpty { null }?.let { "$it+${parts[1]?.value ?: 0}" },
        line = null,
        own = path.startsWith("/data/app/") && "/$packageName-" in path,
    )
}

internal class ProtoField(val number: Int, val value: Long, private val bytes: ByteArray) {
    fun text() = String(bytes)

    fun message() = ProtoReader(bytes)
}

internal class ProtoReader(private val bytes: ByteArray) : Iterable<ProtoField> {
    override fun iterator(): Iterator<ProtoField> = iterator {
        var position = 0

        fun readNumber(): Long {
            var result = 0L
            var shift = 0
            while (true) {
                val byte = bytes[position++].toInt()
                result = result or ((byte and 0x7f).toLong() shl shift)
                if (byte >= 0) return result
                shift += 7
            }
        }

        fun readBytes(size: Int): ByteArray {
            val start = position
            position += size
            return bytes.copyOfRange(start, minOf(position, bytes.size))
        }

        while (position < bytes.size) {
            val key = readNumber()
            val number = (key ushr 3).toInt()
            when ((key and 7).toInt()) {
                0 -> yield(ProtoField(number, readNumber(), ByteArray(0)))
                1 -> yield(ProtoField(number, 0, readBytes(8)))
                2 -> yield(ProtoField(number, 0, readBytes(readNumber().toInt())))
                5 -> yield(ProtoField(number, 0, readBytes(4)))
                else -> return@iterator
            }
        }
    }
}
