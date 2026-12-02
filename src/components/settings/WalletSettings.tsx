import { ArrowDown, ArrowUp, Bitcoin, CheckCircle2, Circle, DollarSign, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";

import { nwcWalletPubkey } from "@/lib/walletStorage";
import { DEFAULT_ESPLORA_APIS, readEsploraApis, writeEsploraApis } from "@/lib/esploraStorage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PillTabs, type PillTab } from "@/components/ui/pill-tabs";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PaymentMethodIcon } from "@/components/PaymentMethodIcon";
import { InfoTip, SettingsRow } from "@/components/settings/SettingsSection";
import { PAYMENT_METHOD_LIST, type PaymentTargetType } from "@/lib/paymentTargets";
import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useToast } from "@/hooks/useToast";
import { useWallet } from "@/hooks/useWallet";
import { common, FormattedMessage, t, useIntl } from "@/i18n";

import type { CurrencyDisplay } from "@/contexts/AppContext";

/**
 * NWC management + zap preferences. The connection string is a SPENDING
 * SECRET: stored per account, never rendered back (only alias and pubkey prefix).
 */
const CURRENCY_TABS: readonly PillTab<CurrencyDisplay>[] = [
  { id: "usd", label: "USD", icon: DollarSign },
  { id: "sats", label: "sats", icon: Bitcoin },
];

