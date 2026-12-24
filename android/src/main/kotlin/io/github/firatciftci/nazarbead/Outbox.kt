package io.github.firatciftci.nazarbead

import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/** Keeps reports on disk until the server has them. */
internal class Outbox(
    folder: Lazy<File>,
    private val endpoint: String,
    private val cookies: ((String) -> String?)?,
    private val post: (ByteArray, String?) -> Int = { body, cookie -> post(endpoint, body, cookie) },
) {
    private val folder by folder

    fun save(report: Report) {
        folder.mkdirs()
        val name = "${System.currentTimeMillis()}-${UUID.randomUUID()}"
        val unfinished = File(folder, name)
        unfinished.writeBytes(report.toBytes())
        unfinished.renameTo(File(folder, "$name.json"))
        files().dropLast(MAX_SAVED).forEach(File::delete)
    }

    fun send() {
        for (file in files()) {
            val cookie = runCatching { cookies?.invoke(endpoint) }.getOrNull()
            val status = runCatching { post(file.readBytes(), cookie) }.getOrNull() ?: return
            if (status >= 500 || status == 429) return

            file.delete()
        }
    }

    private fun files(): List<File> =
        folder.listFiles { file -> file.extension == "json" }?.sortedBy(File::getName).orEmpty()

    private companion object {
        const val MAX_SAVED = 20
        const val TIMEOUT = 15_000

        fun post(
            endpoint: String,
            body: ByteArray,
            cookie: String?,
        ): Int {
            val connection = URL(endpoint).openConnection() as HttpURLConnection

            return try {
                connection.requestMethod = "POST"
                connection.connectTimeout = TIMEOUT
                connection.readTimeout = TIMEOUT
                connection.doOutput = true
                connection.setRequestProperty("content-type", "application/json")
                if (!cookie.isNullOrEmpty()) connection.setRequestProperty("cookie", cookie)
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
                connection.responseCode
            } finally {
                connection.disconnect()
            }
        }
    }
}
