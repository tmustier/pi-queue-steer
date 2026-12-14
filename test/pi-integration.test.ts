import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	fauxProvider,
	type FauxProviderHandle,
} from "@earendil-works/pi-ai/compat";
import {
	type AgentSession,
	type AgentSessionEvent,
	createAgentSession,
	DefaultResourceLoader,
	SessionManager,
	SettingsManager,
	type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import queueSteerExtension from "../index.ts";

type CompactionEndEvent = Extract<AgentSessionEvent, { type: "compaction_end" }>;
type AgentStartEvent = Extract<AgentSessionEvent, { type: "agent_start" }>;

interface IntegrationHarness {
	session: AgentSession;
	faux: FauxProviderHandle;
	cleanup(): Promise<void>;
}

function nextCompactionEnd(session: AgentSession): Promise<CompactionEndEvent> {
	return new Promise((resolve) => {
		let unsubscribe: (() => void) | undefined;
		unsubscribe = session.subscribe((event) => {
			if (event.type !== "compaction_end") return;
			unsubscribe?.();
			resolve(event);
		});
	});
}

function nextAgentStart(session: AgentSession): Promise<AgentStartEvent> {
	return new Promise((resolve) => {
		let unsubscribe: (() => void) | undefined;
		unsubscribe = session.subscribe((event) => {
			if (event.type !== "agent_start") return;
			unsubscribe?.();
			resolve(event);
		});
	});
}

function nextAgentRun(session: AgentSession): Promise<void> {
	return new Promise((resolve) => {
		let started = false;
		let unsubscribe: (() => void) | undefined;
		unsubscribe = session.subscribe((event) => {
			if (event.type === "agent_start") {
				started = true;
				return;
			}
			if (event.type !== "agent_settled" || !started) return;
			unsubscribe?.();
			resolve();
		});
	});
}

function nextAgentRunForUser(session: AgentSession, expected: string): Promise<void> {
	return new Promise((resolve) => {
		let matched = false;
		let unsubscribe: (() => void) | undefined;
		unsubscribe = session.subscribe((event) => {
			if (event.type === "message_start" && event.message.role === "user") {
				const text = typeof event.message.content === "string"
					? event.message.content
					: event.message.content
						.filter((part) => part.type === "text")
						.map((part) => part.text)
						.join("\n");
				if (text === expected) matched = true;
				return;
			}
			if (event.type !== "agent_settled" || !matched) return;
			unsubscribe?.();
			resolve();
		});
	});
}

async function within<T>(promise: Promise<T>, detail: () => string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error(`Timed out: ${detail()}`)), 2_000);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function userTexts(session: AgentSession): string[] {
	return session.messages
		.filter((message) => message.role === "user")
		.map((message) => {
			if (typeof message.content === "string") return message.content;
			return message.content
				.filter((part) => part.type === "text")
				.map((part) => part.text)
				.join("\n");
		});
}

async function createIntegrationHarness(options: {
	compactionEnabled?: boolean;
	contextWindow?: number;
	maxTokens?: number;
	extraExtensions?: ExtensionFactory[];
	retryEnabled?: boolean;
	reserveTokens?: number;
	tools?: string[];
} = {}): Promise<IntegrationHarness> {
	const cwd = mkdtempSync(join(tmpdir(), "pi-queue-integration-"));
	const agentDir = join(cwd, "agent");
	mkdirSync(agentDir, { recursive: true });
	const faux = fauxProvider({
		models: [{
			id: "queue-integration",
			contextWindow: options.contextWindow ?? 100_000,
			maxTokens: options.maxTokens ?? 1_000,
		}],
	});
	const model = faux.getModel();
	const settingsManager = SettingsManager.inMemory({
		compaction: { enabled: options.compactionEnabled ?? true, keepRecentTokens: 1, reserveTokens: options.reserveTokens ?? 0 },
		retry: options.retryEnabled
			? { enabled: true, maxRetries: 2, baseDelayMs: 1 }
			: { enabled: false },
	});
	const sessionManager = SessionManager.inMemory(cwd);
	const providerExtension: ExtensionFactory = (pi) => {
		pi.registerProvider(model.provider, {
			name: "Faux integration provider",
			baseUrl: model.baseUrl,
			apiKey: "integration-test-key",
			api: model.api,
			streamSimple: faux.provider.streamSimple,
			models: [{
				id: model.id,
				name: model.name,
				api: model.api,
				reasoning: model.reasoning,
				input: model.input,
				cost: model.cost,
				contextWindow: model.contextWindow,
				maxTokens: model.maxTokens,
			}],
		});
	};
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		extensionFactories: [providerExtension, queueSteerExtension, ...(options.extraExtensions ?? [])],
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		model,
		settingsManager,
		sessionManager,
		resourceLoader,
		tools: options.tools,
		noTools: options.tools ? undefined : "all",
	});
	await session.bindExtensions({ mode: "tui" });
	return {
		session,
		faux,
		async cleanup() {
			// Let the extension's public-API editor recomposition timer settle
			// before invalidating its session context.
			await new Promise((resolve) => setTimeout(resolve, 5));
			session.dispose();
			rmSync(cwd, { recursive: true, force: true });
		},
	};
}

