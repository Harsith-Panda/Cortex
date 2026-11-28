import { motion, useReducedMotion } from "motion/react";
import type { StampView } from "../lib/present";

/** Spring only here: scale 1.25 → 1, about 180ms, stiffness 500, damping 28. */
export function Stamp({ stamp }: { stamp: StampView }) {
  const reduced = useReducedMotion();
  const className = `stamp tone-${stamp.tone}${stamp.dashed ? " dashed" : ""}`;
  if (reduced) {
    return <span className={className} style={{ rotate: `${stamp.tilt}deg` }}>{stamp.text}</span>;
  }
  return (
    <motion.span
      className={className}
      initial={{ scale: 1.25, opacity: 0, rotate: stamp.tilt }}
      animate={{ scale: 1, opacity: 1, rotate: stamp.tilt }}
      transition={{ type: "spring", stiffness: 500, damping: 28 }}
    >
      {stamp.text}
    </motion.span>
  );
}