export function WalletSettings() {
  const { connections, activeConnection, addConnection, removeConnection, setActive, webln } = useWallet();
  const intl = useIntl();
  const { config, updateConfig } = useAppContext();
  const { toast } = useToast();
  const { user } = useCurrentUser();

  const [uri, setUri] = useState("");
  const [alias, setAlias] = useState("");
  const [connecting, setConnecting] = useState(false);

  const [esploraUrls, setEsploraUrls] = useState<string[]>(() => readEsploraApis(user?.pubkey));
  const [newEsplora, setNewEsplora] = useState("");

  const saveEsplora = (urls: string[]) => {
    const normalized = urls.map((u) => u.replace(/\/+$/, ""));
    setEsploraUrls(normalized);
    if (user) writeEsploraApis(user.pubkey, normalized);
  };

  const handleAddEsplora = () => {
    const url = newEsplora.trim().replace(/\/+$/, "");
    if (!url) return;
    if (esploraUrls.includes(url)) {
      toast({ title: t({ id: "walletSettings.alreadyListed", defaultMessage: "Already in the list" }) });
      return;
    }
    saveEsplora([...esploraUrls, url]);
    setNewEsplora("");
  };

  const handleMoveEsplora = (index: number, dir: -1 | 1) => {
    const next = [...esploraUrls];
    const swap = index + dir;
    if (swap < 0 || swap >= next.length) return;
    [next[index], next[swap]] = [next[swap], next[index]];
    saveEsplora(next);
  };

  const handleRemoveEsplora = (index: number) => {
    if (esploraUrls.length <= 1) return;
    saveEsplora(esploraUrls.filter((_, i) => i !== index));
  };

  const handleResetEsplora = () => {
    saveEsplora([...DEFAULT_ESPLORA_APIS]);
  };

  const handleConnect = async () => {
    if (!uri.trim() || connecting) return;
    setConnecting(true);
    try {
      await addConnection(uri, alias);
      setUri("");
      setAlias("");
      toast({ title: t({ id: "walletSettings.connected", defaultMessage: "Wallet connected" }) });
    } catch (e) {
      toast({
        title: t({ id: "walletSettings.connectFailed", defaultMessage: "Couldn't connect wallet" }),
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    } finally {
      setConnecting(false);
    }
  };

  return (
    <>
      <SettingsRow
        label={intl.formatMessage({ id: "walletSettings.enable", defaultMessage: "Enable zaps & wallet" })}
        description={intl.formatMessage({ id: "walletSettings.enableDescription", defaultMessage: "Show zap buttons, the wallet dialog, and wallet settings. Synced across devices." })}
      >
        <Switch
          checked={config.zapsEnabled}
          onCheckedChange={(checked) => updateConfig((c) => ({ ...c, zapsEnabled: checked }))}
        />
      </SettingsRow>

      {config.zapsEnabled && (
        <>
      <SettingsRow>
        <div className="space-y-2">
          <div className="text-sm font-medium">
            <FormattedMessage id="walletSettings.connectTitle" defaultMessage="Connect a wallet (NWC)" />
            <InfoTip label={intl.formatMessage({ id: "walletSettings.aboutConnections", defaultMessage: "About wallet connections" })} className="-my-1 ml-1">
              <FormattedMessage
                id="walletSettings.connectInfo"
                defaultMessage="Paste a Nostr Wallet Connect string from your wallet (Alby Hub, Coinos, Primal, lnbits…). It authorizes payments, so it stays on this device and is never synced."
              />
            </InfoTip>
          </div>
          <Input
            value={uri}
            onChange={(e) => setUri(e.target.value)}
            placeholder="nostr+walletconnect://…"
            type="password"
            autoComplete="off"
            spellCheck={false}
          />
          <div className="flex gap-2">
            <Input
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder={intl.formatMessage({ id: "walletSettings.namePlaceholder", defaultMessage: "Name (optional)" })}
              className="flex-1"
            />
            <Button onClick={handleConnect} disabled={!uri.trim() || connecting}>
              {connecting ? <Loader2 className="size-4 animate-spin" /> : <FormattedMessage id="walletSettings.connect" defaultMessage="Connect" />}
            </Button>
          </div>
        </div>
      </SettingsRow>

      {connections.map((connection) => {
        const isActive = connection.connectionString === activeConnection?.connectionString;
        return (
          <SettingsRow
            key={connection.connectionString}
            label={
              <span className="flex items-center gap-2">
                {connection.alias}
                {isActive && (
                  <span className="text-3xs font-semibold uppercase tracking-wide text-primary">
                    <FormattedMessage id="walletSettings.active" defaultMessage="active" />
                  </span>
                )}
              </span>
            }
            description={intl.formatMessage({ id: "walletSettings.walletService", defaultMessage: "Wallet service {id}…" }, { id: nwcWalletPubkey(connection.connectionString).slice(0, 12) || intl.formatMessage({ id: "walletSettings.unknown", defaultMessage: "unknown" }) })}
          >
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setActive(connection.connectionString)}
                disabled={isActive}
                title={isActive
                  ? intl.formatMessage({ id: "walletSettings.activeWallet", defaultMessage: "Active wallet" })
                  : intl.formatMessage({ id: "walletSettings.useWallet", defaultMessage: "Use this wallet" })}
              >
                {isActive ? <CheckCircle2 className="size-4 text-primary" /> : <Circle className="size-4" />}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => removeConnection(connection.connectionString)}
                title={intl.formatMessage({ id: "walletSettings.removeWallet", defaultMessage: "Remove wallet" })}
              >
                <Trash2 className="size-4 text-destructive" />
              </Button>
            </div>
          </SettingsRow>
        );
      })}

      <SettingsRow
        label={intl.formatMessage({ id: "walletSettings.webln", defaultMessage: "Browser wallet (WebLN)" })}
        description={
          webln
            ? intl.formatMessage({ id: "walletSettings.weblnAvailable", defaultMessage: "A WebLN extension is available; it's used when no NWC wallet is active." })
            : intl.formatMessage({ id: "walletSettings.weblnMissing", defaultMessage: "No WebLN extension detected in this browser." })
        }
      >
        <span className={`text-xs font-medium ${webln ? "text-primary" : "text-muted-foreground"}`}>
          {webln
            ? <FormattedMessage id="walletSettings.detected" defaultMessage="Detected" />
            : <FormattedMessage id="walletSettings.notDetected" defaultMessage="Not detected" />}
        </span>
      </SettingsRow>

      <SettingsRow
        label={intl.formatMessage({ id: "walletSettings.displayAmounts", defaultMessage: "Display amounts in" })}
        description={intl.formatMessage({ id: "walletSettings.displayAmountsDescription", defaultMessage: "The unit for zaps, fees and totals." })}
      >
        <PillTabs
          tabs={CURRENCY_TABS}
          value={config.currencyDisplay}
          onChange={(currencyDisplay) => updateConfig((c) => ({ ...c, currencyDisplay }))}
          labels="always"
          className="w-auto shrink-0"
        />
      </SettingsRow>

      <SettingsRow
        label={intl.formatMessage({ id: "walletSettings.defaultMethod", defaultMessage: "Default payment method" })}
        description={intl.formatMessage({ id: "walletSettings.defaultMethodDescription", defaultMessage: "The method the zap dialog opens with." })}
      >
        <Select
          value={config.defaultZapMethod}
          onValueChange={(v) =>
            updateConfig((c) => ({ ...c, defaultZapMethod: v as PaymentTargetType }))
          }
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAYMENT_METHOD_LIST.map((m) => (
              <SelectItem key={m.type} value={m.type}>
                <span className="flex items-center gap-2">
                  <PaymentMethodIcon method={m} />
                  {m.label}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>

      <SettingsRow>
        <div className="space-y-2">
          <div className="text-sm font-medium">
            <FormattedMessage id="walletSettings.explorers" defaultMessage="Bitcoin explorers (Esplora)" />
            <InfoTip label={intl.formatMessage({ id: "walletSettings.aboutExplorers", defaultMessage: "About Bitcoin explorers" })} className="-my-1 ml-1">
              <FormattedMessage
                id="walletSettings.explorersInfo"
                defaultMessage="Blockchain data sources for on-chain zaps (UTXOs, fees, broadcast). Tried in order; the first that responds is used. Stays on this device only."
              />
            </InfoTip>
          </div>
          <div className="space-y-1">
            {esploraUrls.map((url, i) => (
              <div key={url} className="flex items-center gap-1.5">
                <span className="text-3xs font-semibold uppercase tracking-wide text-muted-foreground w-16 shrink-0">
                  {i === 0
                    ? <FormattedMessage id="walletSettings.primary" defaultMessage="Primary" />
                    : <FormattedMessage id="walletSettings.fallback" defaultMessage="Fallback {index}" values={{ index: i }} />}
                </span>
                <span className="text-xs font-mono truncate flex-1">{url}</span>
                <Button variant="ghost" size="icon" className="size-8 touch:size-11" onClick={() => handleMoveEsplora(i, -1)} disabled={i === 0} title={intl.formatMessage({ id: "walletSettings.moveUp", defaultMessage: "Move up" })}>
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button variant="ghost" size="icon" className="size-8 touch:size-11" onClick={() => handleMoveEsplora(i, 1)} disabled={i === esploraUrls.length - 1} title={intl.formatMessage({ id: "walletSettings.moveDown", defaultMessage: "Move down" })}>
                  <ArrowDown className="size-3.5" />
                </Button>
                <Button variant="ghost" size="icon" className="size-8 touch:size-11" onClick={() => handleRemoveEsplora(i)} disabled={esploraUrls.length <= 1} title={intl.formatMessage(common.remove)}>
                  <Trash2 className="size-3.5 text-destructive" />
                </Button>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              value={newEsplora}
              onChange={(e) => setNewEsplora(e.target.value)}
              placeholder="https://mempool.space/api"
              className="flex-1"
            />
            <Button variant="secondary" size="sm" onClick={handleAddEsplora} disabled={!newEsplora.trim()}>
              <Plus className="size-4" /> <FormattedMessage {...common.add} />
            </Button>
          </div>
          <Button variant="ghost" size="sm" onClick={handleResetEsplora} className="text-xs">
            <RotateCcw className="size-3.5" /> <FormattedMessage id="walletSettings.restoreDefaults" defaultMessage="Restore defaults" />
          </Button>
        </div>
      </SettingsRow>
        </>
      )}
    </>
  );
}
