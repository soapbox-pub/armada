import { useNostrLogin } from "@nostrify/react/login";
import { AlertTriangle, Check, Copy, Loader2, MonitorSmartphone } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ChromeDialogContent, ChromeDialogHeader, Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ThemedQRCode } from "@/components/ui/qrcode";
import { useAuthor } from "@/hooks/useAuthor";
import { useStableCallback } from "@/hooks/useStableCallback";
import { common, FormattedMessage, useIntl, type IntlShape } from "@/i18n";
import { writeClipboardText } from "@/lib/clipboard";
import { transferRelays } from "@/lib/deviceTransfer/relays";
import {
  startTransfer,
  TransferStartError,
  type TransferError,
  type TransferHandle,
  type TransferState,
} from "@/lib/deviceTransfer/service";
import type { Role } from "@/lib/deviceTransfer/session";

/** What a transfer card shows: before the relays answer, the running transfer, or a start that failed. */
type View =
  | { stage: "idle" }
  | { stage: "starting" }
  | { stage: "startFailed"; reason: TransferStartError["reason"] }
  | TransferState;

function errorMessage(intl: IntlShape, error: TransferError): string {
  if (error.kind === "unreachable") {
    return intl.formatMessage({ id: "deviceTransfer.errorUnreachable", defaultMessage: "Couldn't reach the relays. Check your connection and try again." });
  }
  if (error.kind === "connectionLost") {
    return intl.formatMessage({ id: "deviceTransfer.errorConnectionLost", defaultMessage: "Lost the connection to the relays. Check your connection and that the device's clock is right." });
  }
  if (error.kind === "expired") {
    return error.matched
      ? intl.formatMessage({ id: "deviceTransfer.errorIdle", defaultMessage: "Nothing happened for a while, so the transfer stopped. Start again when you're ready." })
      : intl.formatMessage({ id: "deviceTransfer.errorExpired", defaultMessage: "The code expired. Start again for a new one." });
  }
  const f = error.failure;
  const wrongCode = intl.formatMessage({ id: "deviceTransfer.errorWrongCode", defaultMessage: "The codes didn't match. Check the code and try again." });
  const contention = intl.formatMessage({ id: "deviceTransfer.errorContention", defaultMessage: "Another device tried to use this code, so the transfer stopped. Start again with a new code." });
  switch (f.kind) {
    case "wrongCode":
      return wrongCode;
    case "contention":
      return contention;
    case "roleClash":
      return f.role === "sender"
        ? intl.formatMessage({ id: "deviceTransfer.errorBothSignedIn", defaultMessage: "Both devices are logged in. On the new device, choose Log in with another device on the login screen." })
        : intl.formatMessage({ id: "deviceTransfer.errorNeitherSignedIn", defaultMessage: "Neither device is logged in. On your logged-in device, open Settings › Account and choose Log in on another device." });
    case "version":
      return intl.formatMessage({ id: "deviceTransfer.errorVersion", defaultMessage: "The other device uses a different version of device transfer. Update both apps and try again." });
    case "denied":
      return intl.formatMessage({ id: "deviceTransfer.errorDenied", defaultMessage: "The transfer was declined on your other device." });
    case "badBundle":
      return intl.formatMessage({ id: "deviceTransfer.errorBadBundle", defaultMessage: "The account didn't arrive intact, so nothing was saved. Try again." });
    case "wrongNumber":
      return intl.formatMessage({ id: "deviceTransfer.errorWrongNumber", defaultMessage: "The number was entered wrong too many times. Start again." });
    case "protocol":
      return intl.formatMessage({ id: "deviceTransfer.errorProtocol", defaultMessage: "Something went wrong between the devices. Try again." });
    case "peerAborted":
      switch (f.reason) {
        case "code":
          return wrongCode;
        case "contention":
          return contention;
        case "role":
          return intl.formatMessage({ id: "deviceTransfer.errorSameSide", defaultMessage: "Both devices are on the same side of the transfer. One must be logged in and the other new." });
        case "number":
          return intl.formatMessage({ id: "deviceTransfer.errorPeerWrongNumber", defaultMessage: "The number was entered wrong too many times on your other device. Start again." });
        case "timeout":
          return intl.formatMessage({ id: "deviceTransfer.errorPeerTimeout", defaultMessage: "Your other device stopped waiting. Start again." });
        default:
          return intl.formatMessage({ id: "deviceTransfer.errorPeerCancelled", defaultMessage: "The transfer was cancelled on your other device." });
      }
  }
}

