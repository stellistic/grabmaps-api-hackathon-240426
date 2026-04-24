// Inline SVG marks so we don't fetch anything at runtime. Sized by `size` prop
// (default 14 px); colour picked up from `currentColor` where the mark is
// monochrome (TikTok, Instagram line-art). XHS uses its own red + white
// internally because we want the badge-on-any-background case to stay
// recognisable.

type IconProps = {
  size?: number;
  className?: string;
  "aria-hidden"?: boolean;
};

export function TikTokIcon({ size = 14, className, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden={rest["aria-hidden"] ?? true}
    >
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5.8 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z" />
    </svg>
  );
}

export function InstagramIcon({ size = 14, className, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      className={className}
      aria-hidden={rest["aria-hidden"] ?? true}
    >
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

// Xiaohongshu brand colour + a white heart (the app's dominant motif).
// Language-independent, recognisable on any background.
export function XhsIcon({ size = 14, className, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      aria-hidden={rest["aria-hidden"] ?? true}
    >
      <rect width="24" height="24" rx="5" fill="#FF2442" />
      <path
        d="M12 17.5l-1.1-1c-3.9-3.5-6.4-5.8-6.4-8.6 0-2.3 1.8-4 4.1-4 1.3 0 2.6.6 3.4 1.6.8-1 2-1.6 3.4-1.6 2.3 0 4.1 1.7 4.1 4 0 2.8-2.5 5.1-6.4 8.6L12 17.5z"
        fill="white"
      />
    </svg>
  );
}

// Small 4-point sparkle — de-facto shorthand for "AI-generated" across
// Gemini, Copilot, etc.
export function AiSparkleIcon({ size = 14, className, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden={rest["aria-hidden"] ?? true}
    >
      <path d="M12 2l1.6 5.5a2 2 0 0 0 1.4 1.4L20.5 10.5 15 12a2 2 0 0 0-1.4 1.4L12 19l-1.6-5.6A2 2 0 0 0 9 12L3.5 10.5l5.5-1.6A2 2 0 0 0 10.4 7.5L12 2z" />
      <circle cx="19" cy="4.5" r="1" />
      <circle cx="5" cy="19" r="0.8" />
    </svg>
  );
}
