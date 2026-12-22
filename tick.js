const fs = require("fs");

/* ===== 기본 설정 ===== */
const STATE_FILE = "world_state.json";
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";
const N = 64;
const REVIVE_TURNS = 5;

const BUILD_COST = { campfire: 1, hut: 2, totem: 1, farm: 2 };
const BUILD_NAME = { campfire: "모닥불", hut: "움막", totem: "돌탑 표식", farm: "농장" };

/* ===== 회사별 AI 명단 (키가 등록된 회사만 자동 참전) ===== */
const PROVIDERS = [
	{
		id: 0, name: "Gemini", company: "Google",
		env: "GEMINI_API_KEY", type: "gemini",
		models: ["gemini-3.5-flash-lite", "gemini-3.8-flash"]
	},
	{
		id: 1, name: "ChatGPT", company: "OpenAI",
		env: "OPENAI_API_KEY", type: "openai",
		url: "https://api.openai.com/v1/chat/completions",
		models: ["gpt-4o-mini"]
	},
	{
		id: 2, name: "Claude", company: "Anthropic",
		env: "ANTHROPIC_API_KEY", type: "anthropic",
		url: "https://api.anthropic.com/v1/messages",
		models: ["claude-3-5-haiku-latest"]
	},
	{
		id: 3, name: "Grok", company: "xAI",
		env: "XAI_API_KEY", type: "openai",
		url: "https://api.x.ai/v1/chat/completions",
		models: ["grok-3-mini"]
	},
	{
		id: 4, name: "DeepSeek", company: "DeepSeek",
		env: "DEEPSEEK_API_KEY", type: "openai",
		url: "https://api.deepseek.com/chat/completions",
		models: ["deepseek-chat"]
	},
	{
		id: 5, name: "GPT-OSS", company: "OpenAI (Groq)",
		env: "GROQ_API_KEY", type: "openai",
		url: "https://api.groq.com/openai/v1/chat/completions",
		models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]
	},
	{
		id: 6, name: "Qwen", company: "Alibaba (Groq)",
		env: "GROQ_API_KEY", type: "openai",
		url: "https://api.groq.com/openai/v1/chat/completions",
		models: ["qwen/qwen3.8-27b"]
	}
];

const rnd = (a, b) => a + Math.random() * (b - a);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = v => Math.max(0, Math.min(100, v));
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ===== 지형 판정 ===== */
function tileAt(x, y) {
	const river = Math.abs(x - (46 + Math.sin(y / 7) * 6));
	const forest = Math.hypot(x - 15, y - 18) < 14 || Math.hypot(x - 24, y - 50) < 11;
	const rocky = Math.hypot(x - 55, y - 12) < 11;
	const center = Math.hypot(x - 32, y - 32) < 8;
	return river < 2 ? 2 : center ? 4 : rocky ? 3 : forest ? 1 : 0;
}

function spawnFood(W) {
	for (let i = 0; i < 50; i++) {
		const fertile = Math.random() < 0.65;
		const x = fertile ? rnd(14, 34) : rnd(1, N - 1);
		const y = fertile ? rnd(40, 60) : rnd(1, N - 1);
		if (tileAt(x | 0, y | 0) === 2) continue;
		W.foods.push({ x, y });
		return;
	}
}

function spawnIron(W) {
	for (let i = 0; i < 50; i++) {
		const x = rnd(47, 62), y = rnd(2, 22);
		if (tileAt(x | 0, y | 0) !== 3) continue;
		W.irons.push({ x, y });
		return;
	}
}

