package buzz.armada.app.db

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Concord chat-ingress rules the background service writes through,
 * ported from `rumorStore.ts` / `kinds.ts` alongside the code.
 *
 * These are the rules that make a second writer safe. The WebView and the
 * service both file chat rumors into `c2:<communityIdHex>`, and neither fact
 * they turn on survives the write — the seal form is not stored, and every
 * plane shares that one tenant — so a rule only one writer applies is a row the
 * other's readers trust for something it never was.
 */
class ConcordTest {

    private val community = "ab".repeat(32)
    private val now = 1_000_000L

    @Test
    fun `stores an ordinary chat message`() {
        assertTrue(Concord.storable(community, Concord.SEAL_ENCRYPTED, rumor(kind = 9), now))
    }

    @Test
    fun `keeps every chat kind, including ones the timeline does not read`() {
        // A denylist, so kinds outside the timeline's own list still store —
        // 3310 is the WebXDC signal, read by its own query, and 1740 the
        // CORD-08 timer notice.
        for (kind in listOf(5, 7, 9, 1018, 1068, 1111, 1740, 3302, 3310, 8333, 9735, 31922, 31923, 31925)) {
            assertTrue("kind $kind", Concord.storable(community, Concord.SEAL_ENCRYPTED, rumor(kind), now))
        }
    }

    @Test
    fun `refuses a rumor whose kind belongs to another plane`() {
        // The reverse splice: a member of ANY channel holds its stream key
        // legitimately, so the channel binding proves nothing here. A plane is
        // read back by kind, and a stored rumor keeps no seal for the fold to
        // check the form of, so this is the only place it can be refused.
        for (kind in listOf(3308, 3306, 3309, 3312, 3314, 3315, 3303)) {
            assertFalse("kind $kind", Concord.storable(community, Concord.SEAL_ENCRYPTED, rumor(kind), now))
        }
    }

    @Test
    fun `refuses a chat rumor that did not arrive under an encrypted seal`() {
        // A plaintext seal would make the message a standalone signed artifact
        // any relay could display (CORD-02 §5).
        assertFalse(Concord.storable(community, 20014, rumor(kind = 9), now))
    }

    @Test
    fun `refuses a rumor with no community to file it under`() {
        assertFalse(Concord.storable("", Concord.SEAL_ENCRYPTED, rumor(kind = 9), now))
    }

    @Test
    fun `a channel tag cannot move a plane kind past the refusal`() {
        val forged = rumor(kind = 3308, tags = listOf(listOf("channel", "cd".repeat(32)), listOf("epoch", "0")))
        assertFalse(Concord.storable(community, Concord.SEAL_ENCRYPTED, forged, now))
    }

    @Test
    fun `refuses a writer epoch at the read address`() {
        // CORD-03 §3: the timeline stands a stored `wepoch` as a writer's post.
        val forged = rumor(kind = 9, tags = listOf(listOf("wepoch", "1")))
        assertFalse(Concord.storable(community, Concord.SEAL_ENCRYPTED, forged, now))
    }

    @Test
    fun `files a writer address's rumor only under the writer epoch that opened it`() {
        val post = rumor(kind = 9, tags = listOf(listOf("wepoch", "2")))
        assertTrue(Concord.storable(community, Concord.SEAL_ENCRYPTED, post, now, wepoch = "2"))
        assertFalse(Concord.storable(community, Concord.SEAL_ENCRYPTED, post, now, wepoch = "3"))
        assertFalse(Concord.storable(community, Concord.SEAL_ENCRYPTED, rumor(kind = 9), now, wepoch = "2"))
    }

    @Test
    fun `refuses a chat rumor whose NIP-40 deadline has passed`() {
        // CORD-08 §3: the WebView refuses an expired rumor at ingest and its
        // sweep only walks what the read filter already hides — a second
        // writer storing one would plant a disappearing message past its
        // deadline.
        val expired = rumor(kind = 9, tags = listOf(listOf("expiration", (now - 1).toString())))
        assertFalse(Concord.storable(community, Concord.SEAL_ENCRYPTED, expired, now))
        val atDeadline = rumor(kind = 9, tags = listOf(listOf("expiration", now.toString())))
        assertFalse(Concord.storable(community, Concord.SEAL_ENCRYPTED, atDeadline, now))
    }

    @Test
    fun `stores a chat rumor whose NIP-40 deadline is still ahead`() {
        val live = rumor(kind = 9, tags = listOf(listOf("expiration", (now + 60).toString())))
        assertTrue(Concord.storable(community, Concord.SEAL_ENCRYPTED, live, now))
    }

