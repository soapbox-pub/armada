import Foundation

/// How a message is presented in a notification.
///
/// A port of `src/lib/notificationPreview.ts`, which is itself the source the
/// Android service's text pipeline was ported from. The shape mirrors Android's
/// `MessagingStyle`, because that is what makes a conversation notification
/// legible: a ROOM titles the notification and the sender goes inside the body
/// ("#general" + "alex: shipped it"), while a DM has no room, so the SENDER
/// titles it and the body is the bare message.
///
/// Pure and store-free: the caller resolves names and room titles however its
/// environment can and hands them in already resolved.
enum NotificationPreview {

    /// Longest body shown before eliding, matching `CONTENT_CAP` on Android.
    static let contentCap = 140

    /// NIP-17 file message — its content is a URL, not prose.
    private static let kindDmFile = 15

    /// Media extensions the UI would render as an embed, so they carry no
    /// textual meaning in a notification. Mirrors `ALL_MEDIA_EXTS`.
    private static let mediaExtensions: Set<String> = [
        "jpg", "jpeg", "png", "gif", "webp", "svg", "avif",
        "mp4", "webm", "mov", "qt", "avi", "mkv", "flv",
        "mp3", "mpga", "wav", "ogg", "oga", "flac", "m4a", "aac", "opus", "weba",
        "xdc",
    ]

    /// Which plane a message arrived on — DMs present differently.
    enum Plane {
        case nip29
        case dm
        case c2
    }

    struct Message {
        var plane: Plane
        var kind: Int
        var content: String
        var authorName: String
        var roomTitle: String?
        var mention: Bool = false
        var reaction: Bool = false
        var threadReply: Bool = false
        var imetaMime: String?
        /// Resolved names for the pubkeys the content mentions, if any.
        var mentionNames: [String: String] = [:]
    }

    struct Presented {
        let title: String
        let body: String
    }

    // MARK: - Content cleaning