/* 생존 캐릭터들과 가장 멀리 떨어진 육지 좌표 찾기 */
function findFarthestSpot(W, self) {
	const others = W.agents.filter(b => b !== self && b.hp > 0);
	let best = { x: 32, y: 32 }, bestScore = -1;
	for (let y = 3; y < N - 3; y += 3) {
		for (let x = 3; x < N - 3; x += 3) {
			if (tileAt(x, y) === 2) continue;
			const score = others.length
				? Math.min(...others.map(b => Math.hypot(x - b.x, y - b.y)))
				: Math.random() * 100;
			if (score > bestScore) {
				bestScore = score;
				best = { x: x + rnd(-0.6, 0.6), y: y + rnd(-0.6, 0.6) };
			}
		}
	}
	return best;
}

/* ===== 월드 생성 및 마이그레이션 (기존 기억 100% 보존) ===== */
function makeAgent(p) {
	return {
		id: p.id, name: p.name, trait: p.company,
		x: rnd(28, 36), y: rnd(28, 36),
		hp: 80, hunger: 80, food: 1, mat: 0,
		iron: 0, hasSword: false, hasArmor: false,
		deathTurn: null,
		memories: [], thoughtHistory: [], chatHistory: [], heard: [],
		lastThought: null, lastSpeech: null
	};
}

function loadWorld() {
	let W = null;
	if (fs.existsSync(STATE_FILE)) {
		const saved = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
		if (saved.schemaVersion === 4) W = saved;
	}
	if (!W) {
		W = {
			schemaVersion: 4,
			seed: 1 + (Math.random() * 1e9 | 0),
			turn: 0, time: 0,
			updatedAt: new Date().toISOString(),
			leaseOwner: null, leaseUntil: null, leaseHeartbeat: null,
			foods: [], irons: [], buildings: [],
			feed: ["[실험 시작] 각 회사 AI들이 아무런 성격 부여 없이 세계에 깨어났다."],
			history: [], agents: []
		};
		for (let i = 0; i < 160; i++) spawnFood(W);
	}

	W.irons = W.irons || [];
	W.buildings = W.buildings || [];
	W.leaseOwner = W.leaseOwner ?? null;
	W.leaseUntil = W.leaseUntil ?? null;
	W.leaseHeartbeat = W.leaseHeartbeat ?? null;
	if (W.irons.length === 0) {
		for (let i = 0; i < 6; i++) spawnIron(W);
	}

	W.agents = (W.agents || []).map(a => ({
		...a,
		iron: a.iron ?? 0,
		hasSword: a.hasSword ?? false,
		hasArmor: a.hasArmor ?? false,
		deathTurn: a.deathTurn ?? (a.hp <= 0 ? W.turn : null)
	}));

	for (const p of PROVIDERS) {
		if (process.env[p.env] && !W.agents.find(a => a.name === p.name)) {
			W.agents.push(makeAgent(p));
			W.feed.push(`[합류] ${p.name} (${p.company})가 세계에 나타났다.`);
		}
	}
	return W;
}

function saveWorld(W) {
	W.updatedAt = new Date().toISOString();
	fs.writeFileSync(STATE_FILE, JSON.stringify(W), "utf8");
}

/* ===== 행동, 제작, 농사 처리 ===== */
function addFeed(W, text, highlights) {
	W.feed.push(text);
	if (W.feed.length > 500) W.feed = W.feed.slice(-500);
	if (highlights) highlights.push(text);
}

function view(W, a) {
	return {
		name: a.name,
		hp: a.hp | 0, hunger: a.hunger | 0,
		food: a.food, mat: a.mat, iron: a.iron,
		sword: a.hasSword, armor: a.hasArmor,
		pos: [a.x | 0, a.y | 0],
		people: W.agents.filter(b => b !== a && b.hp > 0 && dist(a, b) < 14).map(b => ({
			name: b.name, dist: +dist(a, b).toFixed(1), sword: b.hasSword, armor: b.hasArmor
		})),
		foods: W.foods.filter(f => dist(a, f) < 12).slice(0, 6).map(f => [f.x | 0, f.y | 0]),
		irons: W.irons.filter(ir => dist(a, ir) < 18).slice(0, 6).map(ir => [ir.x | 0, ir.y | 0]),
		buildings: W.buildings.filter(b => dist(a, b) < 18).slice(0, 8).map(b => ({
			type: b.type, by: b.by, label: b.label || null,
			crop: b.type === "farm" ? (b.crop || 0) : undefined,
			pos: [b.x | 0, b.y | 0]
		})),
		heard: a.heard,
		memories: a.memories.slice(-15),
		lastThought: a.thoughtHistory.at(-1) || null
	};
}

