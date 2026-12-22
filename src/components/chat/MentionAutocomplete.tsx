import { nip19 } from "nostr-tools";
import { AtSign, UsersRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { BotPill } from "@/components/BotPill";
import { DisplayName } from "@/components/DisplayName";
import { usePortalDropdown } from "@/hooks/usePortalDropdown";
import { useSearchProfiles, useMemberProfiles, type SearchProfile } from "@/hooks/useSearchProfiles";
import { useVerifiedNip05 } from "@/hooks/useNip05Resolve";
import { getCaretCoordinates } from "@/lib/caretCoordinates";
import { menuPickHandlers } from "@/lib/menuPick";
import { cn } from "@/lib/utils";
import { FormattedMessage, useIntl } from "@/i18n";
import { parseProfileImeta } from "@/lib/profileImeta";
import { UserAvatar } from "@/components/UserAvatar";

interface MentionAutocompleteProps {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  content: string;
  onInsertMention: (params: { start: number; end: number; replacement: string }) => void;
  /** Restrict candidates to these pubkeys (room members) instead of all of Nostr. */
  restrictToPubkeys?: string[];
  /** Offer Concord's @everyone; the caller has checked MENTION_EVERYONE. */
  allowEveryone?: boolean;
  /** Where an already-inserted `@Name` mention begins: not a query. */
  isMentionStart?: (pos: number) => boolean;
  /** Concord Roles this author may ping (CORD-04 §8); picking one inserts `@Name`. */
  roles?: readonly MentionRole[];
  onPickRole?: (roleId: string) => void;
}

export interface MentionRole {
  id: string;
  name: string;
}

/** `@query` profile autocomplete at the caret; inserts `nostr:npub1...` (NIP-27). */
const NO_MEMBERS: string[] = [];
/** Must match the list's `max-h-[240px]`. */
const DROPDOWN_HEIGHT = 240;

/**
 * Detects an `@query` at the caret on every keystroke, so it stays cheap: the
 * candidate search (profile queries, follow list, mutes) mounts only while open.
 */
export function MentionAutocomplete({
  textareaRef,
  content,
  onInsertMention,
  restrictToPubkeys,
  allowEveryone = false,
  isMentionStart,
  roles,
  onPickRole,
}: MentionAutocompleteProps) {
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionStart, setMentionStart] = useState(-1);
  const [isOpen, setIsOpen] = useState(false);
  const [dropdownPos, setDropdownPos] = useState<DropdownPos | null>(null);

  const handleClose = useCallback(() => setIsOpen(false), []);
  usePortalDropdown({
    textareaRef,
    isOpen,
    onClose: handleClose,
    dropdownHeight: DROPDOWN_HEIGHT,
  });

  const reset = useCallback(() => {
    setIsOpen(false);
    setMentionQuery("");
    setMentionStart(-1);
  }, []);

  const detectMention = useCallback((text?: string, cursorPos?: number) => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const cursor = cursorPos ?? textarea.selectionStart;
    const value = text ?? textarea.value;

    let atPos = -1;
    for (let i = cursor - 1; i >= 0; i--) {
      const ch = value[i];
      if (ch === " " || ch === "\n" || ch === "\t") break;
      if (ch === "@") {
        if (i === 0 || /\s/.test(value[i - 1])) {
          atPos = i;
        }
        break;
      }
    }

    if (atPos === -1 || isMentionStart?.(atPos)) {
      reset();
      return;
    }

    const query = value.slice(atPos + 1, cursor);

    if (query.length > 50) {
      reset();
      return;
    }

    setMentionQuery(query);
    setMentionStart(atPos);
    setIsOpen(true);

    // Anchor the bottom just above the textarea, or the top just below it when
    // the list would not fit above (an edit box near the top of the page).
    const caret = getCaretCoordinates(textarea, atPos);
    const rect = textarea.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left + caret.left, window.innerWidth - 280 - 8));
    const below = rect.top < DROPDOWN_HEIGHT + 14 && window.innerHeight - rect.bottom > rect.top;
    setDropdownPos(below ? { top: rect.bottom + 6, left } : { bottom: window.innerHeight - rect.top + 6, left });
  }, [textareaRef, isMentionStart, reset]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const handleClick = () => detectMention();
    const handleKeyUp = (e: KeyboardEvent) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
        detectMention();
      }
    };

    textarea.addEventListener("click", handleClick);
    textarea.addEventListener("keyup", handleKeyUp);

    return () => {
      textarea.removeEventListener("click", handleClick);
      textarea.removeEventListener("keyup", handleKeyUp);
    };
  }, [textareaRef, detectMention]);

  // Typed or inserted (an emoji, a paste), every change of the text re-detects.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    detectMention(content, textarea.selectionStart);
  }, [content, detectMention, textareaRef]);

  if (!isOpen || !dropdownPos) return null;
  return (
    <MentionList
      textareaRef={textareaRef}
      mentionQuery={mentionQuery}
      mentionStart={mentionStart}
      dropdownPos={dropdownPos}
      onInsertMention={onInsertMention}
      restrictToPubkeys={restrictToPubkeys}
      allowEveryone={allowEveryone}
      roles={roles}
      onPickRole={onPickRole}
      onClose={handleClose}
      onDone={reset}
    />
  );
}

