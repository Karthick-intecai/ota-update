package dev.ota.observability

/** Reads the main thread's Java frames from an Android ANR trace (`ApplicationExitInfo.traceInputStream`). */
object AnrTraceParser {
    private val FRAME = Regex("""^\s+at ([\w$.<>]+)\((?:([^:()]+):(\d+)|[^)]*)\)\s*$""")

    fun parse(text: String): List<Frame> {
        val lines = text.lines()
        val start = lines.indexOfFirst { it.startsWith("\"main\"") }
        if (start < 0) return emptyList()
        val frames = mutableListOf<Frame>()
        for (line in lines.drop(start + 1)) {
            if (line.isBlank()) break
            val m = FRAME.find(line) ?: continue
            frames += Frame(function = m.groupValues[1], file = m.groupValues[2].ifEmpty { null }, line = m.groupValues[3].toIntOrNull())
        }
        return frames
    }
}
