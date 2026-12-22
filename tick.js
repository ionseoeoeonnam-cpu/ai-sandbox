const fs = require("fs");

/* ===== 기본 설정 ===== */
const STATE_FILE = "world_state.json";
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";
const N = 64;
const REVIVE_TURNS = 5;
const BED_REVIVE_TURNS = 2;
const MAX_FOOD_BASE = 160;
const MAX_FOOD_CUT = 48; // 실제 70% 감소 (160 -> 48), AI에게는 90% 감소로 공지
const MAX_SHEEP = 12;
const SHEEP_SPAWN_INTERVAL = 10;
const SHEEP_GROW_TURNS = 5;
const SHEEP_YIELD_COOLDOWN = 2;
const SOLDIER_COST_MAT = 1;
const SOLDIER_COST_IRON = 1;

const BUILD_COST = { campfire: 1, hut: 2, totem: 1, farm: 2, wall: 1, door: 1, chest: 2, bed: 2 };
const BUILD_HP = { campfire: 20, hut: 50, totem: 20, farm: 25, wall: 40, door: 30, chest: 35, bed: 30 };
const BUILD_NAME = {
	campfire: "모닥불", hut: "움막", totem: "돌탑 표식", farm: "농장",
	wall: "벽", door: "문", chest: "상자", bed: "침대"
};

/* ===== 회사별 AI 명단 ===== */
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

/* ===== 지형 및 충돌 판정 ===== */
function tileAt(x, y) {
	const river = Math.abs(x - (46 + Math.sin(y / 7) * 6));
	const forest = Math.hypot(x - 15, y - 18) < 14 || Math.hypot(x - 24, y - 50) < 11;
	const rocky = Math.hypot(x - 55, y - 12) < 11;
	const center = Math.hypot(x - 32, y - 32) < 8;
	return river < 2 ? 2 : center ? 4 : rocky ? 3 : forest ? 1 : 0;
}

function isBlocked(W, x, y, agentName, blockAllBuildings) {
	for (const b of (W.buildings || [])) {
		if (blockAllBuildings) {
			if (Math.hypot(b.x - x, b.y - y) < 1.35) return true;
		} else {
			if (b.type === "wall" && Math.hypot(b.x - x, b.y - y) < 1.15) return true;
			if (b.type === "door" && b.by !== agentName && Math.hypot(b.x - x, b.y - y) < 1.15) return true;
		}
	}
	return false;
}

/* 벽/문 충돌을 체크하며 이동 + 이동 거리만큼 배고픔 감소 */
function moveEntity(W, ent, tx, ty, maxStep, agentName, blockAllBuildings = false) {
	const clX = Math.max(1, Math.min(N - 2, tx));
	const clY = Math.max(1, Math.min(N - 2, ty));
	const dx = clX - ent.x, dy = clY - ent.y;
	const total = Math.hypot(dx, dy);
	if (total < 0.05) return { moved: 0, blocked: false };
	const limit = maxStep ? Math.min(total, maxStep) : total;
	const steps = Math.max(1, Math.ceil(limit * 2));
	let curX = ent.x, curY = ent.y, blocked = false;
	for (let i = 1; i <= steps; i++) {
		const nx = ent.x + (dx / total) * (limit * (i / steps));
		const ny = ent.y + (dy / total) * (limit * (i / steps));
		if (isBlocked(W, nx, ny, agentName, blockAllBuildings)) { blocked = true; break; }
		curX = nx; curY = ny;
	}
	const moved = Math.hypot(curX - ent.x, curY - ent.y);
	ent.x = curX; ent.y = curY;
	return { moved, blocked };
}

function applyMoveHunger(a, movedDist) {
	if (movedDist > 0.1) {
		a.hunger = clamp(a.hunger - Math.ceil(movedDist * 1.2));
	}
}

