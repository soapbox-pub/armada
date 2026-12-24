import { useState } from "react";
import { LockKeyhole } from "lucide-react";

import { Button } from "@/components/ui/button";
import { common, FormattedMessage } from "@/i18n";
import { LOGIN_STORAGE_KEY } from "@/lib/loginStorageKey";
import { hasLockedLogins } from "@/lib/secureStorage";

/** On the login screen: a login is still saved here, but the device won't decrypt it yet. */
export function LockedLoginNotice() {
  const [locked] = useState(() => hasLockedLogins(LOGIN_STORAGE_KEY));
  if (!locked) return null;
  return (
    <div role="status" className="flex w-full gap-3 bg-muted/40 p-4 text-left clip-corner-lg">
      <LockKeyhole className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="space-y-3">
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">
            <FormattedMessage id="lockedLoginNotice.title" defaultMessage="Your saved login couldn't be unlocked" />
          </p>
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="lockedLoginNotice.description"
              defaultMessage="It is still on this device, but the system didn't release the key that protects it. Try again, restart your computer, or log in with your secret key."
            />
          </p>
        </div>
        {/* A reload reads the login again, trying every key kept. */}
        <Button type="button" variant="secondary" className="touch:h-11" onClick={() => window.location.reload()}>
          <FormattedMessage {...common.tryAgain} />
        </Button>
      </div>
    </div>
  );
}
