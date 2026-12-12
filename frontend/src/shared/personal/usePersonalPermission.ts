import { useMemo } from "react";
import { useSelector } from "react-redux";
import type { RootState } from "@/store/store";

export const PERSONAL_ROUTE_PATH = "/account/personal";

/**
 * Account → Personal permission flags (UX only — the backend enforces them):
 * view = canRead, move (in and back) = canUpdate, export = canRead + unlocked.
 * Admin always has all of them; nobody else until granted in Route Setting.
 */
const usePersonalPermission = () => {
  const { permissions, role } = useSelector((state: RootState) => state.auth);
  return useMemo(() => {
    const isAdmin = role === "Admin";
    const perm = permissions?.find((p) => p.routePath.toLowerCase() === PERSONAL_ROUTE_PATH);
    return {
      isAdmin,
      canView: isAdmin || Boolean(perm?.canRead),
      canMove: isAdmin || Boolean(perm?.canUpdate),
    };
  }, [permissions, role]);
};

export default usePersonalPermission;
