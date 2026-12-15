package buzz.armada.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** A Concord member's encrypted picture through the avatar path (CORD-04 §10). */
public class CommunityPictureTest {
    private static final String KEY = "33".repeat(32);
    private static final String NONCE = "44".repeat(16);
    private static final String HASH = "22".repeat(32);

    @Test public void carriesThePointerBehindAFragmentTheFetchDrops() {
        String carried = CommunityPicture.encode("https://blossom.example/a", KEY, NONCE, HASH);
        CommunityPicture p = CommunityPicture.parse(carried);
        assertEquals("https://blossom.example/a", p.url);
        assertArrayEquals(ConcordCrypto.hexToBytes(KEY), p.key);
        assertArrayEquals(ConcordCrypto.hexToBytes(NONCE), p.nonce);
        assertEquals(HASH, p.hash);
    }

    @Test public void leavesAPlainPictureAlone() {
        assertNull(CommunityPicture.parse("https://example.com/me.png"));
        assertNull(CommunityPicture.parse(null));
    }

    @Test public void refusesAPointerThatCantBeOne() {
        assertNull(CommunityPicture.encode("http://blossom.example/a", KEY, NONCE, HASH));
        assertNull(CommunityPicture.encode("https://blossom.example/a#x", KEY, NONCE, HASH));
        assertNull(CommunityPicture.encode("https://blossom.example/a", "AB".repeat(32), NONCE, HASH));
        assertNull(CommunityPicture.encode("https://blossom.example/a", KEY, "4", HASH));
        assertNull(CommunityPicture.parse("https://blossom.example/a#c2pic=" + KEY + "." + NONCE));
    }
}
