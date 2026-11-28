/** The send mark. Static tilt; the serve and the hop come later. */
export function Shuttlecock({ className = "" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true">
      <path
        d="M7 5c2.2 5.2 5 8.6 9 11.2C20 13.6 22.8 10.2 25 5c-2.4 2.2-5.2 3.2-9 3.2S9.4 7.2 7 5Z"
        fill="currentColor"
      />
      <path d="M12.2 15.2 16 20.2 19.8 15.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M14.2 19.2 16 26.4 17.8 19.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="16" cy="27.2" r="2.3" fill="currentColor" />
    </svg>
  );
}
