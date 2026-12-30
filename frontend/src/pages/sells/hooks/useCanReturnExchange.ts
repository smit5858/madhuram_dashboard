import { useSelector } from "react-redux";
import type { RootState } from "@/store/store";

/**
 * UX-only mirror of the backend rule for returning / exchanging products already sent out:
 * Admin, or "Edit" on Return / Exchange in Route Setting. The backend enforces the real check.
 */
const useCanReturnExchange = (): boolean => {
  const { role, permissions } = useSelector((state: RootState) => state.auth);
  if (role === "Admin") return true;
  return (permissions ?? []).some((p) => p.canUpdate && p.routePath.toLowerCase() === "/sells/return-exchange");
};

export default useCanReturnExchange;
