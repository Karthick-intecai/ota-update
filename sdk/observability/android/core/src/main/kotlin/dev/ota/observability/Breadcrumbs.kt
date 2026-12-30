package dev.ota.observability

/** The last 100 steps before a report, oldest first. Thread-safe. */
class Breadcrumbs(
    private val max: Int = 100,
) {
    private val items = ArrayDeque<Breadcrumb>()

    @Synchronized
    fun add(b: Breadcrumb) {
        items.addLast(b)
        while (items.size > max) items.removeFirst()
    }

    @Synchronized
    fun snapshot(): List<Breadcrumb> = items.toList()
}
