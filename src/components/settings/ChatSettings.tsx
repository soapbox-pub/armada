import { Capacitor } from "@capacitor/core";

import { QuickReactionsSettings } from "@/components/settings/QuickReactionsSettings";
import { SettingsGroup, SettingsRow } from "@/components/settings/SettingsSection";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { HapticIntensity, ReplyGestures } from "@/contexts/AppContext";
import type { FloodSensitivity } from "@/concord/lib/floodPolicy";
import type { DataSaverMode } from "@/lib/dataSaver";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useIsTouch } from "@/hooks/useIsMobile";
import { FormattedMessage, useIntl } from "@/i18n";
import { canVibrate, impact, setHapticIntensity } from "@/lib/haptics";
import { canDetectMeteredNetwork } from "@/lib/meteredNetwork";
import { sendsOnEnter } from "@/lib/sendOnEnter";

/** Settings › Chats: composing, typing status and reactions, everywhere you chat. */
export function ChatSettings() {
  const intl = useIntl();
  const { config, updateConfig } = useAppContext();
  const { user } = useCurrentUser();
  const isTouch = useIsTouch();

  /** Toggle send-on-Enter, stored per device class — see AppConfig.sendOnEnter. */
  const setSendOnEnter = (value: boolean) => {
    const key = isTouch ? "touch" : "desktop";
    updateConfig((current) => ({
      ...current,
      sendOnEnter: { ...current.sendOnEnter, [key]: value },
    }));
  };

  return (
    <>
      <SettingsGroup id="chat">
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.sendWithEnter", defaultMessage: "Send with Enter" })}
          description={
            isTouch
              ? intl.formatMessage({ id: "chatSettings.sendWithEnterTouch", defaultMessage: "Enter sends the message. Off, Enter is a new line and you send with the button." })
              : intl.formatMessage({ id: "chatSettings.sendWithEnterDesktop", defaultMessage: "Enter sends; Shift+Enter for a new line. Off, Ctrl/Cmd+Enter sends." })
          }
        >
          <Switch
            checked={sendsOnEnter(config.sendOnEnter, isTouch)}
            onCheckedChange={setSendOnEnter}
          />
        </SettingsRow>
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.typingIndicators", defaultMessage: "Typing indicators" })}
          description={intl.formatMessage({ id: "chatSettings.typingIndicatorsDescription", defaultMessage: "Share and see typing status in DMs and channels." })}
        >
          <Switch
            checked={config.dmTypingIndicators}
            onCheckedChange={(dmTypingIndicators) =>
              updateConfig((current) => ({ ...current, dmTypingIndicators }))}
          />
        </SettingsRow>
        {!isTouch && (
          <SettingsRow
            label={intl.formatMessage({ id: "chatSettings.hoverActions", defaultMessage: "Message actions on hover" })}
            description={intl.formatMessage({ id: "chatSettings.hoverActionsDescription", defaultMessage: "Show reactions and actions when hovering a message. Off, right-click a message for them." })}
          >
            <Switch
              checked={config.messageHoverActions}
              onCheckedChange={(messageHoverActions) =>
                updateConfig((current) => ({ ...current, messageHoverActions }))}
            />
          </SettingsRow>
        )}
        {isTouch && (
          <SettingsRow
            label={intl.formatMessage({ id: "chatSettings.replyGestures", defaultMessage: "Reply gestures" })}
            description={intl.formatMessage({ id: "chatSettings.replyGesturesDescription", defaultMessage: "Swipe a message left or double-tap it to reply. Off, reply from the message's menu." })}
          >
            <Select
              value={config.replyGestures}
              onValueChange={(value) => updateConfig((current) => ({ ...current, replyGestures: value as ReplyGestures }))}
            >
              <SelectTrigger className="w-40 shrink-0" aria-label={intl.formatMessage({ id: "chatSettings.replyGestures", defaultMessage: "Reply gestures" })}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="swipe"><FormattedMessage id="chatSettings.replyGestures.swipe" defaultMessage="Swipe" /></SelectItem>
                <SelectItem value="doubleTap"><FormattedMessage id="chatSettings.replyGestures.doubleTap" defaultMessage="Double-tap" /></SelectItem>
                <SelectItem value="both"><FormattedMessage id="chatSettings.replyGestures.both" defaultMessage="Both" /></SelectItem>
                <SelectItem value="off"><FormattedMessage id="chatSettings.replyGestures.off" defaultMessage="Off" /></SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
        )}
        <SettingsRow
          label={
            isTouch
              ? intl.formatMessage({ id: "chatSettings.doubleTapToEdit", defaultMessage: "Double-tap to edit" })
              : intl.formatMessage({ id: "chatSettings.doubleClickToEdit", defaultMessage: "Double-click to edit" })
          }
          description={
            isTouch
              ? intl.formatMessage({ id: "chatSettings.doubleTapToEditDescription", defaultMessage: "Double-tap one of your own messages to edit it. Other people's messages still reply on double-tap." })
              : intl.formatMessage({ id: "chatSettings.doubleClickToEditDescription", defaultMessage: "Double-click one of your own messages to edit it." })
          }
        >
          <Switch
            checked={config.doubleTapToEdit}
            onCheckedChange={(doubleTapToEdit) =>
              updateConfig((current) => ({ ...current, doubleTapToEdit }))}
          />
        </SettingsRow>
        {isTouch && canVibrate() && (
          <SettingsRow
            label={intl.formatMessage({ id: "chatSettings.vibration", defaultMessage: "Vibration" })}
            description={intl.formatMessage({ id: "chatSettings.vibrationDescription", defaultMessage: "How strongly this device vibrates when you tap, swipe or drag. Applies to this device only." })}
          >
            <Select
              value={config.hapticIntensity}
              onValueChange={(value) => {
                const hapticIntensity = value as HapticIntensity;
                // Apply before the provider's effect runs so the preview buzz is the new strength.
                setHapticIntensity(hapticIntensity);
                impact("medium");
                updateConfig((current) => ({ ...current, hapticIntensity }));
              }}
            >
              <SelectTrigger className="w-40 shrink-0" aria-label={intl.formatMessage({ id: "chatSettings.vibration", defaultMessage: "Vibration" })}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off"><FormattedMessage id="chatSettings.vibration.off" defaultMessage="Off" /></SelectItem>
                <SelectItem value="low"><FormattedMessage id="chatSettings.vibration.low" defaultMessage="Low" /></SelectItem>
                <SelectItem value="medium"><FormattedMessage id="chatSettings.vibration.medium" defaultMessage="Medium" /></SelectItem>
                <SelectItem value="high"><FormattedMessage id="chatSettings.vibration.high" defaultMessage="High" /></SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
        )}
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.absoluteTimestamps", defaultMessage: "Show message times" })}
          description={intl.formatMessage({ id: "chatSettings.absoluteTimestampsDescription", defaultMessage: "Show the time each message was sent, like 3:07 PM, instead of how long ago." })}
        >
          <Switch
            checked={config.absoluteTimestamps}
            onCheckedChange={(absoluteTimestamps) =>
              updateConfig((current) => ({ ...current, absoluteTimestamps }))}
          />
        </SettingsRow>
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.floatingDates", defaultMessage: "Show date while scrolling" })}
          description={intl.formatMessage({ id: "chatSettings.floatingDatesDescription", defaultMessage: "While you scroll a chat, show the date of the messages in view at the top." })}
        >
          <Switch
            checked={config.floatingDates}
            onCheckedChange={(floatingDates) =>
              updateConfig((current) => ({ ...current, floatingDates }))}
          />
        </SettingsRow>
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.showStaffBadges", defaultMessage: "Show staff badges" })}
          description={intl.formatMessage({ id: "chatSettings.showStaffBadgesDescription", defaultMessage: "Show the Owner, Admin and Mod badges beside names in communities." })}
        >
          <Switch
            checked={config.showStaffBadges}
            onCheckedChange={(showStaffBadges) =>
              updateConfig((current) => ({ ...current, showStaffBadges }))}
          />
        </SettingsRow>
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.showMemberJoins", defaultMessage: "Show who joined" })}
          description={intl.formatMessage({ id: "chatSettings.showMemberJoinsDescription", defaultMessage: "Show a line in a community's chat when someone joins it." })}
        >
          <Switch
            checked={config.showMemberJoins}
            onCheckedChange={(showMemberJoins) =>
              updateConfig((current) => ({ ...current, showMemberJoins }))}
          />
        </SettingsRow>
        {Capacitor.getPlatform() === "android" && (
          // Per-device: leave the app vs. walk history from the revealed list pane.
          <SettingsRow
            label={intl.formatMessage({ id: "chatSettings.backLeavesApp", defaultMessage: "Back leaves the app" })}
            description={intl.formatMessage({ id: "chatSettings.backLeavesAppDescription", defaultMessage: "Off, back switches between the channel list and the chat." })}
          >
            <Switch
              checked={config.androidBackLeavesApp}
              onCheckedChange={(androidBackLeavesApp) =>
                updateConfig((current) => ({ ...current, androidBackLeavesApp }))}
            />
          </SettingsRow>
        )}
      </SettingsGroup>

      <SettingsGroup
        id="data-saver"
        footer={intl.formatMessage({ id: "chatSettings.dataSaver.footer", defaultMessage: "New messages and notifications still arrive everywhere. Search covers only what you've opened while data saver is on." })}
      >
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.dataSaver", defaultMessage: "Data saver" })}
          description={intl.formatMessage(
            { id: "chatSettings.dataSaverDescription", defaultMessage: "{mode, select, metered {On mobile data, only the chat you have open loads its history, and community images, videos and link previews wait for you to tap Load.} always {Only the chat you have open loads its history, and community images, videos and link previews wait for you to tap Load.} other {Armada loads the history of every channel and conversation in the background, so search covers it.}}" },
            { mode: config.dataSaver },
          )}
        >
          <Select
            value={config.dataSaver}
            onValueChange={(value) => updateConfig((current) => ({ ...current, dataSaver: value as DataSaverMode }))}
          >
            <SelectTrigger className="w-40 shrink-0" aria-label={intl.formatMessage({ id: "chatSettings.dataSaver", defaultMessage: "Data saver" })}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off"><FormattedMessage id="chatSettings.dataSaver.off" defaultMessage="Off" /></SelectItem>
              {/* Safari, WKWebView and Firefox can't tell mobile data from Wi-Fi. */}
              {(canDetectMeteredNetwork() || config.dataSaver === "metered") && (
                <SelectItem value="metered"><FormattedMessage id="chatSettings.dataSaver.metered" defaultMessage="On mobile data" /></SelectItem>
              )}
              <SelectItem value="always"><FormattedMessage id="chatSettings.dataSaver.always" defaultMessage="Always" /></SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        id="spam-filter"
        title={intl.formatMessage({ id: "chatSettings.spamFilter.title", defaultMessage: "Spam filtering" })}
        footer={intl.formatMessage({ id: "chatSettings.spamFilter.footer", defaultMessage: "Only changes what this device shows. Folded messages are never deleted and can always be expanded." })}
      >
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.foldSimilar", defaultMessage: "Fold similar messages" })}
          description={intl.formatMessage({ id: "chatSettings.foldSimilarDescription", defaultMessage: "Collapse bursts of near-identical messages in communities into one row. Off, every message is shown, though a burst still never counts as unread or as a mention." })}
        >
          <Switch
            checked={config.foldSimilarMessages}
            onCheckedChange={(foldSimilarMessages) =>
              updateConfig((current) => ({ ...current, foldSimilarMessages }))}
          />
        </SettingsRow>
        {config.foldSimilarMessages && (
          <>
            <SettingsRow
              label={intl.formatMessage({ id: "chatSettings.spamSensitivity", defaultMessage: "Sensitivity" })}
              description={intl.formatMessage(
                { id: "chatSettings.spamSensitivityDescription", defaultMessage: "{level, select, relaxed {Folds only repeated messages. A crowd of new people arriving at once is always shown.} strict {Folds bursts sooner, with fewer repeats.} other {Folds repeated messages, and bursts from many new accounts at once.}}" },
                { level: config.spamSensitivity },
              )}
            >
              <Select
                value={config.spamSensitivity}
                onValueChange={(value) => updateConfig((current) => ({ ...current, spamSensitivity: value as FloodSensitivity }))}
              >
                <SelectTrigger className="w-40 shrink-0" aria-label={intl.formatMessage({ id: "chatSettings.spamSensitivity", defaultMessage: "Sensitivity" })}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="relaxed"><FormattedMessage id="chatSettings.spamSensitivity.relaxed" defaultMessage="Relaxed" /></SelectItem>
                  <SelectItem value="standard"><FormattedMessage id="chatSettings.spamSensitivity.standard" defaultMessage="Standard" /></SelectItem>
                  <SelectItem value="strict"><FormattedMessage id="chatSettings.spamSensitivity.strict" defaultMessage="Strict" /></SelectItem>
                </SelectContent>
              </Select>
            </SettingsRow>
            <SettingsRow
              label={intl.formatMessage({ id: "chatSettings.spamExemptBridged", defaultMessage: "Always show bridged messages" })}
              description={intl.formatMessage({ id: "chatSettings.spamExemptBridgedDescription", defaultMessage: "Never fold messages a bridge relays from Discord, Matrix, Telegram and other networks. A bridge reconnecting can post many at once from new accounts." })}
            >
              <Switch
                checked={config.spamExemptBridged}
                onCheckedChange={(spamExemptBridged) =>
                  updateConfig((current) => ({ ...current, spamExemptBridged }))}
              />
            </SettingsRow>
          </>
        )}
        <SettingsRow
          label={intl.formatMessage({ id: "chatSettings.hideSilenced", defaultMessage: "Hide posts from members who can't post" })}
          description={intl.formatMessage({ id: "chatSettings.hideSilencedDescription", defaultMessage: "Remove messages from timed-out members, or from members without permission to post in the channel, instead of folding them. This is judged by their permissions now, so if a member loses permission to post, their earlier messages disappear too." })}
        >
          <Switch
            checked={config.hideSilencedPosts}
            onCheckedChange={(hideSilencedPosts) =>
              updateConfig((current) => ({ ...current, hideSilencedPosts }))}
          />
        </SettingsRow>
      </SettingsGroup>

      {user && (
        <SettingsGroup id="quick-reactions">
          <QuickReactionsSettings />
        </SettingsGroup>
      )}
    </>
  );
}
