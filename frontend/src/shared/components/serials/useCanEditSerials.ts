import { useSelector } from "react-redux";
import type { RootState } from "@/store/store";

/**
 * UX-only mirror of the backend rule for serial review actions (Confirm / Change serial / Fill):
 * Admin, or update permission on Sells or Couriers. The backend enforces the real check.
 */
const useCanEditSerials = (): boolean => {
  const { role, permissions } = useSelector((state: RootState) => state.auth);
  if (role === "Admin") return true;
  return (permissions ?? []).some(
    (p) => p.canUpdate && ["/sells", "/couriers"].includes(p.routePath.toLowerCase())
  );
};

export default useCanEditSerials;
