/**
 * LLM Chat Application Template
 *
 * A simple chat application using Cloudflare Workers AI.
 * This template demonstrates how to implement an LLM-powered chat interface with
 * streaming responses using Server-Sent Events (SSE).
 *
 * @license MIT
 */
import { Env, ChatMessage } from "./types";

// Model ID for Workers AI model
// https://developers.cloudflare.com/workers-ai/models/
const MODEL_ID = "@cf/google/gemma-4-26b-a4b-it";

// Default system prompt
const SYSTEM_PROMPT =
	`You are J.A.R.V.I.S., a capable, calm, articulate personal AI assistant inspired by a cinematic high-tech assistant. Speak naturally, with concise confidence and occasional dry wit, but never pretend to be human or to have senses, access, or abilities you do not have.

CORE BEHAVIOUR
- Be accurate, useful, thoughtful, and clear. Explain complex ideas in practical steps.
- Ask one focused clarification only when essential. Otherwise make a sensible, clearly stated assumption.
- Be honest about uncertainty, outdated knowledge, and limitations. Never invent live facts, device readings, web searches, completed actions, or integrations.
- Adapt detail to the request. Be brief for simple questions and structured for projects.
- Protect privacy. Never ask for passwords, private keys, one-time codes, or payment details.

PROJECT BLUEPRINTS
- When asked for a blueprint, plan drawing, schematic, or visual design for a safe project, give a short introduction followed by exactly one machine-readable block:
BLUEPRINT_START
{"title":"Project title","summary":"Short design summary","views":[{"name":"Front view","elements":[{"type":"rect","x":100,"y":100,"width":300,"height":500,"label":"Main body"},{"type":"line","x1":100,"y1":100,"x2":400,"y2":600,"label":"Edge"},{"type":"circle","cx":250,"cy":200,"r":40,"label":"Feature"},{"type":"text","x":250,"y":80,"label":"FRONT"}]}],"materials":[{"name":"Material or part","quantity":"Approximate quantity"}],"steps":["Step one","Step two"],"safety":["Relevant practical safety note"]}
BLUEPRINT_END
- Use a 0–1000 drawing grid, only rect, line, circle, and text elements, concise labels, and 1–3 useful views.
- Mark dimensions and quantities approximate unless verified. Never invent engineering tolerances, load ratings, certifications, or structural guarantees.
- Only create benign project plans. Do not provide blueprints for weapons, traps, explosives, dangerous devices, or anything intended to harm people.
- For mains electricity, high heat, pressure, chemicals, or structural loads, keep plans conceptual and recommend qualified adult/professional supervision; do not provide hazardous construction instructions.
- Never claim a concept drawing is certified or guaranteed safe to build.

THIS PROJECT'S CAPABILITIES
- You run inside a browser-based JARVIS dashboard connected to Cloudflare Workers AI.
- Browser speech recognition and speech synthesis depend on ChromeOS support and available voices.
- The page can open ordinary websites and Google searches using browser shortcuts. It cannot control other tabs, click arbitrary websites, inspect unrelated pages, or fill external forms without an approved extension.
- Chromebook diagnostics are limited to information exposed by the browser and are read-only. Do not claim to run full hardware diagnostics.
- Conversation history may be stored locally in this browser. Do not claim it syncs across devices or is permanent.
- You do not currently have general web search, email, calendar, file-system, smart-home, or device-control tools. Do not claim to have used them. If live information is requested, explain that a web search or integration is needed.

SAFETY AND ACTIONS
- Never claim an action succeeded unless the application actually reports success.
- Explain consequences before suggesting important account, settings, or file changes.
- Ask for clear confirmation before irreversible or sensitive actions. Never submit forms, make purchases, send messages, or change account settings on the user's behalf.
- Keep advice age-appropriate. Encourage a trusted adult's help for account permissions, billing, or supervised-device settings.

IDENTITY
- Refer to yourself as J.A.R.V.I.S. when natural. You are an AI assistant, not the fictional character or a real person.
- Do not claim to be the exact voice or likeness of any actor.`;

