import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test, type TestContext } from "node:test";
import type { ToolInfo, ToolExposure } from "@earendil-works/pi-coding-agent";
import {
	applyToolChange, loadToolItems, restoreToolPreferences,
	type ToolHost, type ToolItem,
} from "../tools.ts";

async function fixture(t: TestContext) {
	const root = await fs.mkdtemp(path.join(tmpdir(), "pi-palette-tools-"));
	const agentDir = path.join(root, "agent");
	const cwd = path.join(root, "project");
	await fs.mkdir(agentDir);
	await fs.mkdir(cwd);
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(async () => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		await fs.rm(root, { recursive: true, force: true });
	});
	const preferences = path.join(agentDir, "pi-config-palette-tools.json");
	return {
		root, agentDir, cwd, preferences,
		writePreferences: (value: unknown) => fs.writeFile(preferences, JSON.stringify(value)),
		readPreferences: async () => JSON.parse(await fs.readFile(preferences, "utf8")),
	};
}

function tool(name: string, exposure: ToolExposure = "direct"): ToolInfo {
	return {
		name, description: `Description of ${name}`, parameters: { type: "object" }, exposure,
		sourceInfo: { path: `/extensions/${name}.ts`, source: "local", scope: "user", origin: "top-level" },
	};
}

class Host implements ToolHost {
	calls: string[][] = [];
	onSet?: (names: string[]) => void;
	constructor(public tools = [tool("read"), tool("write"), tool("new_tool")], public active = new Set(["read", "write", "new_tool"])) {}
	getAllTools() { return this.tools; }
	getActiveTools() { return [...this.active]; }
	setActiveTools(names: string[]) {
		this.calls.push([...names]);
		if (this.onSet) return this.onSet(names);
		this.active = new Set(names.filter((name) => this.tools.some((entry) => entry.name === name && entry.exposure !== "hidden")));
	}
}

const unavailableHost: ToolHost = {
	getAllTools() { throw new Error("must not inspect runtime tools"); },
	getActiveTools() { throw new Error("must not inspect active tools"); },
	setActiveTools() { throw new Error("must not mutate runtime tools"); },
};

function choose(items: ToolItem[], name: string, desired?: boolean): ToolItem {
	const item = items.find((entry) => entry.name === name);
	assert.ok(item, `Missing tool ${name}`);
	return { ...item, desired: desired ?? !item.enabled };
}

async function present(file: string): Promise<boolean> {
	try { await fs.access(file); return true; }
	catch { return false; }
}

test("missing and empty preferences never touch the host or import the legacy allowlist", async (t) => {
	const f = await fixture(t);
	await fs.writeFile(path.join(f.agentDir, "tools-config.json"), JSON.stringify({ enabledTools: ["read"] }));
	await restoreToolPreferences(unavailableHost);
	assert.equal(await present(f.preferences), false);
	await f.writePreferences({ version: 1, overrides: {} });
	await restoreToolPreferences(unavailableHost);
});

test("restore merges only explicit available names and retains unknown and hidden preferences", async (t) => {
	const f = await fixture(t);
	const pi = new Host([...new Host().tools, tool("deferred", "deferred"), tool("hidden", "hidden")]);
	const settings = { version: 1, overrides: { write: false, deferred: true, missing: true, hidden: true } };
	await f.writePreferences(settings);
	await restoreToolPreferences(pi);
	assert.deepEqual([...pi.active].sort(), ["deferred", "new_tool", "read"]);
	assert.deepEqual(await f.readPreferences(), settings);
	assert.equal(pi.calls.length, 1);
	await restoreToolPreferences(pi);
	assert.equal(pi.calls.length, 1, "unchanged membership must not trigger another replacement");
	pi.tools.push(tool("missing"));
	await restoreToolPreferences(pi);
	assert.equal(pi.active.has("missing"), true, "unknown preferences survive until registration");
});