type DropdownPos = { top?: number; bottom?: number; left: number };

function MentionList({
  textareaRef,
  mentionQuery,
  mentionStart,
  dropdownPos,
  onInsertMention,
  restrictToPubkeys,
  allowEveryone,
  roles,
  onPickRole,
  onClose,
  onDone,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  mentionQuery: string;
  mentionStart: number;
  dropdownPos: DropdownPos;
  onInsertMention: MentionAutocompleteProps["onInsertMention"];
  restrictToPubkeys?: string[];
  allowEveryone: boolean;
  roles?: readonly MentionRole[];
  onPickRole?: (roleId: string) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  // Each new query starts at the top of its list.
  const [selectedFor, setSelectedFor] = useState(mentionQuery);
  if (selectedFor !== mentionQuery) {
    setSelectedFor(mentionQuery);
    setSelectedIndex(0);
  }
  const listRef = useRef<HTMLDivElement>(null);

  const restricted = Array.isArray(restrictToPubkeys);
  const { data: searchProfiles, followProfiles } = useSearchProfiles(restricted ? "" : mentionQuery);
  // A followed member's name matches once the follows' kind-0s land, with no
  // further keystroke and whether or not their author-cache entry survived.
  const memberProfiles = useMemberProfiles(restrictToPubkeys ?? NO_MEMBERS, mentionQuery, { loaded: followProfiles });
  const profiles = restricted ? memberProfiles : searchProfiles;
  const showEveryone = allowEveryone
    && "everyone".startsWith(mentionQuery.trim().toLowerCase());
  const query = mentionQuery.trim().toLowerCase();
  const roleMatches = (roles ?? []).filter((r) => r.name !== "" && r.name.toLowerCase().startsWith(query)).slice(0, 8);
  const profileCount = profiles?.length ?? 0;
  const itemCount = profileCount + roleMatches.length + (showEveryone ? 1 : 0);

  const selectProfile = useCallback((profile: SearchProfile) => {
    const npub = nip19.npubEncode(profile.pubkey);
    const replacement = `nostr:${npub} `;
    const cursor = textareaRef.current?.selectionStart ?? mentionStart + mentionQuery.length + 1;

    onInsertMention({
      start: mentionStart,
      end: cursor,
      replacement,
    });

    onDone();
  }, [mentionStart, mentionQuery, textareaRef, onInsertMention, onDone]);

  const selectEveryone = useCallback(() => {
    const cursor = textareaRef.current?.selectionStart ?? mentionStart + mentionQuery.length + 1;
    onInsertMention({ start: mentionStart, end: cursor, replacement: "@everyone " });
    onDone();
  }, [mentionStart, mentionQuery, textareaRef, onInsertMention, onDone]);

  const selectRole = useCallback((role: MentionRole) => {
    const cursor = textareaRef.current?.selectionStart ?? mentionStart + mentionQuery.length + 1;
    onInsertMention({ start: mentionStart, end: cursor, replacement: `@${role.name} ` });
    onPickRole?.(role.id);
    onDone();
  }, [mentionStart, mentionQuery, textareaRef, onInsertMention, onPickRole, onDone]);

  useEffect(() => {
    if (itemCount === 0) return;

    const textarea = textareaRef.current;
    if (!textarea) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          setSelectedIndex((prev) => (prev < itemCount - 1 ? prev + 1 : 0));
          break;
        case "ArrowUp":
          e.preventDefault();
          setSelectedIndex((prev) => (prev > 0 ? prev - 1 : itemCount - 1));
          break;
        case "Enter":
        case "Tab":
          e.preventDefault();
          e.stopImmediatePropagation();
          if (profiles && selectedIndex < profileCount) selectProfile(profiles[selectedIndex]);
          else if (selectedIndex < profileCount + roleMatches.length) selectRole(roleMatches[selectedIndex - profileCount]);
          else if (showEveryone) selectEveryone();
          break;
        case "Escape":
          e.preventDefault();
          onClose();
          break;
      }
    };

    textarea.addEventListener("keydown", handleKeyDown);
    return () => textarea.removeEventListener("keydown", handleKeyDown);
  }, [itemCount, profiles, profileCount, roleMatches, selectedIndex, textareaRef, selectProfile, selectRole, selectEveryone, showEveryone, onClose]);

  // Follows the arrow keys, not the opening: the first row already shows.
  const scrolledFor = useRef(selectedIndex);
  useEffect(() => {
    if (scrolledFor.current === selectedIndex) return;
    scrolledFor.current = selectedIndex;
    if (selectedIndex >= 0 && listRef.current) {
      const items = listRef.current.querySelectorAll("[data-mention-item]");
      items[selectedIndex]?.scrollIntoView({ block: "nearest" });
    }
  }, [selectedIndex]);

  if (itemCount === 0) return null;

  const dropdown = (
    <div
      data-autocomplete-dropdown
      className="fixed z-[300] w-[280px] max-w-[calc(100vw-1rem)] vessel-lift pointer-events-auto"
      style={dropdownPos}
    >
      <div className={cn(
        "vessel overflow-hidden animate-in fade-in-0 zoom-in-95 duration-150",
        dropdownPos.top === undefined ? "slide-in-from-bottom-2" : "slide-in-from-top-2",
      )}>
        <div ref={listRef} className="max-h-[240px] overflow-y-auto scroll-py-1 p-1">
          {(profiles ?? []).map((profile, index) => (
            <MentionItem
              key={profile.pubkey}
              profile={profile}
              isSelected={index === selectedIndex}
              onSelect={() => selectProfile(profile)}
            />
          ))}
          {roleMatches.map((role, index) => (
            <RoleMentionItem
              key={role.id}
              name={role.name}
              isSelected={selectedIndex === profileCount + index}
              onSelect={() => selectRole(role)}
            />
          ))}
          {showEveryone && (
            <EveryoneMentionItem
              isSelected={selectedIndex === profileCount + roleMatches.length}
              onSelect={selectEveryone}
            />
          )}
        </div>
      </div>
    </div>
  );

  // Portal escapes overflow clipping.
  return createPortal(dropdown, document.body);
}

