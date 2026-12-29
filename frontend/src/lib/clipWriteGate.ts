type GateSettle = () => Promise<void> | null;

let activeGate: GateSettle | null = null;

/** Register the single gate that settles a pending version delete before other clip writes run. */
export function registerClipWriteGate(settle: GateSettle): () => void {
  activeGate = settle;
  return () => {
    if (activeGate === settle) activeGate = null;
  };
}

/** Settle any pending version delete; returns null when nothing is pending so callers stay synchronous. */
export function beforeClipWrite(): Promise<void> | null {
  return activeGate ? activeGate() : null;
}