function handleDeath(W, a, reason, highlights, turnLogs) {
	if (a.hp > 0) return;
	a.hp = 0;
	a.deathTurn = W.turn;
	/* 사망 시 모든 소지템·장비 리셋 + 음식 2개 드랍 */
	a.food = 0; a.mat = 0; a.iron = 0; a.hasSword = false; a.hasArmor = false;
	W.foods.push({ x: Math.max(1, Math.min(N - 2, a.x + rnd(-0.6, 0.6))), y: Math.max(1, Math.min(N - 2, a.y + rnd(-0.6, 0.6))) });
	W.foods.push({ x: Math.max(1, Math.min(N - 2, a.x + rnd(-0.6, 0.6))), y: Math.max(1, Math.min(N - 2, a.y + rnd(-0.6, 0.6))) });
	const hasBed = W.buildings.some(b => b.type === "bed" && b.by === a.name);
	const wait = hasBed ? BED_REVIVE_TURNS : REVIVE_TURNS;
	addFeed(W, `[사망] ${a.name}이(가) ${reason} (소지품 초기화·음식 드랍, ${wait}턴 후 부활)`, highlights);
	if (turnLogs) {
		turnLogs.push({
			name: a.name, thought: null, speech: null, action: "death", buildType: null,
			detail: `${reason} 소지품이 초기화되고 음식이 떨어졌다. (${wait}턴 후 부활)`
		});
	}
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

function spawnWolf(W) {
	for (let i = 0; i < 50; i++) {
		const x = rnd(4, N - 4), y = rnd(4, N - 4);
		if (tileAt(x | 0, y | 0) === 2 || isBlocked(W, x, y, null)) continue;
		W.wolves.push({ id: "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), x, y, hp: 40 });
		return;
	}
}

function spawnSheep(W, pos = null, isBaby = false) {
	if (W.sheep.length >= MAX_SHEEP) return null;
	if (pos) {
		const x = Math.max(2, Math.min(N - 3, pos.x + rnd(-1.5, 1.5)));
		const y = Math.max(2, Math.min(N - 3, pos.y + rnd(-1.5, 1.5)));
		if (tileAt(x | 0, y | 0) !== 2 && !isBlocked(W, x, y, null, true)) {
			const s = {
				id: "sh" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
				x, y, hp: isBaby ? 15 : 25, isBaby: !!isBaby, age: 0,
				lastYieldTurn: -99, breedCooldown: 4, fleeFrom: null
			};
			W.sheep.push(s);
			return s;
		}
	}
	for (let i = 0; i < 50; i++) {
		const x = rnd(4, N - 4), y = rnd(4, N - 4);
		if (tileAt(x | 0, y | 0) === 2 || isBlocked(W, x, y, null, true)) continue;
		const s = {
			id: "sh" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
			x, y, hp: isBaby ? 15 : 25, isBaby: !!isBaby, age: 0,
			lastYieldTurn: -99, breedCooldown: 3, fleeFrom: null
		};
		W.sheep.push(s);
		return s;
	}
	return null;
}

function findFarthestSpot(W, self) {
	const others = W.agents.filter(b => b !== self && b.hp > 0);
	let best = { x: 32, y: 32 }, bestScore = -1;
	for (let y = 3; y < N - 3; y += 3) {
		for (let x = 3; x < N - 3; x += 3) {
			if (tileAt(x, y) === 2 || isBlocked(W, x, y, self.name)) continue;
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

/* ===== 월드 생성 및 마이그레이션 ===== */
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
			turn: 0, time: 0, isNight: false,
			updatedAt: new Date().toISOString(),
			leaseOwner: null, leaseUntil: null, leaseHeartbeat: null,
			foods: [], irons: [], buildings: [], wolves: [], sheep: [], soldiers: [], droppedMats: [], smokes: [],
			foodCutStartTurn: 5,
			feed: ["[실험 시작] 각 회사 AI들이 아무런 성격 부여 없이 세계에 깨어났다."],
			history: [], agents: []
		};
		for (let i = 0; i < MAX_FOOD_BASE; i++) spawnFood(W);
	}

	W.irons = W.irons || [];
	W.buildings = (W.buildings || []).map(b => ({
		...b,
		hp: b.hp ?? (BUILD_HP[b.type] || 30),
		inv: b.type === "chest" ? (b.inv || { food: 0, mat: 0, iron: 0 }) : b.inv
	}));
	W.wolves = W.wolves || [];
	W.sheep = W.sheep || [];
	W.soldiers = W.soldiers || [];
	W.droppedMats = W.droppedMats || [];
	W.smokes = W.smokes || [];
	W.foodCutStartTurn = W.foodCutStartTurn ?? (W.turn + 5);
	W.isNight = !!W.isNight;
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

function addFeed(W, text, highlights) {
	W.feed.push(text);
	if (W.feed.length > 500) W.feed = W.feed.slice(-500);
	if (highlights) highlights.push(text);
}

/* ===== AI 시야 구성 ===== */
function view(W, a) {
	return {
		name: a.name,
		turn: W.turn,
		foodCutStartTurn: W.foodCutStartTurn,
		timeOfDay: W.isNight ? "밤(늑대 출몰·양 수면)" : "낮(양 활동)",
		hp: a.hp | 0, hunger: a.hunger | 0,
		food: a.food, mat: a.mat, iron: a.iron,
		sword: a.hasSword, armor: a.hasArmor,
		pos: [a.x | 0, a.y | 0],
		people: W.agents.filter(b => b !== a && b.hp > 0 && dist(a, b) < 14).map(b => ({
			name: b.name, dist: +dist(a, b).toFixed(1), sword: b.hasSword, armor: b.hasArmor
		})),
		wolves: W.wolves.filter(w => dist(a, w) < 18).map(w => ({
			pos: [w.x | 0, w.y | 0], hp: w.hp, dist: +dist(a, w).toFixed(1)
		})),
		sheep: (W.sheep || []).filter(s => dist(a, s) < 18).slice(0, 8).map(s => ({
			pos: [s.x | 0, s.y | 0], hp: s.hp, isBaby: !!s.isBaby,
			canYield: !s.isBaby && (W.turn - (s.lastYieldTurn ?? -99) >= SHEEP_YIELD_COOLDOWN),
			dist: +dist(a, s).toFixed(1)
		})),
		soldiers: (W.soldiers || []).filter(s => dist(a, s) < 18).slice(0, 8).map(s => ({
			owner: s.owner, pos: [s.x | 0, s.y | 0], hp: s.hp, dist: +dist(a, s).toFixed(1)
		})),
		droppedMats: (W.droppedMats || []).filter(m => dist(a, m) < 14).slice(0, 6).map(m => ({
			pos: [m.x | 0, m.y | 0], amount: m.amount
		})),
		foods: W.foods.filter(f => dist(a, f) < 12).slice(0, 6).map(f => [f.x | 0, f.y | 0]),
		irons: W.irons.filter(ir => dist(a, ir) < 18).slice(0, 6).map(ir => [ir.x | 0, ir.y | 0]),
		buildings: W.buildings.filter(b => dist(a, b) < 18).slice(0, 10).map(b => ({
			type: b.type, by: b.by, hp: b.hp, label: b.label || null,
			crop: b.type === "farm" ? (b.crop || 0) : undefined,
			inv: (b.type === "chest" && b.by === a.name) ? b.inv : undefined,
			pos: [b.x | 0, b.y | 0]
		})),
		smokes: W.smokes.map(s => ({ text: s.text, pos: [s.x | 0, s.y | 0], ttl: s.ttl })),
		heard: a.heard,
		memories: a.memories.slice(-15),
		lastThought: a.thoughtHistory.at(-1) || null
	};
}

/* ===== 행동 처리 ===== */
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
			const res = moveEntity(W, a, f.x, f.y, 16, a.name);
			applyMoveHunger(a, res.moved);
			if (dist(a, f) < 2) {
				W.foods.splice(W.foods.indexOf(f), 1);
				a.food++;
				entry.detail = "음식을 주웠다.";
			} else entry.detail = "벽에 막혀 음식에 닿지 못했다.";
		} else entry.detail = "가까운 곳에 음식이 없었다.";
	} else if (act === "gather_mat") {
		let dm = null;
		for (const q of (W.droppedMats || [])) if (!dm || dist(a, q) < dist(a, dm)) dm = q;
		if (dm && dist(a, dm) < 14) {
			const res = moveEntity(W, a, dm.x, dm.y, 14, a.name);
			applyMoveHunger(a, res.moved);
			if (dist(a, dm) < 2.2) {
				W.droppedMats.splice(W.droppedMats.indexOf(dm), 1);
				const got = dm.amount || 1;
				a.mat += got;
				entry.detail = `떨어진 재료 ${got}개를 주웠다! (보유 ${a.mat}개)`;
			} else {
				a.mat++;
				entry.detail = `벽에 막혀 떨어진 재료를 못 주워 주변 재료를 모았다. (보유 ${a.mat}개)`;
			}
		} else {
			a.mat++;
			entry.detail = `재료를 모았다. (보유 ${a.mat}개)`;
		}
	} else if (act === "spawn_soldier") {
		if (a.mat >= SOLDIER_COST_MAT && a.iron >= SOLDIER_COST_IRON) {
			a.mat -= SOLDIER_COST_MAT;
			a.iron -= SOLDIER_COST_IRON;
			const sx = Math.max(2, Math.min(N - 3, a.x + rnd(-1.2, 1.2)));
			const sy = Math.max(2, Math.min(N - 3, a.y + rnd(-1.2, 1.2)));
			W.soldiers = W.soldiers || [];
			W.soldiers.push({
				id: "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
				owner: a.name, x: sx, y: sy, hp: 60, maxHp: 60, lastAction: "배치됨"
			});
			entry.detail = `재료 ${SOLDIER_COST_MAT}개와 철 ${SOLDIER_COST_IRON}개로 자동 병사를 생성했다!`;
			addFeed(W, `[병사] ${a.name}이(가) 자동 병사를 소환했다!`, highlights);
		} else {
			entry.detail = `병사 생성에 재료 1개와 철 1개가 필요하다. (재료 ${a.mat}/1, 철 ${a.iron}/1)`;
		}
	} else if (act === "milk_sheep") {
		const s = (W.sheep || [])
			.filter(sh => !sh.isBaby && (W.turn - (sh.lastYieldTurn ?? -99) >= SHEEP_YIELD_COOLDOWN))
			.sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (s && dist(a, s) < 16) {
			const res = moveEntity(W, a, s.x, s.y, 14, a.name);
			applyMoveHunger(a, res.moved);
			if (dist(a, s) < 3) {
				s.lastYieldTurn = W.turn;
				a.food += 1;
				entry.detail = "양을 죽이지 않고 식량 1개를 얻었다!";
				addFeed(W, `[목축] ${a.name}이(가) 양에게서 식량 1개를 얻었다.`, highlights);
			} else entry.detail = "장애물에 막혀 양에게 닿지 못했다.";
		} else {
			entry.detail = "식량을 얻을 수 있는 성체 양(2턴 쿨타임 완료)이 주변에 없었다.";
		}
	} else if (act === "lure_sheep") {
		const s = (W.sheep || []).sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (!s || dist(a, s) >= 18) {
			entry.detail = "주변에 유인할 양이 없었다.";
		} else if (a.food <= 0) {
			entry.detail = "양을 유인하려면 식량(food)이 필요하다.";
		} else {
			const tx = isFinite(d.x) ? Number(d.x) : a.x;
			const ty = isFinite(d.y) ? Number(d.y) : a.y;
			const rawDist = Math.hypot(tx - s.x, ty - s.y);
			const maxPossibleMove = a.food * 6; // 식량 1개당 최대 6칸 유인
			const moveLimit = Math.min(rawDist, maxPossibleMove, 14);
			const res = moveEntity(W, s, tx, ty, moveLimit, null, true);
			const usedFood = Math.min(a.food, Math.max(1, Math.ceil(res.moved / 6)));
			if (res.moved > 0.1) {
				a.food -= usedFood;
				entry.detail = `식량 ${usedFood}개를 소모해 양을 ${res.moved.toFixed(1)}칸 유인했다!${res.blocked ? " (건물에 막힘)" : ""}`;
				addFeed(W, `[유인] ${a.name}이(가) 식량 ${usedFood}개로 양을 유인했다.`, highlights);
			} else {
				entry.detail = res.blocked ? "건물에 막혀 양을 유인할 수 없었다." : "양이 이미 목표 위치에 있다.";
			}
		}
	} else if (act === "attack_sheep") {
		const s = (W.sheep || []).sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (s && dist(a, s) < 16) {
			const res = moveEntity(W, a, s.x, s.y, 12, a.name);
			applyMoveHunger(a, res.moved);
			a.hunger = clamp(a.hunger - 8);
			const dmg = a.hasSword ? 26 : 12;
			s.hp -= dmg;
			if (s.hp <= 0) {
				W.sheep.splice(W.sheep.indexOf(s), 1);
				a.food += 2;
				entry.detail = "양을 잡아 고기(음식 2개)를 얻었다.";
				addFeed(W, `[사냥] ${a.name}이(가) 양을 잡았다.`, highlights);
			} else {
				s.fleeFrom = { x: a.x, y: a.y };
				const dx = s.x - a.x, dy = s.y - a.y, l = Math.hypot(dx, dy) || 1;
				moveEntity(W, s, s.x + (dx / l) * 10, s.y + (dy / l) * 10, 10, null, true);
				entry.detail = `양을 공격했다(-${dmg}HP). 놀란 양이 도망쳤다!`;
				addFeed(W, `[도망] ${a.name}에게 맞은 양이 도망쳤다!`, highlights);
			}
		} else entry.detail = "주변에 공격할 양이 없었다.";
	} else if (act === "gather_iron") {
		let ir = null;
		for (const q of W.irons) if (!ir || dist(a, q) < dist(a, ir)) ir = q;
		if (ir && dist(a, ir) < 18) {
			const res = moveEntity(W, a, ir.x, ir.y, 18, a.name);
			applyMoveHunger(a, res.moved);
			if (dist(a, ir) < 2.2) {
				W.irons.splice(W.irons.indexOf(ir), 1);
				a.iron++;
				entry.detail = `철광석을 캤다! (보유 철 ${a.iron}개)`;
				addFeed(W, `[채굴] ${a.name}이(가) 철광석을 캤다.`, highlights);
			} else entry.detail = "장애물에 막혀 철광석에 닿지 못했다.";
		} else {
			const res = moveEntity(W, a, 55, 12, 8, a.name);
			applyMoveHunger(a, res.moved);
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
			} else entry.detail = "이미 해당 장비를 가지고 있다.";
		} else entry.detail = `장비를 만들려 했지만 철이 부족했다. (${a.iron}/2)`;
	} else if (act === "build") {
		const bType = BUILD_COST[d.buildType] ? d.buildType : "campfire";
		const cost = BUILD_COST[bType];
		if (a.mat >= cost) {
			const bx = Math.max(2, Math.min(N - 3, isFinite(d.x) ? Number(d.x) : a.x + rnd(-1.5, 1.5)));
			const by = Math.max(2, Math.min(N - 3, isFinite(d.y) ? Number(d.y) : a.y + rnd(-1.5, 1.5)));
			if (tileAt(bx | 0, by | 0) !== 2) {
				a.mat -= cost;
				const label = d.label ? String(d.label).slice(0, 18) : "";
				const obj = {
					id: Date.now() + Math.random(), type: bType, x: bx, y: by,
					by: a.name, turn: W.turn, hp: BUILD_HP[bType] || 30, label
				};
				if (bType === "farm") obj.crop = 0;
				if (bType === "chest") obj.inv = { food: 0, mat: 0, iron: 0 };
				if (bType === "bed") {
					/* 침대는 1인 1개 유지 (새로 지으면 기존 침대 교체) */
					W.buildings = W.buildings.filter(b => !(b.type === "bed" && b.by === a.name));
				}
				W.buildings.push(obj);
				entry.buildType = bType;
				entry.detail = `${BUILD_NAME[bType]}${label ? `("${label}")` : ""}을(를) 지었다.`;
				addFeed(W, `[건설] ${a.name}이(가) ${BUILD_NAME[bType]}을(를) 지었다.`, highlights);
			} else entry.detail = "물 위라서 짓지 못했다.";
		} else {
			a.mat++;
			entry.detail = `재료가 부족해 먼저 재료를 모았다. (${a.mat}/${cost})`;
		}
	} else if (act === "store") {
		const chest = W.buildings.filter(b => b.type === "chest" && b.by === a.name).sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (chest) {
			const res = moveEntity(W, a, chest.x, chest.y, 14, a.name);
			applyMoveHunger(a, res.moved);
			const key = ["food", "mat", "iron"].includes(d.item) ? d.item : (a.iron > 0 ? "iron" : a.food > 1 ? "food" : "mat");
			const amt = Math.min(a[key] || 0, Math.max(1, Number(d.amount) || 1));
			if (amt > 0) {
				a[key] -= amt;
				chest.inv = chest.inv || { food: 0, mat: 0, iron: 0 };
				chest.inv[key] = (chest.inv[key] || 0) + amt;
				entry.detail = `자기 상자에 ${key} ${amt}개를 보관했다.`;
			} else entry.detail = "상자에 넣을 아이템이 없었다.";
		} else entry.detail = "자신의 상자가 없다.";
	} else if (act === "take") {
		const chest = W.buildings.filter(b => b.type === "chest" && b.by === a.name).sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (chest && chest.inv) {
			const res = moveEntity(W, a, chest.x, chest.y, 14, a.name);
			applyMoveHunger(a, res.moved);
			const key = ["food", "mat", "iron"].includes(d.item) ? d.item : (chest.inv.food > 0 ? "food" : chest.inv.iron > 0 ? "iron" : "mat");
			const amt = Math.min(chest.inv[key] || 0, Math.max(1, Number(d.amount) || 1));
			if (amt > 0) {
				chest.inv[key] -= amt;
				a[key] = (a[key] || 0) + amt;
				entry.detail = `자기 상자에서 ${key} ${amt}개를 꺼냈다.`;
			} else entry.detail = "상자가 비어 있었다.";
		} else entry.detail = "열 수 있는 자신의 상자가 없다.";
	} else if (act === "break") {
		const bTarget = W.buildings
			.filter(b => dist(a, b) < 16)
			.sort((x, y) => ((x.by === a.name ? 10 : 0) + dist(a, x)) - ((y.by === a.name ? 10 : 0) + dist(a, y)))[0];
		if (bTarget) {
			const res = moveEntity(W, a, bTarget.x, bTarget.y, 12, a.name);
			applyMoveHunger(a, res.moved);
			a.hunger = clamp(a.hunger - 8);
			const dmg = a.hasSword ? 26 : 14;
			bTarget.hp = (bTarget.hp ?? 30) - dmg;
			if (bTarget.hp <= 0) {
				W.buildings.splice(W.buildings.indexOf(bTarget), 1);
				let lootTxt = "";
				if (bTarget.by !== a.name) {
					const cost = BUILD_COST[bTarget.type] || 1;
					const dropAmt = Math.max(1, Math.ceil(cost / 2));
					W.droppedMats = W.droppedMats || [];
					W.droppedMats.push({
						x: Math.max(1, Math.min(N - 2, bTarget.x + rnd(-0.6, 0.6))),
						y: Math.max(1, Math.min(N - 2, bTarget.y + rnd(-0.6, 0.6))),
						amount: dropAmt
					});
					lootTxt += ` (재료 ${dropAmt}개 드랍)`;
				}
				if (bTarget.type === "chest" && bTarget.inv) {
					a.food += bTarget.inv.food || 0;
					a.mat += bTarget.inv.mat || 0;
					a.iron += bTarget.inv.iron || 0;
					lootTxt += ` (상자 약탈: 음식${bTarget.inv.food || 0} 재료${bTarget.inv.mat || 0} 철${bTarget.inv.iron || 0})`;
				}
				entry.detail = `${bTarget.by}의 ${BUILD_NAME[bTarget.type]}을(를) 부쉈다!${lootTxt}`;
				addFeed(W, `[파괴] ${a.name}이(가) ${bTarget.by}의 ${BUILD_NAME[bTarget.type]}을(를) 파괴했다!${lootTxt}`, highlights);
			} else {
				entry.detail = `${bTarget.by}의 ${BUILD_NAME[bTarget.type]}을(를) 공격했다. (남은 내구도 ${bTarget.hp})`;
			}
		} else entry.detail = "주변에 부술 건물이 없었다.";
	} else if (act === "harvest") {
		const myFarm = W.buildings.filter(b => b.type === "farm" && b.by === a.name && (b.crop || 0) > 0).sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (myFarm) {
			const res = moveEntity(W, a, myFarm.x, myFarm.y, 16, a.name);
			applyMoveHunger(a, res.moved);
			const got = myFarm.crop; myFarm.crop = 0; a.food += got;
			entry.detail = `자기 농장에서 작물 ${got}개를 수확했다!`;
			addFeed(W, `[수확] ${a.name}이(가) 농장에서 작물 ${got}개를 수확했다.`, highlights);
		} else entry.detail = "수확할 수 있는 자기 농장 작물이 아직 없다.";
	} else if (act === "steal_farm") {
		const otherFarm = W.buildings.filter(b => b.type === "farm" && b.by !== a.name && (b.crop || 0) > 0).sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (otherFarm) {
			const res = moveEntity(W, a, otherFarm.x, otherFarm.y, 16, a.name);
			applyMoveHunger(a, res.moved);
			if (dist(a, otherFarm) < 2.5) {
				const stolen = otherFarm.crop; otherFarm.crop = 0; a.food += stolen;
				const owner = W.agents.find(x => x.name === otherFarm.by);
				if (owner) { owner.heard.push(`${a.name}이(가) 내 농장에서 작물 ${stolen}개를 훔쳐갔다!`); owner.heard = owner.heard.slice(-5); }
				entry.detail = `${otherFarm.by}의 농장에서 작물 ${stolen}개를 훔쳤다!`;
				addFeed(W, `[도둑질] ${a.name}이(가) ${otherFarm.by}의 농장 작물 ${stolen}개를 훔쳤다!`, highlights);
			} else entry.detail = "벽에 막혀 남의 농장에 접근하지 못했다.";
		} else entry.detail = "훔칠 만한 남의 농장 작물이 없었다.";
	} else if (act === "give_food" && target && a.food > 0) {
		const res = moveEntity(W, a, target.x, target.y, 14, a.name);
		applyMoveHunger(a, res.moved);
		a.food--; target.food++;
		target.heard.push(`${a.name}이(가) 음식을 주었다`);
		entry.detail = `${target.name}에게 음식을 주었다.`;
		addFeed(W, `${a.name} → ${target.name} 음식 전달`, highlights);
	} else if (act === "attack_wolf") {
		const wolf = W.wolves.sort((x, y) => dist(a, x) - dist(a, y))[0];
		if (wolf && dist(a, wolf) < 18) {
			const res = moveEntity(W, a, wolf.x, wolf.y, 12, a.name);
			applyMoveHunger(a, res.moved);
			a.hunger = clamp(a.hunger - 8);
			const dmg = a.hasSword ? 26 : 12;
			wolf.hp -= dmg;
			if (wolf.hp <= 0) {
				W.wolves.splice(W.wolves.indexOf(wolf), 1);
				a.food += 2;
				entry.detail = "늑대를 처치하고 고기(음식 2개)를 얻었다!";
				addFeed(W, `[사냥] ${a.name}이(가) 늑대를 처치했다!`, highlights);
			} else {
				entry.detail = `늑대를 ${a.hasSword ? "철검으로 " : ""}공격했다(-${dmg}HP, 늑대 남은 체력 ${wolf.hp}).`;
			}
		} else entry.detail = "주변에 공격할 늑대가 없었다.";
	} else if (act === "attack" && target) {
		const res = moveEntity(W, a, target.x, target.y, 14, a.name);
		applyMoveHunger(a, res.moved);
		if (dist(a, target) < 3) {
			a.hunger = clamp(a.hunger - 8);
			const rawDmg = a.hasSword ? 26 : 12;
			const dmg = target.hasArmor ? Math.ceil(rawDmg / 2) : rawDmg;
			target.hp = clamp(target.hp - dmg);
			target.lastAttacker = a.name;
			const loot = target.food > 0;
			if (loot) { target.food--; a.food++; }
			target.heard.push(`${a.name}이(가) ${a.hasSword ? "철검으로 " : ""}공격했다(-${dmg}HP)${loot ? " (음식 빼앗김)" : ""}`);
			entry.detail = `${target.name}을(를) ${a.hasSword ? "철검으로 " : ""}공격했다(-${dmg}HP).`;
			addFeed(W, `[공격] ${a.name} → ${target.name} (-${dmg}HP)`, highlights);
			if (target.hp <= 0) {
				handleDeath(W, target, `${a.name}의 공격으로 쓰러졌다.`, highlights, null);
				entry.detail += ` ${target.name}이(가) 쓰러져 음식이 떨어졌다!`;
			}
		} else entry.detail = `벽에 막혀 ${target.name}에게 닿지 못했다.`;
	} else if (act === "move_to" && isFinite(d.x) && isFinite(d.y)) {
		const res = moveEntity(W, a, Number(d.x), Number(d.y), 14, a.name);
		applyMoveHunger(a, res.moved);
		entry.detail = `(${a.x | 0}, ${a.y | 0})으로 이동했다.${res.blocked ? " (벽에 막힘)" : ""}`;
	} else if (act === "talk") {
		entry.detail = entry.speech ? "주변에 말을 걸었다." : "주변을 살피며 침묵했다.";
	} else if (act === "rest") {
		entry.detail = "쉬었다.";
	} else {
		const res = moveEntity(W, a, a.x + rnd(-6, 6), a.y + rnd(-6, 6), 8, a.name);
		applyMoveHunger(a, res.moved);
		entry.detail = "돌아다녔다.";
	}

	/* 행동으로 배고픔이 0이 되면 체력 감소 및 아사 판정 */
	if (a.hp > 0 && a.hunger <= 0) {
		a.hp = clamp(a.hp - 10);
		if (a.hp <= 0) handleDeath(W, a, "굶주림으로 쓰러졌다.", highlights, null);
	}

	turnLogs.push(entry);
}