function startErrorMessage(intl: IntlShape, reason: TransferStartError["reason"]): string {
  switch (reason.kind) {
    case "word":
      return intl.formatMessage({ id: "deviceTransfer.errorBadWord", defaultMessage: "“{word}” isn't one of the code words. Check the spelling." }, { word: reason.word });
    case "malformed":
      return intl.formatMessage({ id: "deviceTransfer.errorBadCode", defaultMessage: "That code doesn't look right. It's a number and three words, like 7-orbit-lemon-stage." });
    case "noIdentity":
      return intl.formatMessage({ id: "deviceTransfer.errorNoKey", defaultMessage: "This account has no key on this device to move." });
    case "unreachable":
      return errorMessage(intl, { kind: "unreachable" });
  }
}

/**
 * One transfer's lifecycle for a component: start (showing a code, or joining a
 * typed one), its progress, and cancelling it when the component goes away.
 */
function useDeviceTransfer(role: Role, identity?: string, name?: string | null) {
  const [view, setView] = useState<View>({ stage: "idle" });
  const [code, setCode] = useState<{ code: string; qr: string } | null>(null);
  const handleRef = useRef<TransferHandle | null>(null);
  const runRef = useRef(0);

  const cancel = useStableCallback(() => {
    runRef.current += 1;
    handleRef.current?.cancel();
    handleRef.current = null;
    setCode(null);
    setView({ stage: "idle" });
  });

  const start = useStableCallback(async (typed?: string) => {
    handleRef.current?.cancel();
    handleRef.current = null;
    const run = ++runRef.current;
    setCode(null);
    setView({ stage: "starting" });
    try {
      const handle = await startTransfer({
        role,
        typed,
        identity,
        name,
        relays: transferRelays(),
        onState: (state) => {
          if (runRef.current === run) setView(state);
        },
      });
      if (runRef.current !== run) {
        handle.cancel();
        return;
      }
      handleRef.current = handle;
      if (handle.code && handle.qr) setCode({ code: handle.code, qr: handle.qr });
    } catch (e) {
      if (runRef.current !== run) return;
      setView({ stage: "startFailed", reason: e instanceof TransferStartError ? e.reason : { kind: "unreachable" } });
    }
  });

  useEffect(() => () => {
    runRef.current += 1;
    handleRef.current?.cancel();
  }, []);

  return { view, code, start, cancel, handle: handleRef };
}

/** The code in big type with a copy button, and its QR for a device that can scan. */
function ShownCode({ code, qr }: { code: string; qr: string }) {
  const intl = useIntl();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await writeClipboardText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the code stays on screen to type */ }
  };
  return (
    <div className="flex w-full flex-col items-center gap-4">
      <ThemedQRCode value={qr} className="w-48" alt={intl.formatMessage({ id: "deviceTransfer.qrAlt", defaultMessage: "Device transfer code" })} />
      <div className="flex w-full items-center justify-center gap-1">
        <p data-testid="transfer-code" className="select-all break-all font-mono text-lg font-semibold tracking-wide text-foreground">{code}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-9 touch:size-11 shrink-0 text-muted-foreground"
          onClick={copy}
          aria-label={copied ? intl.formatMessage(common.copied) : intl.formatMessage(common.copy)}
        >
          {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
        </Button>
      </div>
    </div>
  );
}

function Waiting({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-4">
      <Loader2 className="size-8 animate-spin text-primary" />
      <p className="text-center text-sm text-muted-foreground">{label}</p>
    </div>
  );
}

function ErrorNote({ message }: { message: string }) {
  return (
    <div role="alert" className="flex items-start gap-2 clip-corner-lg bg-destructive/10 p-3 text-sm text-destructive">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

/** A typed code, submitted to join a transfer. */
function CodeEntry({ onSubmit, label }: { onSubmit: (code: string) => void; label: string }) {
  const [value, setValue] = useState("");
  return (
    <form
      className="w-full space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit(value);
      }}
    >
      <label className="block text-sm text-muted-foreground" htmlFor="device-transfer-code">{label}</label>
      <Input
        id="device-transfer-code"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="7-orbit-lemon-stage"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        autoFocus
        className="font-mono"
      />
      <Button type="submit" className="w-full clip-corner-lg" disabled={!value.trim()}>
        <FormattedMessage {...common.continue} />
      </Button>
    </form>
  );
}