function gatedResponse(
	content: Parameters<typeof fauxAssistantMessage>[0],
	options?: Parameters<typeof fauxAssistantMessage>[1],
): {
	step: () => Promise<ReturnType<typeof fauxAssistantMessage>>;
	release(): void;
} {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	return {
		step: async () => {
			await gate;
			return fauxAssistantMessage(content, options);
		},
		release,
	};
}

async function seedSession(harness: IntegrationHarness): Promise<void> {
	harness.faux.setResponses([
		fauxAssistantMessage("seed response one"),
		fauxAssistantMessage("seed response two"),
	]);
	await harness.session.prompt("seed one");
	await harness.session.prompt("seed two");
}

test("real AgentSession runs a queued manual compaction before the following row", async () => {
	const harness = await createIntegrationHarness();
	try {
		await seedSession(harness);
		const active = gatedResponse("active response");
		harness.faux.setResponses([
			active.step,
			fauxAssistantMessage("manual summary"),
			fauxAssistantMessage("manual split-turn summary"),
			fauxAssistantMessage("response after compaction"),
		]);
		const activeStarted = nextAgentStart(harness.session);
		const activePrompt = harness.session.prompt("active prompt");
		await within(activeStarted, () => "manual compaction agent did not start");
		await harness.session.prompt("/compact preserve integration evidence", { streamingBehavior: "followUp" });
		await harness.session.prompt("after manual compaction", { streamingBehavior: "followUp" });
		const compactionEnded = nextCompactionEnd(harness.session);
		const resumed = nextAgentRun(harness.session);
		active.release();
		await activePrompt;

		const compaction = await within(compactionEnded, () => "manual compaction did not finish");
		assert.equal(compaction.reason, "manual");
		assert.equal(compaction.result?.summary.includes("manual summary"), true);
		await within(resumed, () => "post-compaction row did not run");
		assert.equal(userTexts(harness.session).at(-1), "after manual compaction");
		assert.equal(userTexts(harness.session).filter((text) => text === "after manual compaction").length, 1);
		assert.equal(harness.session.getLastAssistantText(), "response after compaction");
		assert.equal(harness.session.sessionManager.getEntries().filter((entry) => entry.type === "compaction").length, 1);
	} finally {
		await harness.cleanup();
	}
});

test("real failed manual compaction releases the following row without adding a compaction entry", async () => {
	const harness = await createIntegrationHarness();
	try {
		await seedSession(harness);
		const active = gatedResponse("active response");
		harness.faux.setResponses([
			active.step,
			() => {
				throw new Error("synthetic summary failure");
			},
			fauxAssistantMessage("response after failed compaction"),
		]);
		const activeStarted = nextAgentStart(harness.session);
		const activePrompt = harness.session.prompt("active before failure");
		await within(activeStarted, () => "failed-compaction agent did not start");
		await harness.session.prompt("/compact", { streamingBehavior: "followUp" });
		await harness.session.prompt("after failed compaction", { streamingBehavior: "followUp" });
		const compactionEnded = nextCompactionEnd(harness.session);
		const resumed = nextAgentRun(harness.session);
		active.release();
		await activePrompt;

		const compaction = await within(compactionEnded, () => "failed compaction did not finish");
		assert.equal(compaction.reason, "manual");
		assert.match(compaction.errorMessage ?? "", /synthetic summary failure/);
		await within(resumed, () => "row after failed compaction did not run");
		assert.equal(userTexts(harness.session).filter((text) => text === "after failed compaction").length, 1);
		assert.equal(harness.session.getLastAssistantText(), "response after failed compaction");
		assert.equal(harness.session.sessionManager.getEntries().some((entry) => entry.type === "compaction"), false);
	} finally {
		await harness.cleanup();
	}
});

