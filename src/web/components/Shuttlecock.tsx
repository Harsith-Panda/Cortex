/** Cortex mark: symmetric layered cortex arcs with an emerging send arrow. */
export function Shuttlecock({ className = "" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M17.66 7.34A8 8 0 1 1 6.34 7.34"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M15.36 9.64A4.75 4.75 0 1 1 8.64 9.64"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M12 15.5V4.5M8.75 7.75L12 4.5L15.25 7.75"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
