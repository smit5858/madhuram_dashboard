import { NavLink, useNavigate, useLocation } from "react-router-dom";
import { useSelector, useDispatch } from "react-redux";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { RootState } from "../../store/store";
import { logout } from "../../store/slices/authSlice";
import personalService from "@/services/personal.service";
import { clearPersonalUnlock, getPersonalUnlockToken } from "@/shared/personal/personalUnlockStore";
import LOGO from "@/assets/logo.png";
import { ALL_SIDEBAR_ITEMS, type SidebarItem } from "./sidebar-data";
import useNotifications from "@/hook/useNotifications";
import { useQuery } from "@tanstack/react-query";
import saleService from "@/services/sells.service";
import {
    LayoutDashboard,
    Truck,
    Users,
    UserCircle2,
    TrendingUp,
    Receipt,
    Wallet,
    Landmark,
    Contact,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    LogOut,
    Package,
    Settings,
    ArrowUpRight,
    ArrowDownLeft,
    Banknote,
    FileClock,
    Building2,
    ShieldCheck,
    UserCog,
    UserSquare2,
    Share2,
    ClipboardList,
    ClipboardCheck,
    ListTodo,
    FolderKanban,
    AppWindow,
    Wrench,
    Headset,
    type LucideIcon,
} from "lucide-react";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "sidebar:collapsed";

// Keyed by exact `path` (or `path + search` for children that share a path,
// e.g. the couriers Outgoing/Incoming tabs) so each sidebar entry gets its
// own icon instead of falling back to a substring match.
const ROUTE_ICON_MAP: Record<string, LucideIcon> = {
    "/dashboard": LayoutDashboard,
    "/products": Package,
    "/software": AppWindow,
    "/sells": TrendingUp,
    "/couriers": Truck,
    "/couriers?direction=out": ArrowUpRight,
    "/couriers/incoming": ArrowDownLeft,
    "/couriers-companies": Building2,
    "/customers": Contact,
    "/leads": UserSquare2,
    "/after-services": Wrench,
    "/complaints": Headset,
    "/users": Users,
    "/account": UserCircle2,
    "/account/income": Banknote,
    "/account/expense": Receipt,
    "/account/pending-bill": ClipboardList,
    "/account/debited": FileClock,
    "/account/bank-accounts": Wallet,
    "/account/bank-statement": Landmark,
    "/setting": Settings,
    "/setting/route-setting": ShieldCheck,
    "/setting/role-management": UserCog,
    "/settings/platforms": Share2,
    "/tasks": ListTodo,
    "/projects": FolderKanban,
};

// Parent-group icons that must differ from a child sharing the same `path`
// (the Tasks group and its "Tasks" child are both "/tasks").
const GROUP_ICON_MAP: Record<string, LucideIcon> = {
    "/tasks": ClipboardCheck,
};

const getIconForRoute = (
    path: string,
    search?: string,
    className = "h-5 w-5",
    isGroup = false
) => {
    const key = `${path}${search ?? ""}`.toLowerCase();
    const Icon =
        (isGroup ? GROUP_ICON_MAP[path.toLowerCase()] : undefined) ??
        ROUTE_ICON_MAP[key] ??
        ROUTE_ICON_MAP[path.toLowerCase()] ??
        LayoutDashboard;
    return <Icon className={className} strokeWidth={1.5} />;
};

const formatCount = (count: number) => (count > 99 ? "99+" : String(count));

/** Unread-notification count pill shown at the right edge of an expanded nav item. */
const CountBadge = ({ count }: { count: number }) => {
    if (count <= 0) return null;
    return (
        <span className="ml-auto min-w-5.5 shrink-0 rounded-full bg-linear-to-r from-rose-500 to-pink-500 px-1.5 py-0.5 text-center text-[11px] font-bold leading-4 text-white shadow-md shadow-rose-500/30">
            {formatCount(count)}
        </span>
    );
};

/** Amber pill on Sells: sales whose serials were auto-picked or are missing (opens the filtered list). */
const SerialReviewBadge = ({ count, onClick }: { count: number; onClick: () => void }) => {
    if (count <= 0) return null;
    return (
        <span
            role="button"
            title={`${count} sale${count > 1 ? "s" : ""} need a serial review`}
            onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onClick();
            }}
            className="ml-1 min-w-5.5 shrink-0 rounded-full bg-amber-500 px-1.5 py-0.5 text-center text-[11px] font-bold leading-4 text-white shadow-md shadow-amber-500/30 hover:bg-amber-600"
        >
            {formatCount(count)}
        </span>
    );
};

