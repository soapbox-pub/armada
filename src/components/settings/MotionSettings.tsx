import { SettingsRow } from "@/components/settings/SettingsSection";
import { Switch } from "@/components/ui/switch";
import { defineMessage, useIntl, type MessageDescriptor } from "@/i18n";
import { setEffectPart, setReduceEffects, setStillMedia, useEffectSettings, type EffectPart } from "@/lib/reducedMotion";
import { useUltraShown } from "@/lib/ultra";

/** Media has its own row below the master: it applies with or without it. */
const PARTS: Array<{ part: Exclude<EffectPart, "media">; label: MessageDescriptor; hint: MessageDescriptor }> = [
  {
    part: "motion",
    label: defineMessage({ id: "motionSettings.motion", defaultMessage: "Stop animations" }),
    hint: defineMessage({ id: "motionSettings.motionHint", defaultMessage: "Transitions, spinners and smooth scrolling." }),
  },
  {
    part: "blur",
    label: defineMessage({ id: "motionSettings.blur", defaultMessage: "Remove blur" }),
    hint: defineMessage({ id: "motionSettings.blurHint", defaultMessage: "Behind menus and dialogs. Easier on older graphics." }),
  },
  {
    part: "flair",
    label: defineMessage({ id: "motionSettings.flair", defaultMessage: "Hide Ultra halos and effects" }),
    hint: defineMessage({ id: "motionSettings.flairHint", defaultMessage: "Glowing avatar rings and profile particles." }),
  },
];

export function MotionSettings() {
  const intl = useIntl();
  const settings = useEffectSettings();
  // With Ultra off there is no flair left to hide.
  const ultraShown = useUltraShown();

  return (
    <>
      <SettingsRow
        label={intl.formatMessage({ id: "motionSettings.label", defaultMessage: "Reduce effects" })}
        description={
          settings.system
            ? intl.formatMessage({ id: "motionSettings.system", defaultMessage: "On because your device reduces motion." })
            : intl.formatMessage({ id: "motionSettings.description", defaultMessage: "A calmer, lighter app on this device." })
        }
      >
        <Switch checked={settings.enabled} disabled={settings.system} onCheckedChange={setReduceEffects} />
      </SettingsRow>
      {/* The media part of Reduce effects, which also applies on its own: one switch either way. */}
      <SettingsRow
        label={intl.formatMessage({ id: "motionSettings.media", defaultMessage: "Pause GIFs and animated emoji" })}
        description={
          settings.enabled
            ? intl.formatMessage({
                id: "motionSettings.mediaHint",
                defaultMessage: "GIFs, animated images and custom emoji stay still until you hover over or tap them.",
              })
            : intl.formatMessage({
                id: "motionSettings.mediaAloneHint",
                defaultMessage:
                  "Just this part of Reduce effects. GIFs, animated images and custom emoji stay still until you hover over or tap them.",
              })
        }
        className={settings.enabled ? "pl-8" : undefined}
      >
        <Switch checked={settings.media} onCheckedChange={setStillMedia} />
      </SettingsRow>
      {settings.enabled &&
        PARTS.filter(({ part }) => part !== "flair" || ultraShown).map(({ part, label, hint }) => (
          <SettingsRow key={part} label={intl.formatMessage(label)} description={intl.formatMessage(hint)} className="pl-8">
            <Switch
              checked={settings[part]}
              // The OS setting always stops animations.
              disabled={part === "motion" && settings.system}
              onCheckedChange={(on) => setEffectPart(part, on)}
            />
          </SettingsRow>
        ))}
    </>
  );
}
