const fs = require("fs");

/* ===== 기본 설정 ===== */
const STATE_FILE = "world_state.json";
const API_KEY = process.env.GEMINI_API_KEY || "";
const MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-3.8-flash"];
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";

const N = 64;
const NAMES = "아루 모카 타로 누리 카이 소라 바우 미루 다온 루카 하니 토리 나무 별이 곰솔 여울 이든 보리 차돌 새봄".split(" ");
const TRAITS = "호기심이 많다,다정하고 잘 나눈다,욕심이 많다,겁이 많다,사납고 직설적이다,조용히 관찰한다,수다스럽다,혼자가 편하다,의심이 많다,남을 이끌고 싶어한다".split(",");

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
		const x = rnd(1, N - 1), y = rnd(1, N - 1), t = tileAt(x | 0, y | 0);
		if (t === 2 || (t !== 1 && Math.random() < 0.6)) continue;
		W.foods.push({ x, y });
		return;
	}
}

/* ===== 월드 생성 및 불러오기 ===== */
function createWorld() {
	const W = {
		schemaVersion: 2,
		seed: 1 + (Math.random() * 1e9 | 0),
		turn: 0,
		time: 0,
		updatedAt: new Date().toISOString(),
		foods: [],
		feed: ["[세계 시작] 20명의 원시인이 깨어났다."],
		history: [],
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
	const W = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
	W.schemaVersion = 2;
	W.turn = W.turn || 0;
	W.history = W.history || [];
	W.feed = W.feed || [];
	return W;
}

function saveWorld(W) {
	W.updatedAt = new Date().toISOString();
	fs.writeFileSync(STATE_FILE, JSON.stringify(W, null, "\t"), "utf8");
}

/* ===== 행동 및 대화 처리 ===== */
function addFeed(W, text, highlights) {
	W.feed.push(text);
	if (W.feed.length > 100) W.feed = W.feed.slice(-100);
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

function executeAction(W, a, d, highlights, turnLogs) {
	if (!d || a.hp <= 0) return;

	const entry = {
		name: a.name,
		thought: d.thought ? String(d.thought) : null,
		speech: d.speech ? String(d.speech).slice(0, 120) : null,
		action: d.action || "wander",
		detail: ""
	};

	if (entry.thought) {
		a.thoughtHistory.push(entry.thought);
		a.thoughtHistory = a.thoughtHistory.slice(-40);
	}
	if (d.memory) {
		a.memories.push(String(d.memory));
	}
	if (entry.speech) {
		a.chatHistory.push("나: " + entry.speech);
		a.chatHistory = a.chatHistory.slice(-60);
		for (const b of W.agents) {
			if (b !== a && b.hp > 0 && dist(a, b) < 8) {
				b.heard.push(a.name + ": " + entry.speech);
				b.heard = b.heard.slice(-5);
				b.chatHistory.push(a.name + ": " + entry.speech);
				b.chatHistory = b.chatHistory.slice(-60);
			}
		}
		addFeed(W, `${a.name} "${entry.speech}"`, highlights);
	}

	const act = entry.action;
	const target = d.target ? W.agents.find(b => b.name === d.target && b.hp > 0) : null;

	if (act === "eat" && a.food > 0) {
		a.food--;
		a.hunger = clamp(a.hunger + 30);
		a.hp = clamp(a.hp + 10);
		entry.detail = "음식을 먹어 허기와 체력을 회복했다.";
		addFeed(W, `${a.name}이(가) 음식을 먹었다`);
	} else if (act === "gather_food") {
		let f = null;
		for (const q of W.foods) if (!f || dist(a, q) < dist(a, f)) f = q;
		if (f) {
			a.x = f.x; a.y = f.y;
			W.foods.splice(W.foods.indexOf(f), 1);
			a.food++;
			entry.detail = "주변에서 먹을 것을 주웠다.";
		} else {
			entry.detail = "먹을 것을 찾았지만 보이지 않았다.";
		}
	} else if (act === "give_food" && target && a.food > 0) {
		a.x = target.x + rnd(-1, 1); a.y = target.y + rnd(-1, 1);
		a.food--; target.food++;
		target.heard.push(`${a.name}이(가) 나에게 음식을 주었다`);
		entry.detail = `${target.name}에게 음식을 나눠주었다.`;
		addFeed(W, `${a.name} → ${target.name} 음식을 나눠줌`, highlights);
	} else if (act === "attack" && target) {
		a.x = target.x + rnd(-1, 1); a.y = target.y + rnd(-1, 1);
		target.hp = clamp(target.hp - 12);
		const loot = target.food > 0;
		if (loot) { target.food--; a.food++; }
		target.heard.push(`${a.name}이(가) 나를 공격했다${loot ? " 그리고 음식을 빼앗았다" : ""}`);
		entry.detail = `${target.name}을(를) 공격했다${loot ? " (음식 약탈)" : ""}.`;
		addFeed(W, `[공격] ${a.name}이(가) ${target.name}을(를) 공격!`, highlights);
		if (target.hp <= 0) {
			entry.detail += ` ${target.name}이(가) 쓰러졌다.`;
			addFeed(W, `[사망] ${target.name}이(가) 쓰러졌다`, highlights);
		}
	} else if (act === "move_to" && isFinite(d.x) && isFinite(d.y)) {
		a.x = Math.max(1, Math.min(N - 2, Number(d.x)));
		a.y = Math.max(1, Math.min(N - 2, Number(d.y)));
		entry.detail = `(${a.x | 0}, ${a.y | 0}) 쪽으로 이동했다.`;
	} else if (act === "rest") {
		entry.detail = "제자리에서 잠시 쉬었다.";
	} else {
		a.x = Math.max(1, Math.min(N - 2, a.x + rnd(-6, 6)));
		a.y = Math.max(1, Math.min(N - 2, a.y + rnd(-6, 6)));
		entry.detail = "주변을 이리저리 돌아다녔다.";
	}

	turnLogs.push(entry);
}

/* ===== Gemini 배치 사고 (자동 재시도 + 모델 폴백) ===== */
async function thinkBatch(W, batch) {
	if (!API_KEY) throw new Error("GEMINI_API_KEY가 설정되지 않음");

	const prompt =
		"원시시대 사람들이다. 각자 자신의 성격, 상태, 기억에 따라 독립적으로 생각하고 행동을 자유롭게 정하라. 규칙: 허기는 점점 줄고 0이면 체력이 깎인다. eat는 가진 음식을 먹는다. 친교, 나눔, 약탈, 무리 짓기, 혼자 지내기는 모두 본인 선택이다. 각 인물은 자기 입력 정보만 안다.\n" +
		'JSON 배열만 출력: [{"name":"","thought":"한국어 1~2문장","speech":null,"action":"move_to|eat|gather_food|give_food|attack|talk|wander|rest","target":null,"x":null,"y":null,"memory":null}]\n' +
		"target은 주변 사람 이름, x,y는 move_to 좌표(0~63), memory는 평생 기억할 일만.\n" +
		JSON.stringify(batch.map(a => view(W, a)));

	let lastErr = null;
	for (const model of MODELS) {
		for (let attempt = 1; attempt <= 2; attempt++) {
			try {
				const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
					method: "POST",
					headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
					body: JSON.stringify({
						contents: [{ parts: [{ text: prompt }] }],
						generationConfig: { responseMimeType: "application/json" }
					})
				});
				if (!res.ok) throw new Error(`${model} HTTP ${res.status}`);
				const data = await res.json();
				const text = data.candidates[0].content.parts.map(p => p.text || "").join("");
				console.log(`성공: ${model} (${attempt}회차)`);
				return JSON.parse(text);
			} catch (err) {
				lastErr = err;
				console.warn(`실패 (${model}, ${attempt}회차): ${err.message}`);
				await sleep(4000);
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
	const highlights = [];
	const turnLogs = [];
	W.turn += 1;
	W.time += 15;

	const alive = W.agents.filter(a => a.hp > 0);
	if (alive.length === 0) {
		console.log("생존자가 없습니다.");
		return;
	}

	for (const a of alive) {
		a.hunger = clamp(a.hunger - 5);
		if (a.hunger === 0) a.hp = clamp(a.hp - 10);
		if (a.hp <= 0) {
			addFeed(W, `[사망] ${a.name}이(가) 굶주림으로 쓰러졌다`, highlights);
			turnLogs.push({ name: a.name, thought: null, speech: null, action: "death", detail: "굶주림으로 쓰러졌다." });
		}
	}

	const active = W.agents.filter(a => a.hp > 0).sort(() => Math.random() - 0.5).slice(0, 6);
	let apiStatus = "정상";
	try {
		const decisions = await thinkBatch(W, active);
		for (const d of decisions) {
			const a = active.find(x => x.name === d.name);
			if (a) {
				a.heard = [];
				executeAction(W, a, d, highlights, turnLogs);
			}
		}
	} catch (err) {
		apiStatus = `API 일시 오류 (${err.message})`;
		console.error("모든 모델 실패:", err.message);
	}

	W.history.push({
		turn: W.turn,
		at: new Date().toISOString(),
		status: apiStatus,
		logs: turnLogs
	});
	if (W.history.length > 100) W.history = W.history.slice(-100);

	while (W.foods.length < 150) spawnFood(W);
	saveWorld(W);

	const survivors = W.agents.filter(a => a.hp > 0).length;
	const report = `**원시의 마음 Turn ${W.turn}** (생존 ${survivors}/${W.agents.length})\n` +
		(highlights.length ? highlights.slice(-8).join("\n") : "조용히 시간이 흘렀습니다.");
	console.log(report);
	await sendDiscord(report);
}

main();