    /// Strip inline media URLs and resolve `nostr:npub…` mentions to `@name`.
    ///
    /// "lol https://blossom.example/abcd.jpg" reads "lol". Non-media links (an
    /// article URL) are kept verbatim. A mention whose author cannot be named
    /// keeps its raw token rather than showing a wrong one.
    static func cleanContent(_ content: String, names: [String: String] = [:]) -> String {
        guard !content.isEmpty else { return "" }
        var out = stripMediaUrls(content)
        out = resolveMentions(out, names: names)
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Remove media URLs from the prose.
    private static func stripMediaUrls(_ content: String) -> String {
        var out = ""
        var index = content.startIndex
        while index < content.endIndex {
            guard let range = nextUrl(in: content, from: index) else {
                out += content[index...]
                break
            }
            out += content[index..<range.lowerBound]
            let url = String(content[range])
            if mediaExtension(of: url) == nil {
                out += url
            } else {
                // Drop the URL and the whitespace run immediately before it, so
                // stripping one out of "a <url> b" doesn't leave a double space.
                while let last = out.last, last == " " || last == "\t" { out.removeLast() }
            }
            index = range.upperBound
        }
        return out
    }

    /// The next `http(s)://…` run in `content`, from `start`.
    private static func nextUrl(
        in content: String, from start: String.Index
    ) -> Range<String.Index>? {
        var index = start
        while index < content.endIndex {
            if content[index...].hasPrefix("http://") || content[index...].hasPrefix("https://") {
                var end = index
                while end < content.endIndex, !content[end].isWhitespace { end = content.index(after: end) }
                return index..<end
            }
            index = content.index(after: index)
        }
        return nil
    }

    /// The media extension a URL ends in (ignoring a query string), or nil.
    private static func mediaExtension(of url: String) -> String? {
        var path = url
        if let query = path.firstIndex(of: "?") { path = String(path[path.startIndex..<query]) }
        guard let dot = path.lastIndex(of: ".") else { return nil }
        let ext = String(path[path.index(after: dot)...]).lowercased()
        return mediaExtensions.contains(ext) ? ext : nil
    }

    /// Every pubkey a NIP-27 mention in `content` names, first occurrence first.
    static func mentionedPubkeys(in content: String) -> [String] {
        var found = [String]()
        var seen = Set<String>()
        var index = content.startIndex
        while let token = nextMention(in: content, from: index) {
            if let pubkey = Bech32.mentionPubkey(String(content[token])), seen.insert(pubkey).inserted {
                found.append(pubkey)
            }
            index = token.upperBound
        }
        return found
    }

    /// Replace `nostr:npub1…` / `nostr:nprofile1…` tokens with `@name` where a
    /// name is known, leaving the token alone otherwise.
    private static func resolveMentions(_ content: String, names: [String: String]) -> String {
        guard !names.isEmpty else { return content }
        var out = ""
        var index = content.startIndex
        while index < content.endIndex {
            guard let token = nextMention(in: content, from: index) else {
                out += content[index...]
                break
            }
            out += content[index..<token.lowerBound]
            let raw = String(content[token])
            if let pubkey = Bech32.mentionPubkey(raw), let name = names[pubkey] {
                out += "@\(name)"
            } else {
                out += raw
            }
            index = token.upperBound
        }
        return out
    }

    /// The next NIP-21 `nostr:npub1…` / `nostr:nprofile1…` mention starting a
    /// token, so one inside a URL (`https://ditto.pub/npub1…`,
    /// `…/nostr:npub1…`) stays part of the link. Mirrors `MENTION` in
    /// `src/lib/notificationPreview.ts`.
    private static func nextMention(
        in content: String, from start: String.Index
    ) -> Range<String.Index>? {
        var index = start
        while index < content.endIndex {
            if startsToken(content, at: index), hasPrefix(content[index...], "nostr:") {
                let bodyStart = content.index(index, offsetBy: 6)
                let body = content[bodyStart...]
                if hasPrefix(body, "npub1") || hasPrefix(body, "nprofile1") {
                    var end = bodyStart
                    while end < content.endIndex, isBech32Character(content[end]) {
                        end = content.index(after: end)
                    }
                    return index..<end
                }
            }
            index = content.index(after: index)
        }
        return nil
    }

    /// Whether `index` begins a token: the start, or after whitespace or an
    /// opening bracket or quote.
    private static func startsToken(_ content: String, at index: String.Index) -> Bool {
        guard index > content.startIndex else { return true }
        let previous = content[content.index(before: index)]
        return previous.isWhitespace || "([{<\"'".contains(previous)
    }

    /// ASCII case-insensitive prefix test, without lowercasing the whole tail.
    private static func hasPrefix(_ text: Substring, _ prefix: String) -> Bool {
        var cursor = text.startIndex
        for expected in prefix {
            guard cursor < text.endIndex, text[cursor].lowercased() == String(expected) else {
                return false
            }
            cursor = text.index(after: cursor)
        }
        return true
    }

    private static func isBech32Character(_ c: Character) -> Bool {
        guard let ascii = c.asciiValue else { return false }
        switch ascii {
        case 0x30...0x39, 0x41...0x5A, 0x61...0x7A: return true
        default: return false
        }
    }

    // MARK: - Media kinds

    /// What kind of media a message carries, for its "Sent …" line.
    enum MediaKind {
        case gif, image, video, voice, game
    }

    /// The media a message carries, so a body left empty by `cleanContent`
    /// reads "Sent an image" rather than "Sent a message".
    ///
    /// The imeta `m` MIME wins over the URL extension: an encrypted attachment's
    /// blob URL carries no media extension at all, and a voice message recorded
    /// into a `.webm` container is only distinguishable from video by its MIME.
    static func mediaKind(imetaMime: String?, content: String) -> MediaKind? {
        if let byMime = kind(forMime: imetaMime) { return byMime }
        guard !content.isEmpty else { return nil }
        var index = content.startIndex
        while let range = nextUrl(in: content, from: index) {
            if let ext = mediaExtension(of: String(content[range])) { return kind(forExtension: ext) }
            index = range.upperBound
        }
        return nil
    }

    private static func kind(forMime mime: String?) -> MediaKind? {
        guard let mime = mime?.lowercased(), !mime.isEmpty else { return nil }
        if mime == "image/gif" { return .gif }
        if mime.hasPrefix("image/") { return .image }
        if mime.hasPrefix("video/") { return .video }
        if mime.hasPrefix("audio/") { return .voice }
        if mime == "application/x-webxdc" { return .game }
        return nil
    }

    private static func kind(forExtension ext: String) -> MediaKind? {
        if ext == "gif" { return .gif }
        if ext == "xdc" { return .game }
        return kind(forMime: coarseMime(ext))
    }

    private static func coarseMime(_ ext: String) -> String? {
        switch ext {
        case "jpg", "jpeg", "png", "gif", "webp", "svg", "avif": return "image/"
        case "mp4", "webm", "mov", "qt", "avi", "mkv", "flv": return "video/"
        case "mp3", "mpga", "wav", "ogg", "oga", "flac", "m4a", "aac", "opus", "weba":
            return "audio/"
        default: return nil
        }
    }

    // MARK: - Message shape

    /// The MIME of the first NIP-92 `imeta` attachment, when one is declared.
    static func firstImetaMime(_ tags: [[String]]) -> String? {
        for tag in tags where tag.first == "imeta" {
            for entry in tag.dropFirst() where entry.hasPrefix("m ") {
                let mime = String(entry.dropFirst(2)).trimmingCharacters(in: .whitespaces)
                if !mime.isEmpty { return mime }
            }
        }
        return nil
    }

    /// Whether a message is a reply inside a thread rather than to the room:
    /// a kind-1111 NIP-22 comment always is, a Concord chat message carries
    /// the thread root in the uppercase `E` tag, and a NIP-29 kind 9 carries a
    /// marked `reply` `e` tag (`nip29Threads.ts`).
    static func isThreadReply(kind: Int, tags: [[String]]) -> Bool {
        if kind == 1111 { return true }
        if kind == 9 && tags.contains(where: { $0.count > 3 && $0[0] == "e" && $0[3] == "reply" && !$0[1].isEmpty }) {
            return true
        }
        return tags.contains { $0.count > 1 && $0[0] == "E" && !$0[1].isEmpty }
    }

    /// A Concord poll post's text without the note it ends in for apps that can't show the
    /// poll, or its title, the poll's question, when it says nothing else (`previewContent`, postPoll.ts).
    static func withoutPollNote(_ content: String, kind: Int, tags: [[String]]) -> String {
        func first(_ name: String) -> String? { tags.first { $0.count > 1 && $0[0] == name }?[1] }
        guard kind == 9, let note = first("poll_note"), !note.isEmpty, content.hasSuffix(note),
              let title = first("subject")?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty,
              tags.contains(where: { $0.first == "option" })
        else { return content }
        let text = String(content.dropLast(note.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? title : text
    }

    /// A kind-11 thread's `title`, else its `subject` (`nip29ThreadTitle`).
    static func threadTitle(kind: Int, tags: [[String]]) -> String? {
        guard kind == 11 else { return nil }
        for name in ["title", "subject"] {
            for tag in tags where tag.count > 1 && tag[0] == name {
                let value = tag[1].split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
                if !value.isEmpty { return value }
            }
        }
        return nil
    }

    /// The thread a NIP-29 event replies into (`nip29ThreadRootOf`): a legacy
    /// kind-1111's `E`, else a kind 9's `root` marker, else its last `reply`.
    static func nip29ThreadRoot(kind: Int, tags: [[String]]) -> String? {
        if kind == 1111 {
            return tags.first(where: { $0.count > 1 && $0[0] == "E" && !$0[1].isEmpty })?[1]
        }
        guard kind == 9 else { return nil }
        let marked = tags.filter { $0.count > 3 && $0[0] == "e" }
        guard let reply = marked.last(where: { $0[3] == "reply" })?[1] else { return nil }
        let root = marked.first(where: { $0[3] == "root" })?[1] ?? reply
        return root.isEmpty ? nil : root
    }

    /// Whether an event is a comment on a NIP-7D thread in no group (`isGeneralComment`).
    static func isGeneralComment(kind: Int, tags: [[String]]) -> Bool {
        func has(_ name: String, _ test: (String) -> Bool) -> Bool {
            tags.contains { $0.count > 1 && $0[0] == name && test($0[1]) }
        }
        return kind == 1111 && !has("h") { !$0.isEmpty } && has("K") { $0 == "11" } && has("E") { !$0.isEmpty }
    }

    /// Whether an event is addressed to `pubkey` (`nip29AddressedTo`): by a `p` tag, or as a
    /// comment straight on their thread, whose author Nostrord names in `P` alone.
    static func addressedTo(_ pubkey: String, kind: Int, tags: [[String]]) -> Bool {
        func first(_ name: String) -> String? {
            tags.first(where: { $0.count > 1 && $0[0] == name && !$0[1].isEmpty })?[1]
        }
        if tags.contains(where: { $0.count > 1 && $0[0] == "p" && $0[1] == pubkey }) { return true }
        guard kind == 1111 else { return false }
        if let parent = first("e"), parent != first("E") { return false }
        return tags.contains { $0.count > 1 && $0[0] == "P" && $0[1] == pubkey }
    }

    /// A reply's own text: without the pointer to its parent that Flotilla's open with
    /// (`nip29Body`).
    static func withoutReplyPointer(_ content: String, kind: Int, tags: [[String]]) -> String {
        guard kind == 9 || kind == 1111, tags.contains(where: { $0.count > 1 && $0[0] == "q" }) else { return content }
        let text = content.drop(while: { $0.isWhitespace })
        guard text.hasPrefix("nostr:nevent1") || text.hasPrefix("nostr:note1"),
              let end = text.firstIndex(where: { $0.isWhitespace }) else { return content }
        let gap = text[end...].prefix(while: { $0.isWhitespace })
        let rest = text[gap.endIndex...]
        return gap.contains(where: { $0.isNewline }) && !rest.isEmpty ? String(rest) : content
    }

    /// Elide to `contentCap`.
    static func truncate(_ text: String, max: Int = contentCap) -> String {
        guard text.count > max else { return text }
        return String(text.prefix(max - 1)) + "…"
    }

    /// Normalize a kind-7 reaction's content to the emoji a body can show.
    static func reactionEmoji(_ content: String?) -> String {
        let raw = (content ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.isEmpty || raw == "+" { return "👍" }
        if raw == "-" { return "👎" }
        // A `:shortcode:` custom emoji has no glyph here; the bare word reads
        // better than the colons.
        if raw.count > 2, raw.hasPrefix(":"), raw.hasSuffix(":") {
            let inner = String(raw.dropFirst().dropLast())
            if !inner.contains(":") && !inner.contains(" ") { return inner }
        }
        return raw
    }

    // MARK: - Presentation

    /// The body text for one message line, before the sender is prefixed.
    static func messageLine(_ msg: Message, strings: Strings) -> String {
        if msg.reaction { return strings.reacted(emoji: reactionEmoji(msg.content)) }

        let cleaned = truncate(cleanContent(msg.content, names: msg.mentionNames))
        var text: String
        if !cleaned.isEmpty {
            text = msg.threadReply ? strings.repliedInThread(text: cleaned) : cleaned
        } else if let media = mediaKind(imetaMime: msg.imetaMime, content: msg.content) {
            // Stripping the URLs left nothing: name the media rather than the act.
            text = strings.sent(media)
        } else if msg.kind == kindDmFile {
            text = strings.sentFile
        } else if msg.threadReply {
            text = strings.repliedInThread
        } else {
            text = msg.plane == .dm ? strings.sentDirectMessage : strings.sentMessage
        }

        // A mention is the reason this notification interrupted at all; say so
        // where the room, not the sender, is the title.
        if msg.mention && msg.plane != .dm { return strings.mentionedYou(text: text) }
        return text
    }

    /// The line `present` would show, attributed to its sender where the title
    /// is the room.
    static func attributedLine(_ msg: Message, strings: Strings) -> String {
        let line = messageLine(msg, strings: strings)
        return msg.plane == .dm ? line : strings.attributed(name: msg.authorName, text: line)
    }

    /// Title and body for one message, in the MessagingStyle shape.
    static func present(_ msg: Message, strings: Strings) -> Presented {
        let isDm = msg.plane == .dm
        return Presented(
            title: isDm ? msg.authorName : (msg.roomTitle.flatMap { $0.isEmpty ? nil : $0 } ?? strings.chat),
            body: attributedLine(msg, strings: strings)
        )
    }
}
