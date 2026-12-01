import { promises as fs } from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export async function loadPresentation(): Promise<"popup" | "inline"> {
	const file = path.join(getAgentDir(), "pi-config-palette.json");
	let text: string;
	try {
		text = await fs.readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "inline";
		throw error;
	}

	const settings: unknown = JSON.parse(text);
	if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
		throw new Error("Expected a settings object");
	}
	const { presentation } = settings as { presentation?: unknown };
	if (presentation === undefined || presentation === "inline") return "inline";
	if (presentation === "popup") return "popup";
	throw new Error('Expected "presentation" to be "popup" or "inline"');
}
