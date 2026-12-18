package buzz.armada.app;

import java.util.regex.Pattern;

/**
 * A Concord member's encrypted picture (CORD-04 §10), carried through the avatar path as
 * one string: {@code <url>#c2pic=<key>.<nonce>.<hash>}. The fragment is never fetched,
 * and the whole string keys the avatar caches, so two members naming one URL with
 * different keys can't stand in for each other. Same cipher as a community icon.
 */
final class CommunityPicture {
    static final String MARK = "#c2pic=";
    /** A reader need not fetch past 1 MiB of picture (CORD-04 §10); the GCM tag rides on top. */
    static final long MAX_BODY_BYTES = 1024L * 1024 + 16;

    private static final Pattern HEX64 = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern HEX_EVEN = Pattern.compile("(?:[0-9a-f]{2})+");

    final String url;
    final byte[] key;
    final byte[] nonce;
    final String hash;

    private CommunityPicture(String url, byte[] key, byte[] nonce, String hash) {
        this.url = url;
        this.key = key;
        this.nonce = nonce;
        this.hash = hash;
    }

    /** The carried string, or null for a pointer that can't be one. */
    static String encode(String url, String key, String nonce, String hash) {
        if (url == null || !url.startsWith("https://") || url.contains("#")) return null;
        if (key == null || !HEX64.matcher(key).matches()) return null;
        if (nonce == null || !HEX_EVEN.matcher(nonce).matches()) return null;
        if (hash == null || !HEX64.matcher(hash).matches()) return null;
        return url + MARK + key + "." + nonce + "." + hash;
    }

    /** The pointer a carried string names, or null for a plain picture URL. */
    static CommunityPicture parse(String carried) {
        if (carried == null) return null;
        int at = carried.lastIndexOf(MARK);
        if (at < 0) return null;
        String[] parts = carried.substring(at + MARK.length()).split("\\.", -1);
        if (parts.length != 3) return null;
        if (encode(carried.substring(0, at), parts[0], parts[1], parts[2]) == null) return null;
        return new CommunityPicture(carried.substring(0, at), ConcordCrypto.hexToBytes(parts[0]), ConcordCrypto.hexToBytes(parts[1]), parts[2]);
    }
}
