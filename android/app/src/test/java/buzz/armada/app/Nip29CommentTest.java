package buzz.armada.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** The native half of nip29Threads.ts: who a comment is for, and which are in no group. */
public class Nip29CommentTest {
    private static JSONObject event(int kind, String content, String[]... tags) throws Exception {
        JSONArray list = new JSONArray();
        for (String[] tag : tags) list.put(new JSONArray(tag));
        return new JSONObject().put("kind", kind).put("content", content).put("tags", list);
    }

    private static String[] tag(String... parts) {
        return parts;
    }

    @Test
    public void aCommentOnMyThreadIsMineByUppercasePAlone() throws Exception {
        JSONObject top = event(1111, "hi", tag("h", "g"), tag("E", "root"), tag("K", "11"), tag("P", "me"));
        assertTrue(NotificationRelayService.addressedTo(top, "me"));
        assertFalse(NotificationRelayService.addressedTo(top, "you"));
        JSONObject nested = event(1111, "hi", tag("E", "root"), tag("P", "me"), tag("e", "other"), tag("p", "you"));
        assertFalse(NotificationRelayService.addressedTo(nested, "me"));
        assertTrue(NotificationRelayService.addressedTo(nested, "you"));
        assertFalse(NotificationRelayService.addressedTo(event(9, "hi", tag("P", "me")), "me"));
    }

    @Test
    public void onlyAThreadsCommentWithoutAGroupIsGeneral() throws Exception {
        assertTrue(NotificationRelayService.isGeneralComment(event(1111, "", tag("E", "r"), tag("K", "11"))));
        assertFalse(NotificationRelayService.isGeneralComment(event(1111, "", tag("h", "g"), tag("E", "r"), tag("K", "11"))));
        assertFalse(NotificationRelayService.isGeneralComment(event(1111, "", tag("E", "r"), tag("K", "1621"))));
        assertFalse(NotificationRelayService.isGeneralComment(event(9, "", tag("E", "r"), tag("K", "11"))));
    }

    @Test
    public void aReplysPointerIsNotItsText() throws Exception {
        assertEquals("yes", NotificationRelayService.withoutReplyPointer(event(9, "nostr:nevent1qqs\n\nyes", tag("q", "x"))));
        assertEquals("yes", NotificationRelayService.withoutReplyPointer(event(1111, "nostr:nevent1qqs\n\nyes", tag("q", "x"))));
        assertEquals("nostr:nevent1qqs", NotificationRelayService.withoutReplyPointer(event(9, "nostr:nevent1qqs", tag("q", "x"))));
        assertEquals("nostr:nevent1qqs\nyes", NotificationRelayService.withoutReplyPointer(event(9, "nostr:nevent1qqs\nyes")));
    }
}
