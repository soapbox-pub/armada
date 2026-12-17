package buzz.armada.app.db

/**
 * The Concord opened-event store's rules, in Kotlin — a port of the parts of
 * `src/concord/lib/kinds.ts` and `rumorStore.ts` that decide what the CHAT
 * plane may put in a community's tenant.
 *
 * The background service decrypts chat wraps for its notifications anyway, so it
 * files the recovered rumor in the same per-community tenant the WebView reads
 * rather than throwing it away and leaving the app to open the wrap a second
 * time. That only works if it obeys the same rules — a rule only one writer
 * applies is a conversation the two disagree about.
 *
 * Pure and Context-free so the rules can be tested on the JVM without an
 * emulator; [ServiceStore.storeConcordRumor] is the thin part that writes.
 */
internal object Concord {

    /** CORD-02 §5's encrypted seal — the only form a chat wrap may carry. */
    const val SEAL_ENCRYPTED = 20013

    /**
     * Every kind claimed by a non-chat plane: control (3308), guestbook
     * (3306/3309/3312/3314/3315) and rekey (3303). Mirrors `PLANE_KINDS` in
     * `src/concord/lib/kinds.ts`.
     */
    val PLANE_KINDS = setOf(3308, 3306, 3309, 3312, 3314, 3315, 3303)

    private val MS_TAG = Regex("^(0|[1-9][0-9]{0,2})$")

    /**
     * A rumor's time in ms (CORD-02 §4): `created_at` plus its first `ms` tag, or null
     * when that tag is malformed, which refuses the rumor as `resolveMs` in
     * `src/concord/lib/stream.ts` does.
     */
    fun resolvedMs(createdAt: Long, tags: List<List<String?>>): Long? {
        val tag = tags.firstOrNull { it.isNotEmpty() && it[0] == "ms" } ?: return createdAt * 1000
        val raw = tag.getOrNull(1) ?: return null
        return if (MS_TAG.matches(raw)) createdAt * 1000 + raw.toLong() else null
    }

    /** The ArmadaDB tenant holding one community's opened events. */
    fun tenant(communityIdHex: String): String = ArmadaDb.communityTenant(communityIdHex)

    /**
     * Whether an opened CHAT rumor may be stored in a community's tenant.
     *
     * Refused when:
     *
     *  - the seal was not encrypted. Chat seals MUST be (CORD-02 §5), and this
     *    is where that holds for rows the service writes: the seal form is not
     *    stored, so no reader downstream can re-derive it — the WebView refuses
     *    a plaintext-sealed chat wrap at ingest, and a second writer must apply
     *    the same rule or it would plant a row every reader then treats as
     *    encrypted-sealed;
     *  - the kind belongs to another plane. A community's planes share this
     *    tenant and a plane is read back BY KIND, so a chat wrap carrying a
     *    kind-3308 rumor would be served as a control edition — and a stored
     *    rumor has no seal left for the fold to check the form of. This is the
     *    other half of the boundary the WebView's `writeOpened` guards from the
     *    plane side.
     *  - its `ms` tag is malformed (CORD-02 §4): the WebView's open refuses it,
     *    so no reader would ever have filed it;
     *  - its NIP-40 deadline has passed (CORD-08 §3). The WebView's
     *    `writeRumors` refuses an expired chat rumor at ingest, and its sweep
     *    only walks rows the read filter already hides — a second writer that
     *    stored one would plant a disappearing message past its deadline.
     *
     * The caller owns the crypto: that the seal's signature is good, that the
     * rumor's author IS the seal's signer, and that the channel/epoch binding
     * matches the stream whose key opened the wrap.
     */
    fun storable(communityIdHex: String, sealKind: Int, rumor: Rumor, now: Long, wepoch: String? = null): Boolean {
        if (communityIdHex.isEmpty()) return false
        if (sealKind != SEAL_ENCRYPTED) return false
        if (rumor.kind in PLANE_KINDS) return false
        if (resolvedMs(rumor.createdAt, rumor.tags) == null) return false
        // A `wepoch` stands only as the writer epoch of the address that opened it;
        // at a read address it is forged (CORD-03 §3).
        val found = rumor.tags.filter { it.firstOrNull() == "wepoch" }
        if (wepoch == null && found.isNotEmpty()) return false
        if (wepoch != null && (found.size != 1 || found[0].getOrNull(1) != wepoch)) return false
        return !Dm17.isExpired(rumor.tags, now)
    }

    /**
     * KV prefix of the arrival facts, `c2at:<self>:<rumorId>` — the port of
     * `CONCORD_ARRIVAL_PREFIX` (`src/concord/lib/concordArrivals.ts`). A chat message
     * that arrived live is counted unread by when it arrived, where its sender's date
     * is more than [Dm17.ARRIVAL_SKEW_SECS] away; the WebView reads the fact this writes.
     */
    const val ARRIVAL_PREFIX = "c2at:"

    /** Messages (9) and thread replies (1111): the port of `concordArrivalCounts`. */
    fun arrivalCounts(kind: Int, createdAt: Long, at: Long): Boolean =
        (kind == 9 || kind == 1111) && kotlin.math.abs(at - createdAt) > Dm17.ARRIVAL_SKEW_SECS

    fun arrivalKey(self: String, rumorId: String): String = "$ARRIVAL_PREFIX$self:$rumorId"

    /**
     * The fact recorded for [rumor] arriving at [at] in [channelIdHex], or null where none
     * is: `{ at, sent, channel }`, the shape `ConcordArrival` reads. Never the viewer's
     * own message, the port of `concordArrivalFact`: its gap is the send's latency.
     */
    fun arrivalFact(self: String, rumor: Rumor, channelIdHex: String, at: Long): String? {
        if (self.isEmpty() || rumor.pubkey == self) return null
        // Only a late arrival is ever read (`concordAt` takes the later of the two).
        if (at <= rumor.createdAt) return null
        if (!arrivalCounts(rumor.kind, rumor.createdAt, at)) return null
        return org.json.JSONObject()
            .put("at", at)
            .put("sent", rumor.createdAt)
            .put("channel", channelIdHex)
            .toString()
    }
}
