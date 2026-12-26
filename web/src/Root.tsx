import type { JSX } from "react";

import { App } from "./App";
import { usePhoneLayout } from "./lib/use-phone-layout";
import { PhoneApp } from "./phone/PhoneApp";

export function Root(): JSX.Element {
  return usePhoneLayout() ? <PhoneApp /> : <App />;
}
