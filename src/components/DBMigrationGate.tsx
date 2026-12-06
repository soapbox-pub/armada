import { useEffect, useRef, useState } from "react";
import { useNostrLogin } from "@nostrify/react/login";

import { ArmadaCrest, ArmadaCrestKeyframes } from "@/components/brand/ArmadaCrest";
import { BrandMark } from "@/components/brand/BrandMark";
import { TerminalProgress } from "@/components/brand/TerminalProgress";
import { t } from "@/i18n";
import { checkUpgradesAtBoot, runMigrations } from "@/lib/db/migrations";

import type { SyncLogLine } from "@/hooks/useInitialSync";

/**
 * Full-screen storage-upgrade overlay while schema migrations (`db/schema.ts`)
 * run for every logged-in account. Renders nothing when on-disk data already
 * matches this build. What is owed was judged at boot ({@link checkUpgradesAtBoot}),
 * before this login's services wrote anything.
 */
export function DBMigrationGate() {
  const { logins } = useNostrLogin();
  const [active, setActive] = useState(false);
  const [log, setLog] = useState<SyncLogLine[]>([]);
  const started = useRef(false);

  // Accounts read once: a mid-migration login would otherwise restart the run.
  const accounts = logins.map((l) => l.pubkey);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    let cancelled = false;
    void (async () => {
      const pending = await checkUpgradesAtBoot();
      // A newer build's data can't be converted, and a store owing nothing is already stamped.
      if (cancelled || !pending || pending.future || pending.schema.length === 0) return;

      setActive(true);
      setLog([{ id: "open", text: t({ id: "dbMigrationGate.upgrading", defaultMessage: "upgrading local storage" }), tone: "info" }]);

      await runMigrations(accountsRef.current, ({ label, done, total }) => {
        if (cancelled) return;
        setLog((prev) => [
          ...prev.map((l) => (l.status === undefined ? { ...l, status: "OK", tone: "ok" as const } : l)),
          { id: `${label}:${done}`, text: label.toLowerCase(), status: `${done}/${total}` },
        ]);
      }, pending.schema);

      if (cancelled) return;
      setLog((prev) => [
        ...prev.map((l) => (l.status === undefined ? { ...l, status: "OK", tone: "ok" as const } : l)),
        { id: "done", text: t({ id: "dbMigrationGate.done", defaultMessage: "storage upgraded" }), status: "OK", tone: "ok" },
      ]);
      setTimeout(() => {
        if (!cancelled) setActive(false);
      }, 500);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  if (!active) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-10 bg-background px-6"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-6">
        <ArmadaCrest size={96} loop />
        <BrandMark />
      </div>

      <TerminalProgress lines={log} />

      <ArmadaCrestKeyframes />
    </div>
  );
}

export default DBMigrationGate;
