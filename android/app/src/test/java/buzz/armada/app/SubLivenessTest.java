package buzz.armada.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** A Concord wrap is dated by its arrival only once the Concord sub itself is live. */
public class SubLivenessTest {
    private static final String CONCORD = "a2-1";
    private static final String DM17 = "a7-1";

    @Test
    public void theInboxEoseDoesNotMakeTheConcordReplayLive() {
        SubLiveness concord = new SubLiveness(CONCORD);
        concord.onReqSent(DM17);
        concord.onReqSent(CONCORD);
        // The inbox answers first; the Concord backlog is still replaying.
        concord.onEose(DM17);
        assertFalse(concord.isLive());
        concord.onEose(CONCORD);
        assertTrue(concord.isLive());
    }

    @Test
    public void aReSentConcordReqReplaysAgainUntilItsOwnEose() {
        SubLiveness concord = new SubLiveness(CONCORD);
        concord.onReqSent(CONCORD);
        concord.onEose(CONCORD);
        // A reconfigure re-sends only the Concord REQ (a channel joined).
        concord.onReqSent(CONCORD);
        assertFalse(concord.isLive());
        // Another sub's REQ going out leaves it as it is.
        concord.onEose(CONCORD);
        concord.onReqSent(DM17);
        assertTrue(concord.isLive());
    }

    @Test
    public void aClosedSocketIsNotLive() {
        SubLiveness concord = new SubLiveness(CONCORD);
        concord.onReqSent(CONCORD);
        concord.onEose(CONCORD);
        concord.reset();
        assertFalse(concord.isLive());
    }
}
