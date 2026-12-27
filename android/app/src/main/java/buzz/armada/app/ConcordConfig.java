package buzz.armada.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * The Concord plane of the notification config: communities, their channels and
 * each channel's stream addresses. Written by the WebView as `nativeConcordConfig.ts`
 * encodes it (v3: a community's fields once, every author list once, by index);
 * the per-channel array older bundles sent, and older installs stored, is read too.
 *
 * <p>Author sets are immutable and shared: one {@link Set} per distinct list,
 * however many channels and streams use it.
 */
final class ConcordConfig {
    static final Set<String> NO_KEYS = Collections.emptySet();

    static final class Community {
        final String id;
        String name = "";
        List<String> relays = new ArrayList<>();
        /** {@code {url, key?, nonce?, hash?}}, or null. */
        JSONObject image;
        long timerSecs;
        Set<String> banned = NO_KEYS;
        boolean mentionEveryoneAnyone;
        /** Held role mentions, as `RoleMentions.parse` reads them; null when none. */
        JSONArray roleMentions;
        Set<String> roleMentionAuthors = NO_KEYS;
        long clockOffsetMs;
        /** {@code [{pk, fromSecs, until}]}, or null. */
        JSONArray timeouts;
        /** {@code {pk: nickname}}, or null. */
        JSONObject nicknames;
        /** {@code {pk: {url, key, nonce, hash}}}, the pictures riding them, or null. */
        JSONObject pictures;
        long joinedAtMs;

        Community(String id) { this.id = id; }
    }

    static final class Stream {
        final String pk;
        String convKey;
        String epoch = "";
        /** The writer epoch at a restricted channel's writer address; null at a read address. */
        String wepoch;
        /** The only authors whose posts here ring; null where anyone's do. */
        Set<String> postAuthors;

        Stream(String pk) { this.pk = pk; }
    }

    static final class Channel {
        final String communityId;
        final String id;
        String name = "";
        boolean mentionOnly;
        Set<String> mentionEveryoneAuthors = NO_KEYS;
        Set<String> sendDenied = NO_KEYS;
        Set<String> reactDenied;
        Set<String> reactors;
        Set<String> commentDenied;
        Set<String> commenters;
        final List<Stream> streams = new ArrayList<>();

        Channel(String communityId, String id) {
            this.communityId = communityId;
            this.id = id;
        }

        String key() { return channelKey(communityId, id); }
    }

    final LinkedHashMap<String, Community> communities = new LinkedHashMap<>();
    final LinkedHashMap<String, Channel> channels = new LinkedHashMap<>();

    static String channelKey(String communityId, String channelId) {
        return communityId + "\u0000" + channelId;
    }

    boolean isEmpty() { return channels.isEmpty(); }

    int streamCount() {
        int n = 0;
        for (Channel channel : channels.values()) n += channel.streams.size();
        return n;
    }

    /** Whether a stored or incoming value holds any channel; false for null or unreadable. */
    static boolean hasChannels(String json) {
        return json != null && !parse(json).isEmpty();
    }

    // ── Reading ───────────────────────────────────────────────────────────────

    /** Either shape; null or unreadable input is an empty config. */
    static ConcordConfig parse(String json) {
        ConcordConfig out = new ConcordConfig();
        if (json == null) return out;
        String trimmed = json.trim();
        try {
            if (trimmed.startsWith("[")) out.readLegacy(new JSONArray(trimmed));
            else if (trimmed.startsWith("{")) out.readV3(new JSONObject(trimmed));
        } catch (JSONException e) {
            return new ConcordConfig();
        }
        return out;
    }

    private void readV3(JSONObject root) {
        JSONArray setsJson = root.optJSONArray("sets");
        List<Set<String>> sets = new ArrayList<>();
        if (setsJson != null) {
            for (int i = 0; i < setsJson.length(); i++) sets.add(keySet(setsJson.optJSONArray(i)));
        }
        List<Community> byIndex = new ArrayList<>();
        JSONArray communitiesJson = root.optJSONArray("communities");
        if (communitiesJson != null) {
            for (int i = 0; i < communitiesJson.length(); i++) {
                JSONObject c = communitiesJson.optJSONObject(i);
                String id = c == null ? "" : c.optString("id", "");
                if (id.isEmpty()) {
                    byIndex.add(null);
                    continue;
                }
                Community community = new Community(id);
                community.name = c.optString("name", "");
                community.relays = strings(c.optJSONArray("relays"));
                community.image = c.optJSONObject("image");
                community.timerSecs = Math.max(0, c.optLong("timerSecs", 0));
                community.banned = setAt(sets, c, "banned", NO_KEYS);
                community.mentionEveryoneAnyone = c.optBoolean("mentionEveryoneAnyone", false);
                community.roleMentions = c.optJSONArray("roleMentions");
                community.roleMentionAuthors = setAt(sets, c, "roleMentionAuthors", NO_KEYS);
                community.clockOffsetMs = c.optLong("clockOffsetMs", 0);
                community.timeouts = c.optJSONArray("timeouts");
                community.nicknames = c.optJSONObject("nicknames");
                community.pictures = c.optJSONObject("pictures");
                community.joinedAtMs = Math.max(0, c.optLong("joinedAtMs", 0));
                communities.put(id, community);
                byIndex.add(community);
            }
        }
        JSONArray channelsJson = root.optJSONArray("channels");
        if (channelsJson == null) return;
        for (int i = 0; i < channelsJson.length(); i++) {
            JSONObject ch = channelsJson.optJSONObject(i);
            if (ch == null) continue;
            int index = ch.optInt("community", -1);
            Community community = index >= 0 && index < byIndex.size() ? byIndex.get(index) : null;
            String id = ch.optString("id", "");
            if (community == null || id.isEmpty()) continue;
            Channel channel = new Channel(community.id, id);
            channel.name = ch.optString("name", "");
            channel.mentionOnly = ch.optBoolean("mentionOnly", false);
            channel.mentionEveryoneAuthors = setAt(sets, ch, "mentionEveryoneAuthors", NO_KEYS);
            channel.sendDenied = setAt(sets, ch, "sendDenied", NO_KEYS);
            channel.reactDenied = setAt(sets, ch, "reactDenied", null);
            channel.reactors = setAt(sets, ch, "reactors", null);
            channel.commentDenied = setAt(sets, ch, "commentDenied", null);
            channel.commenters = setAt(sets, ch, "commenters", null);
            JSONArray streams = ch.optJSONArray("streams");
            if (streams != null) {
                for (int j = 0; j < streams.length(); j++) {
                    JSONObject s = streams.optJSONObject(j);
                    Stream stream = s == null ? null : readStream(s);
                    if (stream == null) continue;
                    stream.postAuthors = setAt(sets, s, "postAuthors", null);
                    channel.streams.add(stream);
                }
            }
            channels.put(channel.key(), channel);
        }
    }

    /** The per-channel array: community fields repeated in every entry, author lists inline. */
    private void readLegacy(JSONArray subs) {
        Map<String, Set<String>> interned = new HashMap<>();
        for (int i = 0; i < subs.length(); i++) {
            JSONObject sub = subs.optJSONObject(i);
            if (sub == null) continue;
            String communityId = sub.optString("communityId", "");
            String channelId = sub.optString("channelId", "");
            if (communityId.isEmpty() || channelId.isEmpty()) continue;
            Community community = communities.get(communityId);
            if (community == null) {
                community = new Community(communityId);
                community.name = sub.optString("communityName", "");
                community.relays = strings(sub.optJSONArray("relays"));
                community.image = sub.optJSONObject("communityImage");
                community.timerSecs = Math.max(0, sub.optLong("timerSecs", 0));
                community.banned = interned(interned, sub.optJSONArray("banned"), NO_KEYS);
                community.mentionEveryoneAnyone = sub.optBoolean("mentionEveryoneAnyone", false);
                community.roleMentions = sub.optJSONArray("roleMentions");
                community.roleMentionAuthors = interned(interned, sub.optJSONArray("roleMentionAuthors"), NO_KEYS);
                community.clockOffsetMs = sub.optLong("clockOffsetMs", 0);
                community.timeouts = sub.optJSONArray("timeouts");
                community.nicknames = sub.optJSONObject("nicknames");
                community.pictures = sub.optJSONObject("pictures");
                community.joinedAtMs = Math.max(0, sub.optLong("joinedAtMs", 0));
                communities.put(communityId, community);
            }
            String key = channelKey(communityId, channelId);
            Channel channel = channels.get(key);
            if (channel == null) {
                channel = new Channel(communityId, channelId);
                channel.name = sub.optString("channelName", "");
                channel.mentionOnly = sub.optBoolean("mentionOnly", false);
                channel.mentionEveryoneAuthors = interned(interned, sub.optJSONArray("mentionEveryoneAuthors"), NO_KEYS);
                channel.sendDenied = interned(interned, sub.optJSONArray("sendDenied"), NO_KEYS);
                channel.reactDenied = interned(interned, sub.optJSONArray("reactDenied"), null);
                channel.reactors = interned(interned, sub.optJSONArray("reactors"), null);
                channels.put(key, channel);
            }
            // A restricted channel's read and writer addresses were two entries, each
            // with its own posters: here they are two streams of one channel.
            Set<String> postAuthors = interned(interned, sub.optJSONArray("postAuthors"), null);
            JSONArray streams = sub.optJSONArray("streams");
            if (streams == null) continue;
            for (int j = 0; j < streams.length(); j++) {
                JSONObject s = streams.optJSONObject(j);
                Stream stream = s == null ? null : readStream(s);
                if (stream == null) continue;
                stream.postAuthors = postAuthors;
                channel.streams.add(stream);
            }
        }
    }

    private static Stream readStream(JSONObject s) {
        String pk = s.optString("pk", "");
        if (pk.isEmpty()) return null;
        Stream stream = new Stream(pk);
        stream.convKey = s.optString("convKey", "");
        stream.epoch = s.optString("epoch", "");
        stream.wepoch = s.has("wepoch") ? s.optString("wepoch", "") : null;
        return stream;
    }

    private static Set<String> setAt(List<Set<String>> sets, JSONObject o, String key, Set<String> absent) {
        if (!o.has(key)) return absent;
        int index = o.optInt(key, -1);
        return index >= 0 && index < sets.size() ? sets.get(index) : absent;
    }

    private static Set<String> interned(Map<String, Set<String>> cache, JSONArray list, Set<String> absent) {
        if (list == null) return absent;
        String key = list.toString();
        Set<String> hit = cache.get(key);
        if (hit == null) {
            hit = keySet(list);
            cache.put(key, hit);
        }
        return hit;
    }

    private static Set<String> keySet(JSONArray list) {
        if (list == null || list.length() == 0) return NO_KEYS;
        Set<String> out = new HashSet<>(list.length() * 2);
        for (int i = 0; i < list.length(); i++) {
            String value = list.optString(i, "");
            if (!value.isEmpty()) out.add(value);
        }
        return Collections.unmodifiableSet(out);
    }

    private static List<String> strings(JSONArray list) {
        List<String> out = new ArrayList<>();
        if (list == null) return out;
        for (int i = 0; i < list.length(); i++) {
            String value = list.optString(i, "");
            if (!value.isEmpty()) out.add(value);
        }
        return out;
    }

    // ── Writing ───────────────────────────────────────────────────────────────

    /** The v3 shape, with only the communities a channel still names. */
    String toJson() {
        try {
            JSONArray sets = new JSONArray();
            Map<Set<String>, Integer> setIndex = new IdentityHashMap<>();
            Map<Set<String>, Integer> byContent = new HashMap<>();
            Map<String, Integer> communityIndex = new HashMap<>();
            JSONArray communitiesOut = new JSONArray();
            JSONArray channelsOut = new JSONArray();
            for (Channel channel : channels.values()) {
                Community community = communities.get(channel.communityId);
                if (community == null) continue;
                Integer index = communityIndex.get(community.id);
                if (index == null) {
                    index = communitiesOut.length();
                    communityIndex.put(community.id, index);
                    JSONObject c = new JSONObject()
                            .put("id", community.id)
                            .put("name", community.name)
                            .put("relays", new JSONArray(community.relays))
                            .put("timerSecs", community.timerSecs)
                            .put("banned", intern(community.banned, sets, setIndex, byContent));
                    if (community.image != null) c.put("image", community.image);
                    if (community.mentionEveryoneAnyone) c.put("mentionEveryoneAnyone", true);
                    if (community.roleMentions != null) c.put("roleMentions", community.roleMentions);
                    if (!community.roleMentionAuthors.isEmpty()) {
                        c.put("roleMentionAuthors", intern(community.roleMentionAuthors, sets, setIndex, byContent));
                    }
                    if (community.clockOffsetMs != 0) c.put("clockOffsetMs", community.clockOffsetMs);
                    if (community.timeouts != null) c.put("timeouts", community.timeouts);
                    if (community.nicknames != null) c.put("nicknames", community.nicknames);
                    if (community.pictures != null) c.put("pictures", community.pictures);
                    if (community.joinedAtMs > 0) c.put("joinedAtMs", community.joinedAtMs);
                    communitiesOut.put(c);
                }
                JSONObject ch = new JSONObject()
                        .put("community", index)
                        .put("id", channel.id)
                        .put("name", channel.name)
                        .put("mentionEveryoneAuthors", intern(channel.mentionEveryoneAuthors, sets, setIndex, byContent));
                if (channel.mentionOnly) ch.put("mentionOnly", true);
                if (!channel.sendDenied.isEmpty()) ch.put("sendDenied", intern(channel.sendDenied, sets, setIndex, byContent));
                if (channel.reactDenied != null) ch.put("reactDenied", intern(channel.reactDenied, sets, setIndex, byContent));
                if (channel.reactors != null) ch.put("reactors", intern(channel.reactors, sets, setIndex, byContent));
                if (channel.commentDenied != null) ch.put("commentDenied", intern(channel.commentDenied, sets, setIndex, byContent));
                if (channel.commenters != null) ch.put("commenters", intern(channel.commenters, sets, setIndex, byContent));
                JSONArray streams = new JSONArray();
                for (Stream stream : channel.streams) {
                    JSONObject s = new JSONObject()
                            .put("pk", stream.pk)
                            .put("convKey", stream.convKey)
                            .put("epoch", stream.epoch);
                    if (stream.wepoch != null) s.put("wepoch", stream.wepoch);
                    if (stream.postAuthors != null) s.put("postAuthors", intern(stream.postAuthors, sets, setIndex, byContent));
                    streams.put(s);
                }
                ch.put("streams", streams);
                channelsOut.put(ch);
            }
            return new JSONObject()
                    .put("v", 3)
                    .put("sets", sets)
                    .put("communities", communitiesOut)
                    .put("channels", channelsOut)
                    .toString();
        } catch (JSONException e) {
            // Every value above is a string, number, boolean or parsed JSON.
            throw new IllegalStateException(e);
        }
    }

    private static int intern(Set<String> set, JSONArray sets,
            Map<Set<String>, Integer> byIdentity, Map<Set<String>, Integer> byContent) {
        Integer index = byIdentity.get(set);
        if (index != null) return index;
        index = byContent.get(set);
        if (index == null) {
            index = sets.length();
            List<String> sorted = new ArrayList<>(set);
            Collections.sort(sorted);
            sets.put(new JSONArray(sorted));
            byContent.put(set, index);
        }
        byIdentity.put(set, index);
        return index;
    }

    // ── Same-account merges (a plane the WebView can't yet vouch for) ─────────

    /**
     * Add {@code incoming} to this config: its records win, but relays, banned
     * authors and stream keys accumulate, and nothing it omits is dropped.
     */
    void mergeFrom(ConcordConfig incoming) {
        for (Community next : incoming.communities.values()) {
            Community old = communities.get(next.id);
            if (old != null) {
                List<String> relays = new ArrayList<>(new LinkedHashSet<>(old.relays));
                for (String relay : next.relays) if (!relays.contains(relay)) relays.add(relay);
                next.relays = relays;
                if (!old.banned.containsAll(next.banned) || !next.banned.containsAll(old.banned)) {
                    Set<String> banned = new HashSet<>(old.banned);
                    banned.addAll(next.banned);
                    next.banned = Collections.unmodifiableSet(banned);
                }
            }
            communities.put(next.id, next);
        }
        for (Channel next : incoming.channels.values()) {
            Channel old = channels.get(next.key());
            if (old != null) {
                LinkedHashMap<String, Stream> streams = new LinkedHashMap<>();
                for (Stream s : old.streams) streams.put(s.pk, s);
                for (Stream s : next.streams) streams.put(s.pk, s);
                next.streams.clear();
                next.streams.addAll(streams.values());
            }
            channels.put(next.key(), next);
        }
    }

    /** Drop every channel of the named communities (lower-case ids): the member left. */
    void removeCommunities(Set<String> lowerCaseIds) {
        if (lowerCaseIds.isEmpty()) return;
        channels.values().removeIf(ch -> lowerCaseIds.contains(ch.communityId.toLowerCase(Locale.ROOT)));
        communities.values().removeIf(c -> lowerCaseIds.contains(c.id.toLowerCase(Locale.ROOT)));
    }

    /**
     * Re-resolve the channels {@code incoming} did not carry by the WebView's level
     * policy: dropped at "nothing", mention-only at "mentions". A mute reaches the
     * snapshot only as an omission, which a merge would otherwise keep notifying.
     */
    void applyLevels(ConcordConfig incoming, JSONObject policy) {
        if (policy == null) return;
        channels.values().removeIf(ch -> {
            if (incoming.channels.containsKey(ch.key())) return false;
            String level = ArmadaNotificationPlugin.concordLevel(policy, ch.communityId, ch.id);
            if ("nothing".equals(level)) return true;
            if ("mentions".equals(level) || "all".equals(level)) ch.mentionOnly = "mentions".equals(level);
            return false;
        });
    }
}
