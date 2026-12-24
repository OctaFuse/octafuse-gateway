"use client";

import { JsonViewer } from "@/components/json-viewer";
import { useId, useMemo } from "react";
import { useTranslations } from "next-intl";
import { formatProviderEndpointsPreview } from "../provider-utils";
import type { ProviderFormData } from "../types";

export function ProviderEndpointsJsonPreview({
	form,
}: {
	form: ProviderFormData;
}) {
	const t = useTranslations("providers.modal");
	const hintId = useId();
	const json = useMemo(() => formatProviderEndpointsPreview(form), [form]);

	return (
		<JsonViewer
			value={json}
			pretty={false}
			tone="surface"
			copyable
			label={t("jsonConfigTitle")}
			describedBy={hintId}
			className="flex min-h-0 flex-1 flex-col rounded-xl"
			codeClassName="min-h-0 flex-1 p-4"
			headerLabel={
				<div className="py-1">
					<h3 className="text-sm font-medium text-gray-800">
						{t("jsonConfigTitle")}
					</h3>
					<p id={hintId} className="mt-1 text-xs font-normal leading-5 text-gray-500">
						{t("jsonConfigHint")}
					</p>
				</div>
			}
		/>
	);
}