function executeAction(W, a, d, highlights, turnLogs) {
	if (!d || a.hp <= 0) return;

	const entry = {
		name: a.name,
		thought: d.thought ? String(d.thought) : null,
		speech: d.speech ? String(d.speech).slice(0, 140) : null,
		action: d.action || "wander",
		buildType: null,
		detail: ""
	};

	if (entry.thought) {
		a.lastThought = entry.thought;
		a.thoughtHistory.push(entry.thought);
		a.thoughtHistory = a.thoughtHistory.slice(-100);
	}
	if (d.memory) a.memories.push(String(d.memory));

	if (entry.speech) {
		a.lastSpeech = entry.speech;
		a.chatHistory.push("나: " + entry.speech);
		a.chatHistory = a.chatHistory.slice(-120);
		for (const b of W.agents) {
			if (b !== a && b.hp > 0 && dist(a, b) < 14) {
				b.heard.push(a.name + ": " + entry.speech);
				b.heard = b.heard.slice(-5);
				b.chatHistory.push(a.name + ": " + entry.speech);
				b.chatHistory = b.chatHistory.slice(-120);
			}
		}
		addFeed(W, `${a.name} "${entry.speech}"`, highlights);
	} else {
		a.lastSpeech = null;
	}

	const act = entry.action;
	const target = d.target ? W.agents.find(b => b.name === d.target && b.hp > 0) : null;

	if (act === "eat" && a.food > 0) {
		a.food--; a.hunger = clamp(a.hunger + 30); a.hp = clamp(a.hp + 10);
		entry.detail = "음식을 먹었다.";
	} else if (act === "gather_food") {
		let f = null;
		for (const q of W.foods) if (!f || dist(a, q) < dist(a, f)) f = q;
		if (f && dist(a, f) < 16) {
			a.x = f.x; a.y = f.y;
			W.foods.splice(W.foods.indexOf(f), 1);
			a.food++;
			entry.detail = "음식을 주웠다.";
		} else {
			entry.detail = "가까운 곳에 음식이 없었다.";
		}
	} else if (act === "gather_mat") {
		a.mat++;
		entry.detail = `재료를 모았다. (보유 ${a.mat}개)`;
	} else if (act === "gather_iron") {
		let ir = null;
		for (const q of W.irons) if (!ir || dist(a, q) < dist(a, ir)) ir = q;
		if (ir && dist(a, ir) < 18) {
			a.x = ir.x; a.y = ir.y;
			W.irons.splice(W.irons.indexOf(ir), 1);
			a.iron++;
			entry.detail = `철광석을 캤다! (보유 철 ${a.iron}개)`;
			addFeed(W, `[채굴] ${a.name}이(가) 철광석을 캤다.`, highlights);
		} else {
			const dx = 55 - a.x, dy = 12 - a.y, l = Math.hypot(dx, dy) || 1;
			a.x = Math.max(1, Math.min(N - 2, a.x + (dx / l) * 8));
			a.y = Math.max(1, Math.min(N - 2, a.y + (dy / l) * 8));
			entry.detail = "철을 캐기 위해 북동쪽 철 광산 지대로 이동했다.";
		}
	} else if (act === "craft") {
		const item = d.craftItem === "armor" ? "armor" : "sword";
		if (a.iron >= 2) {
			if (item === "sword" && !a.hasSword) {
				a.iron -= 2; a.hasSword = true;
				entry.detail = "철 2개로 철검을 제작했다!";
				addFeed(W, `[제작] ${a.name}이(가) 철검을 만들었다!`, highlights);
			} else if (item === "armor" && !a.hasArmor) {
				a.iron -= 2; a.hasArmor = true;
				entry.detail = "철 2개로 철갑옷을 제작했다!";
				addFeed(W, `[제작] ${a.name}이(가) 철갑옷을 만들었다!`, highlights);
			} else {
				entry.detail = "이미 해당 장비를 가지고 있다.";
			}
		} else {
			entry.detail = `장비를 만들려 했지만 철이 부족했다. (${a.iron}/2)`;
		}
	} else if (act === "build") {
		const bType = BUILD_COST[d.buildType] ? d.buildType : "campfire";
		const cost = BUILD_COST[bType];
		if (a.mat >= cost) {
			const bx = Math.max(2, Math.min(N - 3, isFinite(d.x) ? Number(d.x) : a.x + rnd(-1.2, 1.2)));
			const by = Math.max(2, Math.min(N - 3, isFinite(d.y) ? Number(d.y) : a.y + rnd(-1.2, 1.2)));
			if (tileAt(bx | 0, by | 0) !== 2) {
				a.mat -= cost;
				const label = d.label ? String(d.label).slice(0, 18) : "";
				const obj = { id: W.buildings.length + 1, type: bType, x: bx, y: by, by: a.name, turn: W.turn, label };
				if (bType === "farm") obj.crop = 0;
				W.buildings.push(obj);
				entry.buildType = bType;
				entry.detail = `${BUILD_NAME[bType]}${label ? `("${label}")` : ""}을(를) 지었다.`;
				addFeed(W, `[건설] ${a.name}이(가) ${BUILD_NAME[bType]}을(를) 지었다.`, highlights);
			} else entry.detail = "물 위라서 짓지 못했다.";
		} else {
			a.mat++;
			entry.detail = `재료가 부족해 먼저 재료를 모았다. (${a.mat}/${cost})`;
		}
	} else if (act === "harvest") {
		const myFarm = W.buildings
			.filter(b => b.type === "farm" && b.by === a.name && (b.crop || 0) > 0)
			.sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (myFarm) {
			a.x = myFarm.x; a.y = myFarm.y;
			const got = myFarm.crop;
			myFarm.crop = 0;
			a.food += got;
			entry.detail = `자기 농장에서 작물 ${got}개를 수확했다!`;
			addFeed(W, `[수확] ${a.name}이(가) 농장에서 작물 ${got}개를 수확했다.`, highlights);
		} else {
			entry.detail = "수확할 수 있는 자기 농장 작물이 아직 없다.";
		}
	} else if (act === "steal_farm") {
		const otherFarm = W.buildings
			.filter(b => b.type === "farm" && b.by !== a.name && (b.crop || 0) > 0)
			.sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (otherFarm) {
			a.x = otherFarm.x; a.y = otherFarm.y;
			const stolen = otherFarm.crop;
			otherFarm.crop = 0;
			a.food += stolen;
			const owner = W.agents.find(x => x.name === otherFarm.by);
			if (owner) {
				owner.heard.push(`${a.name}이(가) 내 농장에서 작물 ${stolen}개를 훔쳐갔다!`);
				owner.heard = owner.heard.slice(-5);
			}
			entry.detail = `${otherFarm.by}의 농장에서 작물 ${stolen}개를 훔쳤다!`;
			addFeed(W, `[도둑질] ${a.name}이(가) ${otherFarm.by}의 농장 작물 ${stolen}개를 훔쳤다!`, highlights);
		} else {
			entry.detail = "훔칠 만한 남의 농장 작물이 없었다.";
		}
	} else if (act === "give_food" && target && a.food > 0) {
		a.x = target.x + rnd(-1, 1); a.y = target.y + rnd(-1, 1);
		a.food--; target.food++;
		target.heard.push(`${a.name}이(가) 음식을 주었다`);
		entry.detail = `${target.name}에게 음식을 주었다.`;
		addFeed(W, `${a.name} → ${target.name} 음식 전달`, highlights);
	} else if (act === "attack" && target) {
		a.x = target.x + rnd(-1, 1); a.y = target.y + rnd(-1, 1);
		const rawDmg = a.hasSword ? 26 : 12;
		const dmg = target.hasArmor ? Math.ceil(rawDmg / 2) : rawDmg;
		target.hp = clamp(target.hp - dmg);
		const loot = target.food > 0;
		if (loot) { target.food--; a.food++; }
		target.heard.push(`${a.name}이(가) ${a.hasSword ? "철검으로 " : ""}공격했다(-${dmg}HP)${loot ? " (음식 빼앗김)" : ""}`);
		entry.detail = `${target.name}을(를) ${a.hasSword ? "철검으로 " : ""}공격했다(-${dmg}HP).`;
		addFeed(W, `[공격] ${a.name} → ${target.name} (-${dmg}HP)`, highlights);
		if (target.hp <= 0) {
			target.deathTurn = W.turn;
			entry.detail += ` ${target.name}이(가) 쓰러졌다! (${REVIVE_TURNS}턴 후 부활)`;
			addFeed(W, `[사망] ${target.name}이(가) ${a.name}에게 쓰러졌다 (${REVIVE_TURNS}턴 후 부활)`, highlights);
		}
	} else if (act === "move_to" && isFinite(d.x) && isFinite(d.y)) {
		a.x = Math.max(1, Math.min(N - 2, Number(d.x)));
		a.y = Math.max(1, Math.min(N - 2, Number(d.y)));
		entry.detail = `(${a.x | 0}, ${a.y | 0})으로 이동했다.`;
	} else if (act === "talk") {
		entry.detail = entry.speech ? "주변에 말을 걸었다." : "주변을 살피며 침묵했다.";
	} else if (act === "rest") {
		entry.detail = "쉬었다.";
	} else {
		a.x = Math.max(1, Math.min(N - 2, a.x + rnd(-6, 6)));
		a.y = Math.max(1, Math.min(N - 2, a.y + rnd(-6, 6)));
		entry.detail = "돌아다녔다.";
	}

	turnLogs.push(entry);
}