function RoleMentionItem({
  name,
  isSelected,
  onSelect,
}: {
  name: string;
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      data-mention-item
      data-highlighted={isSelected || undefined}
      className={cn(
        "relative w-full flex items-center gap-3 menu-row clip-corner px-2 py-1.5 text-left transition-colors cursor-pointer",
        isSelected ? "bg-foreground/[0.08]" : "hover:bg-foreground/[0.05]",
      )}
      {...menuPickHandlers(onSelect)}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/20 text-primary">
        <AtSign className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">@{name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          <FormattedMessage id="mentionAutocomplete.roleDescription" defaultMessage="Notify everyone with this role" />
        </span>
      </span>
    </button>
  );
}

function EveryoneMentionItem({
  isSelected,
  onSelect,
}: {
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      data-mention-item
      data-highlighted={isSelected || undefined}
      className={cn(
        "relative w-full flex items-center gap-3 menu-row clip-corner px-2 py-1.5 text-left transition-colors cursor-pointer",
        isSelected ? "bg-foreground/[0.08]" : "hover:bg-foreground/[0.05]",
      )}
      {...menuPickHandlers(onSelect)}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/20 text-primary">
        <UsersRound className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">@everyone</span>
        <span className="block truncate text-xs text-muted-foreground">
          <FormattedMessage id="mentionAutocomplete.everyoneDescription" defaultMessage="Notify everyone in this channel" />
        </span>
      </span>
    </button>
  );
}

function MentionItem({
  profile,
  isSelected,
  onSelect,
}: {
  profile: SearchProfile;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const intl = useIntl();
  const { metadata, pubkey } = profile;
  const displayName = metadata.name || metadata.display_name
    || intl.formatMessage({ id: "mentionAutocomplete.anonymous", defaultMessage: "Anonymous" });
  const identifier = useVerifiedNip05(pubkey, metadata.nip05) || nip19.npubEncode(pubkey);

  return (
    <button
      data-mention-item
      data-highlighted={isSelected || undefined}
      className={cn(
        "relative w-full flex items-center gap-3 menu-row clip-corner px-2 py-1.5 text-left transition-colors cursor-pointer",
        isSelected ? "bg-foreground/[0.08]" : "hover:bg-foreground/[0.05]",
      )}
      {...menuPickHandlers(onSelect)}
    >
      <UserAvatar pubkey={pubkey} metadata={metadata} imeta={parseProfileImeta(profile.event.tags, metadata)?.picture} name={displayName} className="size-8 shrink-0" fallbackClassName="text-xs" />

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="font-semibold text-sm truncate">
            <DisplayName pubkey={pubkey} name={displayName} tags={profile.event.tags} metadata={metadata} />
          </div>
          <BotPill metadata={metadata} />
        </div>
        <div className="text-xs text-muted-foreground truncate font-mono text-2xs">
          {identifier}
        </div>
      </div>
    </button>
  );
}
