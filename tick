const fs = require("fs");

/* ===== 기본 설정 ===== */
const STATE_FILE = "world_state.json";
const API_KEY = process.env.GEMINI_API_KEY || "";
const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";

const N = 64;
const NAMES = "아루 모카 타로 누리 카이 소라 바우 미루 다온 루카 하니 토리 나무 별이 곰솔 여울 이든 보리 차돌 새봄".split(" ");
const TRAITS = "호기심이 많다,다정하고 잘 나눈다,욕심이 많다,겁이 많다,사납고 직설적이다,조용히 관찰한다,수다스럽다,혼자가 편하다,의심이 많다,남을 이끌고 싶어한다".split(",");

const rnd = (a, b) => a + Math.random() * (b - a);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = v => Math.max(0, Math.min(100, v));

/* ===== 지형 판정 (HTML 뷰어와 동일) ===== */
function tileAt(x, y) {
	const river = Math.abs(x - (46 + Math.sin(y / 7) * 6));
	const forest = Math.hypot(x - 15, y - 18) < 14 || Math.hypot(x - 24, y - 50) < 11;
	const rocky = Math.hypot(x - 55, y - 12) < 11;
	const center = Math.hypot(x - 32, y - 32) < 8;
	return river < 2 ? 2 : center ? 4 : rocky ? 3 : forest ? 1 : 0;
}

function spawnFood(W) {
	for (let i = 0; i < 50; i++) {
		const x = rnd(1, N - 1), y = rnd(1, N - 1), t = tileAt(x | 0, y | 0);
		if (t === 2 || (t !== 1 && Math.random() < 0.6)) continue;
		W.foods.push({ x, y });
		return;
	}
}

/* ===== 월드 생성 및 불러오기 ===== */
function createWorld() {
	const W = {
		schemaVersion: 1,
		seed: 1 + (Math.random() * 1e9 | 0),
		time: 0,
		foods: [],
		feed: ["[세계 시작] 20명의 원시인이 깨어났다."],
		agents: NAMES.map((name, i) => ({
			id: i, name, trait: TRAITS[i % 10],
			x: rnd(27, 37), y: rnd(27, 37),
			hp: 80, hunger: 80, food: 1,
			memories: [], thoughtHistory: [], chatHistory: [], heard: [], task: null
		}))
	};
	for (let i = 0; i < 150; i++) spawnFood(W);
	return W;
}

function loadWorld() {
	if (!fs.existsSync(STATE_FILE)) return createWorld();
	return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
}

function saveWorld(W) {
	fs.writeFileSync(STATE_FILE, JSON.stringify(W, null, "\t"), "utf8");
}

/* ===== 행동 및 대화 처리 ===== */
function addFeed(W, text, highlights) {
	W.feed.push(text);
	if (W.feed.length > 80) W.feed = W.feed.slice(-80);
	if (highlights) highlights.push(text);
}

function view(W, a) {
	return {
		name: a.name, trait: a.trait, hp: a.hp | 0, hunger: a.hunger | 0, food: a.food,
		pos: [a.x | 0, a.y | 0],
		people: W.agents.filter(b => b !== a && b.hp > 0 && dist(a, b) < 9).map(b => ({ name: b.name, dist: +dist(a, b).toFixed(1) })),
		foods: W.foods.filter(f => dist(a, f) < 9).slice(0, 6).map(f => [f.x | 0, f.y | 0]),
		heard: a.heard,
		memories: a.memories.slice(-12),
		lastThought: a.thoughtHistory.at(-1) || null
	};
}