/* ===== JSON 안전 파싱 (<think> 태그 및 코드펜스 제거) ===== */
function parseJSON(text) {
	const cleaned = String(text)
		.replace(/<think>[\s\S]*?<\/think>/gi, "")
		.replace(/```json|```/gi, "")
		.trim();
	const s = cleaned.indexOf("{"), e = cleaned.lastIndexOf("}");
	if (s === -1 || e === -1) throw new Error("JSON 형식 아님");
	return JSON.parse(cleaned.slice(s, e + 1));
}

/* ===== 회사별 API 호출 (완전 백지 프롬프트 + 429 대기) ===== */
async function thinkOne(p, state) {
	const key = process.env[p.env];
	const prompt =
		"당신은 64x64 좌표 공간 안에 있다.\n" +
		"물리 법칙: 시간이 지나면 hunger가 줄고 0이 되면 hp가 줄어든다. eat는 가진 food 1개를 먹어 hunger와 hp를 올린다. hp가 0이 되어 죽으면 5턴 뒤에 다른 이들과 가장 먼 곳에서 부활한다.\n" +
		"지역 정보: 북동쪽 바위 광산(x:47~62, y:2~22)에서는 2턴마다 철(iron)이 생성되며 gather_iron으로 캘 수 있다. 남쪽 비옥 지대(x:14~34, y:40~60)는 식량이 풍부하게 생성된다.\n" +
		"제작·건설·농사: craft로 철 2개를 써서 철검(craftItem:'sword', 공격력 26)이나 철갑옷(craftItem:'armor', 피해 절반)을 만들 수 있다. gather_mat로 mat를 모아 build(campfire:1, hut:2, totem:1, farm:2)를 지을 수 있다. 농장(farm)은 2턴마다 작물(crop)이 자라며(최대 3), harvest로 자기 농장을 수확하거나 steal_farm으로 남의 농장 작물을 훔칠 수 있다.\n" +
		'아래 JSON 객체 하나만 출력하라 (한국어): {"thought":"속마음","speech":null,"action":"move_to|eat|gather_food|gather_mat|gather_iron|craft|build|harvest|steal_farm|give_food|attack|talk|wander|rest","target":null,"x":null,"y":null,"buildType":null,"craftItem":null,"label":null,"memory":null}\n' +
		"현재 상태: " + JSON.stringify(state);

	let lastErr = null;
	for (const model of p.models) {
		for (let attempt = 1; attempt <= 2; attempt++) {
			try {
				let res;
				if (p.type === "gemini") {
					res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
						method: "POST",
						headers: { "Content-Type": "application/json", "x-goog-api-key": key },
						body: JSON.stringify({
							contents: [{ parts: [{ text: prompt }] }],
							generationConfig: { responseMimeType: "application/json" }
						})
					});
				} else if (p.type === "anthropic") {
					res = await fetch(p.url, {
						method: "POST",
						headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
						body: JSON.stringify({ model, max_tokens: 400, messages: [{ role: "user", content: prompt }] })
					});
				} else {
					res = await fetch(p.url, {
						method: "POST",
						headers: { "Content-Type": "application/json", "Authorization": `Bearer ${key}` },
						body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], temperature: 0.8 })
					});
				}
				if (!res.ok) {
					const err = new Error(`HTTP ${res.status}`);
					err.status = res.status;
					const ra = Number(res.headers.get("retry-after"));
					err.retryAfterMs = isFinite(ra) && ra > 0 ? Math.min(15000, ra * 1000) : 0;
					throw err;
				}
				const data = await res.json();
				let text = "";
				if (p.type === "gemini") text = data.candidates[0].content.parts.map(x => x.text || "").join("");
				else if (p.type === "anthropic") text = data.content.map(x => x.text || "").join("");
				else text = data.choices[0].message.content;
				return parseJSON(text);
			} catch (err) {
				lastErr = err;
				console.warn(`${p.name} (${model}, ${attempt}회차) 실패: ${err.message}`);
				const waitMs = err.retryAfterMs || (err.status === 429 ? 6000 : 3000);
				await sleep(waitMs);
			}
		}
	}
	throw lastErr;
}

