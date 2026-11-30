import { parseBlobbiEvent } from "@blobbi-kit/core";
import { calculateProjectedDecay, useBlobbiInteractions } from "@blobbi-kit/react";
import { useMemo } from "react";

import type { NostrEvent } from "@nostrify/nostrify";
import type { ReactNode } from "react";

import "@/blobbi/blobbi.css";
import "@/blobbi/egg/styles/egg-animations.css";

import { getShopItemById } from "@/blobbi/shop/lib/blobbi-shop-items";
import { BlobbiStageVisual } from "@/blobbi/ui/BlobbiStageVisual";
import { buildSleepingRecipe } from "@/blobbi/ui/lib/recipe";
import { EMPTY_RECIPE, attenuateRecipeForFeed, resolveStatusRecipe } from "@/blobbi/ui/lib/status-reactions";
import { FormattedMessage, defineMessages } from "@/i18n";

import type { NostrRumor } from "@/lib/nostrRumor";

/** Care items' stat effects, from the shop catalog, for projecting social care. */
const resolveCareItemEffect = (itemId: string) => getShopItemById(itemId)?.effect;

const STAGE_LABELS = defineMessages({
  egg: { id: "blobbi.stage.egg", defaultMessage: "Egg" },
  baby: { id: "blobbi.stage.baby", defaultMessage: "Baby" },
  adult: { id: "blobbi.stage.adult", defaultMessage: "Adult" },
});

/**
 * A Blobbi (kind 31124) as Ditto draws it in a feed: the pet in its current
 * condition, its stats projected forward to now, and its name. Ported from
 * Ditto's BlobbiStateCard.
 */
export function BlobbiStateCard({ event, fallback }: { event: NostrRumor; fallback?: ReactNode }) {
  // A rumor shares the event's shape; blobbi-kit only reads its fields.
  const companion = useMemo(() => parseBlobbiEvent(event as NostrEvent), [event]);

  const isSleeping = companion?.state === "sleeping";
  const isEgg = companion?.stage === "egg";

  // Kind 1124 care from other people still moves the stats, so it's projected in. Eggs take none.
  const { interactions } = useBlobbiInteractions(isEgg ? null : (companion ?? null));

  // A snapshot rather than a live ticker: the room view's decay math, once per render.
  const { recipe, recipeLabel } = useMemo(() => {
    if (!companion || isEgg) return { recipe: EMPTY_RECIPE, recipeLabel: "neutral" };
    const { stats } = calculateProjectedDecay(
      companion,
      undefined,
      interactions.length > 0 ? interactions : undefined,
      resolveCareItemEffect,
    );
    const result = resolveStatusRecipe(stats);
    const attenuated = attenuateRecipeForFeed(result.recipe);
    return {
      recipe: isSleeping ? buildSleepingRecipe(attenuated) : attenuated,
      recipeLabel: isSleeping ? "sleeping" : result.label,
    };
  }, [companion, isEgg, isSleeping, interactions]);

  if (!companion) return <>{fallback ?? null}</>;
  const stage = STAGE_LABELS[companion.stage as keyof typeof STAGE_LABELS];

  return (
    <div className="flex flex-col items-center py-3">
      <div className="relative">
        <div className="absolute inset-0 -m-6 bg-primary/5 rounded-full blur-3xl" />
        <BlobbiStageVisual
          companion={companion}
          size="lg"
          animated={!isSleeping}
          lookMode="forward"
          recipe={recipe}
          recipeLabel={recipeLabel}
          className="relative size-40"
        />
      </div>
      <p className="mt-2 text-lg font-bold text-center break-words" style={{ color: companion.visualTraits.baseColor }}>
        {companion.name}
      </p>
      {stage && (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage {...stage} />
        </p>
      )}
    </div>
  );
}