function groupedSas(sas: string): string {
  return `${sas.slice(0, 3)} ${sas.slice(3)}`;
}

interface ReceiverTransferProps {
  /** Log in with the key that arrived; throws when that fails. */
  onReceived: (nsec: string) => Promise<void>;
  onBack: () => void;
}

/**
 * The login screen's "Log in with another device": this device shows a code (or
 * joins one shown by the logged-in device), shows the number the user carries to
 * the other device, and logs in with the key once it arrives.
 */
export function ReceiverTransfer({ onReceived, onBack }: ReceiverTransferProps) {
  const intl = useIntl();
  const { view, code, start, cancel, handle } = useDeviceTransfer("receiver");
  const [entering, setEntering] = useState(false);
  const [finishFailed, setFinishFailed] = useState(false);
  const finishingRef = useRef(false);

  useEffect(() => {
    void start();
  }, [start]);

  const finish = useStableCallback(async () => {
    const bundle = handle.current?.received();
    if (!bundle || finishingRef.current) return;
    finishingRef.current = true;
    setFinishFailed(false);
    try {
      await onReceived(bundle.nsec);
      handle.current?.forgetReceived();
    } catch {
      setFinishFailed(true);
    } finally {
      finishingRef.current = false;
    }
  });

  useEffect(() => {
    if (view.stage === "received") void finish();
  }, [view.stage, finish]);

  const back = () => {
    cancel();
    onBack();
  };

  const restart = (typed?: string) => {
    setFinishFailed(false);
    void start(typed);
  };

  let body: ReactNode;
  if (view.stage === "startFailed") {
    body = (
      <>
        <ErrorNote message={startErrorMessage(intl, view.reason)} />
        {entering && view.reason.kind !== "unreachable"
          ? <CodeEntry onSubmit={restart} label={intl.formatMessage({ id: "deviceTransfer.enterCodeShown", defaultMessage: "Enter the code shown on your logged-in device." })} />
          : <Button className="w-full clip-corner-lg" onClick={() => restart()}><FormattedMessage {...common.tryAgain} /></Button>}
      </>
    );
  } else if (view.stage === "error") {
    body = (
      <>
        <ErrorNote message={errorMessage(intl, view.error)} />
        <Button className="w-full clip-corner-lg" onClick={() => { setEntering(false); restart(); }}>
          <FormattedMessage {...common.tryAgain} />
        </Button>
      </>
    );
  } else if (view.stage === "match") {
    body = (
      <div className="flex w-full flex-col items-center gap-4">
        <div className="flex items-center gap-3 self-stretch clip-corner-lg bg-muted/40 p-3">
          {view.avatar
            ? <img src={view.avatar} alt="" className="size-11 shrink-0 rounded-full object-cover" />
            : <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary"><MonitorSmartphone className="size-5" /></div>}
          <div className="min-w-0 text-left">
            <p className="truncate text-sm font-medium text-foreground">
              {view.name ?? intl.formatMessage({ id: "deviceTransfer.unnamedAccount", defaultMessage: "Your account" })}
            </p>
            <p className="truncate font-mono text-xs text-muted-foreground">{view.sender.slice(0, 16)}…{view.sender.slice(-6)}</p>
          </div>
        </div>
        <p className="text-center text-sm text-muted-foreground">
          <FormattedMessage id="deviceTransfer.typeNumber" defaultMessage="On your other device, type this number to approve:" />
        </p>
        <p data-testid="transfer-sas" className="font-mono text-4xl font-bold tracking-[0.2em] text-foreground">{groupedSas(view.sas)}</p>
      </div>
    );
  } else if (view.stage === "received") {
    body = finishFailed ? (
      <>
        <ErrorNote message={intl.formatMessage({ id: "deviceTransfer.finishFailed", defaultMessage: "Your account arrived, but logging in with it failed." })} />
        <Button className="w-full clip-corner-lg" onClick={() => void finish()}><FormattedMessage {...common.tryAgain} /></Button>
      </>
    ) : (
      <Waiting label={intl.formatMessage({ id: "deviceTransfer.loggingIn", defaultMessage: "Account received. Logging in…" })} />
    );
  } else if (entering && !code) {
    body = view.stage === "waiting"
      ? <Waiting label={intl.formatMessage({ id: "deviceTransfer.connectingToOther", defaultMessage: "Connecting to your other device…" })} />
      : view.stage === "starting"
        ? <Waiting label={intl.formatMessage({ id: "deviceTransfer.connecting", defaultMessage: "Connecting…" })} />
        : <CodeEntry onSubmit={restart} label={intl.formatMessage({ id: "deviceTransfer.enterCodeShown", defaultMessage: "Enter the code shown on your logged-in device." })} />;
  } else if (code && view.stage === "waiting") {
    body = (
      <>
        <p className="text-center text-sm text-muted-foreground">
          <FormattedMessage
            id="deviceTransfer.receiverInstructions"
            defaultMessage="On a device where you're logged in, open Settings › Account and choose Log in on another device. Then scan or type this code."
          />
        </p>
        <ShownCode code={code.code} qr={code.qr} />
        <button
          type="button"
          className="text-sm text-primary hover:underline underline-offset-4"
          onClick={() => {
            cancel();
            setEntering(true);
          }}
        >
          <FormattedMessage id="deviceTransfer.enterCodeInstead" defaultMessage="Enter a code instead" />
        </button>
      </>
    );
  } else {
    body = <Waiting label={intl.formatMessage({ id: "deviceTransfer.connecting", defaultMessage: "Connecting…" })} />;
  }

  return (
    <div className="flex w-full flex-col items-center gap-4">
      <p className="text-center text-xs text-muted-foreground">
        <FormattedMessage
          id="deviceTransfer.receiverPrivacy"
          defaultMessage="Your key is encrypted end to end between your devices, and moves only after you approve on the device that has it."
        />
      </p>
      {body}
      <button type="button" onClick={back} className="text-sm text-muted-foreground hover:text-foreground">
        <FormattedMessage {...common.back} />
      </button>
    </div>
  );
}

interface SenderTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Settings' "Log in on another device": joins the code the new device shows (or
 * shows one for it to type), checks the number the user carries back from it, and only
 * then sends this account's key, sealed for that device alone. This device stays logged in.
 */