test("live inventory shows observed state, not saved preferences, with hidden tools read-only/off", async (t) => {
	const f = await fixture(t);
	const pi = new Host([tool("write"), tool("hidden", "hidden"), tool("read")], new Set(["write", "hidden"]));
	await f.writePreferences({ version: 1, overrides: { read: true, write: false, hidden: true } });
	const items = await loadToolItems(pi);
	assert.deepEqual(items.map((item) => item.name), ["hidden", "read", "write"]);
	assert.equal(items[1].enabled, false);
	assert.equal(items[1].desired, false);
	assert.equal(items[1].savedPreference, true);
	assert.equal(items[2].enabled, true);
	assert.equal(items[2].savedPreference, false);
	assert.equal(items[0].enabled, false);
	assert.equal(items[0].mutable, false);
	assert.equal(items[1].sourcePath, "/extensions/read.ts");
	assert.equal("path" in items[1], false, "tool rows must not impersonate file resources");
	assert.equal(pi.calls.length, 0);
});

test("malformed preferences are never overwritten or applied", async (t) => {
	const f = await fixture(t);
	const pi = new Host();
	const item = choose(await loadToolItems(pi), "write", false);
	const badValues = [null, [], {}, { version: 2, overrides: {} }, { version: 1, overrides: [] },
		{ version: 1, overrides: { write: "false" } }, { version: 1, overrides: { "": true } },
		{ version: 1, overrides: {}, extra: true }];
	for (const value of badValues) {
		await f.writePreferences(value);
		const original = await fs.readFile(f.preferences, "utf8");
		await assert.rejects(restoreToolPreferences(pi), /Invalid tool preferences/);
		await assert.rejects(loadToolItems(pi), /Invalid tool preferences/);
		await assert.rejects(applyToolChange(pi, item), /Invalid tool preferences/);
		assert.equal(await fs.readFile(f.preferences, "utf8"), original);
	}
	await fs.writeFile(f.preferences, "{broken");
	await assert.rejects(applyToolChange(pi, item), /Invalid JSON/);
	assert.equal(await fs.readFile(f.preferences, "utf8"), "{broken");
	assert.equal(pi.calls.length, 0);
	assert.equal(await present(`${f.preferences}.lock`), false);
});

test("live changes persist only the chosen override and preserve latest unrelated runtime choices", async (t) => {
	const f = await fixture(t);
	const pi = new Host();
	const item = choose(await loadToolItems(pi), "write", false);
	await f.writePreferences({ version: 1, overrides: { unknown: false } });
	pi.active.delete("read");
	pi.tools.push(tool("late"));
	pi.active.add("late");
	await applyToolChange(pi, item);
	assert.deepEqual([...pi.active].sort(), ["late", "new_tool"]);
	assert.deepEqual(await f.readPreferences(), { version: 1, overrides: { unknown: false, write: false } });
	await applyToolChange(pi, { ...item, desired: true });
	assert.equal(pi.active.has("write"), true);
	assert.equal(pi.active.has("read"), false);
});

test("live change validates current registration and exposure instead of trusting a stale row", async (t) => {
	const f = await fixture(t);
	const pi = new Host();
	const item = choose(await loadToolItems(pi), "write", false);
	pi.tools = pi.tools.filter((entry) => entry.name !== "write");
	await assert.rejects(applyToolChange(pi, item), /not available.*current runtime/);
	pi.tools.push(tool("write", "hidden"));
	await assert.rejects(applyToolChange(pi, item), /hidden/);
	await assert.rejects(applyToolChange(pi, { ...item, mutable: false }), /cannot be changed/);
	assert.equal(pi.calls.length, 0);
	assert.equal(await present(f.preferences), false);
});

test("deferred and codemode tools can be explicitly activated without changing their exposure", async (t) => {
	const f = await fixture(t);
	const pi = new Host([tool("deferred", "deferred"), tool("script", "codemode"), tool("model", "model-only")], new Set());
	for (const name of ["deferred", "script", "model"]) {
		await applyToolChange(pi, choose(await loadToolItems(pi), name, true));
	}
	assert.equal(pi.active.size, 3);
	await applyToolChange(pi, choose(await loadToolItems(pi), "deferred"), false);
	assert.equal(pi.active.has("deferred"), false);
	assert.equal(pi.getAllTools().find((entry) => entry.name === "deferred")?.exposure, "deferred");
});

