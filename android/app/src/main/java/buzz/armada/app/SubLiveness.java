package buzz.armada.app;

/**
 * Whether one standing subscription's events arrive live: its EOSE came since its REQ
 * last went out on this socket. A re-sent REQ replays its stored events again, so it
 * is not live until its own EOSE; another sub's EOSE says nothing about it.
 */
final class SubLiveness {
    private final String subId;
    private volatile boolean live = false;

    SubLiveness(String subId) {
        this.subId = subId;
    }

    void onReqSent(String sub) {
        if (subId.equals(sub)) live = false;
    }

    void onEose(String sub) {
        if (subId.equals(sub)) live = true;
    }

    /** The socket closed or a new session began. */
    void reset() {
        live = false;
    }

    boolean isLive() {
        return live;
    }
}
