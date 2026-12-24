import {
  ArrowLeft,
  ArrowUpDown,
  Check,
  Copy,
  Folder,
  FolderPlus,
  GitBranch,
  Globe,
  GripVertical,
  History,
  ImagePlus,
  KeyRound,
  Loader2,
  Lock,
  Megaphone,
  Pencil,
  Plus,
  Shield,
  Timer,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nip19 } from "nostr-tools";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { UserAvatar } from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
import { DiscordBridgeSection } from "@/components/ImportFromDiscord";
import { ChromeDialogContent, ChromeDialogHeader, Dialog } from "@/components/ui/dialog";
import { OwnerAvatar, OwnerSlashRepo, RepositoryPicker, type PickedRepository } from "@/components/projects/RepositoryPicker";
import { Input } from "@/components/ui/input";
import { PillTabs } from "@/components/ui/pill-tabs";
import { RelayIdentity, RelayListEditor } from "@/components/RelayListEditor";
import { Textarea } from "@/components/ui/textarea";
import { useNostr } from "@nostrify/react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ImageCropDialog } from "@/components/ImageCropDialog";
import { ImageLightbox } from "@/concord/components/ImageLightbox";
import {
  COMMUNITY_TIMER_PRESETS,
  formatCommunityTimer,
  messageExpirationOf,
  publishTimerNotices,
} from "@/concord/lib/disappearing";
import { withRankedCategories, groupChannelsByCategory } from "@/concord/lib/channelCategory";
import {
  applyArrangement,
  arrangedBefore,
  dropChanges,
  arrangementSettled,
  pendingFromPlan,
  planChannelDrop,
  type PendingArrangement,
} from "@/concord/lib/channelArrangement";
import { CategoryNameDialog } from "@/concord/components/CategoryNameDialog";
import { ChannelEditor, ChannelEditorPane } from "@/concord/components/channelEditor/ChannelEditor";
import type { EditorOps, EditorScope } from "@/concord/components/channelEditor/useChannelEditor";
import { useRankedCategoryControls } from "@/concord/components/RankedCategoryControls";
import { cancelGripTouchMove, useChannelDrag, type ChannelDrop, type ChannelDropSlot } from "@/concord/hooks/useChannelDrag";
import { useCommunityManagement } from "@/concord/hooks/useCommunityActions";
import { useChannels, useControlFold } from "@/concord/hooks/useControlPlane";
import { useDecryptedImage } from "@/concord/hooks/useDecryptedImage";
import { useRankedRoles } from "@/concord/hooks/useRankedRoles";
import { useCommunityDiscoverListings } from "@/concord/hooks/useDiscoverListings";
import { refreshInviteBundlesFor } from "@/concord/hooks/useRekey";
import { useMetadataActions } from "@/concord/hooks/useRoles";
import { DisplayName } from "@/components/DisplayName";
import { useConfirm } from "@/hooks/useConfirm";
import { useAuthor } from "@/hooks/useAuthor";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useIsTouch } from "@/hooks/useIsMobile";
import { useMinWidth } from "@/hooks/useMinWidth";
import { useScopedDisplayName } from "@/hooks/useScopedDisplayName";
import { toast } from "@/hooks/useToast";
import { useUploadFile } from "@/hooks/useUploadFile";
import { encryptedUploadFailureReason } from "@/lib/blossomPreflight";
import { COMMUNITY_BANNER_EDGE, COMMUNITY_ICON_EDGE, encryptImageBlob } from "@/concord/lib/image";
import { mirrorHistoryToRelays, type MirrorProgress } from "@/concord/lib/relayMirror";
import { canonicalOrigin, communityAvBrokers, probeAvBroker } from "@/concord/lib/voice";
import { TransportName } from "@/components/icons/TransportIcons";
import { communityVoiceRelays, MAX_VOICE_RELAYS, probeVoiceRelay, voiceRelayUrl } from "@/concord/lib/irohVoice";
import {
  MAX_COMMUNITY_AV_BROKERS,
  MAX_COMMUNITY_RELAYS,
  type Channel,
  type CommunityMetadata,
  type Community,
  type ImagePointer,
} from "@/concord/lib/types";
import { currentControlGroup } from "@/concord/lib/control";
import { writeClipboardText } from "@/lib/clipboard";
import { scrollParentOf } from "@/lib/scrollParent";
import { cn } from "@/lib/utils";
import { common, defineMessages, FormattedMessage, t, useIntl, type MessageDescriptor } from "@/i18n";
import { ChannelGlyph } from "@/concord/components/ChannelGlyph";
import { COMMUNITY_SETTINGS_TABS, type CommunitySettingsTab } from "@/concord/lib/moderationPanes";
import { CommunityEmojiSection } from "@/concord/components/CommunityEmojiSection";
import { SettingsGroup, SettingsHeading, SettingsRow } from "@/components/settings/SettingsSection";
import { LIST_CARD } from "@/components/ui/list-card";
import { channelGitRepositoryAttachments } from "@/concord/lib/types";
import { fetchGitRepositoryAnnouncement } from "@/lib/gitRepositoryResolver";
import { parseGitRepositoryAddress } from "@/lib/gitActivity";

type SettingsTab = CommunitySettingsTab;

/**
 * Community settings page (General, Channels, Emoji, Integrations, Network), shown
 * to everyone with inline editing per permission. Every fold re-checks
 * permissions (CORD-02/04), so UI gating is a convenience, not enforcement.
 */
