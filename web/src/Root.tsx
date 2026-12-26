import { useCallback, useState, type JSX } from "react";

import { App } from "./App";
import { LayoutHoldContext } from "./lib/layout-hold";
import { usePhoneLayout } from "./lib/use-phone-layout";
import { PhoneApp } from "./phone/PhoneApp";

export function Root(): JSX.Element {
  const wanted = usePhoneLayout();
  const [phone, setPhone] = useState(wanted);
  const [holders, setHolders] = useState(0);
  if (holders === 0 && phone !== wanted) setPhone(wanted);
  const hold = useCallback((): (() => void) => {
    setHolders((n) => n + 1);
    return () => { setHolders((n) => n - 1); };
  }, []);
  return (
    <LayoutHoldContext.Provider value={hold}>
      {phone ? <PhoneApp /> : <App />}
    </LayoutHoldContext.Provider>
  );
}
