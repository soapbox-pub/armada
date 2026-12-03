package buzz.armada.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

/**
 * What the Concord plane of the notification config costs the plugin and the
 * service, on an account shaped like a measured one (34 communities, ~290
 * subscriptions, author lists up to ~580 keys; concordSubsFixture.ts on the web
 * side). Prints the numbers; asserts only that the v3 shape stays small.
 *
 * <p>The per-channel shape v3 replaced, through the code that read it (this
 * fixture, desktop JVM): stored 2,017 KB; plugin parse on replace 18.7 ms; plugin
 * merge 131 ms; service parse 16.6 ms, retaining 3.9 MB in 1,228 per-channel Sets.
 */
public class NativeConfigBenchmarkTest {

    static final class Rng {
        long s;
        Rng(long seed) { s = seed; }
        double next() { s ^= s << 13; s ^= s >>> 7; s ^= s << 17; return (s >>> 11) / (double) (1L << 53); }
        String hex(int n) {
            StringBuilder b = new StringBuilder();
            while (b.length() < n) b.append(String.format("%016x", (long) (next() * Long.MAX_VALUE)));
            return b.substring(0, n);
        }
        List<String> keys(int n) { List<String> l = new ArrayList<>(); for (int i = 0; i < n; i++) l.add(hex(64)); java.util.Collections.sort(l); return l; }
    }

    // channels, restricted, members, banned, relays, nicknames, roleMentions(0/1)
    static int[][] shapes() {
        List<int[]> out = new ArrayList<>();
        out.add(new int[] {22, 6, 583, 330, 5, 2, 1});
        out.add(new int[] {18, 4, 310, 20, 5, 1, 1});
        out.add(new int[] {16, 3, 220, 12, 4, 0, 0});
        out.add(new int[] {14, 2, 180, 8, 4, 1, 1});
        out.add(new int[] {12, 2, 120, 6, 4, 0, 0});
        out.add(new int[] {12, 1, 90, 4, 4, 0, 0});
        for (int i = 0; i < 28; i++) {
            out.add(new int[] {3 + (i % 7), i % 5 == 0 ? 1 : 0, 20 + (i * 13) % 60, i % 4, 3 + (i % 3), i % 6 == 0 ? 1 : 0, i % 3 == 0 ? 1 : 0});
        }
        return out.toArray(new int[0][]);
    }

    /** The legacy per-channel array, shaped like concordSubsFixture.ts. */
    static JSONArray legacyFixture() throws Exception {
        Rng r = new Rng(1);
        JSONArray subs = new JSONArray();
        int c = 0;
        for (int[] sh : shapes()) {
            String community = r.hex(64);
            JSONArray relays = new JSONArray();
            for (int i = 0; i < sh[4]; i++) relays.put("wss://relay" + c + "-" + i + ".example");
            JSONArray banned = new JSONArray(r.keys(sh[3]));
            List<String> members = r.keys(sh[2]);
            JSONArray roleMentions = new JSONArray().put(new JSONObject().put("id", r.hex(32)).put("name", "mods").put("anyone", false));
            JSONArray posterList = new JSONArray(members.subList(0, Math.max(1, (int) (members.size() * 0.8))));
            JSONArray staff = new JSONArray(members.subList(0, Math.min(4, members.size())));
            JSONObject image = new JSONObject().put("url", "https://blossom.example/" + r.hex(64))
                    .put("key", r.hex(64)).put("nonce", r.hex(24)).put("hash", r.hex(64));
            JSONObject nicks = new JSONObject();
            for (int i = 0; i < sh[5]; i++) nicks.put(members.get(i), "nick" + i);
            for (int ch = 0; ch < sh[0]; ch++) {
                boolean restricted = ch < sh[1];
                JSONObject sub = new JSONObject()
                        .put("relays", relays).put("communityId", community).put("communityName", "Community " + c)
                        .put("channelId", r.hex(64)).put("channelName", "channel-" + ch)
                        .put("streams", new JSONArray().put(new JSONObject().put("pk", r.hex(64)).put("convKey", r.hex(64)).put("epoch", "1")))
                        .put("banned", banned).put("mentionEveryoneAuthors", staff)
                        .put("joinedAtMs", 1_700_000_000_000L + c).put("communityImage", image).put("timerSecs", 0)
                        .put("mentionOnly", false);
                if (sh[6] == 1) {
                    sub.put("roleMentions", roleMentions);
                    sub.put("roleMentionAuthors", new JSONArray(members.subList(0, Math.min(2, members.size()))));
                }
                if (ch % 9 == 1) sub.put("sendDenied", new JSONArray(r.keys(1 + (int) (r.next() * 3))));
                if (sh[5] > 0) sub.put("nicknames", nicks);
                if (restricted) {
                    // Restricted channels mostly share one poster list; the last differs.
                    JSONArray posters = ch == sh[1] - 1 && ch > 0
                            ? new JSONArray(members.subList(0, members.size() / 2)) : posterList;
                    sub.put("postAuthors", posters).put("reactors", posters);
                }
                subs.put(sub);
                if (restricted) {
                    JSONObject writer = new JSONObject(sub.toString());
                    writer.put("streams", new JSONArray().put(new JSONObject().put("pk", r.hex(64)).put("convKey", r.hex(64)).put("epoch", "1").put("wepoch", "1")));
                    writer.put("postAuthors", staff);
                    subs.put(writer);
                }
            }
            c++;
        }
        return subs;
    }

    static long usedAfterGc() {
        Runtime rt = Runtime.getRuntime();
        for (int i = 0; i < 4; i++) { System.gc(); try { Thread.sleep(30); } catch (InterruptedException ignored) {} }
        return rt.totalMemory() - rt.freeMemory();
    }

    static double timeMs(int reps, ThrowingRunnable r) throws Exception {
        for (int i = 0; i < 3; i++) r.run();
        long t = System.nanoTime();
        for (int i = 0; i < reps; i++) r.run();
        return (System.nanoTime() - t) / 1e6 / reps;
    }

    interface ThrowingRunnable { void run() throws Exception; }

    @Test
    public void concordPlane() throws Exception {
        String legacy = legacyFixture().toString();
        String v3 = ConcordConfig.parse(legacy).toJson();
        String policy = "{\"default\":\"all\",\"communities\":{},\"channels\":{}}";
        java.util.Set<String> none = new HashSet<>();
        double legacyReadMs = timeMs(10, () -> ConcordConfig.parse(legacy).toJson());
        double replaceMs = timeMs(20, () -> ConcordConfig.hasChannels(v3));
        double mergeMs = timeMs(20, () -> ArmadaNotificationPlugin.mergeConcord(v3, v3, none, policy));
        double parseMs = timeMs(20, () -> ConcordConfig.parse(v3));
        long before = usedAfterGc();
        ConcordConfig held = ConcordConfig.parse(v3);
        long retained = usedAfterGc() - before;
        System.out.println("BENCH v3 channels=" + held.channels.size() + " streams=" + held.streamCount()
                + " storedBytes=" + v3.length() + " (legacy " + legacy.length() + ")"
                + " legacyUpgradeMs=" + String.format("%.1f", legacyReadMs)
                + " pluginReplaceParseMs=" + String.format("%.1f", replaceMs)
                + " pluginMergeMs=" + String.format("%.1f", mergeMs)
                + " serviceParseMs=" + String.format("%.1f", parseMs)
                + " serviceRetainedKB=" + retained / 1024);
        org.junit.Assert.assertTrue("v3 is a fraction of the per-channel shape", v3.length() * 5 < legacy.length());
    }
}
