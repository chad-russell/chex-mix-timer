import { useEffect, useState } from "react";
import { isIOS, isStandalone, onInstallStateChange } from "../lib/device";

/** Display mode facts; see lib/device.ts for the detection rules. */
export default function useDisplayMode() {
  const [standalone, setStandalone] = useState<boolean>(() => isStandalone());

  useEffect(() => onInstallStateChange(() => setStandalone(isStandalone())), []);

  return { isStandalone: standalone, isIOS: isIOS() } as const;
}