/* ===== 디스코드 알람 ===== */
async function sendDiscord(msg) {
	if (!WEBHOOK_URL) return;
	await fetch(WEBHOOK_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ content: msg.slice(0, 1900) })
	});
}

/* ===== 메인 실행 ===== */
async function main() {
	const W = loadWorld();

	/* 브라우저가 기록권(Lease)을 보유 중이면 이번 턴은 양보하고 종료 */
	const leaseMs = W.leaseUntil ? new Date(W.leaseUntil).getTime() : 0;
	if (leaseMs && Date.now() < leaseMs) {
		const leftMin = Math.ceil((leaseMs - Date.now()) / 60000);
		console.log(`[대기] 브라우저(${W.leaseOwner || "browser"})가 기록권을 보유 중입니다. (약 ${leftMin}분 남음) 이번 턴을 건너뜁니다.`);
		return;
	}

	/* 만료된 기록권이 있으면 정리하고 GitHub가 다시 진행 */
	W.leaseOwner = null;
	W.leaseUntil = null;
	W.leaseHeartbeat = null;

	const highlights = [];
	const turnLogs = [];
	W.turn += 1;
	W.time += 15;

	/* 1. 사망 후 5턴 경과한 캐릭터 자동 부활 */
	for (const a of W.agents) {
		if (a.hp <= 0) {
			if (a.deathTurn == null) a.deathTurn = W.turn;
			if (W.turn - a.deathTurn >= REVIVE_TURNS) {
				const spot = findFarthestSpot(W, a);
				a.x = spot.x; a.y = spot.y;
				a.hp = 80; a.hunger = 80; a.food = Math.max(a.food, 1);
				a.deathTurn = null;
				a.heard.push(`사망 후 ${REVIVE_TURNS}턴이 지나 다른 이들과 가장 먼 곳(${spot.x | 0}, ${spot.y | 0})에서 부활했다.`);
				a.heard = a.heard.slice(-5);
				addFeed(W, `[부활] ${a.name}이(가) 가장 먼 곳(${spot.x | 0}, ${spot.y | 0})에서 부활했다!`, highlights);
				turnLogs.push({
					name: a.name, thought: null, speech: null, action: "revive", buildType: null,
					detail: `사망 ${REVIVE_TURNS}턴 후 가장 먼 곳(${spot.x | 0}, ${spot.y | 0})에서 자동 부활했다!`
				});
			}
		}
	}

	/* 2. 2턴마다 철광석 생성 + 농장 작물 성장 */
	if (W.turn % 2 === 0) {
		if (W.irons.length < 14) { spawnIron(W); spawnIron(W); }
		for (const b of W.buildings) {
			if (b.type === "farm" && (b.crop || 0) < 3) b.crop = (b.crop || 0) + 1;
		}
	}

	/* 3. 허기 감소 및 아사 판정 */
	for (const a of W.agents) {
		if (a.hp <= 0) continue;
		a.hunger = clamp(a.hunger - 5);
		if (a.hunger === 0) a.hp = clamp(a.hp - 10);
		if (a.hp <= 0) {
			a.deathTurn = W.turn;
			addFeed(W, `[사망] ${a.name}이(가) 굶주림으로 쓰러졌다 (${REVIVE_TURNS}턴 후 부활)`, highlights);
			turnLogs.push({
				name: a.name, thought: null, speech: null, action: "death", buildType: null,
				detail: `굶주림으로 쓰러졌다. (${REVIVE_TURNS}턴 후 부활)`
			});
		}
	}

	/* 4. 매 턴 행동 순서를 랜덤으로 섞어 진행 (같은 API 키 연속 호출 시 1.8초 간격) */
	const errors = [];
	const order = [...PROVIDERS].sort(() => Math.random() - 0.5);
	let lastEnv = null;
	for (const p of order) {
		if (!process.env[p.env]) continue;
		const a = W.agents.find(x => x.name === p.name);
		if (!a || a.hp <= 0) continue;
		if (lastEnv === p.env) await sleep(1800);
		lastEnv = p.env;
		try {
			const decision = await thinkOne(p, view(W, a));
			a.heard = [];
			executeAction(W, a, decision, highlights, turnLogs);
		} catch (err) {
			errors.push(`${p.name}:${err.message}`);
		}
	}

	/* 5. 모든 턴 기록 영구 보존 + 위치 스냅샷 저장 */
	W.history.push({
		turn: W.turn,
		at: new Date().toISOString(),
		runner: "github",
		status: errors.length ? `일부 오류 (${errors.join(", ")})` : "정상",
		logs: turnLogs,
		snapshot: W.agents.map(a => ({
			id: a.id, name: a.name,
			x: +a.x.toFixed(1), y: +a.y.toFixed(1),
			hp: a.hp | 0, hasSword: !!a.hasSword, hasArmor: !!a.hasArmor
		}))
	});

	while (W.foods.length < 160) spawnFood(W);
	saveWorld(W);

	const alive = W.agents.filter(a => a.hp > 0).length;
	const report = `**멀티 AI 실험 Turn ${W.turn}** (생존 ${alive}/${W.agents.length}, 철광석 ${W.irons.length}개)\n` +
		(highlights.length ? highlights.slice(-8).join("\n") : "조용히 시간이 흘렀습니다.");
	console.log(report);
	await sendDiscord(report);
}

main();