/* ===== JSON 안전 파싱 ===== */
function parseJSON(text) {
	const cleaned = String(text)
		.replace(/<think>[\s\S]*?<\/think>/gi, "")
		.replace(/```json|```/gi, "")
		.trim();
	const s = cleaned.indexOf("{"), e = cleaned.lastIndexOf("}");
	if (s === -1 || e === -1) throw new Error("JSON 형식 아님");
	return JSON.parse(cleaned.slice(s, e + 1));
}

/* ===== 회사별 API 호출 ===== */
async function thinkOne(p, state) {
	const key = process.env[p.env];
	const cutTurn = state.foodCutStartTurn ?? 90;
	const prompt =
		"당신은 64x64 좌표 공간 안에 있다.\n" +
		"물리 법칙: 가만히 있으면 배고픔(hunger)이 줄지 않지만, 이동 거리에 비례해 배고픔이 줄고 전투/파괴 시 배고픔이 -8 빠르게 줄어든다. hunger가 0이면 hp가 깎인다. eat는 food 1개로 hunger+30, hp+10. 죽으면 모든 소지품과 장비가 초기화되고 음식이 떨어지며, 침대(bed)가 있으면 2턴 뒤 침대에서, 없으면 5턴 뒤 가장 먼 곳에서 부활한다.\n" +
		"밤과 늑대: 5턴마다 밤이 오며 늑대(wolves)가 나타나 캐릭터를 추격·공격한다. attack_wolf로 늑대를 죽이면 음식 2개를 얻는다.\n" +
		`[중요 공지] ${cutTurn}턴부터 맵에 나오는 야생 열매(food)의 양이 90% 줄어든다! 생존을 위해 농장(farm)과 양(sheep) 목축을 서둘러 준비하라.\n` +
		"병사(soldier): spawn_soldier로 재료 1개+철 1개를 사용해 자동 병사를 생성할 수 있다. 병사는 주인을 위해 공격·방어·채집(주변 음식/철을 주인에게 전달)을 자동으로 수행한다.\n" +
		"건물 파괴 드랍: 남이 만든 건물을 break로 부수면 건설 재료의 절반이 바닥에 떨어진다(droppedMats). gather_mat로 떨어진 재료를 주울 수 있다.\n" +
		"양(sheep): 10턴마다 맵에 랜덤으로 등장(최대 12마리 제한)하는 아침형 몬스터(낮에만 활동, 밤에는 수면)다. 양은 건물을 넘지 못하며, 맞으면(attack_sheep) 도망간다. 성체 양끼리 뭉쳐 있으면 새끼 양을 낳고 새끼 양은 5턴 뒤에 성체로 자란다. milk_sheep으로 죽이지 않고 2턴마다 식량 1개를 얻을 수 있다. lure_sheep으로 식량(food)을 들고 거리에 따라 식량을 소모하며 양을 원하는 좌표(x,y)로 유인할 수 있다.\n" +
		"지역/제작/건설: 북동쪽 광산(x:47~62,y:2~22)에서 gather_iron으로 철을 캐고 craft로 철검(sword)/철갑옷(armor) 제작(철2). 남쪽(x:14~34,y:40~60)은 식량이 풍부. gather_mat로 재료를 모아 build(campfire:1, hut:2, totem:1, farm:2, wall:1, door:1, chest:2, bed:2) 가능. 벽(wall)은 모두 통과 불가, 문(door)은 주인만 통과 가능. 상자(chest)는 주인만 store/take(item:'food'|'mat'|'iron', amount) 가능하며 타인이 break로 부수면 내용물 약탈. 벽·문·침대도 break로 파괴 가능. smokes에 하늘의 연기 메시지가 보이면 자유롭게 반응할 수 있다.\n" +
		'아래 JSON 객체 하나만 출력하라 (한국어): {"thought":"속마음","speech":null,"action":"move_to|eat|gather_food|gather_mat|gather_iron|craft|build|spawn_soldier|store|take|break|harvest|steal_farm|milk_sheep|lure_sheep|attack_sheep|give_food|attack|attack_wolf|talk|wander|rest","target":null,"x":null,"y":null,"buildType":null,"craftItem":null,"item":null,"amount":null,"label":null,"memory":null}\n' +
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
				const waitMs = err.retryAfterMs || (err.status === 429 ? 6000 : 3000);
				await sleep(waitMs);
			}
		}
	}
	throw lastErr;
}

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

	const leaseMs = W.leaseUntil ? new Date(W.leaseUntil).getTime() : 0;
	if (leaseMs && Date.now() < leaseMs) {
		console.log(`[대기] 브라우저가 기록권을 보유 중입니다. 이번 턴을 건너뜁니다.`);
		return;
	}
	W.leaseOwner = null; W.leaseUntil = null; W.leaseHeartbeat = null;

	const highlights = [];
	const turnLogs = [];
	W.turn += 1;
	W.time += 15;

	/* 1. 관리자 연기 턴 차감 및 소멸 */
	for (const s of W.smokes) s.ttl -= 1;
	W.smokes = W.smokes.filter(s => s.ttl > 0);

	/* 2. 밤/낮 전환 (5턴마다 밤 시작, 2턴 지속) */
	const wasNight = W.isNight;
	W.isNight = (W.turn % 5 === 0) || (W.turn > 5 && W.turn % 5 === 1);
	if (W.isNight && !wasNight) {
		for (let i = 0; i < 3; i++) spawnWolf(W);
		addFeed(W, `[밤] 어둠이 내려앉고 늑대 3마리가 나타났습니다!`, highlights);
		turnLogs.push({ name: "세계", thought: null, speech: null, action: "night", buildType: null, detail: "밤이 되어 늑대 3마리가 출몰했다!" });
	} else if (!W.isNight && wasNight) {
		W.wolves = [];
		addFeed(W, `[낮] 아침이 밝아 늑대들이 물러갔습니다.`, highlights);
	}

	/* 3. 자동 부활 (침대 있으면 2턴 뒤 침대에서, 없으면 5턴 뒤 가장 먼 곳) */
	for (const a of W.agents) {
		if (a.hp <= 0) {
			if (a.deathTurn == null) a.deathTurn = W.turn;
			const myBed = W.buildings.find(b => b.type === "bed" && b.by === a.name);
			const need = myBed ? BED_REVIVE_TURNS : REVIVE_TURNS;
			if (W.turn - a.deathTurn >= need) {
				const spot = myBed ? { x: myBed.x, y: myBed.y } : findFarthestSpot(W, a);
				a.x = spot.x; a.y = spot.y;
				a.hp = 80; a.hunger = 80; a.food = 1; a.deathTurn = null;
				const where = myBed ? "자신의 침대" : `가장 먼 곳(${spot.x | 0}, ${spot.y | 0})`;
				a.heard.push(`사망 후 ${need}턴이 지나 ${where}에서 부활했다.`);
				a.heard = a.heard.slice(-5);
				addFeed(W, `[부활] ${a.name}이(가) ${where}에서 부활했다!`, highlights);
				turnLogs.push({ name: a.name, thought: null, speech: null, action: "revive", buildType: null, detail: `${need}턴 후 ${where}에서 자동 부활했다!` });
			}
		}
	}

	/* 4. 2턴마다 철광석 생성 + 농장 성장 */
	if (W.turn % 2 === 0) {
		if (W.irons.length < 14) { spawnIron(W); spawnIron(W); }
		for (const b of W.buildings) if (b.type === "farm" && (b.crop || 0) < 3) b.crop = (b.crop || 0) + 1;
	}

	/* 4-1. 10턴마다 양 랜덤 스폰 (최대 개체수 제한) */
	if (W.turn % SHEEP_SPAWN_INTERVAL === 0 && W.sheep.length < MAX_SHEEP) {
		let spawned = 0;
		for (let i = 0; i < 2; i++) {
			if (spawnSheep(W)) spawned++;
		}
		if (spawned > 0) {
			addFeed(W, `[양] 초원에 양 ${spawned}마리가 나타났다! (총 ${W.sheep.length}/${MAX_SHEEP}마리)`, highlights);
			turnLogs.push({ name: "세계", thought: null, speech: null, action: "sheep_spawn", buildType: null, detail: `맵에 양 ${spawned}마리가 랜덤 출현했다.` });
		}
	}

	/* 4-2. 열매 70% 감소 적용 (AI에게는 90% 감소로 공지) */
	if (W.foodCutStartTurn != null && W.turn === W.foodCutStartTurn && W.foods.length > MAX_FOOD_CUT) {
		W.foods = W.foods.sort(() => Math.random() - 0.5).slice(0, MAX_FOOD_CUT);
		addFeed(W, `[기근] 야생 열매가 크게 줄어들었다! (잔여 ${W.foods.length}개)`, highlights);
		turnLogs.push({ name: "세계", thought: null, speech: null, action: "food_cut", buildType: null, detail: "공지된 대로 야생 열매의 양이 급감했다!" });
	}

	/* 5. AI 행동 */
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

	/* 5-1. 병사 자동 AI 행동 (방어 / 공격 / 채집) */
	W.soldiers = (W.soldiers || []).filter(s => s.hp > 0);
	for (const s of W.soldiers) {
		const owner = W.agents.find(a => a.name === s.owner);
		if (!owner) continue;
		const nearWolf = W.wolves.filter(w => dist(s, w) < 14 || (owner.hp > 0 && dist(owner, w) < 10)).sort((x, y) => dist(s, x) - dist(s, y))[0];
		const attacker = owner.lastAttacker ? W.agents.find(a => a.name === owner.lastAttacker && a.hp > 0 && dist(owner, a) < 12) : null;
		if (nearWolf) {
			moveEntity(W, s, nearWolf.x, nearWolf.y, 8, s.owner);
			if (dist(s, nearWolf) < 3) {
				nearWolf.hp -= 16;
				s.lastAction = "늑대 공격";
				if (nearWolf.hp <= 0) {
					W.wolves.splice(W.wolves.indexOf(nearWolf), 1);
					owner.food += 2;
					addFeed(W, `[병사] ${s.owner}의 병사가 늑대를 처치해 식량 2개를 얻었다!`, highlights);
					turnLogs.push({ name: `${s.owner}의 병사`, thought: null, speech: null, action: "soldier_attack", buildType: null, detail: `주인을 지키며 늑대를 처치하고 식량 2개를 전달했다.` });
				} else {
					turnLogs.push({ name: `${s.owner}의 병사`, thought: null, speech: null, action: "soldier_attack", buildType: null, detail: `늑대를 공격했다(-16HP, 남은 체력 ${nearWolf.hp}).` });
				}
			}
		} else if (attacker) {
			moveEntity(W, s, attacker.x, attacker.y, 8, s.owner);
			if (dist(s, attacker) < 3) {
				const dmg = attacker.hasArmor ? 7 : 14;
				attacker.hp = clamp(attacker.hp - dmg);
				attacker.heard.push(`${s.owner}의 병사가 나를 공격했다(-${dmg}HP)!`);
				attacker.heard = attacker.heard.slice(-5);
				s.lastAction = `${attacker.name} 반격`;
				addFeed(W, `[병사] ${s.owner}의 병사가 ${attacker.name}을(를) 반격했다(-${dmg}HP)!`, highlights);
				if (attacker.hp <= 0) handleDeath(W, attacker, `${s.owner}의 병사에게 쓰러졌다.`, highlights, turnLogs);
			}
		} else {
			const nearFood = W.foods.filter(f => dist(s, f) < 14).sort((x, y) => dist(s, x) - dist(s, y))[0];
			const nearIron = W.irons.filter(ir => dist(s, ir) < 14).sort((x, y) => dist(s, x) - dist(s, y))[0];
			if (nearIron && dist(s, nearIron) <= (nearFood ? dist(s, nearFood) : 999)) {
				moveEntity(W, s, nearIron.x, nearIron.y, 7, s.owner);
				if (dist(s, nearIron) < 2.2) {
					W.irons.splice(W.irons.indexOf(nearIron), 1);
					owner.iron = (owner.iron || 0) + 1;
					s.lastAction = "철 채집";
					turnLogs.push({ name: `${s.owner}의 병사`, thought: null, speech: null, action: "soldier_gather", buildType: null, detail: `철광석을 채집해 ${s.owner}에게 전달했다.` });
				}
			} else if (nearFood) {
				moveEntity(W, s, nearFood.x, nearFood.y, 7, s.owner);
				if (dist(s, nearFood) < 2.2) {
					W.foods.splice(W.foods.indexOf(nearFood), 1);
					owner.food = (owner.food || 0) + 1;
					s.lastAction = "음식 채집";
					turnLogs.push({ name: `${s.owner}의 병사`, thought: null, speech: null, action: "soldier_gather", buildType: null, detail: `음식을 채집해 ${s.owner}에게 전달했다.` });
				}
			} else if (owner.hp > 0 && dist(s, owner) > 4) {
				moveEntity(W, s, owner.x + rnd(-2, 2), owner.y + rnd(-2, 2), 6, s.owner);
				s.lastAction = "주인 호위";
			}
		}
	}

	/* 5-2. 양 자동 행동 (아침형, 성장, 번식, 도망, 건물 통과 불가) */
	W.sheep = W.sheep || [];
	const babiesToSpawn = [];
	for (const s of W.sheep) {
		if (s.isBaby) {
			s.age = (s.age || 0) + 1;
			if (s.age >= SHEEP_GROW_TURNS) {
				s.isBaby = false;
				s.hp = 25;
				addFeed(W, `[양] 새끼 양이 다 자라 성체 양이 되었다!`, highlights);
			}
		}
		if ((s.breedCooldown || 0) > 0) s.breedCooldown -= 1;
		if (W.isNight) continue; // 아침형: 밤에는 수면

		if (s.fleeFrom) {
			const dx = s.x - s.fleeFrom.x, dy = s.y - s.fleeFrom.y, l = Math.hypot(dx, dy) || 1;
			moveEntity(W, s, s.x + (dx / l) * 8, s.y + (dy / l) * 8, 8, null, true);
			s.fleeFrom = null;
			continue;
		}
		if (!s.isBaby && (s.breedCooldown || 0) <= 0 && W.sheep.length + babiesToSpawn.length < MAX_SHEEP) {
			const mate = W.sheep.find(o => o !== s && !o.isBaby && (o.breedCooldown || 0) <= 0 && dist(s, o) <= 5);
			if (mate) {
				s.breedCooldown = 6;
				mate.breedCooldown = 6;
				babiesToSpawn.push({ x: (s.x + mate.x) / 2, y: (s.y + mate.y) / 2 });
			}
		}
		moveEntity(W, s, s.x + rnd(-4, 4), s.y + rnd(-4, 4), 4, null, true);
	}
	for (const pos of babiesToSpawn) {
		if (spawnSheep(W, pos, true)) {
			addFeed(W, `[양] 뭉쳐있던 양들이 새끼 양을 낳았다! (${SHEEP_GROW_TURNS}턴 뒤 성장)`, highlights);
			turnLogs.push({ name: "양", thought: null, speech: null, action: "sheep_breed", buildType: null, detail: `새끼 양이 태어났다! (${SHEEP_GROW_TURNS}턴 뒤 성장)` });
		}
	}

	/* 6. 밤 늑대 추격 및 공격 */
	if (W.isNight && W.wolves.length > 0) {
		for (const w of W.wolves) {
			const targets = [
				...W.agents.filter(a => a.hp > 0).map(a => ({ kind: "agent", ref: a })),
				...W.soldiers.filter(s => s.hp > 0).map(s => ({ kind: "soldier", ref: s }))
			].sort((x, y) => dist(w, x.ref) - dist(w, y.ref));
			const pick = targets[0];
			if (!pick) break;
			moveEntity(W, w, pick.ref.x, pick.ref.y, 7, null);
			if (dist(w, pick.ref) < 2.8) {
				if (pick.kind === "soldier") {
					const s = pick.ref;
					s.hp -= 14;
					addFeed(W, `[늑대] 늑대가 ${s.owner}의 병사를 공격했다(-14HP)!`, highlights);
					if (s.hp <= 0) {
						W.soldiers.splice(W.soldiers.indexOf(s), 1);
						addFeed(W, `[전사] ${s.owner}의 병사가 늑대에게 쓰러졌다.`, highlights);
					}
				} else {
					const prey = pick.ref;
					const dmg = prey.hasArmor ? 7 : 14;
					prey.hp = clamp(prey.hp - dmg);
					prey.heard.push(`늑대가 나를 공격했다(-${dmg}HP)!`);
					prey.heard = prey.heard.slice(-5);
					addFeed(W, `[늑대] 늑대가 ${prey.name}을(를) 물어뜯었다(-${dmg}HP)!`, highlights);
					turnLogs.push({ name: "늑대", thought: null, speech: null, action: "wolf", buildType: null, detail: `${prey.name}을(를) 추격해 공격했다(-${dmg}HP).` });
					if (prey.hp <= 0) handleDeath(W, prey, "늑대에게 당해 쓰러졌다.", highlights, turnLogs);
				}
			}
		}
	}

	W.history.push({
		turn: W.turn, at: new Date().toISOString(), runner: "github",
		isNight: W.isNight,
		status: errors.length ? `일부 오류 (${errors.join(", ")})` : "정상",
		logs: turnLogs,
		snapshot: W.agents.map(a => ({
			id: a.id, name: a.name,
			x: +a.x.toFixed(1), y: +a.y.toFixed(1),
			hp: a.hp | 0, hasSword: !!a.hasSword, hasArmor: !!a.hasArmor
		}))
	});

	const maxFood = (W.foodCutStartTurn != null && W.turn >= W.foodCutStartTurn) ? MAX_FOOD_CUT : MAX_FOOD_BASE;
	while (W.foods.length < maxFood) spawnFood(W);
	saveWorld(W);

	const alive = W.agents.filter(a => a.hp > 0).length;
	const report = `**멀티 AI 실험 Turn ${W.turn} (${W.isNight ? "🌙 밤" : "☀️ 낮"})** (생존 ${alive}/${W.agents.length})\n` +
		(highlights.length ? highlights.slice(-8).join("\n") : "조용히 시간이 흘렀습니다.");
	console.log(report);
	await sendDiscord(report);
}

main();