function executeAction(W, a, d, highlights) {
	if (!d || a.hp <= 0) return;

	if (d.thought) {
		a.thoughtHistory.push(String(d.thought));
		a.thoughtHistory = a.thoughtHistory.slice(-40);
	}
	if (d.memory) {
		a.memories.push(String(d.memory));
	}
	if (d.speech) {
		const text = String(d.speech).slice(0, 120);
		a.chatHistory.push("나: " + text);
		a.chatHistory = a.chatHistory.slice(-60);
		for (const b of W.agents) {
			if (b !== a && b.hp > 0 && dist(a, b) < 8) {
				b.heard.push(a.name + ": " + text);
				b.heard = b.heard.slice(-5);
				b.chatHistory.push(a.name + ": " + text);
				b.chatHistory = b.chatHistory.slice(-60);
			}
		}
		addFeed(W, `${a.name} "${text}"`, highlights);
	}

	const act = d.action || "wander";
	const target = d.target ? W.agents.find(b => b.name === d.target && b.hp > 0) : null;

	if (act === "eat" && a.food > 0) {
		a.food--;
		a.hunger = clamp(a.hunger + 30);
		a.hp = clamp(a.hp + 10);
		addFeed(W, `${a.name}이(가) 음식을 먹었다`);
	} else if (act === "gather_food") {
		let f = null;
		for (const q of W.foods) if (!f || dist(a, q) < dist(a, f)) f = q;
		if (f) {
			a.x = f.x; a.y = f.y;
			W.foods.splice(W.foods.indexOf(f), 1);
			a.food++;
		}
	} else if (act === "give_food" && target && a.food > 0) {
		a.x = target.x + rnd(-1, 1); a.y = target.y + rnd(-1, 1);
		a.food--; target.food++;
		target.heard.push(`${a.name}이(가) 나에게 음식을 주었다`);
		addFeed(W, `${a.name} → ${target.name} 음식을 나눠줌`, highlights);
	} else if (act === "attack" && target) {
		a.x = target.x + rnd(-1, 1); a.y = target.y + rnd(-1, 1);
		target.hp = clamp(target.hp - 12);
		const loot = target.food > 0;
		if (loot) { target.food--; a.food++; }
		target.heard.push(`${a.name}이(가) 나를 공격했다${loot ? " 그리고 음식을 빼앗았다" : ""}`);
		addFeed(W, `⚔️ ${a.name}이(가) ${target.name}을(를) 공격!`, highlights);
		if (target.hp <= 0) addFeed(W, `💀 ${target.name}이(가) 쓰러졌다`, highlights);
	} else if (act === "move_to" && isFinite(d.x) && isFinite(d.y)) {
		a.x = Math.max(1, Math.min(N - 2, Number(d.x)));
		a.y = Math.max(1, Math.min(N - 2, Number(d.y)));
	} else if (act === "wander") {
		a.x = Math.max(1, Math.min(N - 2, a.x + rnd(-6, 6)));
		a.y = Math.max(1, Math.min(N - 2, a.y + rnd(-6, 6)));
	}
}

/* ===== Gemini 배치 사고 ===== */
async function thinkBatch(W, batch) {
	if (!API_KEY) {
		return batch.map(a => ({
			name: a.name,
			thought: a.hunger < 60 ? "배가 고프다. 먹을 걸 찾아야지." : "주변을 천천히 둘러보자.",
			speech: null,
			action: a.food > 0 && a.hunger < 65 ? "eat" : a.food < 2 ? "gather_food" : "wander",
			target: null, x: null, y: null, memory: null
		}));
	}

	const prompt =
		"원시시대 사람들이다. 각자 자신의 성격, 상태, 기억에 따라 독립적으로 생각하고 행동을 자유롭게 정하라. 규칙: 허기는 점점 줄고 0이면 체력이 깎인다. eat는 가진 음식을 먹는다. 친교, 나눔, 약탈, 무리 짓기, 혼자 지내기는 모두 본인 선택이다. 각 인물은 자기 입력 정보만 안다.\n" +
		'JSON 배열만 출력: [{"name":"","thought":"한국어 1~2문장","speech":null,"action":"move_to|eat|gather_food|give_food|attack|talk|wander|rest","target":null,"x":null,"y":null,"memory":null}]\n' +
		"target은 주변 사람 이름, x,y는 move_to 좌표(0~63), memory는 평생 기억할 일만.\n" +
		JSON.stringify(batch.map(a => view(W, a)));

	const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
		body: JSON.stringify({
			contents: [{ parts: [{ text: prompt }] }],
			generationConfig: { responseMimeType: "application/json" }
		})
	});

	if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${await res.text()}`);
	const data = await res.json();
	const text = data.candidates[0].content.parts.map(p => p.text || "").join("");
	return JSON.parse(text);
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
	const highlights = [];
	W.time += 15;

	const alive = W.agents.filter(a => a.hp > 0);
	if (alive.length === 0) {
		console.log("생존자가 없습니다.");
		return;
	}

	// 시간 경과에 따른 허기/체력 감소
	for (const a of alive) {
		a.hunger = clamp(a.hunger - 5);
		if (a.hunger === 0) a.hp = clamp(a.hp - 10);
		if (a.hp <= 0) addFeed(W, `💀 ${a.name}이(가) 굶주림으로 쓰러졌다`, highlights);
	}

	// 살아있는 AI 중 랜덤 6명씩 생각하게 하기 (무료 한도 절약)
	const active = W.agents.filter(a => a.hp > 0).sort(() => Math.random() - 0.5).slice(0, 6);
	try {
		const decisions = await thinkBatch(W, active);
		for (const d of decisions) {
			const a = active.find(x => x.name === d.name);
			if (a) {
				a.heard = [];
				executeAction(W, a, d, highlights);
			}
		}
	} catch (err) {
		console.error("AI 사고 실패:", err.message);
	}

	while (W.foods.length < 150) spawnFood(W);
	saveWorld(W);

	const survivors = W.agents.filter(a => a.hp > 0).length;
	const report = `🌿 **원시의 마음 리포트** (생존 ${survivors}/${W.agents.length})\n` +
		(highlights.length ? highlights.slice(-8).join("\n") : "조용히 시간이 흘렀습니다.");
	console.log(report);
	await sendDiscord(report);
}

main();