test("real retry finishes before the extension releases its queued follow-up", async () => {
	const harness = await createIntegrationHarness({ retryEnabled: true });
	try {
		const trace: string[] = [];
		harness.session.subscribe((event) => trace.push(event.type));
		const failed = gatedResponse("", {
			stopReason: "error",
			errorMessage: "rate limit exceeded",
		});
		harness.faux.setResponses([
			failed.step,
			fauxAssistantMessage("retry succeeded"),
			fauxAssistantMessage("queued follow-up succeeded"),
		]);
		const started = nextAgentStart(harness.session);
		const prompt = harness.session.prompt("retry original");
		await within(started, () => trace.join(", "));
		await harness.session.prompt("after retry", { streamingBehavior: "followUp" });
		failed.release();
		await within(prompt, () => trace.join(", "));

		assert.ok(trace.includes("auto_retry_start"));
		assert.ok(trace.includes("auto_retry_end"));
		assert.equal(userTexts(harness.session).filter((text) => text === "after retry").length, 1);
		assert.equal(harness.session.getLastAssistantText(), "queued follow-up succeeded");
	} finally {
		await harness.cleanup();
	}
});

test("another extension's follow-up joins the visible queue and is delivered once", async () => {
	let sender: Parameters<ExtensionFactory>[0] | undefined;
	const senderExtension: ExtensionFactory = (pi) => {
		sender = pi;
	};
	const harness = await createIntegrationHarness({ extraExtensions: [senderExtension] });
	try {
		const active = gatedResponse("active response");
		harness.faux.setResponses([active.step, fauxAssistantMessage("follow-up response")]);
		const started = nextAgentStart(harness.session);
		const prompt = harness.session.prompt("active prompt");
		await within(started, () => "active run did not start");

		const finished = nextAgentRunForUser(harness.session, "note from another extension");
		sender!.sendUserMessage("note from another extension", { deliverAs: "followUp" });
		await new Promise((resolve) => setTimeout(resolve, 5));
		// Pi's native follow-up list stays empty: the row is in queue-steer's lane.
		assert.deepEqual(harness.session.getFollowUpMessages(), []);
		const beforeRelease = userTexts(harness.session);

		active.release();
		await prompt;
		await within(finished, () => userTexts(harness.session).join(" | "));
		assert.deepEqual(userTexts(harness.session), ["active prompt", "note from another extension"]);
		assert.equal(harness.session.getLastAssistantText(), "follow-up response");
		assert.deepEqual(beforeRelease, ["active prompt"]);
	} finally {
		await harness.cleanup();
	}
});

test("Pi 0.87 finishes settled handlers before starting queue-steer's requested run", async () => {
	const trace: string[] = [];
	let enterFirstSettled: (() => void) | undefined;
	let releaseFirstSettled: (() => void) | undefined;
	const firstSettledEntered = new Promise<void>((resolve) => {
		enterFirstSettled = resolve;
	});
	const firstSettledGate = new Promise<void>((resolve) => {
		releaseFirstSettled = resolve;
	});
	let first = true;
	const observer: ExtensionFactory = (pi) => {
		pi.on("agent_settled", async () => {
			trace.push("settled:start");
			if (first) {
				first = false;
				enterFirstSettled?.();
				await firstSettledGate;
			}
			trace.push("settled:end");
		});
	};
	const harness = await createIntegrationHarness({
		compactionEnabled: false,
		extraExtensions: [observer],
	});
	harness.session.subscribe((event) => {
		if (event.type === "agent_start") trace.push("start");
	});
	const active = gatedResponse("full-length response", { stopReason: "length" });
	harness.faux.setResponses([active.step, fauxAssistantMessage("queued response")]);
	const activeStarted = nextAgentStart(harness.session);
	const prompt = harness.session.prompt("active prompt");
	try {
		await within(activeStarted, () => trace.join(", "));
		await harness.session.prompt("queued after length stop", { streamingBehavior: "followUp" });
		active.release();
		await within(firstSettledEntered, () => trace.join(", "));
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(trace, ["start", "settled:start"]);

		releaseFirstSettled?.();
		await within(prompt, () => trace.join(", "));
		assert.deepEqual(trace, [
			"start",
			"settled:start",
			"settled:end",
			"start",
			"settled:start",
			"settled:end",
		]);
	} finally {
		active.release();
		releaseFirstSettled?.();
		await prompt.catch(() => undefined);
		await harness.cleanup();
	}
});

