"use client";

import {
	EyeIcon,
	EyeSlashIcon,
	MagnifyingGlassIcon,
	XMarkIcon,
} from "@heroicons/react/24/outline";
import { StatusSwitchTrack, type SwitchTone } from "../status-switch-track";
import {
	forwardRef,
	useImperativeHandle,
	useRef,
	useState,
	type ComponentPropsWithoutRef,
	type ReactNode,
} from "react";

type Size = "dense" | "compact" | "standard" | "large";
type Sized = { controlSize?: Size };
type InputProps = ComponentPropsWithoutRef<"input">;
type ButtonProps = ComponentPropsWithoutRef<"button">;

const sizes = {
	dense: "ui-dense",
	compact: "ui-compact",
	standard: "ui-standard",
	large: "ui-large",
};

export function Field({
	label,
	htmlFor,
	title,
	children,
	className = "",
}: {
	label: ReactNode;
	htmlFor: string;
	title?: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<div className={`min-w-0 ${className}`}>
			<label className="ui-label" htmlFor={htmlFor} title={title}>
				{label}
			</label>
			{children}
		</div>
	);
}

export const Input = forwardRef<HTMLInputElement, InputProps & Sized>(
	function Input({ controlSize = "standard", className = "", ...props }, ref) {
		return (
			<input
				{...props}
				ref={ref}
				className={`ui-control ${sizes[controlSize]} ${className}`}
			/>
		);
	}
);

export const NativeSelect = forwardRef<
	HTMLSelectElement,
	Omit<ComponentPropsWithoutRef<"select">, "multiple" | "size"> & Sized
>(function NativeSelect(
	{ controlSize = "standard", className = "", ...props },
	ref
) {
	return (
		<select
			{...props}
			ref={ref}
			className={`ui-control ${sizes[controlSize]} ${className}`}
		/>
	);
});

export const Textarea = forwardRef<
	HTMLTextAreaElement,
	ComponentPropsWithoutRef<"textarea">
>(function Textarea({ className = "", ...props }, ref) {
	return (
		<textarea
			{...props}
			ref={ref}
			className={`ui-control ui-textarea ${className}`}
		/>
	);
});

export const Checkbox = forwardRef<HTMLInputElement, Omit<InputProps, "type">>(
	function Checkbox({ className = "", ...props }, ref) {
		return (
			<input
				{...props}
				ref={ref}
				type="checkbox"
				className={`ui-focus h-4 w-4 shrink-0 rounded accent-gray-950 disabled:cursor-not-allowed ${className}`}
			/>
		);
	}
);

export const Radio = forwardRef<HTMLInputElement, Omit<InputProps, "type">>(
	function Radio({ className = "", ...props }, ref) {
		return (
			<input
				{...props}
				ref={ref}
				type="radio"
				className={`ui-focus ui-radio ${className}`}
			/>
		);
	}
);

export const FileInput = forwardRef<HTMLInputElement, Omit<InputProps, "type">>(
	function FileInput({ className = "", ...props }, ref) {
		return (
			<Input
				{...props}
				ref={ref}
				type="file"
				className={`py-1.5 file:mr-3 file:rounded file:border-0 file:bg-gray-100 file:px-2 file:py-1 file:text-xs file:font-medium file:text-gray-800 ${className}`}
			/>
		);
	}
);

/** A single border and focus indicator surround the editable value and its non-interactive unit. */
export function UnitInput({
	unit,
	className = "",
	...props
}: InputProps & { unit: ReactNode }) {
	return (
		<span
			className={`ui-unit inline-flex h-8 shrink-0 items-stretch overflow-hidden rounded-md border border-gray-200 bg-white text-xs ${className}`}
		>
			<input
				{...props}
				className="h-full min-h-0 min-w-0 flex-1 bg-transparent px-2 font-mono text-right disabled:cursor-not-allowed disabled:text-gray-500"
			/>
			<span className="inline-flex shrink-0 items-center border-l border-gray-200 bg-gray-50 px-2 text-gray-500">
				{unit}
			</span>
		</span>
	);
}

export const SelectTrigger = forwardRef<HTMLButtonElement, ButtonProps & Sized>(
	function SelectTrigger(
		{ className = "", controlSize = "standard", ...props },
		ref
	) {
		return (
			<button
				{...props}
				ref={ref}
				type="button"
				className={`ui-control flex items-center gap-2 text-left ${sizes[controlSize]} ${className}`}
			/>
		);
	}
);