export function SenderTransferDialog({ open, onOpenChange }: SenderTransferDialogProps) {
  const intl = useIntl();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ChromeDialogContent title={intl.formatMessage({ id: "deviceTransfer.senderTitle", defaultMessage: "Log in on another device" })}>
        {open && <SenderTransfer onDone={() => onOpenChange(false)} />}
      </ChromeDialogContent>
    </Dialog>
  );
}

function SenderTransfer({ onDone }: { onDone: () => void }) {
  const intl = useIntl();
  const { logins } = useNostrLogin();
  const login = logins[0];
  const pubkey = login?.type === "nsec" ? login.pubkey : undefined;
  const author = useAuthor(pubkey);
  const meta = author.data?.metadata;
  const name = (meta?.display_name?.trim() || meta?.name?.trim()) || null;
  const { view, code, start, cancel, handle } = useDeviceTransfer("sender", pubkey, name);
  const [showing, setShowing] = useState(false);
  const [number, setNumber] = useState("");
  const [numberError, setNumberError] = useState<string | null>(null);

  // The account this transfer announced must still be the one logged in to hand it over.
  const loginRef = useRef(login);
  loginRef.current = login;

  const approve = () => {
    const h = handle.current;
    const current = loginRef.current;
    if (!h || current?.type !== "nsec" || current.pubkey !== pubkey) return;
    const checked = h.checkNumber(number);
    if (checked?.kind === "wrongNumber") {
      setNumberError(checked.triesLeft > 0
        ? intl.formatMessage(
          { id: "deviceTransfer.wrongNumber", defaultMessage: "That's not the number on your new device. {count, plural, one {# try left} other {# tries left}}." },
          { count: checked.triesLeft },
        )
        : null);
      setNumber("");
      return;
    }
    if (checked) return;
    h.approve({ nsec: current.data.nsec });
  };

  const decline = () => {
    handle.current?.deny();
    onDone();
  };

  const showCode = () => {
    setShowing(true);
    void start();
  };

  let body: ReactNode;
  if (!pubkey) {
    body = <ErrorNote message={startErrorMessage(intl, { kind: "noIdentity" })} />;
  } else if (view.stage === "startFailed") {
    body = (
      <>
        <ErrorNote message={startErrorMessage(intl, view.reason)} />
        {showing
          ? <Button className="w-full clip-corner-lg" onClick={showCode}><FormattedMessage {...common.tryAgain} /></Button>
          : <CodeEntry onSubmit={(c) => void start(c)} label={intl.formatMessage({ id: "deviceTransfer.enterCodeNew", defaultMessage: "Enter the code shown on your new device." })} />}
      </>
    );
  } else if (view.stage === "error") {
    body = (
      <>
        <ErrorNote message={errorMessage(intl, view.error)} />
        <Button className="w-full clip-corner-lg" onClick={() => { setShowing(false); cancel(); }}>
          <FormattedMessage {...common.tryAgain} />
        </Button>
      </>
    );
  } else if (view.stage === "approve") {
    body = (
      <form className="w-full space-y-3" onSubmit={(e) => { e.preventDefault(); approve(); }}>
        <label htmlFor="device-transfer-number" className="block text-center text-sm text-muted-foreground">
          <FormattedMessage id="deviceTransfer.enterNumber" defaultMessage="Type the number shown on your new device. Only approve a device you're holding." />
        </label>
        <Input
          id="device-transfer-number"
          value={number}
          onChange={(e) => {
            setNumber(e.target.value);
            setNumberError(null);
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123 456"
          autoFocus
          className="text-center font-mono text-2xl tracking-[0.2em]"
        />
        {numberError && <p className="text-sm text-destructive">{numberError}</p>}
        <div className="flex gap-2 [&>*]:flex-1">
          <Button type="button" variant="secondary" className="clip-corner-lg" onClick={decline}>
            <FormattedMessage id="deviceTransfer.decline" defaultMessage="Decline" />
          </Button>
          <Button type="submit" className="clip-corner-lg" disabled={number.replace(/[^0-9]/g, "").length !== 6}>
            <FormattedMessage id="deviceTransfer.approve" defaultMessage="Approve" />
          </Button>
        </div>
      </form>
    );
  } else if (view.stage === "sending") {
    body = <Waiting label={intl.formatMessage({ id: "deviceTransfer.sending", defaultMessage: "Sending your account…" })} />;
  } else if (view.stage === "sent") {
    body = (
      <>
        <p className="text-center text-sm text-muted-foreground">
          {view.unconfirmed
            ? <FormattedMessage id="deviceTransfer.sentUnconfirmed" defaultMessage="Sent. Your new device didn't confirm, but it most likely arrived. This device stays logged in." />
            : <FormattedMessage id="deviceTransfer.sent" defaultMessage="Your new device is logged in. This device stays logged in too." />}
        </p>
        <Button className="w-full clip-corner-lg" onClick={onDone}><FormattedMessage {...common.done} /></Button>
      </>
    );
  } else if (showing && code && view.stage === "waiting") {
    body = (
      <>
        <p className="text-center text-sm text-muted-foreground">
          <FormattedMessage id="deviceTransfer.senderShowInstructions" defaultMessage="On the new device, choose Log in with another device, then Enter a code instead, and type this code." />
        </p>
        <ShownCode code={code.code} qr={code.qr} />
      </>
    );
  } else if (view.stage === "starting" || view.stage === "waiting") {
    body = <Waiting label={intl.formatMessage({ id: "deviceTransfer.connectingToNew", defaultMessage: "Connecting to your new device…" })} />;
  } else {
    body = (
      <>
        <CodeEntry onSubmit={(c) => void start(c)} label={intl.formatMessage({ id: "deviceTransfer.enterCodeNew", defaultMessage: "Enter the code shown on your new device." })} />
        <button type="button" className="text-sm text-primary hover:underline underline-offset-4" onClick={showCode}>
          <FormattedMessage id="deviceTransfer.showCodeInstead" defaultMessage="Show a code instead" />
        </button>
      </>
    );
  }

  return (
    <div className="flex flex-col items-center gap-5">
      <ChromeDialogHeader
        icon={MonitorSmartphone}
        title={<FormattedMessage id="deviceTransfer.senderTitle" defaultMessage="Log in on another device" />}
        description={
          <FormattedMessage
            id="deviceTransfer.senderDescription"
            defaultMessage="On the new device, choose Log in with another device. Your key is encrypted for that device alone and moves only after you approve here."
          />
        }
      />
      {body}
    </div>
  );
}
