"use client";

import { Button } from '@/components/ui/controls';
import { useState, type ReactNode } from "react";
import { DocumentMagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { AdminDialog } from "./admin-dialog";

/** Read-only detail view, without displacing the current editing workspace. */
export function AdminInspector({
	label,
	children,
	hint,
	disabled = false,
	size = "lg",
	icon: Icon = DocumentMagnifyingGlassIcon,
}: {
	label: string;
	children: ReactNode;
	hint?: string;
	disabled?: boolean;
	size?: "md" | "lg";
	icon?: typeof DocumentMagnifyingGlassIcon;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button
				disabled={disabled}
				onClick={() => setOpen(true)}
				aria-haspopup="dialog"
				aria-expanded={open}
				controlSize="compact"
			>
				<Icon className="h-4 w-4" aria-hidden />
				{label}
			</Button>
			<AdminDialog
				open={open}
				title={label}
				hint={hint}
				size={size}
				onClose={() => setOpen(false)}
			>
				<div className="space-y-4">{children}</div>
			</AdminDialog>
		</>
	);
}
