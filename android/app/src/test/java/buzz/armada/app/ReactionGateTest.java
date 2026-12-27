package buzz.armada.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import java.util.Set;

import org.json.JSONObject;
import org.junit.Test;

/**
 * A reaction readers don't count rings nobody (CORD-04 §8): the service reads the two
 * lists `reactionGateIn` in `src/concord/lib/channelJudges.ts` writes into its config.
 */
public class ReactionGateTest {
    @Test public void aDeniedReactorRingsNobody() {
        assertTrue(NotificationRelayService.reactionUncounted(Set.of("a"), null, "a"));
        assertFalse(NotificationRelayService.reactionUncounted(Set.of("a"), null, "b"));
    }

    @Test public void onlyTheListedReactRingWhereAMemberWithNoRoleCant() {
        assertFalse(NotificationRelayService.reactionUncounted(null, Set.of("owner"), "owner"));
        assertTrue(NotificationRelayService.reactionUncounted(null, Set.of("owner"), "b"));
    }

    @Test public void aCommentRingsByItsOwnLists() {
        assertNull(NotificationRelayService.commentRings(null, null, Set.of("a"), false, "a"));
        assertEquals(false, NotificationRelayService.commentRings(Set.of("a"), null, null, false, "a"));
        assertEquals(true, NotificationRelayService.commentRings(Set.of("a"), null, null, false, "b"));
        assertEquals(false, NotificationRelayService.commentRings(null, Set.of("owner"), Set.of("a"), false, "a"));
        assertEquals(true, NotificationRelayService.commentRings(null, Set.of("owner"), Set.of("a"), true, "a"));
    }

    @Test public void aPollPostRingsWithoutItsNote() throws Exception {
        String tags = "\"tags\":[[\"subject\",\"Lunch?\"],[\"option\",\"a\",\"A\"],[\"option\",\"b\",\"B\"],[\"poll_note\",\"See the poll\"]]}";
        JSONObject withText = new JSONObject("{\"kind\":9,\"content\":\"Where to?\\n\\nSee the poll\"," + tags);
        JSONObject alone = new JSONObject("{\"kind\":9,\"content\":\"See the poll\"," + tags);
        assertEquals("Where to?", NotificationRelayService.withoutPollNote(withText).getString("content"));
        assertEquals("Lunch?", NotificationRelayService.withoutPollNote(alone).getString("content"));
        JSONObject plain = new JSONObject("{\"kind\":9,\"content\":\"hi\",\"tags\":[]}");
        assertSame(plain, NotificationRelayService.withoutPollNote(plain));
    }

    @Test public void everyoneRingsWithNoList() {
        assertFalse(NotificationRelayService.reactionUncounted(null, null, "b"));
    }
}
