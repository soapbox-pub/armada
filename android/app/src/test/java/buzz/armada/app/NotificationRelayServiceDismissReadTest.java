package buzz.armada.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

import org.junit.Test;

public class NotificationRelayServiceDismissReadTest {

    /** Dismissals held while the app is covered keep the newest stamp per room. */
    @Test
    public void heldReadStampsKeepTheNewestPerKey() {
        Map<String, Long> held = new HashMap<>();
        Map<String, Long> first = new HashMap<>();
        first.put("c2:general", 200L);
        first.put("dm:ana", 100L);
        NotificationRelayService.mergeReadStamps(held, first);

        Map<String, Long> second = new HashMap<>();
        second.put("c2:general", 150L);
        second.put("dm:ana", 300L);
        second.put("wss://r::g", 50L);
        NotificationRelayService.mergeReadStamps(held, second);

        assertEquals(Long.valueOf(200L), held.get("c2:general"));
        assertEquals(Long.valueOf(300L), held.get("dm:ana"));
        assertEquals(Long.valueOf(50L), held.get("wss://r::g"));
        assertEquals(3, held.size());
    }

    /** Reading a thread covers its own lines only; the channel's stamp covers every line. */
    @Test
    public void aThreadStampReadsOnlyItsThread() {
        String root = "a".repeat(64);
        Map<String, Long> times = new HashMap<>();
        times.put(root, 100_000L);
        Map<String, Long> read = new HashMap<>();
        assertFalse(NotificationRelayService.threadsRead(times, "wss://r::g", read));
        read.put(NotificationRelayService.threadReadKey(root), 100L);
        assertTrue(NotificationRelayService.threadsRead(times, "wss://r::g", read));

        times.put("", 90_000L); // the channel's chat, still unread
        assertFalse(NotificationRelayService.threadsRead(times, "wss://r::g", read));
        read.put("wss://r::g", 90L);
        assertTrue(NotificationRelayService.threadsRead(times, "wss://r::g", read));
    }

    @Test
    public void theThreadIsReadOffTheLink() {
        String root = "a".repeat(64);
        String id = "b".repeat(64);
        Set<String> none = Collections.emptySet();
        assertEquals(root, NotificationRelayService.threadIdOfUrl("/s/r/g/t/" + root + "/m/" + id, none));
        assertEquals("", NotificationRelayService.threadIdOfUrl("/s/r/g/m/" + id, none));
        assertEquals(id, NotificationRelayService.threadIdOfUrl("/s/r/g/m/" + id, Collections.singleton(id)));
        assertEquals("", NotificationRelayService.threadIdOfUrl("/s/r/g", none));
    }
}
