import { Plus, X } from "lucide-react";

import type { PollOption, PollType } from "@/lib/polls";
import { FormattedMessage, useIntl } from "@/i18n";
import { cn } from "@/lib/utils";

/** A poll being written: its choices and settings, less the question. */
export interface PollFieldsValue {
  options: PollOption[];
  pollType: PollType;
  /** Days until it closes; 0 = no end. */
  durationDays: number;
}

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 8;

const newOption = (): PollOption => ({ id: Math.random().toString(36).slice(2, 8), label: "" });

export const emptyPoll = (): PollFieldsValue => ({ options: [newOption(), newOption()], pollType: "singlechoice", durationDays: 7 });

/** The choices filled in, trimmed. */
export const filledOptions = (poll: PollFieldsValue): PollOption[] =>
  poll.options.filter((o) => o.label.trim()).map((o) => ({ id: o.id, label: o.label.trim() }));

/** Whether enough choices are filled in to publish. */
export const pollReady = (poll: PollFieldsValue): boolean => filledOptions(poll).length >= MIN_OPTIONS;

/** A poll's choices, whether it takes several, and when it closes. */
export function PollFields({ value, onChange, onClose }: {
  value: PollFieldsValue;
  onChange: (value: PollFieldsValue) => void;
  onClose: () => void;
}) {
  const intl = useIntl();
  const { options, pollType, durationDays } = value;
  const chip = (on: boolean) => cn(
    "text-xs px-2.5 py-1 touch:px-3.5 touch:py-2 clip-corner-lg transition-colors",
    on ? "bg-primary/10 text-primary font-medium" : "bg-secondary text-muted-foreground hover:text-foreground",
  );
  return (
    <div className="space-y-2 pt-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">
          <FormattedMessage id="chatComposer.poll" defaultMessage="Poll" />
        </span>
        <button
          type="button"
          aria-label={intl.formatMessage({ id: "chatComposer.closePoll", defaultMessage: "Close poll" })}
          onClick={onClose}
          className="p-1 touch:p-2.5 clip-corner-lg text-muted-foreground hover:text-foreground transition-colors"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="space-y-1.5">
        {options.map((opt, idx) => (
          <div key={opt.id} className="flex items-center gap-2">
            <input
              type="text"
              value={opt.label}
              onChange={(e) => onChange({ ...value, options: options.map((o) => (o.id === opt.id ? { ...o, label: e.target.value } : o)) })}
              placeholder={intl.formatMessage({ id: "chatComposer.optionN", defaultMessage: "Option {number}" }, { number: idx + 1 })}
              maxLength={100}
              className="flex-1 bg-secondary/40 clip-corner-lg px-3 py-1.5 text-sm outline-none focus:bg-secondary/70 transition-colors placeholder:text-muted-foreground"
            />
            <button
              type="button"
              aria-label={intl.formatMessage({ id: "chatComposer.removeOption", defaultMessage: "Remove option" })}
              onClick={() => onChange({ ...value, options: options.filter((o) => o.id !== opt.id) })}
              disabled={options.length <= MIN_OPTIONS}
              className="p-1 touch:p-2.5 clip-corner-lg text-muted-foreground hover:text-destructive transition-colors disabled:opacity-20"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        {options.length < MAX_OPTIONS && (
          <button
            type="button"
            onClick={() => onChange({ ...value, options: [...options, newOption()] })}
            className="flex items-center gap-1.5 text-xs touch:text-sm text-primary hover:text-primary/80 transition-colors pt-0.5 touch:py-2"
          >
            <Plus className="size-3" />
            <FormattedMessage id="chatComposer.addOption" defaultMessage="Add option" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {(["singlechoice", "multiplechoice"] as const).map((type) => (
          <button key={type} type="button" onClick={() => onChange({ ...value, pollType: type })} className={chip(pollType === type)}>
            {type === "singlechoice" ? (
              <FormattedMessage id="chatComposer.singleChoice" defaultMessage="Single choice" />
            ) : (
              <FormattedMessage id="chatComposer.multipleChoice" defaultMessage="Multiple choice" />
            )}
          </button>
        ))}
        <div className="w-px bg-chrome-divider self-stretch mx-0.5" />
        {[1, 3, 7, 0].map((d) => (
          <button key={d} type="button" onClick={() => onChange({ ...value, durationDays: d })} className={chip(durationDays === d)}>
            {d === 0 ? "∞" : intl.formatMessage({ id: "chatComposer.days", defaultMessage: "{days}d" }, { days: d })}
          </button>
        ))}
      </div>
    </div>
  );
}