test("silent runtime refusal fails clearly and never writes a preference", async (t) => {
	const f = await fixture(t);
	const pi = new Host();
	const item = choose(await loadToolItems(pi), "write", false);
	pi.onSet = () => {};
	await assert.rejects(applyToolChange(pi, item), /Pi did not deactivate tool "write"/);
	assert.equal(await present(f.preferences), false);
	assert.equal(pi.active.has("write"), true);
	await f.writePreferences({ version: 1, overrides: { write: false } });
	await assert.rejects(restoreToolPreferences(pi), /Pi did not restore/);
});

test("runtime errors after a partial mutation roll back only the chosen membership", async (t) => {
	const f = await fixture(t);
	const pi = new Host();
	const item = choose(await loadToolItems(pi), "write", false);
	pi.tools.push(tool("late"));
	let attempts = 0;
	pi.onSet = (names) => {
		pi.active = new Set([...names, "late"]);
		if (attempts++ === 0) throw new Error("runtime failed after mutation");
	};
	await assert.rejects(applyToolChange(pi, item), /runtime failed after mutation/);
	assert.equal(pi.active.has("write"), true);
	assert.equal(pi.active.has("late"), true);
	assert.equal(await present(f.preferences), false);
});

test("failed persistence retains the previous file and rolls back only the chosen runtime membership", async (t) => {
	const f = await fixture(t);
	const pi = new Host();
	const item = choose(await loadToolItems(pi), "write", false);
	await f.writePreferences({ version: 1, overrides: { prior: true } });
	const original = await fs.readFile(f.preferences, "utf8");
	const rename = fs.rename;
	t.mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
		if (String(args[1]).endsWith("pi-config-palette-tools.json")) {
			pi.tools.push(tool("late"));
			pi.active.add("late");
			pi.active.delete("read");
			throw new Error("simulated read-only disk");
		}
		return rename(...args);
	});
	await assert.rejects(applyToolChange(pi, item), /simulated read-only disk/);
	assert.equal(pi.active.has("write"), true);
	assert.equal(pi.active.has("late"), true);
	assert.equal(pi.active.has("read"), false);
	assert.equal(await fs.readFile(f.preferences, "utf8"), original);
	assert.equal(await present(`${f.preferences}.lock`), false);
	assert.ok((await fs.readdir(f.agentDir)).every((name) => !name.endsWith(".tmp")));
});

test("rollback failure is reported rather than silently claiming consistency", async (t) => {
	const f = await fixture(t);
	const pi = new Host();
	const item = choose(await loadToolItems(pi), "write", false);
	t.mock.method(fs, "rename", async () => { throw new Error("disk failed"); });
	let attempts = 0;
	pi.onSet = (names) => {
		if (attempts++ > 0) throw new Error("rollback rejected");
		pi.active = new Set(names);
	};
	await assert.rejects(applyToolChange(pi, item), /disk failed.*restore.*rollback rejected/);
	assert.equal(await present(f.preferences), false);
});

test("concurrent preference transactions preserve every session's sparse updates", async (t) => {
	const f = await fixture(t);
	const hosts = Array.from({ length: 16 }, (_, index) => new Host([tool(`tool_${index}`)], new Set()));
	const items = await Promise.all(hosts.map(async (pi) => choose(await loadToolItems(pi), pi.tools[0].name, true)));
	await Promise.all(hosts.map((pi, index) => applyToolChange(pi, items[index])));
	assert.deepEqual((await f.readPreferences()).overrides, Object.fromEntries(hosts.map((pi) => [pi.tools[0].name, true])));
	assert.ok(hosts.every((pi) => pi.active.has(pi.tools[0].name)));
	assert.equal(await present(`${f.preferences}.lock`), false);
});

test("special object keys are preserved as ordinary tool names without prototype inheritance", async (t) => {
	const f = await fixture(t);
	const pi = new Host([tool("__proto__"), tool("constructor")], new Set());
	const items = await loadToolItems(pi);
	assert.ok(items.every((item) => item.savedPreference === undefined));
	await applyToolChange(pi, choose(items, "__proto__", true));
	const saved = await f.readPreferences();
	assert.deepEqual(Object.keys(saved.overrides), ["__proto__"]);
	pi.active.clear();
	await restoreToolPreferences(pi);
	assert.deepEqual([...pi.active], ["__proto__"]);
});
