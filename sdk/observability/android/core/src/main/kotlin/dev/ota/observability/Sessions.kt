package dev.ota.observability

import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * One session per stretch of use: starts at the first activity resumed, ends 30 s after the last
 * pause. Every change is reported through [emit] with a higher `seq`. The open session lives in
 * `session.json`, so one left open by a process that died without a crash report is `abnormal` on the
 * next launch.
 */
class Sessions(
    dir: File,
    private val now: () -> Long,
    private val endAfterMs: Long = 30_000,
    private val emit: (SessionInfo) -> Unit,
) {
    private val file = File(dir, "session.json")

    private data class Open(
        val id: String,
        val seq: Int,
        val status: String,
        val startedAt: Long,
        val errors: Int,
        val pausedAt: Long?,
    )

    private var open: Open? = null
    private var recovered = false

    init {
        dir.mkdirs()
    }

    private fun read(): Open? =
        runCatching {
            val o = JSONObject(file.readText())
            Open(
                o.getString("id"),
                o.getInt("seq"),
                o.getString("status"),
                o.getLong("startedAt"),
                o.getInt("errors"),
                if (o.isNull("pausedAt")) null else o.getLong("pausedAt"),
            )
        }.getOrNull()

    private fun save(s: Open?) {
        open = s
        runCatching {
            if (s == null) {
                file.delete()
            } else {
                file.writeText(
                    JSONObject()
                        .put("id", s.id)
                        .put("seq", s.seq)
                        .put("status", s.status)
                        .put("startedAt", s.startedAt)
                        .put("errors", s.errors)
                        .put("pausedAt", s.pausedAt ?: JSONObject.NULL)
                        .toString(),
                )
            }
        }
    }

    private fun send(
        s: Open,
        endAt: Long = now(),
    ) = emit(SessionInfo(s.id, s.seq, s.status, Time.iso(s.startedAt), maxOf(0, endAt - s.startedAt), s.errors))

    @Synchronized
    fun onResumed() {
        // The previous process's session first: the app can resume before the launch work runs.
        recoverPrevious()
        val s = open
        if (s == null) {
            val started = Open(UUID.randomUUID().toString(), 1, "ok", now(), 0, null)
            save(started)
            send(started)
        } else if (s.pausedAt != null) {
            save(s.copy(pausedAt = null))
        }
    }

    @Synchronized
    fun onPaused() {
        open?.let { save(it.copy(pausedAt = now())) }
    }

    /** Ends the session when the app has been in the background for 30 s. */
    @Synchronized
    fun checkEnd() {
        val s = open ?: return
        val paused = s.pausedAt ?: return
        if (now() - paused < endAfterMs) return
        send(s.copy(seq = s.seq + 1), endAt = paused)
        save(null)
    }

    @Synchronized
    fun errored() {
        val s = open ?: return
        val next = s.copy(seq = s.seq + 1, status = if (s.status == "ok") "errored" else s.status, errors = s.errors + 1)
        save(next)
        send(next)
    }

    /** Called from the crash path, synchronously. */
    @Synchronized
    fun crashed() {
        val s = open ?: return
        send(s.copy(seq = s.seq + 1, status = "crashed"))
        save(null)
    }

    /**
     * Once per process, before this process opens its own session: a session left open by the
     * previous process ends (`ok` if it was in the background, else `abnormal`).
     */
    @Synchronized
    fun recoverPrevious() {
        if (recovered) return
        recovered = true
        val s = read() ?: return
        if (s.pausedAt != null) {
            send(s.copy(seq = s.seq + 1), endAt = s.pausedAt)
        } else {
            send(s.copy(seq = s.seq + 1, status = "abnormal"), endAt = s.startedAt)
        }
        file.delete()
        open = null
    }
}
