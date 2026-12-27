import { useNavigate } from "react-router-dom";

import { toPointer } from "./patch";
import { getTabOf } from "./problems";
import { getRoute } from "./routes";
import { useShown } from "./state";
import type { Path } from "./values";

/** Goes to the tab of the definition's page that has a place of it, for what is opened there next */
export function useGoToTab() {
  const { detail, setKey } = useShown();
  const navigate = useNavigate();
  return (at: Path) => {
    const tab = getTabOf(detail.type, toPointer(at.map(String)));
    navigate(`${getRoute(detail.type, detail.key, setKey)}${tab}`);
  };
}
