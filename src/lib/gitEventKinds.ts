import {
  GIT_ISSUE_KIND,
  GIT_PATCH_KIND,
  GIT_PULL_REQUEST_KIND,
  GIT_PULL_REQUEST_UPDATE_KIND,
  GIT_REPOSITORY_STATE_KIND,
  GIT_STATUS_KINDS,
} from "@/lib/gitActivity";
import { defineMessages } from "@/i18n";

/** NIP-34 kinds drawn by {@link EmbeddedGitEventCard}; the announcement (30617) has its own card. */
export const GIT_EVENT_CARD_KINDS: ReadonlySet<number> = new Set([
  GIT_PATCH_KIND,
  GIT_PULL_REQUEST_KIND,
  GIT_PULL_REQUEST_UPDATE_KIND,
  GIT_ISSUE_KIND,
  ...GIT_STATUS_KINDS,
  GIT_REPOSITORY_STATE_KIND,
]);

export const GIT_KIND_LABELS = defineMessages({
  patch: { id: "gitEventCard.kind.patch", defaultMessage: "Patch" },
  pullRequest: { id: "gitEventCard.kind.pullRequest", defaultMessage: "Pull request" },
  pullRequestUpdate: { id: "gitEventCard.kind.pullRequestUpdate", defaultMessage: "Pull request update" },
  issue: { id: "gitEventCard.kind.issue", defaultMessage: "Issue" },
  status: { id: "gitEventCard.kind.status", defaultMessage: "Status" },
  repositoryState: { id: "gitEventCard.kind.repositoryState", defaultMessage: "Repository state" },
});