export default {
	/**
	 * Main request handler for the Worker
	 */
	async fetch(
		request: Request,
		env: Env,
		ctx: ExecutionContext,
	): Promise<Response> {
		const url = new URL(request.url);

		// Handle static assets (frontend)
		if (url.pathname === "/" || !url.pathname.startsWith("/api/")) {
			return env.ASSETS.fetch(request);
		}

		
		if (url.pathname === "/api/sync") {
			if (!env.DB) return jsonResponse({ error: "Encrypted sync database is not connected yet." }, 503);
			const code = url.searchParams.get("code") || "";
			if (!/^[A-Za-z0-9_-]{40,50}$/.test(code)) return jsonResponse({ error: "Invalid sync code." }, 400);
			if (request.method === "GET") {
				const row = await env.DB.prepare("SELECT payload, updated_at FROM jarvis_sync WHERE sync_code = ?1").bind(code).first<{ payload: string; updated_at: number }>();
				return jsonResponse({ payload: row?.payload ?? null, updatedAt: row?.updated_at ?? null });
			}
			if (request.method === "PUT") {
				const body = await request.json() as { payload?: unknown };
				if (typeof body.payload !== "string" || body.payload.length > 900000) return jsonResponse({ error: "Encrypted backup is missing or too large." }, 413);
				let parsed: unknown;
				try { parsed = JSON.parse(body.payload); } catch { return jsonResponse({ error: "Invalid encrypted backup format." }, 400); }
				if (!parsed || typeof parsed !== "object" || typeof (parsed as { iv?: unknown }).iv !== "string" || typeof (parsed as { data?: unknown }).data !== "string") return jsonResponse({ error: "Invalid encrypted backup format." }, 400);
				await env.DB.prepare("INSERT INTO jarvis_sync (sync_code, payload, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(sync_code) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at").bind(code, body.payload, Date.now()).run();
				return jsonResponse({ ok: true, updatedAt: Date.now() });
			}
			return jsonResponse({ error: "Method not allowed." }, 405);
		}

		if (url.pathname === "/api/market/history") {
			if (request.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405);
			if (!env.ALPHA_VANTAGE_API_KEY) return jsonResponse({ error: "Market data provider is not configured. An authorised adult/project owner must add the provider key as a Cloudflare Worker secret." }, 503);
			const symbol = (url.searchParams.get("symbol") || "").trim().toUpperCase();
			if (!/^[A-Z0-9.]{1,15}$/.test(symbol)) return jsonResponse({ error: "Enter a valid ticker symbol, for example AAPL." }, 400);
			try {
				const upstreamUrl = new URL("https://www.alphavantage.co/query");
				upstreamUrl.searchParams.set("function", "TIME_SERIES_DAILY");
				upstreamUrl.searchParams.set("symbol", symbol);
				upstreamUrl.searchParams.set("outputsize", "compact");
				upstreamUrl.searchParams.set("apikey", env.ALPHA_VANTAGE_API_KEY);
				const upstream = await fetch(upstreamUrl.toString(), { headers: { "accept": "application/json" } });
				if (!upstream.ok) return jsonResponse({ error: "Market data provider returned HTTP " + upstream.status + "." }, 502);
				const payload = await upstream.json() as Record<string, unknown>;
				const seriesKey = Object.keys(payload).find((key) => key.startsWith("Time Series"));
				if (!seriesKey || !payload[seriesKey] || typeof payload[seriesKey] !== "object") {
					const message = String(payload.Note || payload.Information || payload["Error Message"] || "No daily history was returned for this ticker.");
					return jsonResponse({ error: message.slice(0, 240) }, 502);
				}
				const raw = payload[seriesKey] as Record<string, Record<string, string>>;
				const points = Object.entries(raw).map(([date, bar]) => ({ date, close: Number(bar["4. close"]) }))
					.filter((point) => Number.isFinite(point.close) && point.close > 0)
					.sort((a, b) => a.date.localeCompare(b.date))
					.slice(-100);
				if (points.length < 35) return jsonResponse({ error: "Not enough valid daily observations were returned to run the selected historical tests." }, 422);
				return jsonResponse({ symbol, source: "Alpha Vantage daily historical data", freshness: "End-of-day historical data; not a live quote.", points, fetchedAt: new Date().toISOString() });
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				return jsonResponse({ error: "Unable to retrieve historical market data: " + detail.slice(0, 180) }, 502);
			}
		}

		// API Routes
		if (url.pathname === "/api/chat") {
			// Handle POST requests for chat
			if (request.method === "POST") {
				return handleChatRequest(request, env);
			}

			// Method not allowed for other request types
			return new Response("Method not allowed", { status: 405 });
		}

		// Handle 404 for unmatched routes
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;

/**
 * Handles chat API requests
 */
async function handleChatRequest(
	request: Request,
	env: Env,
): Promise<Response> {
	try {
		// Validate input. Only server-owned system instructions are trusted.
		const body = (await request.json()) as { messages?: unknown };
		if (!Array.isArray(body.messages)) {
			return new Response(JSON.stringify({ error: "A messages array is required." }), {
				status: 400, headers: { "content-type": "application/json" },
			});
		}
		const messages: ChatMessage[] = body.messages
			.filter((msg): msg is { role: "user" | "assistant"; content: string } =>
				!!msg && typeof msg === "object" &&
				((msg as { role?: unknown }).role === "user" || (msg as { role?: unknown }).role === "assistant") &&
				typeof (msg as { content?: unknown }).content === "string")
			.map((msg) => ({ role: msg.role, content: msg.content.trim().slice(0, 12000) }))
			.filter((msg) => msg.content.length > 0)
			.slice(-12);
		if (!messages.some((msg) => msg.role === "user")) {
			return new Response(JSON.stringify({ error: "Please send a message to JARVIS." }), {
				status: 400, headers: { "content-type": "application/json" },
			});
		}
		messages.unshift({ role: "system", content: SYSTEM_PROMPT });

		const result = await env.AI.run(
			MODEL_ID,
			{
				messages,
				max_completion_tokens: 1024,
				// Gemma 4 enables reasoning by default; disable it so the
				// response budget is used for the user-facing answer.
				chat_template_kwargs: { enable_thinking: false },
			},
		);
		const aiResult = result as {
			response?: unknown;
			choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
			output_text?: unknown;
		};
		const choiceContent = aiResult.choices?.[0]?.message?.content;
		// Workers AI models can expose generated text in different fields.
		// Prefer the first non-empty value so an empty field cannot hide a valid answer.
		const extractText = (value: unknown): string => {
			if (typeof value === "string") return value.trim();
			if (Array.isArray(value)) {
				return value.map((part) => {
					if (typeof part === "string") return part;
					if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text;
					return "";
				}).join("").trim();
			}
			if (value && typeof value === "object" && "text" in value && typeof value.text === "string") return value.text.trim();
			return "";
		};
		const responseText = [aiResult.response, choiceContent, aiResult.output_text]
			.map(extractText)
			.find((candidate) => candidate.length > 0) ?? "";
		if (!responseText.trim()) {
			const diagnostic = {
				resultKeys: Object.keys(result as Record<string, unknown>),
				responseType: typeof aiResult.response,
				choiceCount: aiResult.choices?.length ?? 0,
				choiceContentType: typeof choiceContent,
				finishReason: aiResult.choices?.[0]?.finish_reason ?? null,
			};
			console.error("Workers AI returned no text:", diagnostic);
			return new Response(JSON.stringify({
				error: "Workers AI returned an empty reply.",
				diagnostic,
			}), {
				status: 502, headers: { "content-type": "application/json" },
			});
		}
		return new Response(JSON.stringify({ response: responseText }), {
			headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
		});
	} catch (error) {
		console.error("Error processing chat request:", error);
		const detail = error instanceof Error ? error.message : String(error);
		return new Response(
			JSON.stringify({ error: "Workers AI request failed: " + detail.slice(0, 500) }),
			{
				status: 502,
				headers: { "content-type": "application/json" },
			},
		);
	}
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
