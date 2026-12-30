package dev.ota.observability

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class QueueAndCrumbsTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun breadcrumbsKeepLast100() {
        val b = Breadcrumbs()
        repeat(150) { b.add(Breadcrumb("t", "app", "m$it")) }
        val all = b.snapshot()
        assertEquals(100, all.size)
        assertEquals("m50", all.first().message)
        assertEquals("m149", all.last().message)
    }

    @Test fun batchIsOldestFirstAndCapped() {
        val clock = FakeClock()
        val q = DiskQueue(tmp.root, now = clock)
        repeat(120) {
            clock.now += 1
            q.add("{\"n\":$it}")
        }
        val batch = q.batch()
        assertEquals(100, batch.size)
        assertEquals("{\"n\":0}", batch.first().json)
        q.remove(batch)
        assertEquals(20, q.batch().size)
    }

    @Test fun dropsOldestBeyondMaxBytes() {
        val clock = FakeClock()
        val q = DiskQueue(tmp.root, maxBytes = 1000, now = clock)
        val big = "x".repeat(300)
        repeat(5) {
            clock.now += 1
            q.add("{\"n\":$it,\"p\":\"$big\"}")
        }
        val left = q.batch().map { it.json.substring(5, 6) }
        assertEquals(listOf("2", "3", "4"), left)
        assertTrue(q.sizeBytes() <= 1000)
    }

    @Test fun dropsOlderThanMaxAge() {
        val clock = FakeClock()
        val q = DiskQueue(tmp.root, now = clock)
        q.add("{\"old\":1}")
        clock.now += 73L * 3600 * 1000
        q.add("{\"new\":1}")
        assertEquals(listOf("{\"new\":1}"), q.batch().map { it.json })
    }
}
