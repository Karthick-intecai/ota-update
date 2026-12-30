package dev.ota.observability

import java.io.File
import java.util.UUID

/**
 * Reports waiting to be sent, one file each, named `<millis>-<uuid>.json` so names sort oldest first.
 * Keeps at most [maxBytes] and nothing older than [maxAgeMs]; the oldest go first.
 */
class DiskQueue(
    private val dir: File,
    private val maxBytes: Long = 10L * 1024 * 1024,
    private val maxAgeMs: Long = 72L * 3600 * 1000,
    private val now: () -> Long = System::currentTimeMillis,
) {
    class Entry(
        val file: File,
        val json: String,
    )

    private fun files(): List<File> = (dir.listFiles { f -> f.name.endsWith(".json") } ?: emptyArray()).sortedBy { it.name }

    private fun timeOf(f: File) = f.name.substringBefore('-').toLongOrNull() ?: 0L

    /** Stores one report (synchronously, so crash handlers can call it). */
    @Synchronized
    fun add(json: String) {
        dir.mkdirs()
        val name = "${now().toString().padStart(15, '0')}-${UUID.randomUUID()}.json"
        val tmp = File(dir, "$name.tmp")
        tmp.writeText(json)
        tmp.renameTo(File(dir, name))
        trim()
    }

    @Synchronized
    fun trim() {
        val cutoff = now() - maxAgeMs
        val kept = files().filter { f -> (timeOf(f) >= cutoff).also { if (!it) f.delete() } }.toMutableList()
        var total = kept.sumOf { it.length() }
        while (total > maxBytes && kept.isNotEmpty()) {
            val f = kept.removeAt(0)
            total -= f.length()
            f.delete()
        }
    }

    /** Up to [max] reports, oldest first. */
    @Synchronized
    fun batch(max: Int = 100): List<Entry> {
        trim()
        return files().take(max).mapNotNull { f -> runCatching { Entry(f, f.readText()) }.getOrNull() }
    }

    @Synchronized
    fun remove(entries: List<Entry>) = entries.forEach { it.file.delete() }

    fun sizeBytes(): Long = files().sumOf { it.length() }
}
