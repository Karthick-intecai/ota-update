package dev.ota.observability

import org.json.JSONArray
import org.json.JSONObject

/**
 * Cuts a report to the server's per-field limits (`server/src/ingest/envelope.ts`) and to under
 * 200 KB, so the server never refuses or drops it. The crashing thread is kept whole; other
 * threads, images, breadcrumbs and the JS stack give way first.
 */
object Limits {
    const val MAX_REPORT_BYTES = 200_000
    private const val MAX_THREADS = 200
    private const val MAX_CRASHED_FRAMES = 500
    private const val MAX_OTHER_FRAMES = 100

    fun fit(event: JSONObject): JSONObject {
        val o = JSONObject(event.toString())
        o.optJSONObject("exception")?.let {
            cut(it, "type", 500)
            cut(it, "value", 5000)
        }
        cut(o, "message", 10_000)
        cut(o, "jsStack", 100_000)
        o.optJSONObject("tags")?.let { tags ->
            val fixed = JSONObject()
            tags.keys().forEach { k -> fixed.put(k.take(200), tags.opt(k).toString().take(1000)) }
            o.put("tags", fixed)
        }
        o.optJSONArray("breadcrumbs")?.let { crumbs ->
            val kept = JSONArray()
            for (i in maxOf(0, crumbs.length() - 100) until crumbs.length()) {
                val c = crumbs.optJSONObject(i) ?: continue
                cut(c, "category", 100)
                cut(c, "message", 2000)
                kept.put(c)
            }
            o.put("breadcrumbs", kept)
        }
        o.optJSONArray("threads")?.let { o.put("threads", fitThreads(it)) }
        o.optJSONArray("images")?.let { images ->
            val kept = JSONArray()
            for (i in 0 until minOf(images.length(), 2000)) {
                images.optJSONObject(i)?.let { cut(it, "name", 500) }?.let(kept::put)
            }
            o.put("images", kept)
        }
        shrink(o)
        return o
    }

    private fun fitThreads(threads: JSONArray): JSONArray {
        val all = (0 until threads.length()).mapNotNull { threads.optJSONObject(it) }
        val ordered = all.filter { it.optBoolean("crashed") } + all.filterNot { it.optBoolean("crashed") }
        val kept = JSONArray()
        ordered.take(MAX_THREADS).forEach { t ->
            val max = if (t.optBoolean("crashed")) MAX_CRASHED_FRAMES else MAX_OTHER_FRAMES
            val frames = t.optJSONArray("frames") ?: JSONArray()
            val cutFrames = JSONArray()
            for (i in 0 until minOf(frames.length(), max)) {
                frames.optJSONObject(i)?.let { f ->
                    cut(f, "function", 1000)
                    cut(f, "module", 500)
                    cut(f, "file", 1000)
                    cutFrames.put(f)
                }
            }
            cut(t, "name", 200)
            kept.put(t.put("frames", cutFrames))
        }
        return kept
    }

    private fun size(o: JSONObject) = o.toString().toByteArray(Charsets.UTF_8).size

    /** Drops the least useful parts, in order, until the report is small enough. */
    private fun shrink(o: JSONObject) {
        val steps: List<(JSONObject) -> Unit> =
            listOf(
                { keepThreads(it, 20) },
                { it.remove("images") },
                { keepThreads(it, 0) },
                { it.remove("breadcrumbs") },
                { cut(it, "jsStack", 20_000) },
                { cut(it, "message", 2000) },
            )
        for (step in steps) {
            if (size(o) <= MAX_REPORT_BYTES) return
            step(o)
        }
    }

    /** Keeps the crashing threads and at most [others] of the rest. */
    private fun keepThreads(
        o: JSONObject,
        others: Int,
    ) {
        val threads = o.optJSONArray("threads") ?: return
        val kept = JSONArray()
        var left = others
        for (i in 0 until threads.length()) {
            val t = threads.optJSONObject(i) ?: continue
            if (t.optBoolean("crashed")) {
                kept.put(t)
            } else if (left > 0) {
                kept.put(t)
                left--
            }
        }
        o.put("threads", kept)
    }

    private fun cut(
        o: JSONObject,
        key: String,
        max: Int,
    ): JSONObject {
        val v = o.opt(key)
        if (v is String && v.length > max) o.put(key, v.take(max))
        return o
    }
}