    @Test
    fun `a malformed expiration tag is no deadline, not an expired one`() {
        // A garbage tag must not be able to hide a message (the WebView's
        // `expirationOf` reads it the same way).
        val garbage = rumor(kind = 9, tags = listOf(listOf("expiration", "soon")))
        assertTrue(Concord.storable(community, Concord.SEAL_ENCRYPTED, garbage, now))
    }

    @Test
    fun `reads a rumor's time to the millisecond off its first ms tag, as resolveMs does`() {
        assertEquals(5_000L, Concord.resolvedMs(5, emptyList()))
        assertEquals(5_042L, Concord.resolvedMs(5, listOf(listOf("ms", "42"))))
        assertEquals(5_999L, Concord.resolvedMs(5, listOf(listOf("ms", "999"), listOf("ms", "x"))))
        for (bad in listOf("1000", "042", "+5", " 5", "1e2", "", "-1")) {
            assertEquals("ms $bad", null, Concord.resolvedMs(5, listOf(listOf("ms", bad))))
        }
        assertEquals(null, Concord.resolvedMs(5, listOf(listOf("ms"))))
    }

    @Test
    fun `refuses a chat rumor whose ms tag is malformed (CORD-02 §4)`() {
        assertFalse(Concord.storable(community, Concord.SEAL_ENCRYPTED, rumor(kind = 9, tags = listOf(listOf("ms", "1000"))), now))
        assertTrue(Concord.storable(community, Concord.SEAL_ENCRYPTED, rumor(kind = 9, tags = listOf(listOf("ms", "7"))), now))
    }

    @Test
    fun `names the tenant per community`() {
        assertEquals("c2:$community", Concord.tenant(community))
    }

    @Test
    fun `records the arrival of a chat message whose sender's date was off`() {
        val channel = "cd".repeat(32)
        // Dated 1_000_000 by its sender; arrived three minutes later.
        val fact = org.json.JSONObject(Concord.arrivalFact("me", rumor(kind = 9), channel, now + 180)!!)
        assertEquals(now + 180, fact.getLong("at"))
        assertEquals(now, fact.getLong("sent"))
        assertEquals(channel, fact.getString("channel"))
        assertEquals("c2at:me:id-9", Concord.arrivalKey("me", "id-9"))
        assertTrue(Concord.arrivalFact("me", rumor(kind = 1111), channel, now + 180) != null)
    }

    @Test
    fun `records no arrival within the skew, for a side event, or for the viewer's own`() {
        val channel = "cd".repeat(32)
        assertEquals(null, Concord.arrivalFact("me", rumor(kind = 9), channel, now + 2))
        assertEquals(null, Concord.arrivalFact("me", rumor(kind = 7), channel, now + 180))
        assertEquals(null, Concord.arrivalFact("alice", rumor(kind = 9), channel, now + 180))
        // Dated after it arrived (a fast clock): never read, so never recorded.
        assertEquals(null, Concord.arrivalFact("me", rumor(kind = 9), channel, now - 180))
        assertFalse(Concord.arrivalCounts(3302, now, now + 180))
    }

    @Test
    fun `a chat delete the service files leaves its author's rows on the other planes`() {
        // A Control edition and a Kick by alice, filed by the WebView. A chat kind 5
        // deletes chat; Control and the Guestbook change only by their own rumors
        // (CORD-03 §2, CORD-04 §1).
        val db = SqliteArmadaDb(BundledSqlDriver(":memory:"))
        try {
            val tenant = Concord.tenant(community)
            val edition = Rumor.of("e".repeat(64), "alice", now - 60, 3308, emptyList(), "")!!
            val kick = Rumor.of("f".repeat(64), "alice", now - 60, 3309, listOf(listOf("p", "b".repeat(64))), "")!!
            db.event(tenant, edition)
            db.event(tenant, kick)

            // What `ServiceStore.storeConcordRumor` does with a delete the service hears.
            val delete = Rumor.of("d".repeat(64), "alice", now, 5, listOf(listOf("e", edition.id), listOf("e", kick.id)), "")!!
            assertTrue(Concord.storable(community, Concord.SEAL_ENCRYPTED, delete, now))
            db.event(tenant, delete)

            val ids = db.query(tenant, listOf(JSONObject())).map { it.id }.toSet()
            assertEquals(setOf(edition.id, kick.id, delete.id), ids)
        } finally {
            db.close()
        }
    }

    private fun rumor(
        kind: Int,
        tags: List<List<String>> = emptyList(),
    ): Rumor = Rumor.of("id-$kind", "alice", 1_000_000L, kind, tags, "hello")!!
}
