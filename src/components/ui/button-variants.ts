import { cva } from "class-variance-authority"

// The cut shape is the button's own. Its focus ring is drawn inside: clip-path cuts away
// anything outside the shape, so an outer ring never shows.
export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap clip-corner-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        // Buttons are fill-only (a border is sliced off by clip-corner-*); kept as an alias of secondary.
        outline:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline [clip-path:none]",
      },
      size: {
        // Two control sizes: 32px compact (sm, icon) and 40px beside a form field (default);
        // coarse pointers grow both to the 44px touch minimum. Explicit className sizes still win.
        default: "h-10 px-4 py-2 touch:h-11",
        sm: "h-8 px-3 touch:h-11",
        lg: "h-11 px-8",
        icon: "h-8 w-8 touch:h-11 touch:w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)