export function Switch({
	checked,
	compact,
	tone,
	indicator,
	children,
	className = "",
	...props
}: ButtonProps & {
	checked: boolean;
	compact?: boolean;
	tone?: SwitchTone;
	indicator?: ReactNode;
}) {
	return (
		<button
			{...props}
			type="button"
			role="switch"
			aria-checked={checked}
			className={`ui-focus inline-flex min-h-6 items-center gap-1.5 rounded disabled:opacity-50 ${className}`}
		>
			{indicator ?? (
				<StatusSwitchTrack checked={checked} compact={compact} tone={tone} />
			)}
			{children}
		</button>
	);
}

const tones = {
	primary: "bg-gray-950 text-white hover:bg-gray-800",
	secondary: "border border-gray-200 bg-white text-gray-700 hover:bg-gray-50",
	quiet: "text-gray-600 hover:bg-gray-100 hover:text-gray-950",
	danger: "text-red-700 hover:bg-red-50",
};

export const Button = forwardRef<
	HTMLButtonElement,
	ButtonProps & Sized & { tone?: keyof typeof tones }
>(function Button(
	{
		controlSize = "standard",
		tone = "secondary",
		type = "button",
		className = "",
		...props
	},
	ref
) {
	return (
		<button
			{...props}
			ref={ref}
			type={type}
			className={`ui-focus inline-flex shrink-0 items-center justify-center gap-1.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${sizes[controlSize]} ${tones[tone]} ${className}`}
		/>
	);
});

export function IconButton({
	className = "",
	tone = "quiet",
	controlSize = "dense",
	...props
}: ButtonProps & Sized & { "aria-label": string; tone?: "danger" | "quiet" }) {
	return (
		<Button
			{...props}
			controlSize={controlSize}
			tone={tone}
			className={`aspect-square !p-0 ${className}`}
		/>
	);
}

export const SearchInput = forwardRef<
	HTMLInputElement,
	Omit<InputProps, "type"> &
		Sized & {
			clear?: { label: string; onClear: () => void };
		}
>(function SearchInput({ clear, ...props }, forwardedRef) {
	const ref = useRef<HTMLInputElement>(null);
	useImperativeHandle(forwardedRef, () => ref.current!, []);
	return (
		<span className="relative block min-w-0">
			<MagnifyingGlassIcon
				aria-hidden
				className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500"
			/>
			<Input
				{...props}
				ref={ref}
				type="search"
				className={`pl-9 ${clear ? "ui-custom-clear pr-10" : ""} ${
					props.className ?? ""
				}`}
			/>
			{clear && props.value && !props.readOnly && !props.disabled ? (
				<IconButton
					aria-label={clear.label}
					className="absolute right-1 top-1/2 -translate-y-1/2"
					onClick={() => {
						clear.onClear();
						ref.current?.focus();
					}}
				>
					<XMarkIcon className="h-4 w-4" aria-hidden />
				</IconButton>
			) : null}
		</span>
	);
});

/** For locally entered passwords only. Fetching or revealing stored secrets stays with the caller. */
export function PasswordInput({
	visible,
	onVisibleChange,
	showLabel,
	hideLabel,
	...props
}: Omit<InputProps, "type"> &
	Sized & {
		showLabel: string;
		hideLabel: string;
	} & (
		| { visible: boolean; onVisibleChange: (show: boolean) => void }
		| { visible?: never; onVisibleChange?: never }
	)) {
	const [localShown, setLocalShown] = useState(false);
	const shown = visible ?? localShown;
	const Icon = shown ? EyeSlashIcon : EyeIcon;
	return (
		<span className="relative block min-w-0">
			<Input
				{...props}
				type={shown ? "text" : "password"}
				className={`pr-10 ${props.className ?? ""}`}
			/>
			<IconButton
				aria-label={shown ? hideLabel : showLabel}
				aria-pressed={shown}
				title={shown ? hideLabel : showLabel}
				aria-controls={props.id}
				disabled={props.disabled}
				onClick={() => (onVisibleChange ?? setLocalShown)(!shown)}
				className="absolute right-1 top-1/2 -translate-y-1/2"
			>
				<Icon className="h-4 w-4" aria-hidden />
			</IconButton>
		</span>
	);
}
