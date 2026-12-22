const fs = require("fs");

/* ===== 기본 설정 ===== */
const STATE_FILE = "world_state.json";
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";
const N = 64;
const REVIVE_TURNS = 5;
const BED_REVIVE_TURNS = 2;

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

function isBlocked(W, x, y, agentName) {
	for (const b of W.buildings) {
		if (b.type === "wall" && Math.hypot(b.x - x, b.y - y) < 1.15) return true;
		if (b.type === "door" && b.by !== agentName && Math.hypot(b.x - x, b.y - y) < 1.15) return true;
	}
	return false;
}

/* 벽/문 충돌을 체크하며 이동 + 이동 거리만큼 배고픔 감소 */
function moveEntity(W, ent, tx, ty, maxStep, agentName) {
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
		if (isBlocked(W, nx, ny, agentName)) { blocked = true; break; }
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
			foods: [], irons: [], buildings: [], wolves: [], smokes: [],
			feed: ["[실험 시작] 각 회사 AI들이 아무런 성격 부여 없이 세계에 깨어났다."],
			history: [], agents: []
		};
		for (let i = 0; i < 160; i++) spawnFood(W);
	}

	W.irons = W.irons || [];
	W.buildings = (W.buildings || []).map(b => ({
		...b,
		hp: b.hp ?? (BUILD_HP[b.type] || 30),
		inv: b.type === "chest" ? (b.inv || { food: 0, mat: 0, iron: 0 }) : b.inv
	}));
	W.wolves = W.wolves || [];
	W.smokes = W.smokes || [];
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
		timeOfDay: W.isNight ? "밤(늑대 출몰)" : "낮",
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
		a.mat++;
		entry.detail = `재료를 모았다. (보유 ${a.mat}개)`;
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
				if (bTarget.type === "chest" && bTarget.inv) {
					a.food += bTarget.inv.food || 0;
					a.mat += bTarget.inv.mat || 0;
					a.iron += bTarget.inv.iron || 0;
					lootTxt = ` (상자 약탈: 음식${bTarget.inv.food || 0} 재료${bTarget.inv.mat || 0} 철${bTarget.inv.iron || 0})`;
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
	const prompt =
		"당신은 64x64 좌표 공간 안에 있다.\n" +
		"물리 법칙: 가만히 있으면 배고픔(hunger)이 줄지 않지만, 이동 거리에 비례해 배고픔이 줄고 전투/파괴 시 배고픔이 -8 빠르게 줄어든다. hunger가 0이면 hp가 깎인다. eat는 food 1개로 hunger+30, hp+10. 죽으면 모든 소지품과 장비가 초기화되고 음식이 떨어지며, 침대(bed)가 있으면 2턴 뒤 침대에서, 없으면 5턴 뒤 가장 먼 곳에서 부활한다.\n" +
		"밤과 늑대: 5턴마다 밤이 오며 늑대(wolves)가 나타나 캐릭터를 추격·공격한다. attack_wolf로 늑대를 죽이면 음식 2개를 얻는다.\n" +
		"지역/제작/건설: 북동쪽 광산(x:47~62,y:2~22)에서 gather_iron으로 철을 캐고 craft로 철검(sword)/철갑옷(armor) 제작(철2). 남쪽(x:14~34,y:40~60)은 식량이 풍부. gather_mat로 재료를 모아 build(campfire:1, hut:2, totem:1, farm:2, wall:1, door:1, chest:2, bed:2) 가능. 벽(wall)은 모두 통과 불가, 문(door)은 주인만 통과 가능. 상자(chest)는 주인만 store/take(item:'food'|'mat'|'iron', amount) 가능하며 타인이 break로 부수면 내용물 약탈. 벽·문·침대도 break로 파괴 가능. smokes에 하늘의 연기 메시지가 보이면 자유롭게 반응할 수 있다.\n" +
		'아래 JSON 객체 하나만 출력하라 (한국어): {"thought":"속마음","speech":null,"action":"move_to|eat|gather_food|gather_mat|gather_iron|craft|build|store|take|break|harvest|steal_farm|give_food|attack|attack_wolf|talk|wander|rest","target":null,"x":null,"y":null,"buildType":null,"craftItem":null,"item":null,"amount":null,"label":null,"memory":null}\n' +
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

	/* 6. 밤 늑대 추격 및 공격 */
	if (W.isNight && W.wolves.length > 0) {
		for (const w of W.wolves) {
			const prey = W.agents.filter(a => a.hp > 0).sort((x, y) => dist(w, x) - dist(w, y))[0];
			if (!prey) break;
			moveEntity(W, w, prey.x, prey.y, 7, null);
			if (dist(w, prey) < 2.8) {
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

	while (W.foods.length < 160) spawnFood(W);
	saveWorld(W);

	const alive = W.agents.filter(a => a.hp > 0).length;
	const report = `**멀티 AI 실험 Turn ${W.turn} (${W.isNight ? "🌙 밤" : "☀️ 낮"})** (생존 ${alive}/${W.agents.length})\n` +
		(highlights.length ? highlights.slice(-8).join("\n") : "조용히 시간이 흘렀습니다.");
	console.log(report);
	await sendDiscord(report);
}

main();
