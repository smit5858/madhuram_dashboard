import { useMemo } from "react";
import { useSelector } from "react-redux";
import type { RootState } from "@/store/store";

export const AFTER_SERVICES_ROUTE_PATH = "/after-services";

/** UI-only permission flags for the After Services module (the backend enforces the real ones). */
export const useAfterServicePermission = () => {
  const { permissions } = useSelector((state: RootState) => state.auth);
  return useMemo(() => {
    const p = permissions?.find((perm) => perm.routePath.toLowerCase() === AFTER_SERVICES_ROUTE_PATH);
    return {
      canRead: p?.canRead ?? false,
      canCreate: p?.canCreate ?? false,
      canUpdate: p?.canUpdate ?? false,
      canDelete: p?.canDelete ?? false,
    };
  }, [permissions]);
};
