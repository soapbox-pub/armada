import { FormattedMessage } from "@/i18n";

/** What to do on the page a Discord sign-in opened, with the code to compare there (`useDiscordSignIn`). */
export function DiscordSignInCode({ code }: { code: string }) {
  return (
    <div className="space-y-3 text-center">
      <p className="text-sm leading-relaxed text-muted-foreground">
        <FormattedMessage
          id="discordSignInCode.instructions"
          defaultMessage="Sign in to Discord on the page that opened. If it then asks to connect your account to Armada, check that it shows this code:"
        />
      </p>
      <p className="font-mono text-3xl font-bold tracking-[0.2em] text-foreground">{code}</p>
    </div>
  );
}