export function CommunitySettingsView({
  community,
  metadata,
  ownerHex,
  memberCount,
  canManageMetadata,
  canManageChannels,
  editorOps,
  onNewChannel,
  onOpenInvites,
  onOpenMembers,
  tab,
  onTabChange,
  tabStrip = false,
}: {
  /** The open section, held by the page so it survives a switch between layouts. */
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  /** List the sections in a strip here (phones); desktop lists them in the sidebar. */
  tabStrip?: boolean;
  community: Community;
  metadata: CommunityMetadata | undefined;
  ownerHex: string | undefined;
  memberCount: number;
  canManageMetadata: boolean;
  canManageChannels: boolean;
  /** What the channel editor needs from the page: access Roles, key rotation (CORD-04 §2). */
  editorOps?: EditorOps;
  /** Opens the page's new-channel dialog. */
  onNewChannel?: () => void;
  onOpenInvites?: () => void;
  /** Phones: the count opens the member list, which desktop already shows beside the page. */
  onOpenMembers?: () => void;
}) {
  const intl = useIntl();
  const { updateMetadata, isUpdating } = useMetadataActions(community);
  const { mutateAsync: uploadFile } = useUploadFile();
  // Formatted per render so a language switch relabels them.
  const settingsTabs = COMMUNITY_SETTINGS_TABS.map((tab) => ({ id: tab.id, icon: tab.icon, label: tab.label }));

  const name = metadata?.name || community.name;
  const description = metadata?.description?.trim();
  const relays = metadata?.relays ?? community.relays;
  // No `community` fallback: brokers aren't bootstrap material, so they live only in the fold (CORD-02 §6).
  const avBrokers = useMemo(() => communityAvBrokers(metadata), [metadata]);
  const voiceRelays = useMemo(() => communityVoiceRelays(metadata), [metadata]);

  const bannerUrl = useDecryptedImage(metadata?.banner);
  const iconUrl = useDecryptedImage(metadata?.icon);
  const [iconZoom, setIconZoom] = useState(false);
  const [bannerZoom, setBannerZoom] = useState(false);
  const [uploading, setUploading] = useState<"icon" | "banner" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [editingField, setEditingField] = useState<"name" | "description" | null>(null);

  // Same crop path as CreateCommunityWizard: pick → ImageCropDialog → encrypt.
  const pickInputRef = useRef<HTMLInputElement>(null);
  const pendingField = useRef<"icon" | "banner">("icon");
  const [cropState, setCropState] = useState<{
    imageSrc: string;
    aspect: number;
    field: "icon" | "banner";
    title: string;
  } | null>(null);

  const handlePickImage = (field: "icon" | "banner") => {
    pendingField.current = field;
    pickInputRef.current?.click();
  };

  const handleFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    const field = pendingField.current;
    setCropState({
      imageSrc: URL.createObjectURL(file),
      aspect: field === "icon" ? 1 : 3,
      field,
      title: field === "icon"
        ? t({ id: "communitySettingsView.cropIcon", defaultMessage: "Crop icon" })
        : t({ id: "communitySettingsView.cropBanner", defaultMessage: "Crop banner" }),
    });
  };

  const handleCropCancel = () => {
    if (cropState) URL.revokeObjectURL(cropState.imageSrc);
    setCropState(null);
  };

  const handleCropConfirm = async (blob: Blob) => {
    if (!cropState) return;
    const { field, imageSrc } = cropState;
    URL.revokeObjectURL(imageSrc);
    setCropState(null);
    setError(null);
    setUploading(field);
    try {
      const { ciphertext, key, nonce, hash } = await encryptImageBlob(blob);
      const tags = await uploadFile(
        new File([ciphertext], `${field}.enc`, { type: "application/octet-stream" }),
      );
      const url = tags[0]?.[1];
      if (!url) throw new Error(t({ id: "communitySettingsView.noUploadUrl", defaultMessage: "Upload returned no URL." }));
      const image: ImagePointer = { url, key, nonce, hash };
      await updateMetadata(field === "icon" ? { icon: image } : { banner: image });
      toast({
        title: field === "icon"
          ? t({ id: "communitySettingsView.iconUpdated", defaultMessage: "Icon updated" })
          : t({ id: "communitySettingsView.bannerUpdated", defaultMessage: "Banner updated" }),
      });
    } catch (e) {
      setError(encryptedUploadFailureReason(e) ?? (e instanceof Error ? e.message : t({ id: "communitySettingsView.uploadFailed", defaultMessage: "Upload failed." })));
    } finally {
      setUploading(null);
    }
  };

  const saveField = async (field: "name" | "description", value: string) => {
    setError(null);
    try {
      await updateMetadata(field === "name" ? { name: value } : { description: value });
      setEditingField(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t({ id: "communitySettingsView.saveFailed", defaultMessage: "Couldn't save changes." }));
    }
  };

  // Room for the channel editor beside its list.
  const touch = useIsTouch();
  const [roomy, attachPane] = useMinWidth(SPLIT_MIN_PX);
  const split = canManageChannels && !touch && roomy;

  return (
    <div ref={attachPane}>
    <div className="w-full">
      {tabStrip && (
        <div className="mb-4 flex">
          {/* Quiet: on a phone it sits under Manage community's own strip of sections. */}
          <PillTabs tabs={settingsTabs} value={tab} onChange={onTabChange} bare />
        </div>
      )}

      {tab === "overview" && (
        <div className="space-y-5">
          {(bannerUrl || canManageMetadata) && (
            <div className="relative">
              {bannerUrl ? (
                <button
                  type="button"
                  className="block h-32 w-full overflow-hidden clip-corner-lg cursor-zoom-in"
                  aria-label={intl.formatMessage({ id: "communitySettingsView.viewBanner", defaultMessage: "View banner" })}
                  onClick={() => setBannerZoom(true)}
                >
                  <img src={bannerUrl} alt="" className="size-full object-cover" />
                </button>
              ) : (
                <button
                  type="button"
                  className="flex h-32 w-full items-center justify-center clip-corner-lg bg-secondary/40 text-muted-foreground transition-colors hover:bg-secondary/60"
                  onClick={() => handlePickImage("banner")}
                  aria-label={intl.formatMessage({ id: "communitySettingsView.addBanner", defaultMessage: "Add banner" })}
                >
                  <ImagePlus className="size-5" />
                </button>
              )}
              {canManageMetadata && (
                <button
                  type="button"
                  className="absolute bottom-2 right-2 grid size-8 touch:size-11 place-items-center clip-corner-lg bg-background/70 text-foreground backdrop-blur transition-colors hover:bg-background/90"
                  onClick={() => handlePickImage("banner")}
                  disabled={uploading === "banner"}
                  aria-label={intl.formatMessage({ id: "communitySettingsView.changeBanner", defaultMessage: "Change banner" })}
                >
                  {uploading === "banner" ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Pencil className="size-4" />
                  )}
                </button>
              )}
            </div>
          )}

          <div className="space-y-5">
            {/* One card, on the cards' 16px line: the icon and name, then the description. */}
            <div className={LIST_CARD}>
            <div className="flex items-center gap-4 px-4 py-4">
              <div className="relative shrink-0">
                {iconUrl ? (
                  <button
                    type="button"
                    className="cursor-zoom-in clip-corner-lg"
                    aria-label={intl.formatMessage({ id: "communitySettingsView.viewIcon", defaultMessage: "View icon" })}
                    onClick={() => setIconZoom(true)}
                  >
                    <img src={iconUrl} alt="" className="size-16 clip-corner-lg object-cover" />
                  </button>
                ) : canManageMetadata ? (
                  <button
                    type="button"
                    className="grid size-16 place-items-center clip-corner-lg bg-secondary/50 text-muted-foreground transition-colors hover:bg-secondary/70"
                    onClick={() => handlePickImage("icon")}
                    aria-label={intl.formatMessage({ id: "communitySettingsView.addIcon", defaultMessage: "Add icon" })}
                  >
                    <ImagePlus className="size-5" />
                  </button>
                ) : (
                  <div className="grid size-16 place-items-center clip-corner-lg bg-primary/15 text-primary">
                    <span className="text-2xl font-semibold">{name[0]?.toUpperCase() ?? "?"}</span>
                  </div>
                )}
                {canManageMetadata && (
                  <button
                    type="button"
                    className="absolute -bottom-2 -right-2 grid size-8 touch:size-11 place-items-center clip-corner-lg bg-background text-foreground transition-colors hover:bg-secondary"
                    onClick={() => handlePickImage("icon")}
                    disabled={uploading === "icon"}
                    aria-label={intl.formatMessage({ id: "communitySettingsView.changeIcon", defaultMessage: "Change icon" })}
                  >
                    {uploading === "icon" ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Pencil className="size-4" />
                    )}
                  </button>
                )}
              </div>

              <div className="min-w-0 flex-1">
              {editingField === "name" ? (
                <InlineEdit
                  initial={name}
                  saving={isUpdating}
                  multiline={false}
                  onCancel={() => setEditingField(null)}
                  onSave={(v) => saveField("name", v)}
                />
              ) : (
                <div className="flex items-center gap-1.5">
                  <h2 className="text-lg font-semibold leading-tight break-words">{name}</h2>
                  {canManageMetadata && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 touch:size-11 shrink-0 text-muted-foreground"
                      aria-label={intl.formatMessage({ id: "communitySettingsView.editName", defaultMessage: "Edit name" })}
                      onClick={() => setEditingField("name")}
                    >
                      <Pencil className="size-4" />
                    </Button>
                  )}
                </div>
              )}
              </div>
            </div>

            {iconUrl && iconZoom && <ImageLightbox src={iconUrl} onClose={() => setIconZoom(false)} />}
            {bannerUrl && bannerZoom && <ImageLightbox src={bannerUrl} onClose={() => setBannerZoom(false)} />}

            <div className="px-4 py-3">
            {editingField === "description" ? (
              <InlineEdit
                initial={description ?? ""}
                saving={isUpdating}
                multiline
                placeholder={intl.formatMessage({ id: "communitySettingsView.descriptionPlaceholder", defaultMessage: "What's this community about?" })}
                onCancel={() => setEditingField(null)}
                onSave={(v) => saveField("description", v)}
              />
            ) : description ? (
              <div className="flex items-start gap-1.5">
                <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                  {description}
                </p>
                {canManageMetadata && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8 touch:size-11 shrink-0 text-muted-foreground"
                    aria-label={intl.formatMessage({ id: "communitySettingsView.editDescription", defaultMessage: "Edit description" })}
                    onClick={() => setEditingField("description")}
                  >
                    <Pencil className="size-4" />
                  </Button>
                )}
              </div>
            ) : (
              canManageMetadata && (
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-start gap-1.5 text-muted-foreground"
                  onClick={() => setEditingField("description")}
                >
                  <Plus className="size-3.5" /> <FormattedMessage id="communitySettingsView.addDescription" defaultMessage="Add a description" />
                </Button>
              )
            )}
            </div>
            </div>

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <SettingsGroup>
              {ownerHex && <OwnerRow pubkey={ownerHex} />}
              <SettingsRow
                icon={Users}
                tone="accent2"
                label={intl.formatMessage(
                  { id: "communitySettingsView.memberCount", defaultMessage: "{count, plural, one {# member} other {# members}}" },
                  { count: memberCount },
                )}
                onClick={onOpenMembers}
                chevron={!!onOpenMembers}
              />
              <VisibilityRow community={community} onOpenInvites={onOpenInvites} />
            </SettingsGroup>

            <DisappearingSection community={community} metadata={metadata} canManage={canManageMetadata} />
          </div>

          <input
            ref={pickInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleFileChosen}
          />
          {cropState && (
            <ImageCropDialog
              open
              imageSrc={cropState.imageSrc}
              aspect={cropState.aspect}
              title={cropState.title}
              maxEdge={cropState.field === "icon" ? COMMUNITY_ICON_EDGE : COMMUNITY_BANNER_EDGE}
              onCancel={handleCropCancel}
              onCrop={handleCropConfirm}
            />
          )}
        </div>
      )}

      {tab === "channels" && (
        <ChannelsSection community={community} canManage={canManageChannels} split={split} touch={touch} editorOps={editorOps} onNewChannel={onNewChannel} />
      )}

      {tab === "emoji" && <CommunityEmojiSection community={community} />}

      {tab === "integrations" && (
        <div className="space-y-5">
          <ConnectedRepositoriesSection community={community} canManage={canManageChannels} />

          <DiscordBridgeSection canManage={canManageChannels} />
        </div>
      )}

      {tab === "relays" && (
        <div className="space-y-5">
          <RelaysSection
            community={community}
            metadata={metadata}
            relays={relays}
            canManage={canManageMetadata}
          />

          <VoiceServersSection
            community={community}
            brokers={avBrokers}
            canManage={canManageMetadata}
          />

          <VoiceRelaysSection
            community={community}
            relays={voiceRelays}
            canManage={canManageMetadata}
          />

          <StreamKeySection community={community} />

          <HistorySection community={community} />
        </div>
      )}
    </div>
    </div>
  );
}

