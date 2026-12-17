import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	Button,
	Checkbox,
	Field,
	FileInput,
	Input,
	NativeSelect,
	PasswordInput,
	Radio,
	SearchInput,
	Switch,
	Textarea,
	UnitInput,
} from "./controls";
import { dropdownPlacement } from "./use-dropdown";

describe("shared form controls", () => {
	it("retains number constraints, label and feedback link", () => {
		const input = createElement(Input, {
			id: "weight",
			type: "number",
			min: 1,
			required: true,
			"aria-invalid": true,
			"aria-describedby": "why",
		});
		const field = { htmlFor: "weight", label: "Weight", children: input };
		const html = renderToStaticMarkup(createElement(Field, field));
		assert.match(html, /<label [^>]*for="weight"/);
		assert.match(html, /<input [^>]*id="weight"/);
		assert.match(html, /min="1"/);
		assert.match(html, /required=""/);
		assert.match(html, /aria-invalid="true"/);
		assert.match(html, /aria-describedby="why"/);
	});

	it("preserves native selection and switch state", () => {
		const html = renderToStaticMarkup(
			createElement(
				NativeSelect,
				{ defaultValue: "b" },
				createElement("option", { value: "a" }, "A"),
				createElement("option", { value: "b" }, "B")
			)
		);
		assert.match(html, /value="b" selected=""/);
		assert.match(
			renderToStaticMarkup(createElement(Checkbox, { defaultChecked: true })),
			/checked=""/
		);
		assert.match(
			renderToStaticMarkup(
				createElement(Switch, { checked: true, "aria-label": "Status" })
			),
			/aria-checked="true"/
		);
	});

	it("retains radio grouping, native file constraints and textarea rows", () => {
		const render = renderToStaticMarkup;
		const radio = render(
			createElement(Radio, {
				name: "choice",
				value: "one",
				defaultChecked: true,
			})
		);
		assert.match(radio, /type="radio"/);
		assert.match(radio, /name="choice"/);
		assert.match(radio, /checked=""/);
		const upload = render(
			createElement(FileInput, {
				multiple: true,
				accept: "image/png",
				disabled: true,
			})
		);
		for (const prop of [
			'multiple=""',
			'accept="image/png"',
			'type="file"',
			'disabled=""',
		])
			assert.ok(upload.includes(prop));
		assert.match(
			render(createElement(Textarea, { readOnly: true, rows: 4 })),
			/rows="4"/
		);
	});

	it("preserves a unit field as a single numeric input with validation", () => {
		const html = renderToStaticMarkup(
			createElement(UnitInput, {
				unit: "sec",
				type: "number",
				min: 1,
				max: 120,
				"aria-invalid": true,
			})
		);
		assert.equal(html.match(/<input/g)?.length, 1);
		for (const prop of [
			'type="number"',
			'min="1"',
			'max="120"',
			'aria-invalid="true"',
			">sec<",
		])
			assert.ok(html.includes(prop));
	});

	it("allows the parent to reset password visibility", () => {
		for (const visible of [true, false]) {
			const html = renderToStaticMarkup(
				createElement(PasswordInput, {
					visible,
					onVisibleChange() {},
					showLabel: "Show",
					hideLabel: "Hide",
					autoComplete: "off",
				})
			);
			assert.ok(html.includes(visible ? 'type="text"' : 'type="password"'));
			assert.ok(
				html.includes(visible ? 'aria-label="Hide"' : 'aria-label="Show"')
			);
			assert.ok(html.includes('aria-pressed="' + visible + '"'));
		}
	});

	it("masks passwords by default and never submits from auxiliary controls", () => {
		const html = renderToStaticMarkup(
			createElement(PasswordInput, {
				id: "login",
				autoComplete: "current-password",
				showLabel: "Show",
				hideLabel: "Hide",
			})
		);
		assert.match(html, /type="password"/);
		assert.match(html, /autocomplete="current-password"/i);
		assert.match(html, /<button [^>]*type="button"/);
		assert.match(
			renderToStaticMarkup(createElement(Button, { type: "submit" })),
			/type="submit"/
		);
		const search = renderToStaticMarkup(
			createElement(SearchInput, {
				value: "img",
				onChange() {},
				clear: { label: "Clear", onClear() {} },
			})
		);
		assert.match(search, /aria-label="Clear"/);
		assert.match(search, /type="button"/);
	});
});

describe("dropdown placement in a scrollable dialog", () => {
	const bounds = { top: 100, bottom: 600, left: 100, right: 500 };
	it("opens below when there is room and keeps the right edge inside", () => {
		const { left, up, maxHeight } = dropdownPlacement(
			{ top: 150, bottom: 190, left: 350 },
			bounds,
			250,
			200
		);
		assert.equal(up, false);
		assert.ok(maxHeight >= 200 && 190 + maxHeight < bounds.bottom);
		assert.ok(350 + left + 250 < bounds.right);
	});
	it("opens above near the bottom and caps the list at the available height", () => {
		const { up, maxHeight } = dropdownPlacement(
			{ top: 480, bottom: 520, left: 120 },
			bounds,
			300,
			450
		);
		assert.equal(up, true);
		assert.ok(maxHeight > 200 && 480 - maxHeight > bounds.top);
	});
});
