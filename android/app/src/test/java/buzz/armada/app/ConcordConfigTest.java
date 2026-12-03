package buzz.armada.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

/** The Concord plane's shapes: v3 as nativeConcordConfig.ts writes it, and the per-channel array before it. */
public class ConcordConfigTest {
    private static final String LEGACY = "["
            + "{\"communityId\":\"c1\",\"communityName\":\"One\",\"channelId\":\"a\",\"channelName\":\"general\","
            + "\"relays\":[\"wss://r1\",\"wss://r2\"],\"streams\":[{\"pk\":\"pa\",\"convKey\":\"ka\",\"epoch\":\"3\"}],"
            + "\"banned\":[\"b1\",\"b2\"],\"mentionEveryoneAuthors\":[\"o\"],\"timerSecs\":60,"
            + "\"communityImage\":{\"url\":\"https://x/i\"},\"nicknames\":{\"m\":\"Moe\"},\"joinedAtMs\":5,\"mentionOnly\":true},"
            + "{\"communityId\":\"c1\",\"communityName\":\"One\",\"channelId\":\"r\",\"channelName\":\"staff\","
            + "\"relays\":[\"wss://r1\",\"wss://r2\"],\"streams\":[{\"pk\":\"pr\",\"convKey\":\"kr\",\"epoch\":\"3\"}],"
            + "\"banned\":[\"b1\",\"b2\"],\"mentionEveryoneAuthors\":[\"o\"],\"postAuthors\":[\"o\",\"s\"],\"reactors\":[\"o\",\"s\"],\"timerSecs\":60},"
            + "{\"communityId\":\"c1\",\"communityName\":\"One\",\"channelId\":\"r\",\"channelName\":\"staff\","
            + "\"relays\":[\"wss://r1\",\"wss://r2\"],\"streams\":[{\"pk\":\"pw\",\"convKey\":\"kw\",\"epoch\":\"3\",\"wepoch\":\"1\"}],"
            + "\"banned\":[\"b1\",\"b2\"],\"mentionEveryoneAuthors\":[\"o\"],\"postAuthors\":[\"o\"],\"reactors\":[\"o\",\"s\"],\"timerSecs\":60},"
            + "{\"communityId\":\"c2\",\"communityName\":\"Two\",\"channelId\":\"a\",\"channelName\":\"general\","
            + "\"relays\":[\"wss://r3\"],\"streams\":[{\"pk\":\"p2\",\"convKey\":\"k2\",\"epoch\":\"1\"}],\"timerSecs\":0}"
            + "]";

    @Test public void readsThePerChannelArrayAsCommunitiesChannelsAndStreams() {
        ConcordConfig config = ConcordConfig.parse(LEGACY);
        assertEquals(2, config.communities.size());
        assertEquals(3, config.channels.size());
        assertEquals(4, config.streamCount());
        ConcordConfig.Community one = config.communities.get("c1");
        assertEquals("One", one.name);
        assertEquals(java.util.List.of("wss://r1", "wss://r2"), one.relays);
        assertEquals(60, one.timerSecs);
        assertEquals(5, one.joinedAtMs);
        assertEquals("Moe", one.nicknames.optString("m"));
        assertTrue(config.channels.get(ConcordConfig.channelKey("c1", "a")).mentionOnly);
        ConcordConfig.Channel staff = config.channels.get(ConcordConfig.channelKey("c1", "r"));
        assertEquals(2, staff.streams.size());
        assertEquals(java.util.Set.of("o", "s"), staff.streams.get(0).postAuthors);
        assertEquals(java.util.Set.of("o"), staff.streams.get(1).postAuthors);
        assertEquals("1", staff.streams.get(1).wepoch);
        assertNull(staff.streams.get(0).wepoch);
        assertNull(config.channels.get(ConcordConfig.channelKey("c1", "a")).streams.get(0).postAuthors);
    }

    @Test public void v3RoundTripsAndSharesOneSetPerDistinctList() {
        String v3 = ConcordConfig.parse(LEGACY).toJson();
        ConcordConfig config = ConcordConfig.parse(v3);
        assertEquals(v3, config.toJson());
        ConcordConfig.Channel staff = config.channels.get(ConcordConfig.channelKey("c1", "r"));
        ConcordConfig.Channel general = config.channels.get(ConcordConfig.channelKey("c1", "a"));
        assertSame(staff.mentionEveryoneAuthors, general.mentionEveryoneAuthors);
        assertSame(staff.reactors, staff.streams.get(0).postAuthors);
        assertEquals(java.util.Set.of("b1", "b2"), config.communities.get("c1").banned);
    }

    @Test public void writesOnlyCommunitiesAChannelStillNames() throws Exception {
        ConcordConfig config = ConcordConfig.parse(LEGACY);
        config.removeCommunities(java.util.Set.of("c2"));
        JSONObject out = new JSONObject(config.toJson());
        assertEquals(1, out.getJSONArray("communities").length());
        assertEquals(2, out.getJSONArray("channels").length());
    }

    @Test public void unreadableOrAbsentIsEmpty() {
        assertTrue(ConcordConfig.parse(null).isEmpty());
        assertTrue(ConcordConfig.parse("not json").isEmpty());
        assertFalse(ConcordConfig.hasChannels("{\"v\":3,\"sets\":[],\"communities\":[],\"channels\":[]}"));
        assertTrue(ConcordConfig.hasChannels(LEGACY));
    }

    @Test public void aChannelNamingNoCommunityIsDropped() {
        ConcordConfig config = ConcordConfig.parse("{\"v\":3,\"sets\":[[]],\"communities\":[],"
                + "\"channels\":[{\"community\":0,\"id\":\"x\",\"mentionEveryoneAuthors\":0,\"streams\":[{\"pk\":\"p\"}]}]}");
        assertTrue(config.isEmpty());
    }
}