/** The current epoch's Control Plane address (CORD-02 §5) as an npub; public half only. */
function StreamKeySection({ community }: { community: Community }) {
  const intl = useIntl();
  const [copied, setCopied] = useState<string | null>(null);
  const npub = nip19.npubEncode(currentControlGroup(community).pk);

  const copy = async () => {
    try {
      await writeClipboardText(npub);
      setCopied(npub);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast({
        title: t({ id: "communitySettingsView.streamKey.copyFailed", defaultMessage: "Couldn't copy the stream key" }),
        variant: "destructive",
      });
    }
  };

  return (
    <SettingsGroup
      title={intl.formatMessage({ id: "communitySettingsView.streamKey.title", defaultMessage: "Stream key" })}
      footer={<FormattedMessage id="communitySettingsView.streamKey.about" defaultMessage="The public key this community's settings, roles and channel list are published under on its relays. It can't decrypt anything, but anyone who has it can see when those change. It's replaced when the community's keys are rotated." />}
    >
      <SettingsRow
        icon={KeyRound}
        label={intl.formatMessage({ id: "communitySettingsView.streamKey.label", defaultMessage: "Current public key" })}
        description={<span className="select-text break-all font-mono">{npub}</span>}
      >
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 touch:size-11 text-muted-foreground"
          aria-label={copied === npub
            ? intl.formatMessage(common.copied)
            : intl.formatMessage({ id: "communitySettingsView.streamKey.copy", defaultMessage: "Copy stream public key" })}
          onClick={() => void copy()}
        >
          {copied === npub ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
        </Button>
      </SettingsRow>
    </SettingsGroup>
  );
}

/** Opens `HistoryAuditView`; reads only what this member can already decrypt. */
function HistorySection({ community }: { community: Community }) {
  const navigate = useNavigate();
  const intl = useIntl();
  return (
    <SettingsGroup title={intl.formatMessage({ id: "communitySettingsView.history.title", defaultMessage: "History" })}>
      <SettingsRow
        icon={History}
        tone="accent2"
        label={intl.formatMessage({ id: "communitySettingsView.history.button", defaultMessage: "Verify & export history" })}
        description={intl.formatMessage({
          id: "communitySettingsView.history.description",
          defaultMessage: "Read every channel across all relays, save it to your local store, and export a self-contained HTML copy that opens as a mini-Armada.",
        })}
        chevron
        onClick={() => navigate(`/c/${encodeURIComponent(community.idHex)}/history`)}
      />
    </SettingsGroup>
  );
}

/** Active NIP-34 attachments; detached historical intervals aren't listed. */
export function ConnectedRepositoriesSection({
  community,
  canManage,
}: {
  community: Community;
  canManage: boolean;
}) {
  const intl = useIntl();
  const channels = useChannels(community);
  const { data: folded } = useControlFold(community);
  const { attachRepository, detachRepository } = useCommunityManagement(community);
  const [connectOpen, setConnectOpen] = useState(false);
  const { confirm: ask, dialog: confirmDialog } = useConfirm();

  const repositories = channels.flatMap((channel) => {
    const metadata = folded?.channels.get(channel.idHex)?.metadata;
    return metadata
      ? channelGitRepositoryAttachments(metadata)
          .filter((attachment) => attachment.detachedAt === undefined)
          .map((attachment) => ({ channel, attachment }))
      : [];
  });

  if (repositories.length === 0 && !canManage) return null;

  const connectedCoordinates = new Set(repositories.map(({ attachment }) => attachment.address.coordinate));
  // One repository per channel, or two projects blend into one timeline.
  const repositoryByChannel = new Map<string, { owner: string; name: string }>();
  for (const { channel, attachment } of repositories) {
    if (!repositoryByChannel.has(channel.idHex)) {
      repositoryByChannel.set(channel.idHex, { owner: attachment.address.owner, name: attachment.address.identifier });
    }
  }

  const connect = async (channelIdHex: string, repository: PickedRepository) => {
    // The announcement is authoritative for relays; pasted hints only add discovery.
    await attachRepository({ channelIdHex, address: repository.coordinate, relayHints: repository.relayHints });
    toast({ title: t({ id: "communitySettingsView.repo.connected", defaultMessage: "Repository connected" }), description: repository.displayName });
  };

  const detach = async (channel: Channel, address: string, name: string) => {
    if (!(await ask(t(
      {
        id: "communitySettingsView.repo.confirmDisconnect",
        defaultMessage: "Disconnect {name} from #{channel}? Historical activity remains attached to its original interval.",
      },
      { name, channel: channel.name },
    ), { destructive: true }))) return;
    try {
      await detachRepository({ channelIdHex: channel.idHex, address });
      toast({ title: t({ id: "communitySettingsView.repo.disconnected", defaultMessage: "Repository disconnected" }), description: name });
    } catch (e) {
      toast({
        title: t({ id: "communitySettingsView.repo.disconnectFailed", defaultMessage: "Couldn't disconnect repository" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    }
  };

  return (
    <SettingsGroup
      title={intl.formatMessage({ id: "communitySettingsView.repo.title", defaultMessage: "Connected repositories" })}
      action={canManage && channels.length > 0 ? (
          <Button type="button" size="icon" variant="ghost" className="size-8 touch:size-11 shrink-0 text-muted-foreground" aria-label={intl.formatMessage({ id: "communitySettingsView.repo.connect", defaultMessage: "Connect repository" })} onClick={() => setConnectOpen(true)}>
            <Plus className="size-4" />
          </Button>
      ) : undefined}
    >
        {repositories.length === 0 && (
          <SettingsRow>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage id="communitySettingsView.repo.none" defaultMessage="No repositories connected." />
            </p>
          </SettingsRow>
        )}
        {repositories.map(({ channel, attachment }) => (
          <ConnectedRepositoryRow
            key={`${channel.idHex}:${attachment.address.coordinate}`}
            channel={channel}
            address={attachment.address.coordinate}
            owner={attachment.address.owner}
            relayHints={attachment.relayHints}
            fallbackName={attachment.address.identifier}
            canManage={canManage}
            onDetach={() => detach(channel, attachment.address.coordinate, attachment.address.identifier)}
          />
        ))}
      {canManage && (
        <ConnectRepositoryDialog
          open={connectOpen}
          onOpenChange={setConnectOpen}
          channels={channels}
          connectedCoordinates={connectedCoordinates}
          repositoryByChannel={repositoryByChannel}
          onConnect={connect}
        />
      )}
      {confirmDialog}
    </SettingsGroup>
  );
}

function ConnectRepositoryDialog({ open, onOpenChange, channels, connectedCoordinates, repositoryByChannel, onConnect }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channels: Channel[];
  connectedCoordinates: ReadonlySet<string>;
  repositoryByChannel: ReadonlyMap<string, { owner: string; name: string }>;
  onConnect: (channelIdHex: string, repository: PickedRepository) => Promise<unknown>;
}) {
  const intl = useIntl();
  const [picked, setPicked] = useState<PickedRepository | null>(null);
  // The fold absorbs our attachment before the publish resolves; keep the row pending.
  const [pendingChannelId, setPendingChannelId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connecting = pendingChannelId !== null;

  useEffect(() => {
    if (!open) return;
    setPicked(null);
    setPendingChannelId(null);
    setError(null);
  }, [open]);

  const connect = async (channelIdHex: string) => {
    if (!picked || connecting) return;
    setError(null);
    setPendingChannelId(channelIdHex);
    try {
      await onConnect(channelIdHex, picked);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t({ id: "communitySettingsView.repo.connectFailed", defaultMessage: "Couldn't connect repository." }));
    } finally {
      setPendingChannelId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !connecting && onOpenChange(next)}>
      <ChromeDialogContent title={picked
        ? intl.formatMessage({ id: "communitySettingsView.repo.chooseChannelTitle", defaultMessage: "Choose a channel" })
        : intl.formatMessage({ id: "communitySettingsView.repo.connectTitle", defaultMessage: "Connect a repository" })} contentClassName="grid gap-4">
        {picked && (
          <Button variant="ghost" size="icon" className="absolute left-3 top-3 size-8 touch:size-11" aria-label={intl.formatMessage(common.back)} disabled={connecting} onClick={() => setPicked(null)}>
            <ArrowLeft className="size-4" />
          </Button>
        )}
        <ChromeDialogHeader icon={GitBranch} title={picked
          ? <FormattedMessage id="communitySettingsView.repo.chooseChannelHeading" defaultMessage="choose a channel" />
          : <FormattedMessage id="communitySettingsView.repo.connectHeading" defaultMessage="connect a repository" />} className="mb-2" />

        {!picked ? (
          <RepositoryPicker connectedCoordinates={connectedCoordinates} onSelect={setPicked} />
        ) : (
          <div className="min-w-0 space-y-3">
            <div className="flex min-w-0 items-center gap-2.5 clip-corner-lg bg-background/40 p-2.5">
              <OwnerAvatar pubkey={picked.owner} />
              <span className="min-w-0 flex-1">
                <OwnerSlashRepo owner={picked.owner} name={picked.displayName} />
                <span className="block truncate text-xs text-muted-foreground">
                  <FormattedMessage id="communitySettingsView.repo.pickChannel" defaultMessage="Pick the channel its activity should appear in." />
                </span>
              </span>
            </div>
            <div className="max-h-56 space-y-0.5 overflow-y-auto clip-corner-lg bg-background/40 p-1">
              {channels.map((channel) => {
                const pending = pendingChannelId === channel.idHex;
                const taken = pending ? undefined : repositoryByChannel.get(channel.idHex);
                return (
                  <button
                    key={channel.idHex}
                    type="button"
                    disabled={connecting || Boolean(taken)}
                    onClick={() => void connect(channel.idHex)}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-2 clip-corner px-2.5 py-2 touch:min-h-11 text-left text-sm transition-colors",
                      taken ? "opacity-50" : "hover:bg-foreground/[0.05] disabled:opacity-50",
                    )}
                  >
                    <ChannelGlyph isPrivate={channel.isPrivate} view={channel.view} className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{channel.name}</span>
                      {pending
                        ? <span className="block truncate text-xs text-muted-foreground">
                          <FormattedMessage id="communitySettingsView.repo.connecting" defaultMessage="Connecting…" />
                        </span>
                        : taken && <span className="block truncate text-xs text-muted-foreground">
                          <FormattedMessage
                            id="communitySettingsView.repo.alreadyConnected"
                            defaultMessage="Already connected to {name}"
                            values={{ name: taken.name }}
                          />
                        </span>}
                    </span>
                    {pending && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
                  </button>
                );
              })}
            </div>
            {/* Not while connecting: our in-flight attachment would make every channel look taken. */}
            {!connecting && channels.every((channel) => repositoryByChannel.has(channel.idHex)) && (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="communitySettingsView.repo.allTaken"
                  defaultMessage="Every channel already has a repository. Add a channel first, or create a repository channel from the channel list."
                />
              </p>
            )}
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          </div>
        )}
      </ChromeDialogContent>
    </Dialog>
  );
}

function ConnectedRepositoryRow({ channel, address, owner, relayHints, fallbackName, canManage, onDetach }: {
  channel: Channel;
  address: string;
  owner: string;
  relayHints: string[];
  fallbackName: string;
  canManage: boolean;
  onDetach: () => void;
}) {
  const { nostr } = useNostr();
  const { data } = useQuery({
    queryKey: ["git-repository-announcement", address, relayHints],
    queryFn: () => {
      const parsed = parseGitRepositoryAddress(address);
      if (!parsed) throw new Error("Invalid connected repository address.");
      return fetchGitRepositoryAnnouncement(nostr, {
        address: parsed,
        relayHints,
      });
    },
    staleTime: 60_000,
  });
  const intl = useIntl();
  const name = data?.announcement.name || fallbackName;
  return <div className="flex min-h-[3.25rem] min-w-0 items-center gap-3 px-4 py-2">
    <OwnerAvatar pubkey={owner} className="size-8" />
    <span className="min-w-0 flex-1"><OwnerSlashRepo owner={owner} name={name} /></span>
    <span className="shrink-0 text-2xs text-muted-foreground">#{channel.name}</span>
    {canManage && <Button type="button" size="icon" variant="ghost" className="size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-destructive" aria-label={intl.formatMessage({ id: "communitySettingsView.repo.disconnect", defaultMessage: "Disconnect {name}" }, { name })} title={address} onClick={onDetach}><Trash2 className="size-4" /></Button>}
  </div>;
}

function InlineEdit({
  initial,
  saving,
  multiline,
  placeholder,
  onSave,
  onCancel,
}: {
  initial: string;
  saving: boolean;
  multiline: boolean;
  placeholder?: string;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const intl = useIntl();
  const [value, setValue] = useState(initial);

  return (
    <form
      className="flex w-full items-start gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(value.trim());
      }}
    >
      {multiline ? (
        <Textarea
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          rows={3}
          autoFocus
          className="flex-1"
        />
      ) : (
        <Input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          autoFocus
          autoComplete="off"
          className="h-8 flex-1 text-center"
        />
      )}
      <Button
        type="submit"
        size="icon"
        variant="ghost"
        className="size-8 touch:size-11 shrink-0"
        disabled={saving || (!multiline && !value.trim())}
        aria-label={intl.formatMessage(common.save)}
      >
        {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
      </Button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-8 touch:size-11 shrink-0 text-muted-foreground"
        onClick={onCancel}
        disabled={saving}
        aria-label={intl.formatMessage(common.cancel)}
      >
        <X className="size-4" />
      </Button>
    </form>
  );
}

/** Public (a live invite link exists) / private and Discover status, with a link to manage them. */
function VisibilityRow({ community, onOpenInvites }: { community: Community; onOpenInvites?: () => void }) {
  const { data: folded } = useControlFold(community);
  const isPublic = (folded?.liveInviteLinks.size ?? 0) > 0;
  const { listings } = useCommunityDiscoverListings(isPublic ? community : undefined);
  const listed = isPublic && listings.length > 0;
  if (!folded) return null;
  return (
    <SettingsRow
      icon={listed ? Megaphone : isPublic ? Globe : Lock}
      tone={isPublic ? "primary" : "muted"}
      label={listed
        ? <FormattedMessage id="communitySettingsView.visibility.listed" defaultMessage="Public · listed on Discover" />
        : isPublic
          ? <FormattedMessage id="communitySettingsView.visibility.public" defaultMessage="Public · anyone with an invite link can join" />
          : <FormattedMessage id="communitySettingsView.visibility.private" defaultMessage="Private · join by direct invite only" />}
      // Opens Invite links, where visibility is set.
      onClick={onOpenInvites}
      chevron={!!onOpenInvites}
    />
  );
}

function OwnerRow({ pubkey }: { pubkey: string }) {
  const author = useAuthor(pubkey);
  const displayName = useScopedDisplayName(pubkey, author.data?.metadata);
  return (
    <SettingsRow
      label={
        <span className="flex min-w-0 items-center gap-3">
          {/* The avatar takes the icon tile's 32px column. */}
          <UserAvatar pubkey={pubkey} metadata={author.data?.metadata} imeta={author.data?.imeta?.picture} name={displayName} className="size-8 shrink-0" fallbackClassName="text-3xs" />
          <span className="min-w-0 truncate"><DisplayName pubkey={pubkey} name={displayName} /></span>
        </span>
      }
    >
      <span className="inline-flex items-center gap-1 rounded-[0.55rem] bg-primary/15 px-2 py-0.5 text-2xs font-medium text-primary">
        <Shield className="size-3" />
        <FormattedMessage id="communitySettingsView.owner" defaultMessage="Owner" />
      </span>
    </SettingsRow>
  );
}

const editorScopeKey = (scope: EditorScope) => `${scope.kind}:${scope.idHex}`;

/** The pane width from which the editor fits beside the channel list. */
const SPLIT_MIN_PX = 880;
/** Shorter than this and the page scrolls after all. */
const SPLIT_MIN_HEIGHT_PX = 320;

/** The height left under the attached element in its scroll parent, so its columns scroll and the page doesn't. */
function useFillHeight(bottomGap: number) {
  const [height, setHeight] = useState<number | undefined>(undefined);
  const observer = useRef<ResizeObserver | null>(null);
  const attach = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      const scroller = el && scrollParentOf(el);
      if (!el || !scroller) return;
      const measure = () => {
        const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        setHeight(Math.max(SPLIT_MIN_HEIGHT_PX, scroller.clientHeight - top - bottomGap));
      };
      measure();
      observer.current = new ResizeObserver(measure);
      observer.current.observe(scroller);
    },
    [bottomGap],
  );
  return [height, attach] as const;
}

const LIST_GRIP = "-ml-1 flex size-6 shrink-0 items-center justify-center touch:size-11";
const LIST_ROW = "flex items-center gap-1 clip-corner pl-2 pr-1 transition-colors";

/** `touch-none`, so a finger on it drags while the rest of the row scrolls the page. */
function ListGrip({ onPointerDown }: { onPointerDown: (e: React.PointerEvent) => void }) {
  return (
    <span aria-hidden data-drag-grip ref={cancelGripTouchMove} onPointerDown={onPointerDown} className={cn(LIST_GRIP, "cursor-grab touch-none text-muted-foreground/50")}>
      <GripVertical className="size-4" />
    </span>
  );
}

/**
 * The community's channels and categories. A row opens the editor: beside the
 * list where the pane is `split`, over the page otherwise. MANAGE_CHANNELS drags
 * a row by its grip, with the same `useChannelDrag` and optimistic order as the sidebar.
 * On touch the grips show only in Reorder mode, so the list otherwise scrolls from anywhere.
 */
function ChannelsSection({
  community,
  canManage,
  split,
  touch,
  editorOps,
  onNewChannel,
}: {
  community: Community;
  canManage: boolean;
  split: boolean;
  touch: boolean;
  editorOps?: EditorOps;
  onNewChannel?: () => void;
}) {
  const intl = useIntl();
  const [reordering, setReordering] = useState(false);
  const grips = canManage && (!touch || reordering);
  const channels = useChannels(community);
  const { setChannelCategory, arrangeChannels, nameCategory } = useCommunityManagement(community);
  const { moveCategory } = useRankedRoles(community);
  const rankedControls = useRankedCategoryControls(community, canManage);
  const { ranked } = rankedControls;
  // MANAGE_ROLES alone still opens the editor, for its permissions.
  const canOpen = (canManage || Boolean(rankedControls.openChannelPermissions)) && !(touch && reordering);

  // A Category drop shows at once, until the fold moves on from the order it was made against.
  const [pendingCategories, setPendingCategories] = useState<{ from: string; order: readonly string[] } | null>(null);
  const foldedCategoryOrder = useMemo(() => rankedControls.categories.map((c) => c.idHex).join(), [rankedControls.categories]);
  if (pendingCategories && pendingCategories.from !== foldedCategoryOrder) setPendingCategories(null);
  const rankedCategories = useMemo(() => {
    if (!pendingCategories) return rankedControls.categories;
    const byId = new Map(rankedControls.categories.map((c) => [c.idHex, c]));
    return pendingCategories.order.flatMap((id) => byId.get(id) ?? []);
  }, [rankedControls.categories, pendingCategories]);

  // Dropped as soon as the fold agrees, so others' later changes aren't masked (channelArrangement.ts).
  const [pendingArrangement, setPendingArrangement] = useState<PendingArrangement | null>(null);
  /** On the vsk-13 Roster a drop names Categories by id (CORD-03 §4); this reads one back. */
  const rankedNames = useMemo(
    () => {
      if (!ranked) return undefined;
      const names = new Map(rankedCategories.map((c) => [c.idHex, c.name || c.idHex.slice(0, 8)]));
      return (id: string) => names.get(id);
    },
    [ranked, rankedCategories],
  );
  const arrangedChannels = useMemo(
    () => applyArrangement(channels, pendingArrangement, rankedNames),
    [channels, pendingArrangement, rankedNames],
  );
  useEffect(() => {
    if (pendingArrangement && arrangementSettled(channels, pendingArrangement, Boolean(rankedNames))) {
      setPendingArrangement(null);
    }
  }, [channels, pendingArrangement, rankedNames]);

  const { uncategorized: uncategorizedChannels, categories: channelCategories } = useMemo(() => {
    const grouped = groupChannelsByCategory(arrangedChannels, (c) => c.category);
    // Every vsk-13 Category, an empty one included (CORD-03 §4).
    return ranked ? { ...grouped, categories: withRankedCategories(grouped.categories, rankedCategories, () => true) } : grouped;
  }, [arrangedChannels, ranked, rankedCategories]);

  // Drop indexes refer to THIS flattened order.
  const renderedChannels = useMemo(
    () => [...uncategorizedChannels, ...channelCategories.flatMap((group) => group.channels)],
    [uncategorizedChannels, channelCategories],
  );
  const renderedIndexOf = useMemo(
    () => new Map(renderedChannels.map((c, index) => [c.idHex, index])),
    [renderedChannels],
  );
  /** Where a drop into an empty Category lands in the flattened order. */
  const emptyIndexOf = useMemo(() => {
    const out = new Map<string, number>();
    let at = uncategorizedChannels.length;
    for (const g of channelCategories) {
      if (g.channels.length === 0) out.set(g.key, at);
      at += g.channels.length;
    }
    return out;
  }, [uncategorizedChannels, channelCategories]);

  const [scope, setScope] = useState<EditorScope | undefined>(undefined);
  const [paneDirty, setPaneDirty] = useState(false);
  // A row picked for the pane must not open the overlay when the pane narrows.
  const [wasSplit, setWasSplit] = useState(split);
  if (wasSplit !== split) {
    setWasSplit(split);
    setScope(undefined);
  }
  /** What the pane shows: the picked row while it exists, else the first channel. */
  const pickedExists = scope && (scope.kind === "channel"
    ? renderedChannels.some((c) => c.idHex === scope.idHex)
    : channelCategories.some((g) => g.key === scope.idHex));
  const firstChannel = renderedChannels[0];
  const paneScope: EditorScope | undefined = !split
    ? undefined
    : scope && pickedExists
    ? scope
    : firstChannel && { idHex: firstChannel.idHex, kind: "channel", name: firstChannel.name };
  const shownKey = paneScope && editorScopeKey(paneScope);
  const fill = Boolean(paneScope);
  const [fillHeight, attachFill] = useFillHeight(16);

  const open = (next: EditorScope) => {
    if (split && paneDirty && editorScopeKey(next) !== shownKey) {
      toast({ title: t({ id: "communitySettingsView.channels.unsaved", defaultMessage: "Save or cancel your changes first." }) });
      return;
    }
    setScope(next);
  };
  const closeEditor = useCallback(() => setScope(undefined), []);

  const [categoryPrompt, setCategoryPrompt] = useState<
    { channels: readonly Channel[]; initial: string; categoryId?: string } | null
  >(null);

  const submitCategoryName = (prompt: { channels: readonly Channel[]; categoryId?: string }, name: string) => {
    if (!ranked) return void refileCategory(prompt.channels, name);
    void nameCategory({ channelIds: prompt.channels.map((c) => c.idHex), categoryId: prompt.categoryId, name }).catch((e: unknown) =>
      toast({
        title: t({ id: "rankedCategory.saveFailed", defaultMessage: "Couldn't save the category" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      }),
    );
  };

  const refileCategory = useCallback(
    async (members: readonly Channel[], category: string | undefined) => {
      let moved = 0;
      try {
        for (const member of members) {
          await setChannelCategory({ channelIdHex: member.idHex, category });
          moved += 1;
        }
      } catch (e) {
        toast({
          title: moved > 0
            ? t(
              { id: "communitySettingsView.channels.partialMove", defaultMessage: "Only moved {moved} of {total} channels" },
              { moved, total: members.length },
            )
            : t({ id: "communitySettingsView.channels.moveFailed", defaultMessage: "Couldn't move the channels" }),
          description: e instanceof Error ? e.message : undefined,
          variant: "destructive",
        });
      }
    },
    [setChannelCategory],
  );

  /** The list scrolls with the page, so the drag pans the pane around it. */
  const channelScrollRef = useRef<HTMLElement | null>(null);
  const categoryScrollRef = useRef<HTMLElement | null>(null);
  const channelListRef = useRef<HTMLDivElement | null>(null);

  const measureDropSlots = useCallback((): ChannelDropSlot[] => {
    const root = channelListRef.current;
    if (!root) return [];
    const out: ChannelDropSlot[] = [];
    let rows = 0;
    for (const el of root.querySelectorAll<HTMLElement>("[data-ch-slot]")) {
      const index = Number(el.dataset.chIndex);
      if (!Number.isInteger(index)) continue;
      const category = el.dataset.chCategory || undefined;
      const rect = el.getBoundingClientRect();
      // An empty Category is one slot, at its place in the list.
      if (el.dataset.chEmpty !== undefined) {
        out.push({ index, category, y: rect.top + rect.height / 2 });
        continue;
      }
      rows++;
      out.push({ index, category, y: rect.top });
      out.push({ index: index + 1, category, y: rect.bottom });
    }
    const zone = root.querySelector<HTMLElement>("[data-ch-newzone]");
    if (zone) {
      const rect = zone.getBoundingClientRect();
      out.push({
        index: rows,
        category: undefined,
        y: rect.top + rect.height / 2,
        newCategory: true,
      });
    }
    return out;
  }, []);

  const commitDrop = useCallback(
    (sourceIdHex: string, drop: ChannelDrop) => {
      const source = renderedChannels.find((c) => c.idHex === sourceIdHex);
      if (!source) return;
      if (drop.newCategory) {
        setCategoryPrompt({ channels: [source], initial: "" });
        return;
      }
      const before = arrangedBefore(renderedChannels, Boolean(rankedNames));
      const plan = planChannelDrop(before, sourceIdHex, drop.index, drop.category);
      const changes = dropChanges(before, plan, sourceIdHex, Boolean(rankedNames));
      if (changes.length === 0) return;
      setPendingArrangement(pendingFromPlan(plan));
      void arrangeChannels(changes).catch((e: unknown) => {
        // Nothing published; drop the optimistic order.
        setPendingArrangement(null);
        toast({
          title: t({ id: "communitySettingsView.channels.rearrangeFailed", defaultMessage: "Couldn't rearrange the channels" }),
          description: e instanceof Error ? e.message : undefined,
          variant: "destructive",
        });
      });
    },
    [renderedChannels, arrangeChannels, rankedNames],
  );

  const channelDrag = useChannelDrag({
    enabled: grips,
    columnRef: channelScrollRef,
    boundsRef: channelListRef,
    measure: measureDropSlots,
    onDrop: commitDrop,
    handle: true,
  });

  /** A Category is dropped between whole Categories: before the one at `index`. */
  const measureCategorySlots = useCallback((): ChannelDropSlot[] => {
    const root = channelListRef.current;
    if (!root) return [];
    const out: ChannelDropSlot[] = [];
    for (const el of root.querySelectorAll<HTMLElement>("[data-cat-slot]")) {
      const index = Number(el.dataset.catIndex);
      if (!Number.isInteger(index)) continue;
      const rect = el.getBoundingClientRect();
      out.push({ index, category: undefined, y: rect.top });
      out.push({ index: index + 1, category: undefined, y: rect.bottom });
    }
    return out;
  }, []);

  const commitCategoryDrop = useCallback(
    (sourceIdHex: string, drop: ChannelDrop) => {
      const order = rankedCategories.map((c) => c.idHex);
      const from = order.indexOf(sourceIdHex);
      if (from < 0) return;
      // `moveCategory` counts positions among the OTHER Categories.
      const index = drop.index > from ? drop.index - 1 : drop.index;
      if (index === from) return;
      order.splice(from, 1);
      order.splice(index, 0, sourceIdHex);
      setPendingCategories({ from: foldedCategoryOrder, order });
      void moveCategory({ idHex: sourceIdHex, index }).catch((e: unknown) => {
        setPendingCategories(null);
        toast({
          title: t({ id: "rankedCategory.moveFailed", defaultMessage: "Couldn't move the category" }),
          description: e instanceof Error ? e.message : undefined,
          variant: "destructive",
        });
      });
    },
    [rankedCategories, foldedCategoryOrder, moveCategory],
  );

  const categoryDrag = useChannelDrag({
    enabled: grips && ranked,
    columnRef: categoryScrollRef,
    boundsRef: channelListRef,
    measure: measureCategorySlots,
    onDrop: commitCategoryDrop,
    handle: true,
  });

  const attachChannelColumn = channelDrag.attachColumn;
  const attachCategoryColumn = categoryDrag.attachColumn;
  const attachChannelList = useCallback(
    (el: HTMLDivElement | null) => {
      channelListRef.current = el;
      const scroller = el && grips ? (scrollParentOf(el) ?? el) : null;
      attachChannelColumn(scroller);
      attachCategoryColumn(scroller);
    },
    [attachChannelColumn, attachCategoryColumn, grips],
  );

  const draggedChannel = channelDrag.sourceIdHex
    ? (renderedChannels.find((c) => c.idHex === channelDrag.sourceIdHex) ?? null)
    : null;
  const draggedCategory = categoryDrag.sourceIdHex
    ? (channelCategories.find((g) => g.key === categoryDrag.sourceIdHex) ?? null)
    : null;
  const drag = categoryDrag.dragging ? categoryDrag : channelDrag;

  const draggedOutline = (
    <span className="pointer-events-none absolute inset-x-0 inset-y-px clip-hairline-lg [--edge:var(--primary)/0.5] [--fill:var(--primary)/0.05] [--fill-hover:var(--primary)/0.05]" />
  );

  const renderChannelRow = (ch: Channel) => {
    const index = renderedIndexOf.get(ch.idHex) ?? 0;
    const dragged = channelDrag.sourceIdHex === ch.idHex;
    const selected = shownKey === `channel:${ch.idHex}`;
    const body = (
      <>
        <ChannelGlyph isPrivate={ch.isPrivate} view={ch.view} className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{ch.name}</span>
      </>
    );
    const bodyClass = "flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left touch:min-h-11";
    return (
      <div
        key={ch.idHex}
        data-ch-slot
        data-ch-index={index}
        data-ch-category={(rankedNames ? ch.categoryId : ch.category) ?? ""}
        className="relative"
      >
        {/* Dragged row stays MOUNTED (invisible): unmounting it cancels the touch gesture. */}
        <div className={cn(LIST_ROW, canOpen && "hover:bg-secondary/70", selected && "bg-secondary", dragged && "invisible")}>
          {grips && <ListGrip onPointerDown={channelDrag.onPointerDown(ch.idHex)} />}
          {canOpen ? (
            <button
              type="button"
              aria-current={selected || undefined}
              onClick={() => open({ idHex: ch.idHex, kind: "channel", name: ch.name })}
              className={bodyClass}
            >
              {body}
            </button>
          ) : (
            <div className={bodyClass}>{body}</div>
          )}
        </div>
        {dragged && draggedOutline}
      </div>
    );
  };

  const renderCategory = (group: (typeof channelCategories)[number], index: number) => {
    const dragged = categoryDrag.sourceIdHex === group.key;
    const selected = shownKey === `category:${group.key}`;
    const aimed =
      channelDrag.dragging &&
      !channelDrag.target?.newCategory &&
      channelDrag.target?.category === (rankedNames ? group.key : group.name);
    const labelClass = cn(
      "flex min-h-8 min-w-0 flex-1 items-center text-left text-2xs font-semibold uppercase tracking-wider transition-colors touch:min-h-11",
      aimed || selected ? "text-primary" : "text-muted-foreground/80",
    );
    return (
      <div key={group.key} data-cat-slot data-cat-index={index} className="relative pt-1">
        {/* Mounted while dragged, like a channel row. */}
        <div className={cn("space-y-1", dragged && "invisible")}>
          <div className={cn(LIST_ROW, canOpen && "hover:bg-secondary/70", selected && "bg-secondary")}>
            {grips && (ranked
              ? <ListGrip onPointerDown={categoryDrag.onPointerDown(group.key)} />
              : <span aria-hidden className={LIST_GRIP} />)}
            {canOpen ? (
              <button
                type="button"
                aria-current={selected || undefined}
                onClick={() => open({ idHex: group.key, kind: "category", name: group.name })}
                className={cn(labelClass, !aimed && !selected && "hover:text-foreground")}
              >
                <span className="truncate">{group.name}</span>
              </button>
            ) : (
              <div className={labelClass}>
                <span className="truncate">{group.name}</span>
              </div>
            )}
          </div>
          {group.channels.map(renderChannelRow)}
          {group.channels.length === 0 && canManage && channelDrag.dragging && (
            <div data-ch-slot data-ch-empty data-ch-index={emptyIndexOf.get(group.key) ?? 0} data-ch-category={group.key} className="h-6" />
          )}
        </div>
        {dragged && draggedOutline}
      </div>
    );
  };

  const list = (
    <div className={fill ? "flex min-h-0 flex-col gap-1.5" : "space-y-1.5"}>
      <SettingsHeading
        className="shrink-0"
        title={intl.formatMessage({ id: "communitySettingsView.channels.title", defaultMessage: "Channels" })}
        action={canManage ? (
          <span className="flex items-center">
            {touch && (
              <Button
                type="button"
                size="icon"
                variant={reordering ? "secondary" : "ghost"}
                className={cn("size-8 shrink-0 touch:size-11", reordering ? "text-primary" : "text-muted-foreground")}
                aria-pressed={reordering}
                aria-label={reordering
                  ? intl.formatMessage({ id: "communitySettingsView.channels.reorderDone", defaultMessage: "Done reordering" })
                  : intl.formatMessage({ id: "communitySettingsView.channels.reorder", defaultMessage: "Reorder channels" })}
                onClick={() => setReordering((on) => !on)}
              >
                {reordering ? <Check className="size-4" /> : <ArrowUpDown className="size-4" />}
              </Button>
            )}
            {ranked && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 shrink-0 text-muted-foreground touch:size-11"
                aria-label={intl.formatMessage({ id: "communitySettingsView.categories.add", defaultMessage: "Add category" })}
                onClick={() => setCategoryPrompt({ channels: [], initial: "" })}
              >
                <FolderPlus className="size-4" />
              </Button>
            )}
            {onNewChannel && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 shrink-0 text-muted-foreground touch:size-11"
                aria-label={intl.formatMessage({ id: "communitySettingsView.channels.add", defaultMessage: "Add channel" })}
                onClick={onNewChannel}
              >
                <Plus className="size-4" />
              </Button>
            )}
          </span>
        ) : undefined}
      />
      <div className={fill ? "min-h-0 overflow-y-auto overscroll-contain clip-panel" : undefined}>
        {/* Keyed so the drags re-read their scroller when the list gains or loses one of its own. */}
        <div key={fill ? "own" : "page"} ref={attachChannelList} className="space-y-1 clip-panel bg-chrome p-1">
          {uncategorizedChannels.map(renderChannelRow)}
          {channelCategories.map(renderCategory)}
          {/* Only while dragging: an empty category can't exist. */}
          {canManage && channelDrag.dragging && (
            <div
              data-ch-newzone
              className={cn(
                "mt-2 flex items-center justify-center gap-1.5 clip-hairline-lg px-2 py-3 text-2xs font-semibold uppercase tracking-wider transition-colors",
                channelDrag.target?.newCategory
                  ? "[--edge:var(--primary)] [--fill:var(--primary)/0.05] [--fill-hover:var(--primary)/0.05] text-primary"
                  : "[--edge:var(--primary)/0.5] [--fill:var(--background)/0.4] [--fill-hover:var(--background)/0.4] text-muted-foreground/70",
              )}
            >
              <Plus className="size-3.5" />
              <FormattedMessage id="communitySettingsView.channels.newCategory" defaultMessage="New category" />
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {paneScope ? (
        <div
          ref={attachFill}
          style={{ height: fillHeight }}
          className="grid grid-cols-[16rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-6"
        >
          {list}
          <ChannelEditorPane
            key={editorScopeKey(paneScope)}
            community={community}
            scope={paneScope}
            ops={editorOps}
            className="max-h-full self-start"
            onRemoved={closeEditor}
            onDirtyChange={setPaneDirty}
          />
        </div>
      ) : (
        list
      )}

      {drag.pointer && (draggedChannel || draggedCategory) && (
        <div
          className="pointer-events-none fixed z-[300] -translate-y-1/2 animate-in zoom-in-75 duration-150"
          style={{ left: (drag.columnX?.left ?? 0) + 12, top: drag.pointer.y }}
        >
          <span className="flex max-w-48 items-center gap-2 rotate-[-2deg] scale-105 clip-corner-lg bg-muted px-3 py-1.5 text-sm font-medium ring-2 ring-primary [filter:drop-shadow(0_8px_16px_rgba(0,0,0,0.55))_drop-shadow(0_0_8px_hsl(var(--primary)/0.6))]">
            {draggedChannel
              ? <ChannelGlyph isPrivate={draggedChannel.isPrivate} view={draggedChannel.view} className="size-4 shrink-0" />
              : <Folder className="size-4 shrink-0" />}
            <span className="truncate">{draggedChannel?.name ?? draggedCategory?.name}</span>
          </span>
        </div>
      )}
      {drag.dragging && (
        <div className="fixed inset-0 z-[298] cursor-grabbing" aria-hidden />
      )}
      {drag.indicatorY !== null && !drag.target?.newCategory && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[299] h-0.5 rounded-full bg-primary shadow-[0_0_6px_hsl(var(--primary)/0.7)]"
          style={{
            top: drag.indicatorY - 1,
            left: (drag.columnX?.left ?? 0) + 6,
            width: (drag.columnX?.width ?? 0) - 12,
          }}
        />
      )}

      <CategoryNameDialog
        open={Boolean(categoryPrompt)}
        initial={categoryPrompt?.initial ?? ""}
        count={categoryPrompt?.channels.length ?? 0}
        onOpenChange={(next) => !next && setCategoryPrompt(null)}
        onSubmit={(name) => categoryPrompt && submitCategoryName(categoryPrompt, name)}
        ranked={ranked}
      />
      <ChannelEditor community={community} scope={split ? undefined : scope} ops={editorOps} onClose={closeEditor} />
    </>
  );
}

/**
 * Disappearing messages (CORD-08): publishes a metadata edition and a kind-1740
 * notice into each keyed channel. Applies at SEND time only.
 */
function DisappearingSection({
  community,
  metadata,
  canManage,
}: {
  community: Community;
  metadata: CommunityMetadata | undefined;
  canManage: boolean;
}) {
  const intl = useIntl();
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { updateMetadata } = useMetadataActions(community);
  const channels = useChannels(community);
  const [saving, setSaving] = useState(false);

  const current = messageExpirationOf(metadata);

  const handleChange = async (seconds: number) => {
    if (seconds === current || !user) return;
    setSaving(true);
    try {
      await updateMetadata({ message_expiration: seconds });
      // Best-effort (CORD-08 §4): the metadata fold is the authority.
      await publishTimerNotices(nostr, community, channels, user.signer, user.pubkey, seconds).catch(
        () => undefined,
      );
      toast({
        title:
          seconds > 0
            ? t(
              { id: "communitySettingsView.disappearing.set", defaultMessage: "Disappearing messages: {duration}" },
              { duration: formatCommunityTimer(seconds) },
            )
            : t({ id: "communitySettingsView.disappearing.off", defaultMessage: "Disappearing messages turned off" }),
      });
    } catch (e) {
      toast({
        title: t({ id: "communitySettingsView.disappearing.failed", defaultMessage: "Couldn't update disappearing messages" }),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const timerLabel = intl.formatMessage({ id: "communitySettingsView.disappearing.timer", defaultMessage: "Disappearing messages timer" });
  return (
    <SettingsGroup
      title={intl.formatMessage({ id: "communitySettingsView.disappearing.title", defaultMessage: "Disappearing messages" })}
      footer={current > 0
        ? <FormattedMessage id="communitySettingsView.disappearing.onHint" defaultMessage="Messages in every channel are deleted for everyone after this long. Changes apply to new messages only." />
        : <FormattedMessage id="communitySettingsView.disappearing.offHint" defaultMessage="Messages are kept forever. When set, messages in every channel delete for everyone after the chosen time." />}
    >
      <SettingsRow
        icon={Timer}
        label={timerLabel}
        // The select under the label on a narrow screen, so the label isn't cut short.
        stack={canManage}
        value={canManage ? undefined : current > 0
          ? intl.formatMessage(
            { id: "communitySettingsView.disappearing.after", defaultMessage: "New messages disappear after {duration}" },
            { duration: formatCommunityTimer(current) },
          )
          : intl.formatMessage({ id: "communitySettingsView.disappearing.offShort", defaultMessage: "Off" })}
      >
        {canManage ? (
          <span className="flex items-center gap-2">
            {saving && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
            <Select
              value={String(current)}
              disabled={saving}
              onValueChange={(v) => void handleChange(Number(v))}
            >
              <SelectTrigger className="h-8 w-36" aria-label={timerLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COMMUNITY_TIMER_PRESETS.map((p) => (
                  <SelectItem key={p.seconds} value={String(p.seconds)}>
                    {p.label}
                  </SelectItem>
                ))}
                {current > 0 && !COMMUNITY_TIMER_PRESETS.some((p) => p.seconds === current) && (
                  <SelectItem value={String(current)}>{formatCommunityTimer(current)}</SelectItem>
                )}
              </SelectContent>
            </Select>
          </span>
        ) : undefined}
      </SettingsRow>
    </SettingsGroup>
  );
}

const VOICE_SERVER_MESSAGES = defineMessages({
  title: { id: "communitySettingsView.voice.title", defaultMessage: "Voice servers" },
  about: { id: "communitySettingsView.voice.about", defaultMessage: "Calls run on a LiveKit server, reached through these Concord voice brokers. They carry only end-to-end encrypted media, but see members' IP addresses and when they call." },
  edit: { id: "communitySettingsView.voice.edit", defaultMessage: "Edit voice servers" },
  none: { id: "communitySettingsView.voice.none", defaultMessage: "None set, so calls use each member's own voice server. Setting them here makes every call in this community use these, and only these." },
  invalid: { id: "communitySettingsView.voice.invalid", defaultMessage: "Enter an https address, like https://voice.example.com" },
  unreachable: { id: "communitySettingsView.voice.unreachable", defaultMessage: "{host} didn't answer the voice-server probe. It stays in the list, but members will skip past it until it does." },
  updated: { id: "communitySettingsView.voice.updated", defaultMessage: "Voice servers updated" },
  cleared: { id: "communitySettingsView.voice.cleared", defaultMessage: "Voice servers cleared" },
  clearedDescription: { id: "communitySettingsView.voice.clearedDescription", defaultMessage: "Members will use their own configured voice server." },
  failed: { id: "communitySettingsView.voice.failed", defaultMessage: "Couldn't update the voice servers." },
  remove: { id: "communitySettingsView.voice.remove", defaultMessage: "Remove {server}" },
  add: { id: "communitySettingsView.voice.add", defaultMessage: "Add voice server" },
  max: { id: "communitySettingsView.voice.max", defaultMessage: "Up to {max} voice servers; past that, clients trim the list." },
  exclusiveHint: { id: "communitySettingsView.voice.exclusiveHint", defaultMessage: "Calls use only these, spread across them by channel. Members' own voice servers are ignored here, so if none of these answer, calls can't start. Leave it empty to let every member use their own." },
  save: { id: "communitySettingsView.voice.save", defaultMessage: "Save voice servers" },
});

const VOICE_RELAY_MESSAGES = defineMessages({
  title: { id: "communitySettingsView.voiceRelays.title", defaultMessage: "Peer-to-peer relays" },
  about: { id: "communitySettingsView.voiceRelays.about", defaultMessage: "Calls that connect members to each other over iroh, the way Vector calls, pass through these relays. They carry only encrypted traffic, but see members' IP addresses and when they call." },
  edit: { id: "communitySettingsView.voiceRelays.edit", defaultMessage: "Edit peer-to-peer relays" },
  none: { id: "communitySettingsView.voiceRelays.none", defaultMessage: "None set, so peer-to-peer calls go through the app's default iroh relays. Setting them here makes this community's peer-to-peer calls use these." },
  invalid: { id: "communitySettingsView.voiceRelays.invalid", defaultMessage: "Enter an https address, like https://relay.example.com" },
  unreachable: { id: "communitySettingsView.voiceRelays.unreachable", defaultMessage: "{host} didn't answer the relay probe. It stays in the list, but calls can't connect through it until it does." },
  updated: { id: "communitySettingsView.voiceRelays.updated", defaultMessage: "Peer-to-peer relays updated" },
  cleared: { id: "communitySettingsView.voiceRelays.cleared", defaultMessage: "Peer-to-peer relays cleared" },
  clearedDescription: { id: "communitySettingsView.voiceRelays.clearedDescription", defaultMessage: "Peer-to-peer calls will go through the app's default relays." },
  failed: { id: "communitySettingsView.voiceRelays.failed", defaultMessage: "Couldn't update the peer-to-peer relays." },
  remove: { id: "communitySettingsView.voiceRelays.remove", defaultMessage: "Remove {server}" },
  add: { id: "communitySettingsView.voiceRelays.add", defaultMessage: "Add peer-to-peer relay" },
  max: { id: "communitySettingsView.voiceRelays.max", defaultMessage: "Up to {max} relays; past that, clients trim the list." },
  exclusiveHint: { id: "communitySettingsView.voiceRelays.exclusiveHint", defaultMessage: "Members' peer-to-peer calls connect through only these iroh relays, which see who calls whom and when, never what is said. If none of these answer, peer-to-peer calls can't start. Leave it empty for the app's defaults." },
  save: { id: "communitySettingsView.voiceRelays.save", defaultMessage: "Save peer-to-peer relays" },
});

type ServerListMessages = Record<keyof typeof VOICE_SERVER_MESSAGES, MessageDescriptor>;

/**
 * Community voice servers (CORD-02 §6 / CORD-07 §5). Empty: members use their
 * own. Non-empty is EXCLUSIVE, so all-down means no calls. Brokers hold no
 * secrets and see only E2EE media; the choice is who sees IPs and call timing.
 */
export function VoiceServersSection({ community, brokers, canManage }: { community: Community; brokers: string[]; canManage: boolean }) {
  const { updateMetadata } = useMetadataActions(community);
  return (
    <ServerListSection
      items={brokers}
      canManage={canManage}
      max={MAX_COMMUNITY_AV_BROKERS}
      placeholder="https://voice.example.com"
      messages={VOICE_SERVER_MESSAGES}
      via="sfu"
      // Non-https refused: the token grant is a bearer credential (CORD-07 §2).
      normalize={(raw) => canonicalOrigin(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)}
      probe={probeAvBroker}
      save={(list) => updateMetadata({ av_brokers: list })}
    />
  );
}

/**
 * Community iroh relays for peer-to-peer calls (CORD-02 §6 / CORD-07 §8): like the voice
 * servers, they replace what members would otherwise use, here the app's default relays.
 */
export function VoiceRelaysSection({ community, relays, canManage }: { community: Community; relays: string[]; canManage: boolean }) {
  const { updateMetadata } = useMetadataActions(community);
  return (
    <ServerListSection
      items={relays}
      canManage={canManage}
      max={MAX_VOICE_RELAYS}
      placeholder="https://relay.example.com"
      messages={VOICE_RELAY_MESSAGES}
      via="p2p"
      normalize={voiceRelayUrl}
      probe={probeVoiceRelay}
      save={(list) => updateMetadata({ voice_relays: list })}
    />
  );
}

/** An editable list of a Community's https servers, probed as they're added but never gated on it. */
function ServerListSection({
  items,
  canManage,
  max,
  placeholder,
  messages,
  via,
  normalize,
  probe,
  save,
}: {
  items: string[];
  canManage: boolean;
  max: number;
  placeholder: string;
  messages: ServerListMessages;
  /** What these servers carry: LiveKit calls, or iroh's peer-to-peer ones. */
  via: "sfu" | "p2p";
  normalize: (raw: string) => string | null;
  probe: (url: string) => Promise<boolean>;
  save: (list: string[]) => Promise<void>;
}) {
  const intl = useIntl();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [addValue, setAddValue] = useState("");
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  if (items.length === 0 && !canManage) return null;

  const startEditing = () => {
    setDraft(items);
    setAddValue("");
    setError(null);
    setWarning(null);
    setEditing(true);
  };

  const addItem = async () => {
    setError(null);
    setWarning(null);
    const url = normalize(addValue.trim());
    if (!url) {
      setError(t(messages.invalid));
      return;
    }
    if (draft.includes(url)) {
      setAddValue("");
      return;
    }
    if (draft.length >= max) return;
    // Probed but not gating: a server down today is still the intended one.
    setChecking(true);
    const reachable = await probe(url).catch(() => false);
    setChecking(false);
    setDraft([...draft, url]);
    setAddValue("");
    if (!reachable) setWarning(t(messages.unreachable, { host: url.replace(/^https:\/\//, "") }));
  };

  const handleSave = async () => {
    setError(null);
    if (draft.length === items.length && draft.every((b, i) => b === items[i])) {
      setEditing(false);
      return;
    }
    try {
      setSaving(true);
      await save(draft);
      toast({
        title: draft.length > 0 ? t(messages.updated) : t(messages.cleared),
        ...(draft.length === 0 ? { description: t(messages.clearedDescription) } : {}),
      });
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t(messages.failed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsGroup
      title={<>{intl.formatMessage(messages.title)}<TransportName via={via} /></>}
      footer={<FormattedMessage {...messages.about} />}
      action={canManage && !editing ? (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8 touch:size-11 shrink-0 text-muted-foreground"
            aria-label={intl.formatMessage(messages.edit)}
            onClick={startEditing}
          >
            <Pencil className="size-4" />
          </Button>
      ) : undefined}
    >

      {!editing ? (
        items.length === 0 ? (
          <SettingsRow>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage {...messages.none} />
            </p>
          </SettingsRow>
        ) : (
          // One row per server, parted like every card's rows.
          items.map((b) => (
            <SettingsRow key={b}>
              <span className="block truncate font-mono text-xs">{b}</span>
            </SettingsRow>
          ))
        )
      ) : (
        <SettingsRow>
        <div className="space-y-1.5">
          <ul className="space-y-1">
            {draft.map((b) => (
              <li
                key={b}
                className="flex items-center gap-1 clip-corner bg-background/40 py-0.5 pl-3 pr-0.5 text-xs font-mono"
              >
                <span className="min-w-0 flex-1 truncate">{b}</span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8 touch:size-11 shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={intl.formatMessage(messages.remove, { server: b })}
                  disabled={saving || checking}
                  onClick={() => setDraft(draft.filter((x) => x !== b))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>

          {draft.length < max ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                void addItem();
              }}
            >
              <Input
                value={addValue}
                onChange={(e) => setAddValue(e.target.value)}
                placeholder={placeholder}
                disabled={saving || checking}
                className="h-8 flex-1 font-mono text-xs"
              />
              <Button
                type="submit"
                size="icon"
                variant="ghost"
                className="size-8 touch:size-11 shrink-0"
                disabled={saving || checking || !addValue.trim()}
                aria-label={intl.formatMessage(messages.add)}
              >
                {checking ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              </Button>
            </form>
          ) : (
            <p className="text-2xs text-muted-foreground">
              <FormattedMessage {...messages.max} values={{ max }} />
            </p>
          )}

          <p className="text-2xs text-muted-foreground">
            <FormattedMessage {...messages.exclusiveHint} />
          </p>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {warning && <p className="text-2xs text-warning">{warning}</p>}

          <div className="flex justify-end gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 shrink-0"
              aria-label={intl.formatMessage(messages.save)}
              disabled={saving || checking}
              onClick={handleSave}
            >
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 shrink-0 text-muted-foreground"
              aria-label={intl.formatMessage(common.cancel)}
              disabled={saving}
              onClick={() => setEditing(false)}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>
        </SettingsRow>
      )}
    </SettingsGroup>
  );
}

/**
 * Community relay set (CORD-02 §6). Saving publishes to old ∪ new and first
 * MIRRORS history onto added relays. Capped at 5 (capRelays drops extras network-wide).
 */
function RelaysSection({
  community,
  metadata,
  relays,
  canManage,
}: {
  community: Community;
  metadata: CommunityMetadata | undefined;
  relays: string[];
  canManage: boolean;
}) {
  const intl = useIntl();
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { updateMetadata } = useMetadataActions(community);

  const { confirm: ask, dialog: confirmDialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [busy, setBusy] = useState<MirrorProgress | { phase: "edition" } | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (relays.length === 0 && !canManage) return null;

  const startEditing = () => {
    setDraft(relays);
    setError(null);
    setEditing(true);
  };

  const handleSave = async () => {
    setError(null);
    if (draft.length === 0) {
      setError(t({ id: "communitySettingsView.relays.needOne", defaultMessage: "A community needs at least one relay." }));
      return;
    }
    if (draft.length === relays.length && draft.every((r, i) => r === relays[i])) {
      setEditing(false);
      return;
    }
    // Diff against the OPERATIVE set: those relays hold the history to copy.
    const added = draft.filter((r) => !community.relays.includes(r));
    if (!draft.some((r) => relays.includes(r))) {
      const ok = await ask(
        t({
          id: "communitySettingsView.relays.confirmReplaceAll",
          defaultMessage: "This replaces every current relay at once. Members offline during the switch may lose track of the community, and previously shared invite links will keep pointing at the old relays. Keeping at least one current relay through a transition is safer. Continue?",
        }),
      );
      if (!ok) return;
    }
    try {
      let rejectedNote: string | undefined;
      if (added.length > 0) {
        setBusy({ phase: "fetch", relay: "", done: 0, total: 0 });
        const report = await mirrorHistoryToRelays(nostr, community, added, {
          onProgress: (p) => setBusy(p),
        });
        const rejected = [...report.perRelay.entries()].filter(([, r]) => r.rejected > 0);
        if (rejected.length > 0) {
          rejectedNote = rejected
            .map(([url, r]) => t(
              { id: "communitySettingsView.relays.refused", defaultMessage: "{relay} refused {rejected} of {found} events" },
              { relay: url.replace(/^wss?:\/\//, ""), rejected: r.rejected, found: report.found },
            ))
            .join("; ");
        }
      }
      setBusy({ phase: "edition" });
      await updateMetadata({ relays: draft });
      // Refresh my own links now (others heal via useLinkRefreshWatch), to old ∪ new:
      // existing links' hints point at the old relays.
      if (user?.signer.nip44) {
        const bundleFanout = [...new Set([...community.relays, ...draft])];
        refreshInviteBundlesFor(nostr, user, { ...community, relays: draft }, metadata, bundleFanout).catch(
          () => undefined,
        );
      }
      toast({
        title: t({ id: "communitySettingsView.relays.updated", defaultMessage: "Relays updated" }),
        ...(rejectedNote ? { description: rejectedNote, variant: "destructive" as const } : {}),
      });
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t({ id: "communitySettingsView.relays.failed", defaultMessage: "Couldn't update relays." }));
    } finally {
      setBusy(null);
    }
  };

  const busyLabel =
    busy === null
      ? null
      : busy.phase === "edition"
        ? intl.formatMessage({ id: "communitySettingsView.relays.publishing", defaultMessage: "Publishing the new relay list…" })
        : busy.phase === "fetch"
          ? intl.formatMessage(
            { id: "communitySettingsView.relays.gathering", defaultMessage: "Gathering community history… {count} events" },
            { count: busy.done },
          )
          : intl.formatMessage(
            { id: "communitySettingsView.relays.copying", defaultMessage: "Copying history to {relay}… {done}/{total}" },
            { relay: busy.relay.replace(/^wss?:\/\//, ""), done: busy.done, total: busy.total },
          );

  return (
    <SettingsGroup
      title={intl.formatMessage({ id: "communitySettingsView.relays.title", defaultMessage: "Relays" })}
      action={canManage && !editing ? (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8 shrink-0 text-muted-foreground"
            aria-label={intl.formatMessage({ id: "communitySettingsView.relays.edit", defaultMessage: "Edit relays" })}
            onClick={startEditing}
          >
            <Pencil className="size-4" />
          </Button>
      ) : undefined}
    >
      {!editing ? (
        // One card row per relay, parted like every card's rows.
        relays.map((url) => (
          <SettingsRow key={url}>
            <RelayIdentity url={url} />
          </SettingsRow>
        ))
      ) : (
        <SettingsRow>
        <div className="space-y-1.5">
          <RelayListEditor
            relays={draft}
            onChange={setDraft}
            disabled={busy !== null}
            min={1}
            max={MAX_COMMUNITY_RELAYS}
            maxText={intl.formatMessage(
              { id: "communitySettingsView.relays.max", defaultMessage: "Up to {max} relays; past that, clients trim the list." },
              { max: MAX_COMMUNITY_RELAYS },
            )}
          />

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {busyLabel && (
            <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" /> {busyLabel}
            </p>
          )}

          <div className="flex justify-end gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 shrink-0"
              aria-label={intl.formatMessage({ id: "communitySettingsView.relays.save", defaultMessage: "Save relays" })}
              disabled={busy !== null || draft.length === 0}
              onClick={handleSave}
            >
              {busy !== null ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 shrink-0 text-muted-foreground"
              aria-label={intl.formatMessage(common.cancel)}
              disabled={busy !== null}
              onClick={() => setEditing(false)}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>
        </SettingsRow>
      )}
      {confirmDialog}
    </SettingsGroup>
  );
}