for (const outcome of ["success", "failure", "cancelled"] as const) {
	test(`steering reaches the continuing tool run after threshold compaction ${outcome}`, async () => {
		let enterResumed!: () => void;
		const resumedEntered = new Promise<void>((resolve) => { enterResumed = resolve; });
		const resumed = gatedResponse(
			[fauxToolCall("bash", { command: "printf resumed-tool", timeout: 5 })],
			{ stopReason: "toolUse" },
		);
		const summaryExtension: ExtensionFactory = (pi) => {
			let first = true;
			pi.on("session_before_compact", (event) => {
				if (outcome === "cancelled") return { cancel: true };
				if (outcome === "failure" && first) {
					first = false;
					return;
				}
				return {
					compaction: {
						summary: "short integration summary",
						firstKeptEntryId: event.preparation.firstKeptEntryId,
						tokensBefore: event.preparation.tokensBefore,
					},
				};
			});
		};
		const harness = await createIntegrationHarness({
			contextWindow: 100_000,
			// agent-default (not a user rule): 2026-10-01, small test threshold.
			reserveTokens: 99_000,
			tools: ["bash"],
			extraExtensions: [summaryExtension],
		});
		const trace: string[] = [];
		harness.session.subscribe((event) => {
			trace.push(event.type);
		});
		harness.faux.setResponses([
			fauxAssistantMessage([fauxToolCall("bash", { command: "printf initial-tool", timeout: 5 })], { stopReason: "toolUse" }),
			...(outcome === "failure" ? [() => { throw new Error("threshold summary failed"); }] : []),
			() => {
				enterResumed();
				return resumed.step();
			},
			() => {
				assert.equal(userTexts(harness.session).at(-1), "steer after threshold");
				assert.equal(trace.includes("agent_end"), false);
				return fauxAssistantMessage("steering handled inside original run");
			},
		]);
		const compactionEnded = nextCompactionEnd(harness.session);
		const prompt = harness.session.prompt("initial context ".repeat(1_000));
		try {
			await within(resumedEntered, () => trace.join(", "));
			const compaction = await within(compactionEnded, () => trace.join(", "));
			assert.equal(compaction.reason, "threshold");
			assert.equal(compaction.aborted, outcome === "cancelled");
			if (outcome === "failure") assert.match(compaction.errorMessage ?? "", /threshold summary failed/);
			assert.equal(!!compaction.result, outcome === "success");
			assert.equal(trace.includes("agent_settled"), false);
			await harness.session.prompt("steer after threshold", { streamingBehavior: "steer" });
			resumed.release();
			await within(prompt, () => trace.join(", "));
			assert.equal(userTexts(harness.session).filter((text) => text === "steer after threshold").length, 1);
			assert.equal(harness.session.getLastAssistantText(), "steering handled inside original run");
			assert.equal(trace.filter((type) => type === "agent_start").length, 1);
		} finally {
			resumed.release();
			await prompt.catch(() => undefined);
			await harness.cleanup();
		}
	});
}

test("real public prompt path triggers overflow compaction and preserves a queued follow-up", async () => {
	const summaryExtension: ExtensionFactory = (pi) => {
		pi.on("session_before_compact", (event) => {
			if (event.reason !== "overflow") return;
			return {
				compaction: {
					summary: "overflow integration summary",
					firstKeptEntryId: event.preparation.firstKeptEntryId,
					tokensBefore: event.preparation.tokensBefore,
					details: { source: "integration-test" },
				},
			};
		});
	};
	const harness = await createIntegrationHarness({
		contextWindow: 1_000,
		maxTokens: 100,
		extraExtensions: [summaryExtension],
	});
	try {
		const trace: string[] = [];
		harness.session.subscribe((event) => {
			if (event.type === "message_end" && event.message.role === "assistant") {
				trace.push(`${event.type}:${event.message.stopReason}:${event.message.errorMessage ?? ""}`);
				return;
			}
			trace.push(event.type);
		});
		// Pi compacts an oversized prompt before sending it, so the overflow comes
		// from the provider, as a "prompt is too long" error, which Pi retries.
		const active = gatedResponse("", {
			stopReason: "error",
			errorMessage: "prompt is too long: 1200 tokens > 1000 maximum",
		});
		harness.faux.setResponses([
			active.step,
			fauxAssistantMessage("retried after compaction"),
			fauxAssistantMessage("completed queued follow-up"),
		]);
		const activeStarted = nextAgentStart(harness.session);
		const compactionEnded = nextCompactionEnd(harness.session);
		const prompt = harness.session.prompt("overflowing prompt");
		await within(activeStarted, () => trace.join(", "));
		await harness.session.prompt("queued across overflow", { streamingBehavior: "followUp" });
		const queuedRun = nextAgentRunForUser(harness.session, "queued across overflow");
		active.release();
		await within(prompt, () => trace.join(", "));

		const compaction = await within(compactionEnded, () => trace.join(", "));
		await within(queuedRun, () => trace.join(", "));
		assert.equal(compaction.reason, "overflow");
		assert.equal(compaction.willRetry, true);
		assert.equal(compaction.result?.summary, "overflow integration summary");
		assert.equal(userTexts(harness.session).filter((text) => text === "queued across overflow").length, 1);
		assert.equal(harness.faux.state.callCount, 3);
		assert.deepEqual(userTexts(harness.session).slice(-1), ["queued across overflow"]);
		assert.equal(harness.session.getLastAssistantText(), "completed queued follow-up");
	} finally {
		await harness.cleanup();
	}
});
