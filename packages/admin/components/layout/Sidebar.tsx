"use client";

/**
 * 左侧导航：概览、模型、工具、测试、用户、日志、分析、管理与系统；底部显示当前登录账号、角色与退出。
 */
import Link from "next/link";
import BrandMark from "@/components/brand-mark";
import BrandExternalLinks from "@/components/layout/BrandExternalLinks";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	ArrowLeftStartOnRectangleIcon,
	XMarkIcon,
} from "@heroicons/react/24/outline";
import { ADMIN_NAV_ICONS } from "./admin-nav-icons";
import { useState } from "react";
import { ADMIN_NAV_GROUPS, matchAdminNavRoute } from "@/lib/admin-nav";
import { canOpenAdminPage, useAdminPageAccess } from '@/lib/admin-page-permissions';
import { adminAppVersion } from "@/lib/app-version";

export default function Sidebar({
	mobile = false,
	onNavigate,
}: {
	mobile?: boolean;
	onNavigate?: () => void;
}) {
	const t = useTranslations("sidebar");
	const tBrand = useTranslations("brand");
	const tAuth = useTranslations("auth");
	const tCommon = useTranslations("common");
	const pathname = usePathname();
	const router = useRouter();
	const activeRoute = matchAdminNavRoute(pathname);
	const access = useAdminPageAccess();
	const groups = ADMIN_NAV_GROUPS.map((group) => ({
		...group,
		items: group.items.filter((item) => canOpenAdminPage(access, item.nameKey)),
	})).filter((group) => group.items.length > 0);
	const [isLoggingOut, setIsLoggingOut] = useState(false);

	const handleLogout = async () => {
		if (isLoggingOut) return;

		setIsLoggingOut(true);
		try {
			await fetch("/api/auth/logout", { method: "POST" });
			router.push("/");
			router.refresh();
		} catch (error) {
			console.error("Logout error:", error);
		} finally {
			setIsLoggingOut(false);
		}
	};

	const isConsole = access?.type === "console";
	const displayName = access?.displayName?.trim() || "";
	const username = access?.username?.trim() || "";
	const accountPrimary = displayName || username || (isConsole ? t("superAdmin") : "");
	const hasDistinctUsername = Boolean(displayName && username && displayName !== username);
	const roleLabel = isConsole
		? t("superAdmin")
		: (access?.roleName?.trim() || access?.roleId || t("unknownRole"));
	const monogram = Array.from(accountPrimary)[0]?.toUpperCase() || "A";
	const accountTooltip = accountPrimary
		? `${accountPrimary}${hasDistinctUsername ? ` (@${username})` : ""} · ${roleLabel}`
		: roleLabel;

	return (
		<aside
			className={`${
				mobile ? "h-full w-full" : "hidden h-dvh w-60 shrink-0 lg:block"
			} admin-sidebar`}
		>
			<div className="flex h-full flex-col">
				<div className="flex h-16 shrink-0 items-center justify-between gap-2 px-4">
					<Link
						href="/dashboard"
						onClick={onNavigate}
						className="flex min-w-0 items-center gap-2 rounded-lg"
					>
						<BrandMark className="h-8 w-8" />
						<div className="min-w-0 leading-tight">
							<span className="block truncate text-base font-semibold text-gray-950">
								{tBrand("wordmark")}
							</span>
							<span className="mt-1 block truncate text-xs text-gray-500">
								{tBrand("sidebarSubtitle")}
							</span>
						</div>
					</Link>
					{mobile && (
						<button
							type="button"
							onClick={onNavigate}
							aria-label={tCommon("close")}
							className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-200"
						>
							<XMarkIcon className="h-5 w-5" aria-hidden />
						</button>
					)}
				</div>

				<nav
					aria-label={t("navigation")}
					className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-3 pb-4 pt-2"
				>
					{groups.map((group) => (
						<div key={group.groupKey}>
							<h3 className="mb-2 px-3 text-xs font-normal text-gray-500">
								{t(`groups.${group.groupKey}`)}
							</h3>
							<div className="space-y-0.5">
								{group.items.map((item) => {
									const Icon = ADMIN_NAV_ICONS[item.nameKey];
									return (
										<Link
											key={item.nameKey}
											href={item.href}
											onClick={onNavigate}
											aria-current={
												activeRoute?.href === item.href ? "page" : undefined
											}
											className="admin-nav-item"
										>
											<Icon aria-hidden="true" />
											<span className="min-w-0 truncate">
												{t(`nav.${item.nameKey}`)}
											</span>
										</Link>
									);
								})}
							</div>
						</div>
					))}
				</nav>

				<div className="shrink-0 space-y-2.5 border-t border-gray-200 px-3 py-3">
					{mobile && (
						<div className="flex items-center justify-between gap-2 px-1">
							<BrandExternalLinks variant="sidebar" />
							<span className="font-mono text-[11px] tabular-nums text-gray-400">
								{t("version", { version: adminAppVersion })}
							</span>
						</div>
					)}
					{access ? (
						<div
							title={accountTooltip}
							className="flex items-center gap-2.5 rounded-lg bg-white/80 px-2.5 py-2 ring-1 ring-inset ring-gray-200/80"
						>
							<span
								aria-hidden="true"
								className={`flex h-8 w-8 shrink-0 select-none items-center justify-center rounded-full text-xs font-semibold ${
									isConsole
										? "bg-gray-950 text-white"
										: "bg-gray-200 text-gray-800"
								}`}
							>
								{monogram}
							</span>
							<div className="min-w-0 flex-1 leading-tight">
								<div className="truncate text-xs font-medium text-gray-950">
									{accountPrimary}
								</div>
								<div className="mt-0.5 truncate text-[11px] text-gray-500">
									{roleLabel}
									{hasDistinctUsername ? ` · ${username}` : ""}
								</div>
							</div>
							<button
								type="button"
								onClick={handleLogout}
								disabled={isLoggingOut}
								title={isLoggingOut ? tAuth("loggingOut") : tAuth("logout")}
								aria-label={isLoggingOut ? tAuth("loggingOut") : tAuth("logout")}
								className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-200/70 hover:text-gray-950 disabled:cursor-not-allowed disabled:opacity-50 lg:h-8 lg:w-8 ui-focus"
							>
								<ArrowLeftStartOnRectangleIcon className="h-4 w-4" aria-hidden="true" />
							</button>
						</div>
					) : (
						<button
							type="button"
							onClick={handleLogout}
							disabled={isLoggingOut}
							className="admin-nav-item w-full disabled:cursor-not-allowed disabled:opacity-50"
						>
							<ArrowLeftStartOnRectangleIcon aria-hidden="true" />
							{isLoggingOut ? tAuth("loggingOut") : tAuth("logout")}
						</button>
					)}
				</div>
			</div>
		</aside>
	);
}
