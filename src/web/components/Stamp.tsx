import type { StampView } from "../lib/present";

export function Stamp({ stamp }: { stamp: StampView }) {
  return (
    <span
      className={`stamp tone-${stamp.tone}${stamp.dashed ? " dashed" : ""}`}
      style={{ rotate: `${stamp.tilt}deg` }}
    >
      {stamp.text}
    </span>
  );
}