/** Rounded icon tile for top-level items; in the collapsed rail it also carries the unread count. */
const IconTile = ({
    children,
    active,
    count = 0,
    collapsed,
}: {
    children: ReactNode;
    active: boolean;
    count?: number;
    collapsed: boolean;
}) => (
    <span
        className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-all duration-200 ${
            active
                ? "bg-linear-to-br from-blue-500 to-indigo-600 text-white shadow-lg shadow-blue-600/40"
                : "bg-slate-100 text-slate-500 group-hover:bg-blue-50 group-hover:text-blue-600"
        }`}
    >
        {children}
        {collapsed && count > 0 && (
            <span className="absolute -right-1.5 -top-1.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white ring-2 ring-white">
                {formatCount(count)}
            </span>
        )}
    </span>
);

const Sidebar = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const dispatch = useDispatch();

    const { allowedRoutes, permissions, name, role, token } = useSelector(
        (state: RootState) => state.auth
    );
    // Only one parent group can be expanded at a time. Defaults to whichever
    // group contains the currently active route.
    const [openGroupPath, setOpenGroupPath] = useState<string | null>(() => {
        const activeGroup = ALL_SIDEBAR_ITEMS.find((item) =>
            item.children?.some(
                (child) => location.pathname.toLowerCase() === (child.navPath ?? child.path).toLowerCase()
            )
        );
        return activeGroup?.path ?? null;
    });

    // Sidebar open/close (collapse) state. Persisted so the user's preference
    // survives a refresh; purely a UI/layout concern, unrelated to permissions.
    const [collapsed, setCollapsed] = useState<boolean>(() => {
        try {
            return window.sessionStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "1";
        } catch {
            return false;
        }
    });

    useEffect(() => {
        try {
            window.sessionStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
        } catch {
            // Ignore storage failures (e.g. private browsing) — collapse still works for the session.
        }
    }, [collapsed]);

    // Memoized so useNotifications (which resolves each notification to a visible sidebar
    // entry) only recomputes when permissions actually change.
    const hasRouteAccess = useCallback(
        (path: string) => {
            const canReadRoutePaths = new Set(
                (permissions ?? [])
                    .filter((permission) => permission.canRead)
                    .map((permission) => permission.routePath.toLowerCase())
            );
            if (canReadRoutePaths.size > 0) {
                return canReadRoutePaths.has(path.toLowerCase());
            }

            // Fallback for legacy flows where only allowedRoutes may be present.
            return (allowedRoutes ?? []).some(
                (route) => route.path.toLowerCase() === path.toLowerCase()
            );
        },
        [permissions, allowedRoutes]
    );
    const unreadByRoute = useNotifications(hasRouteAccess);
    const getCount = (path: string) => unreadByRoute[path.toLowerCase()] ?? 0;
    const canSeeSells = hasRouteAccess("/sells");
    const { data: serialReviewCount = 0 } = useQuery({
        queryKey: ["serial-review-count"],
        queryFn: () => saleService.getSerialReviewCount(),
        select: (res) => res.data?.data?.count ?? 0,
        enabled: canSeeSells,
    });

    const visibleSidebarItems: SidebarItem[] = ALL_SIDEBAR_ITEMS
        .map((item) => {
            if (!item.children || item.children.length === 0) {
                return hasRouteAccess(item.path) ? item : null;
            }

            const visibleChildren = item.children.filter((child) => hasRouteAccess(child.path));
            if (visibleChildren.length === 0) {
                return null;
            }

            return {
                ...item,
                children: visibleChildren,
            };
        })
        .filter((item): item is SidebarItem => item !== null);

    const handleLogout = () => {
        // Revoke Personal unlock tokens on the server. The auth header is passed explicitly because
        // the session is cleared below, before the request interceptor would read it.
        if (token && getPersonalUnlockToken()) {
            personalService.lock({ headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
        }
        clearPersonalUnlock();
        dispatch(logout());
        navigate("/");
    };

    const toggleGroup = (path: string) => {
        setOpenGroupPath((prev) => (prev === path ? null : path));
    };

    // Shared classes for a nav-item label: collapses to zero width/opacity
    // instead of unmounting, so the width/opacity change can animate.
    const labelClasses = `truncate whitespace-nowrap transition-all duration-200 ${
        collapsed ? "max-w-0 opacity-0" : "ml-3 max-w-40 opacity-100"
    }`;

    const initials = (name || "U")
        .split(" ")
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase())
        .join("");

    return (
        <div
            className={`relative flex h-screen flex-col overflow-visible border-r border-slate-200/80 bg-white text-slate-600 shadow-[4px_0_24px_-12px_rgba(15,23,42,0.12)] transition-[width] duration-200 ease-in-out ${
                collapsed ? "w-20" : "w-72"
            }`}
        >
            {/* Soft brand glow behind the logo */}
            <div className="pointer-events-none absolute -top-20 -left-16 h-56 w-56 rounded-full bg-blue-400/15 blur-3xl" />

            {/* Collapse/expand toggle — floats on the sidebar edge so it never
                needs to reflow with the header content. */}
            <button
                type="button"
                onClick={() => setCollapsed((prev) => !prev)}
                title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                className="absolute -right-3 top-9 z-20 flex h-6 w-6 items-center justify-center rounded-full bg-linear-to-br from-blue-500 to-indigo-600 text-white shadow-lg shadow-blue-600/40 ring-4 ring-white transition-transform hover:scale-110"
            >
                {collapsed ? <ChevronRight className="h-3.5 w-3.5" strokeWidth={2.2} /> : <ChevronLeft className="h-3.5 w-3.5" strokeWidth={2.2} />}
            </button>

            {/* Branding */}
            <div
                className={`relative flex shrink-0 items-center py-6 transition-all duration-200 ${
                    collapsed ? "justify-center px-2" : "gap-3 px-5"
                }`}
            >
                <div className="rounded-2xl bg-linear-to-br from-blue-400 to-indigo-600 p-0.5 shadow-lg shadow-blue-600/30">
                    <img
                        src={LOGO}
                        alt="Madhuram motors Logo"
                        className="h-10 w-10 shrink-0 rounded-[14px] bg-white object-cover"
                    />
                </div>
                <div className={`overflow-hidden whitespace-nowrap transition-all duration-200 ${collapsed ? "max-w-0 opacity-0" : "max-w-40 opacity-100"}`}>
                    <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Madhuram Motors</h2>
                    <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-blue-600">
                        CRM Dashboard
                    </span>
                </div>
            </div>

            <div className={`mx-5 h-px bg-linear-to-r from-transparent via-slate-200 to-transparent ${collapsed ? "mx-3" : ""}`} />

            {/* Navigation Menu */}
            <nav className="sidebar-scroll relative min-h-0 flex-1 space-y-1 overflow-y-auto px-3 py-4">
                {!collapsed && (
                    <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-400">
                        Menu
                    </p>
                )}
                {visibleSidebarItems.length > 0 ? (
                    visibleSidebarItems.map((item) => {
                        if (item.children && item.children.length > 0) {
                            const hasActiveChild = item.children.some(
                                (child) => location.pathname.toLowerCase() === (child.navPath ?? child.path).toLowerCase()
                            );
                            const isOpen = openGroupPath === item.path;
                            const groupCount = item.children.reduce((sum, child) => sum + getCount(child.path), 0);

                            return (
                                <div key={item.path}>
                                    <button
                                        type="button"
                                        onClick={() => toggleGroup(item.path)}
                                        title={collapsed ? item.name : undefined}
                                        className={`group flex w-full items-center rounded-xl py-1.5 text-left text-sm font-medium transition-colors ${
                                            collapsed ? "justify-center px-0" : "px-2"
                                        } ${hasActiveChild ? "text-slate-900" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"}`}
                                    >
                                        <IconTile active={hasActiveChild} collapsed={collapsed} count={groupCount}>
                                            {getIconForRoute(item.path, undefined, "h-4.5 w-4.5", true)}
                                        </IconTile>
                                        <span className={labelClasses}>{item.name}</span>
                                        {!collapsed && (
                                            <span className="ml-auto flex items-center gap-2 pl-2">
                                                {/* Group total only while closed — when open, the children show their own counts. */}
                                                {!isOpen && <CountBadge count={groupCount} />}
                                                <ChevronDown
                                                    className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 group-hover:text-slate-600 ${isOpen ? "rotate-180" : ""}`}
                                                    strokeWidth={2}
                                                />
                                            </span>
                                        )}
                                    </button>

                                    <div
                                        className={`grid transition-all duration-200 ${
                                            isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                                        }`}
                                    >
                                        <div className="overflow-hidden">
                                            {/* Tree rail connecting the children to their group icon */}
                                            <div className={`relative space-y-0.5 py-1 ${collapsed ? "" : "ml-6.5 border-l border-slate-200 pl-3"}`}>
                                                {item.children.map((child) => {
                                                    const childTarget = child.navPath ?? child.path;
                                                    const childHref = child.search ? `${childTarget}${child.search}` : childTarget;
                                                    const currentHref = `${location.pathname}${location.search}`;
                                                    const isChildActive = child.search
                                                        ? currentHref.toLowerCase() === childHref.toLowerCase()
                                                        : location.pathname.toLowerCase() === childTarget.toLowerCase();
                                                    const childCount = getCount(child.path);

                                                    return (
                                                        <NavLink
                                                            key={childHref}
                                                            to={childHref}
                                                            title={collapsed ? child.name : undefined}
                                                            className={`relative flex items-center rounded-lg py-2 text-[13px] font-medium transition-all duration-150 ${
                                                                collapsed ? "justify-center px-0" : "px-3"
                                                            } ${
                                                                isChildActive
                                                                    ? "bg-linear-to-r from-blue-50 to-indigo-50/40 text-blue-700"
                                                                    : "text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                                                            }`}
                                                        >
                                                            {/* Active marker sitting on the tree rail */}
                                                            {isChildActive && !collapsed && (
                                                                <span className="absolute -left-3.75 top-1/2 h-4 w-0.75 -translate-y-1/2 rounded-full bg-blue-600 shadow-[0_0_8px_rgba(37,99,235,0.45)]" />
                                                            )}
                                                            <span className={`relative ${isChildActive ? "text-blue-600" : ""}`}>
                                                                {getIconForRoute(child.path, child.search, "h-4 w-4")}
                                                                {collapsed && childCount > 0 && (
                                                                    <span className="absolute -right-1.5 -top-1.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white" />
                                                                )}
                                                            </span>
                                                            <span className={labelClasses}>{child.name}</span>
                                                            {!collapsed && <CountBadge count={childCount} />}
                                                        </NavLink>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            );
                        }

                        const isActive = location.pathname.toLowerCase() === item.path.toLowerCase();
                        const count = getCount(item.path);

                        return (
                            <NavLink
                                key={item.path}
                                to={item.path}
                                title={collapsed ? item.name : undefined}
                                className={`group relative flex items-center rounded-xl py-1.5 text-sm font-medium transition-all duration-150 ${
                                    collapsed ? "justify-center px-0" : "px-2"
                                } ${
                                    isActive
                                        ? "bg-blue-50/70 text-slate-900 ring-1 ring-blue-100"
                                        : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                                }`}
                            >
                                <IconTile active={isActive} collapsed={collapsed} count={count}>
                                    {getIconForRoute(item.path, undefined, "h-4.5 w-4.5")}
                                </IconTile>
                                <span className={labelClasses}>{item.name}</span>
                                {!collapsed && <CountBadge count={count} />}
                                {!collapsed && item.path.toLowerCase() === "/sells" && (
                                    <SerialReviewBadge count={serialReviewCount} onClick={() => navigate("/sells?serialReview=1")} />
                                )}
                            </NavLink>
                        );
                    })
                ) : (
                    <div className={`py-3 text-xs text-slate-400 transition-all duration-200 ${collapsed ? "px-0 text-center" : "px-4"}`}>
                        {collapsed ? "—" : "No menu routes loaded."}
                    </div>
                )}
            </nav>

            {/* Profile & Logout Footer */}
            <div className={`shrink-0 transition-all duration-200 ${collapsed ? "p-2" : "p-3"}`}>
                <div
                    className={`flex items-center rounded-2xl border border-slate-200 bg-linear-to-br from-slate-50 to-white transition-all duration-200 ${
                        collapsed ? "flex-col gap-2 p-2" : "gap-3 p-2.5"
                    }`}
                >
                    <div className="relative shrink-0">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-linear-to-br from-amber-400 to-orange-500 text-sm font-bold text-white shadow-md shadow-orange-500/30">
                            {initials}
                        </div>
                        <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-emerald-400 ring-2 ring-white" />
                    </div>
                    {!collapsed && (
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-slate-900">{name || "Loading User..."}</p>
                            <span className="mt-0.5 inline-block rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-700">
                                {role || "Staff"}
                            </span>
                        </div>
                    )}

                    <button
                        onClick={handleLogout}
                        title="Logout"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                    >
                        <LogOut className="h-4.5 w-4.5" strokeWidth={1.8} />
                    </button>
                </div>
            </div>
        </div>
    );
};

export default Sidebar;
