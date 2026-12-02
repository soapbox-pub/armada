import { LoginArea } from "@/components/auth/LoginArea";
import { MentionsButton } from "@/components/mentions/MentionsButton";

/** The sidebar foot: the account pill, with the mentions `@` beside it. */
export function AccountBar() {
  return (
    <div className="flex w-full items-center gap-2">
      <LoginArea className="flex min-w-0 flex-1" />
      <MentionsButton />
    </div>
  );
}
