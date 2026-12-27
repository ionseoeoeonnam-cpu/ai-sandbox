/**
 * world_map.js
 * 20x14 월드맵 이동 + 턴별 일반/특수 자원 채집 모듈
 * GameCore.registerModule("world", ...) 표준 연결
 */

const MAP_WIDTH = 20;
const MAP_HEIGHT = 14;

const TERRAINS = {
  plain: { id: "plain", name: "평지", cost: 1, passable: true, icon: "" },
  forest: { id: "forest", name: "숲", cost: 2, passable: true, icon: "🌲" },
  water: { id: "water", name: "강/물", cost: 3, passable: true, icon: "🌊" },
  mountain: { id: "mountain", name: "산맥", cost: Infinity, passable: false, icon: "⛰️" },
  special: { id: "special", name: "특수 지대", cost: 2, passable: true, icon: "✨" },
};

const RESOURCE_NODES = {
  food_farm: {
    id: "food_farm",
    name: "비옥한 농지",
    icon: "🌾",
    category: "normal",
    targetBucket: "resources",
    targetKey: "food_t1",
    resName: "식량",
    baseAmount: 20,
    desc: "매 턴 식량(T1)을 안정적으로 수확합니다.",
  },
  gold_mine: {
    id: "gold_mine",
    name: "황금 광산",
    icon: "🪙",
    category: "normal",
    targetBucket: "resources",
    targetKey: "gold",
    resName: "황금",
    baseAmount: 15,
    desc: "매 턴 국가 재정의 핵심인 황금을 채굴합니다.",
  },
  wood_grove: {
    id: "wood_grove",
    name: "고목 벌목지",
    icon: "🪵",
    category: "normal",
    targetBucket: "materials",
    targetKey: "wood",
    resName: "목재",
    baseAmount: 18,
    desc: "매 턴 건설·제작에 쓰이는 목재를 벌목합니다.",
  },
  tactical_crystal: {
    id: "tactical_crystal",
    name: "전술 결정 맥",
    icon: "💎",
    category: "special",
    targetBucket: "materials",
    targetKey: "tactical_crystal",
    resName: "전술 결정",
    baseAmount: 1,
    desc: "희귀 특수 스킬·장비 제작 재료인 전술 결정을 채집합니다.",
  },
  rad_core: {
    id: "rad_core",
    name: "방사능 코어",
    icon: "☢️",
    category: "special",
    targetBucket: "materials",
    targetKey: "rad_core",
    resName: "방사능 코어",
    baseAmount: 2,
    bonusGold: 25,
    fatigueGain: 25,
    desc: "고급 코어(+2)와 보너스 황금(+25)을 얻지만, 매 턴 방사능 피로도(+25, 수비대 50% 저항)가 누적됩니다.",
  },
  ancient_relic: {
    id: "ancient_relic",
    name: "고대 유물 유적",
    icon: "🏺",
    category: "special",
    targetBucket: "materials",
    targetKey: "ancient_relic",
    resName: "고대 유물",
    requiredTurns: 3,
    rewardRelic: 1,
    rewardCrystal: 3,
    rewardGold: 100,
    desc: "총 3턴 동안 발굴을 완료하면 고대 유물 +1, 전술 결정 +3, 황금 +100을 획득합니다. (1회성)",
  },
  sanctuary: {
    id: "sanctuary",
    name: "성지 / 온천",
    icon: "♨️",
    category: "special",
    targetBucket: null,
    targetKey: null,
    resName: "회복 지대",
    fatigueHeal: 35,
    hpHeal: 25,
    desc: "타일 위 또는 상하좌우 인접 1칸의 아군 피로도(-35)와 체력(+25)을 매 턴 회복합니다.",
  },
};

const DEFAULT_WORLD_UNITS = [
  {
    id: "scout",
    name: "정찰대",
    icon: "🧭",
    x: 2,
    y: 6,
    ap: 6,
    maxAp: 6,
    hp: 100,
    maxHp: 100,
    fatigue: 0,
    gatherMult: 1.0,
    radResist: 0,
  },
  {
    id: "gatherer",
    name: "채집단",
    icon: "⛏️",
    x: 3,
    y: 7,
    ap: 4,
    maxAp: 4,
    hp: 100,
    maxHp: 100,
    fatigue: 0,
    gatherMult: 1.5,
    radResist: 0,
  },
  {
    id: "guard",
    name: "수비대",
    icon: "🛡️",
    x: 2,
    y: 8,
    ap: 5,
    maxAp: 5,
    hp: 120,
    maxHp: 120,
    fatigue: 0,
    gatherMult: 1.0,
    radResist: 0.5,
  },
];

const DEFAULT_MATERIALS = {
  wood: 50,
  tactical_crystal: 0,
  rad_core: 0,
  ancient_relic: 0,
};

/**
 * 20x14 전략 맵 생성 (항상 동일한 지형·자원 배치 보장)
 */
function buildWorldMapData() {
  const grid = [];

  for (let y = 0; y < MAP_HEIGHT; y++) {
    const row = [];
    for (let x = 0; x < MAP_WIDTH; x++) {
      let terrain = "plain";

      // 중앙 남북 종단 강 (y=4, y=10에 도하용 여울/평지 배치)
      if ((x === 9 || (x === 10 && y >= 5 && y <= 8)) && y !== 4 && y !== 10) {
        terrain = "water";
      }

      // 북부/남부/동부 산맥 (전략적 요충지 형성)
      const mountainCoords = [
        [6, 1], [6, 2], [7, 2],
        [13, 1], [14, 1], [14, 2],
        [5, 11], [6, 11], [6, 12],
        [13, 10], [13, 11], [14, 11],
        [16, 6], [16, 7],
      ];
      if (mountainCoords.some(([mx, my]) => mx === x && my === y)) {
        terrain = "mountain";
      }

      // 숲 지대
      const forestCoords = [
        [1, 2], [2, 2], [3, 2], [2, 3], [4, 4], [5, 4],
        [1, 10], [2, 11], [3, 11], [4, 10],
        [11, 2], [12, 3], [12, 4], [11, 9], [12, 9], [12, 12],
        [15, 4], [16, 4], [17, 9], [18, 9],
      ];
      if (terrain === "plain" && forestCoords.some(([fx, fy]) => fx === x && fy === y)) {
        terrain = "forest";
      }

      row.push({
        x,
        y,
        terrain,
        node: null,
      });
    }
    grid.push(row);
  }

  // 시작 지점 인근(x:1~4, y:5~9)은 항상 이동 가능한 평지 보장
  for (let y = 5; y <= 9; y++) {
    for (let x = 1; x <= 4; x++) {
      grid[y][x].terrain = "plain";
    }
  }

  // 일반 자원 노드 배치
  const normalPlacements = [
    // 식량 (농지)
    [4, 6, "food_farm", "plain"],
    [5, 8, "food_farm", "plain"],
    [7, 5, "food_farm", "plain"],
    [11, 6, "food_farm", "plain"],
    [14, 8, "food_farm", "plain"],
    // 황금 (광산)
    [6, 3, "gold_mine", "plain"],
    [7, 10, "gold_mine", "plain"],
    [12, 5, "gold_mine", "plain"],
    [15, 11, "gold_mine", "plain"],
    // 목재 (숲)
    [2, 3, "wood_grove", "forest"],
    [4, 10, "wood_grove", "forest"],
    [12, 3, "wood_grove", "forest"],
    [16, 4, "wood_grove", "forest"],
  ];

  normalPlacements.forEach(([x, y, nodeId, forcedTerrain]) => {
    grid[y][x].terrain = forcedTerrain;
    grid[y][x].node = nodeId;
  });

  // 특수 자원 노드 배치 (소량, 희귀)
  const specialPlacements = [
    // 전술 결정 (3곳)
    [8, 1, "tactical_crystal"],
    [14, 5, "tactical_crystal"],
    [11, 12, "tactical_crystal"],
    // 방사능 코어 (2곳)
    [18, 3, "rad_core"],
    [18, 11, "rad_core"],
    // 고대 유물 (2곳)
    [17, 1, "ancient_relic"],
    [17, 12, "ancient_relic"],
    // 성지/온천 (2곳 — 중부 1곳, 동부 방사능 지대 인근 1곳)
    [5, 5, "sanctuary"],
    [15, 7, "sanctuary"],
  ];

  specialPlacements.forEach(([x, y, nodeId]) => {
    grid[y][x].terrain = "special";
    grid[y][x].node = nodeId;
  });

  return grid;
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function tileKey(x, y) {
  return `${x}_${y}`;
}

/**
 * 월드맵 모듈 본체
 */
const WorldMapModule = {
  container: null,
  core: null,
  mounted: false,
  saving: false,

  mapGrid: buildWorldMapData(),
  selectedUnitId: null,
  selectedTile: { x: 2, y: 6 },
  reachableMap: new Map(), // "x_y" -> minCost
  zoomScale: 1.0,
  turnLogs: [],

  /**
   * 모듈 마운트
   */
  mount(containerOrCtx, maybeCore) {
    const core =
      maybeCore ||
      (containerOrCtx && containerOrCtx.core) ||
      window.GameCore ||
      null;

    const el =
      containerOrCtx instanceof HTMLElement
        ? containerOrCtx
        : (containerOrCtx && containerOrCtx.container) ||
          document.getElementById("module-world");

    if (!el) return;

    this.core = core;
    this.container = el;

    if (!this.mounted) {
      this.mounted = true;
      this.container.classList.remove("module-placeholder");
      this.container.classList.add("wm-mounted");
      this.renderShell();
      this.bindStaticEvents();
    }

    this.ensurePlayerWorldData();
    this.selectDefaultUnitIfNeeded();
    this.renderAll();
  },

  /**
   * 탭 전환 시 최신 코어 상태와 동기화
   */
  onShow() {
    if (!this.mounted) {
      const el = document.getElementById("module-world");
      if (el) this.mount(el, window.GameCore);
      return;
    }
    this.core = window.GameCore || this.core;
    this.ensurePlayerWorldData();
    this.selectDefaultUnitIfNeeded();
    this.renderAll();
  },

  /**
   * 외부 코어에서 플레이어 상태 갱신 통보 시 호출
   */
  syncFromCore() {
    if (!this.mounted) return;
    this.ensurePlayerWorldData();
    this.renderAll();
  },

  /**
   * 현재 로그인된 플레이어 객체 획득 및 누락 필드 안전 보정
   */
  getPlayer() {
    const core = this.core || window.GameCore;
    if (!core || !core.state || !core.state.player) return null;
    return core.state.player;
  },

  ensurePlayerWorldData() {
    const player = this.getPlayer();
    if (!player) return null;

    if (!player.resources || typeof player.resources !== "object") {
      player.resources = { food_t1: 0, gold: 0 };
    }
    if (typeof player.resources.food_t1 !== "number") player.resources.food_t1 = 0;
    if (typeof player.resources.gold !== "number") player.resources.gold = 0;

    if (!player.materials || typeof player.materials !== "object") {
      player.materials = deepClone(DEFAULT_MATERIALS);
    } else {
      Object.keys(DEFAULT_MATERIALS).forEach((k) => {
        if (typeof player.materials[k] !== "number") {
          player.materials[k] = DEFAULT_MATERIALS[k];
        }
      });
    }

    if (typeof player.worldTurn !== "number" || player.worldTurn < 1) {
      player.worldTurn = 1;
    }

    // 배열/객체 모두 안전하게 정규화 (Firebase RTDB/Firestore 호환)
    let rawUnits = player.worldUnits;
    if (rawUnits && !Array.isArray(rawUnits) && typeof rawUnits === "object") {
      rawUnits = Object.values(rawUnits);
    }
    if (!Array.isArray(rawUnits) || rawUnits.length === 0) {
      player.worldUnits = deepClone(DEFAULT_WORLD_UNITS);
    } else {
      player.worldUnits = rawUnits.map((u, idx) => {
        const base = DEFAULT_WORLD_UNITS[idx] || DEFAULT_WORLD_UNITS[0];
        return {
          id: u.id || base.id,
          name: u.name || base.name,
          icon: u.icon || base.icon,
          x: typeof u.x === "number" ? Math.max(0, Math.min(MAP_WIDTH - 1, u.x)) : base.x,
          y: typeof u.y === "number" ? Math.max(0, Math.min(MAP_HEIGHT - 1, u.y)) : base.y,
          ap: typeof u.ap === "number" ? u.ap : base.ap,
          maxAp: typeof u.maxAp === "number" ? u.maxAp : base.maxAp,
          hp: typeof u.hp === "number" ? u.hp : base.hp,
          maxHp: typeof u.maxHp === "number" ? u.maxHp : base.maxHp,
          fatigue: typeof u.fatigue === "number" ? u.fatigue : 0,
          gatherMult: typeof u.gatherMult === "number" ? u.gatherMult : base.gatherMult,
          radResist: typeof u.radResist === "number" ? u.radResist : base.radResist,
        };
      });
    }

    if (!player.worldRelics || typeof player.worldRelics !== "object") {
      player.worldRelics = {};
    }

    return player;
  },

  selectDefaultUnitIfNeeded() {
    const player = this.getPlayer();
    if (!player || !player.worldUnits || player.worldUnits.length === 0) return;
    if (!this.selectedUnitId || !player.worldUnits.some((u) => u.id === this.selectedUnitId)) {
      this.selectedUnitId = player.worldUnits[0].id;
      this.selectedTile = { x: player.worldUnits[0].x, y: player.worldUnits[0].y };
    }
    this.recomputeReachable();
  },

  /**
   * 뼈대 HTML 렌더링 (최초 1회)
   */
  renderShell() {
    this.container.innerHTML = `
      <div class="wm-layout">
        <!-- 좌측(모바일 상단): 대형 인터랙티브 20x14 맵 영역 -->
        <div class="wm-map-stage">
          <div class="wm-map-toolbar">
            <div class="wm-toolbar-left">
              <span id="wm-turn-badge" class="wm-turn-pill">제 1턴</span>
              <span id="wm-status-hint" class="wm-toolbar-hint">인원을 클릭해 이동 가능 칸을 확인하세요.</span>
            </div>
            <div class="wm-zoom-controls">
              <button id="wm-zoom-out" type="button" class="wm-zoom-btn" title="축소">－</button>
              <button id="wm-zoom-reset" type="button" class="wm-zoom-btn" title="100% 초기화">100%</button>
              <button id="wm-zoom-in" type="button" class="wm-zoom-btn" title="확대">＋</button>
            </div>
          </div>

          <div id="wm-map-viewport" class="wm-map-viewport">
            <div id="wm-grid" class="wm-grid"></div>
          </div>

          <div class="wm-map-legend">
            <span class="wm-legend-item">🌾 식량(농지)</span>
            <span class="wm-legend-item">🪙 황금(광산)</span>
            <span class="wm-legend-item">🪵 목재(숲)</span>
            <span class="wm-legend-item">💎 전술 결정</span>
            <span class="wm-legend-item">☢️ 방사능 코어</span>
            <span class="wm-legend-item">🏺 고대 유물</span>
            <span class="wm-legend-item">♨️ 성지/온천</span>
            <span class="wm-legend-item">⛰️ 산맥(불가)</span>
          </div>
        </div>

        <!-- 우측(모바일 하단): 명령 & 현황판 패널 -->
        <aside class="wm-side-panel">
          <!-- 턴 진행 버튼 -->
          <div class="wm-panel-card">
            <div class="wm-panel-title">
              <span>⚡ 턴 명령 & 채집 정산</span>
              <span id="wm-save-badge" class="badge badge-ok">준비됨</span>
            </div>
            <div class="wm-turn-actions">
              <button id="wm-btn-next-turn" type="button" class="btn btn-gold btn-full">
                ⏭️ 다음 턴 진행 (채집 정산)
              </button>
            </div>
          </div>

          <!-- 내 자원 채집 현황판 -->
          <div class="wm-panel-card">
            <div class="wm-panel-title">
              <span>📦 내 자원 채집 현황판</span>
              <span class="badge badge-cyan">턴당 예상</span>
            </div>
            <div class="wm-res-group-label">일반 자원</div>
            <div id="wm-normal-res-grid" class="wm-res-grid"></div>
            <div class="wm-res-group-label">특수 자원 (희귀)</div>
            <div id="wm-special-res-grid" class="wm-res-grid"></div>
          </div>

          <!-- 배치 인원 3팀 -->
          <div class="wm-panel-card">
            <div class="wm-panel-title">
              <span>🚩 파견 인원 (클릭해 선택)</span>
              <span id="wm-ap-summary" class="badge badge-neutral">AP --</span>
            </div>
            <div id="wm-unit-list" class="wm-unit-list"></div>
          </div>

          <!-- 선택 타일 상세 정보 -->
          <div class="wm-panel-card">
            <div class="wm-panel-title">
              <span>🔍 선택 타일 정보</span>
              <span id="wm-tile-coord" class="badge badge-neutral">(0, 0)</span>
            </div>
            <div id="wm-tile-detail" class="wm-tile-detail"></div>
          </div>

          <!-- 턴 채집 로그 -->
          <div class="wm-panel-card">
            <div class="wm-panel-title">
              <span>📜 턴 채집 & 상태 로그</span>
            </div>
            <div id="wm-log-list" class="wm-log-list">
              <div class="wm-log-entry">인원을 자원 타일로 이동한 뒤 <strong>[다음 턴 진행]</strong>을 눌러 채집을 시작하세요.</div>
            </div>
          </div>
        </aside>
      </div>
    `;
  },

  /**
   * 정적 UI 이벤트 바인딩 (줌, 드래그 팬, 다음 턴, 타일 클릭 위임)
   */
  bindStaticEvents() {
    const viewport = this.container.querySelector("#wm-map-viewport");
    const gridEl = this.container.querySelector("#wm-grid");
    const btnZoomIn = this.container.querySelector("#wm-zoom-in");
    const btnZoomOut = this.container.querySelector("#wm-zoom-out");
    const btnZoomReset = this.container.querySelector("#wm-zoom-reset");
    const btnNextTurn = this.container.querySelector("#wm-btn-next-turn");

    // 줌 버튼
    btnZoomIn.addEventListener("click", () => this.setZoom(this.zoomScale + 0.15));
    btnZoomOut.addEventListener("click", () => this.setZoom(this.zoomScale - 0.15));
    btnZoomReset.addEventListener("click", () => this.setZoom(1.0));

    // 다음 턴 버튼
    btnNextTurn.addEventListener("click", () => this.handleNextTurn());

    // 마우스 드래그 스크롤 (PC 및 넓은 맵 탐색)
    let isPointerDown = false;
    let movedDistance = 0;
    let startX = 0;
    let startY = 0;
    let scrollLeftStart = 0;
    let scrollTopStart = 0;

    viewport.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      isPointerDown = true;
      movedDistance = 0;
      startX = e.clientX;
      startY = e.clientY;
      scrollLeftStart = viewport.scrollLeft;
      scrollTopStart = viewport.scrollTop;
      viewport.classList.add("is-dragging");
    });

    window.addEventListener("mousemove", (e) => {
      if (!isPointerDown) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      movedDistance = Math.hypot(dx, dy);
      if (movedDistance > 4) {
        viewport.scrollLeft = scrollLeftStart - dx;
        viewport.scrollTop = scrollTopStart - dy;
      }
    });

    window.addEventListener("mouseup", () => {
      if (!isPointerDown) return;
      isPointerDown = false;
      viewport.classList.remove("is-dragging");
    });

    // 타일 클릭 위임 (드래그 중 오작동 방지)
    gridEl.addEventListener("click", (e) => {
      if (movedDistance > 7) {
        movedDistance = 0;
        return;
      }
      const tileEl = e.target.closest(".wm-tile");
      if (!tileEl) return;
      const x = Number(tileEl.dataset.x);
      const y = Number(tileEl.dataset.y);
      this.handleTileClick(x, y);
    });
  },

  setZoom(nextScale) {
    this.zoomScale = Math.max(0.65, Math.min(1.65, Number(nextScale.toFixed(2))));
    const gridEl = this.container.querySelector("#wm-grid");
    const resetBtn = this.container.querySelector("#wm-zoom-reset");
    const baseSize = window.innerWidth >= 1280 ? 44 : window.innerWidth >= 900 ? 40 : 38;
    const computed = Math.round(baseSize * this.zoomScale);
    gridEl.style.setProperty("--tile-size", `${computed}px`);
    resetBtn.textContent = `${Math.round(this.zoomScale * 100)}%`;
  },

  /**
   * Dijkstra 최소 AP 이동 가능 범위 계산
   */
  recomputeReachable() {
    this.reachableMap.clear();
    const player = this.getPlayer();
    if (!player || !this.selectedUnitId) return;

    const unit = player.worldUnits.find((u) => u.id === this.selectedUnitId);
    if (!unit || unit.ap <= 0) return;

    const occupiedSet = new Set(
      player.worldUnits
        .filter((u) => u.id !== unit.id)
        .map((u) => tileKey(u.x, u.y))
    );

    const dist = new Map();
    const startKey = tileKey(unit.x, unit.y);
    dist.set(startKey, 0);

    const queue = [{ x: unit.x, y: unit.y, cost: 0 }];
    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    while (queue.length > 0) {
      queue.sort((a, b) => a.cost - b.cost);
      const cur = queue.shift();
      const curKey = tileKey(cur.x, cur.y);
      if (cur.cost > (dist.get(curKey) ?? Infinity)) continue;

      for (const [dx, dy] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;

        const tile = this.mapGrid[ny][nx];
        const terrainInfo = TERRAINS[tile.terrain];
        if (!terrainInfo || !terrainInfo.passable) continue;

        const nextCost = cur.cost + terrainInfo.cost;
        if (nextCost > unit.ap) continue;

        const nKey = tileKey(nx, ny);
        if (nextCost < (dist.get(nKey) ?? Infinity)) {
          dist.set(nKey, nextCost);
          queue.push({ x: nx, y: ny, cost: nextCost });
        }
      }
    }

    dist.forEach((cost, key) => {
      if (key !== startKey && !occupiedSet.has(key)) {
        this.reachableMap.set(key, cost);
      }
    });
  },

  /**
   * 타일 클릭 처리 (인원 선택 / 이동 / 정보 조회)
   */
  async handleTileClick(x, y) {
    const player = this.ensurePlayerWorldData();
    if (!player) return;

    const clickedUnit = player.worldUnits.find((u) => u.x === x && u.y === y);

    // 1. 아군 인원 클릭 -> 해당 인원 선택
    if (clickedUnit) {
      this.selectedUnitId = clickedUnit.id;
      this.selectedTile = { x, y };
      this.recomputeReachable();
      this.renderAll();
      return;
    }

    // 2. 선택된 인원이 있고, 클릭한 타일이 이동 가능 범위 내 -> 이동 실행
    const k = tileKey(x, y);
    if (this.selectedUnitId && this.reachableMap.has(k)) {
      const unit = player.worldUnits.find((u) => u.id === this.selectedUnitId);
      const moveCost = this.reachableMap.get(k);
      if (unit && unit.ap >= moveCost) {
        unit.x = x;
        unit.y = y;
        unit.ap = Math.max(0, unit.ap - moveCost);
        this.selectedTile = { x, y };
        this.recomputeReachable();
        this.renderAll();

        await this.persistWorldState({
          worldUnits: deepClone(player.worldUnits),
        });
        return;
      }
    }

    // 3. 그 외 타일 클릭 -> 타일 정보만 조회
    this.selectedTile = { x, y };
    this.renderGrid();
    this.renderTileDetail();
  },

  /**
   * 현재 배치 기준 턴당 예상 획득량 계산
   */
  calculateExpectedYields(player) {
    const expected = {
      food_t1: 0,
      gold: 0,
      wood: 0,
      tactical_crystal: 0,
      rad_core: 0,
      ancient_relic: 0,
    };

    if (!player || !player.worldUnits) return expected;

    for (const unit of player.worldUnits) {
      const tile = this.mapGrid[unit.y][unit.x];
      if (!tile || !tile.node) continue;

      const node = RESOURCE_NODES[tile.node];
      if (!node) continue;

      const fatiguePenalty = unit.fatigue >= 100 ? 0.5 : 1.0;
      const eff = (unit.gatherMult || 1.0) * fatiguePenalty;

      if (node.id === "ancient_relic") {
        const relicState = player.worldRelics[tileKey(unit.x, unit.y)] || {
          progress: 0,
          depleted: false,
        };
        if (!relicState.depleted && relicState.progress + 1 >= node.requiredTurns) {
          expected.ancient_relic += node.rewardRelic;
          expected.tactical_crystal += node.rewardCrystal;
          expected.gold += node.rewardGold;
        }
      } else if (node.id === "rad_core") {
        expected.rad_core += Math.max(1, Math.round(node.baseAmount * eff));
        expected.gold += Math.max(1, Math.round(node.bonusGold * eff));
      } else if (node.targetKey) {
        expected[node.targetKey] += Math.max(1, Math.round(node.baseAmount * eff));
      }
    }

    return expected;
  },

  /**
   * [다음 턴 진행] 채집 정산 + 방사능/온천 처리 + AP 회복 + Firebase 저장
   */
  async handleNextTurn() {
    if (this.saving) return;
    const player = this.ensurePlayerWorldData();
    if (!player) {
      this.notify("로그인 후 월드맵 턴을 진행할 수 있습니다.", "warn");
      return;
    }

    const gains = {
      food_t1: 0,
      gold: 0,
      wood: 0,
      tactical_crystal: 0,
      rad_core: 0,
      ancient_relic: 0,
    };
    const eventNotes = [];

    // 성지/온천 좌표 목록 수집
    const sanctuaryCoords = [];
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        if (this.mapGrid[y][x].node === "sanctuary") {
          sanctuaryCoords.push({ x, y });
        }
      }
    }

    for (const unit of player.worldUnits) {
      const tile = this.mapGrid[unit.y][unit.x];
      const node = tile && tile.node ? RESOURCE_NODES[tile.node] : null;
      const fatiguePenalty = unit.fatigue >= 100 ? 0.5 : 1.0;
      const eff = (unit.gatherMult || 1.0) * fatiguePenalty;

      if (node) {
        if (node.id === "food_farm" || node.id === "gold_mine" || node.id === "wood_grove" || node.id === "tactical_crystal") {
          const amount = Math.max(1, Math.round(node.baseAmount * eff));
          gains[node.targetKey] += amount;
        } else if (node.id === "rad_core") {
          const coreAmount = Math.max(1, Math.round(node.baseAmount * eff));
          const goldAmount = Math.max(1, Math.round(node.bonusGold * eff));
          gains.rad_core += coreAmount;
          gains.gold += goldAmount;

          const radAdded = Math.round(node.fatigueGain * (1 - (unit.radResist || 0)));
          unit.fatigue = Math.min(100, unit.fatigue + radAdded);
          eventNotes.push(`☢️ ${unit.name} 방사능 피로 +${radAdded}`);

          if (unit.fatigue >= 80) {
            unit.hp = Math.max(10, unit.hp - 10);
            eventNotes.push(`⚠️ ${unit.name} 고피로 체력 -10`);
          }
        } else if (node.id === "ancient_relic") {
          const rk = tileKey(unit.x, unit.y);
          const relicState = player.worldRelics[rk] || { progress: 0, depleted: false };
          if (!relicState.depleted) {
            relicState.progress += 1;
            if (relicState.progress >= node.requiredTurns) {
              relicState.depleted = true;
              gains.ancient_relic += node.rewardRelic;
              gains.tactical_crystal += node.rewardCrystal;
              gains.gold += node.rewardGold;
              eventNotes.push(`🏺 ${unit.name} 고대 유물 발굴 완료!`);
            } else {
              eventNotes.push(`🏺 ${unit.name} 유물 발굴 (${relicState.progress}/${node.requiredTurns})`);
            }
            player.worldRelics[rk] = relicState;
          }
        }
      }

      // 성지/온천 회복 판정 (타일 위 또는 상하좌우 맨해튼 거리 <= 1)
      const nearSanctuary = sanctuaryCoords.some(
        (s) => Math.abs(s.x - unit.x) + Math.abs(s.y - unit.y) <= 1
      );
      if (nearSanctuary) {
        const sNode = RESOURCE_NODES.sanctuary;
        const prevFatigue = unit.fatigue;
        const prevHp = unit.hp;
        unit.fatigue = Math.max(0, unit.fatigue - sNode.fatigueHeal);
        unit.hp = Math.min(unit.maxHp, unit.hp + sNode.hpHeal);
        if (unit.fatigue < prevFatigue || unit.hp > prevHp) {
          eventNotes.push(`♨️ ${unit.name} 온천 회복 (피로 ${prevFatigue}→${unit.fatigue})`);
        }
      }

      // 다음 턴 AP 충전 (피로도 100 탈진 시 절반 충전)
      unit.ap = unit.fatigue >= 100 ? Math.max(1, Math.floor(unit.maxAp / 2)) : unit.maxAp;
    }

    // 자원 합산
    player.resources.food_t1 += gains.food_t1;
    player.resources.gold += gains.gold;
    player.materials.wood += gains.wood;
    player.materials.tactical_crystal += gains.tactical_crystal;
    player.materials.rad_core += gains.rad_core;
    player.materials.ancient_relic += gains.ancient_relic;

    const finishedTurn = player.worldTurn;
    player.worldTurn += 1;

    // 로그 문자열 생성
    const gainLabels = [];
    if (gains.food_t1 > 0) gainLabels.push(`식량 +${gains.food_t1}`);
    if (gains.gold > 0) gainLabels.push(`황금 +${gains.gold}`);
    if (gains.wood > 0) gainLabels.push(`목재 +${gains.wood}`);
    if (gains.tactical_crystal > 0) gainLabels.push(`전술 결정 +${gains.tactical_crystal}`);
    if (gains.rad_core > 0) gainLabels.push(`방사능 코어 +${gains.rad_core}`);
    if (gains.ancient_relic > 0) gainLabels.push(`고대 유물 +${gains.ancient_relic}`);

    const gatherSummary =
      gainLabels.length > 0
        ? `이번 턴 채집: ${gainLabels.join(", ")}`
        : "이번 턴 채집 자원 없음 (인원을 자원 타일 위에 배치하세요)";

    const fullLog =
      eventNotes.length > 0
        ? `${gatherSummary} | ${eventNotes.join(" · ")}`
        : gatherSummary;

    this.turnLogs.unshift({
      turn: finishedTurn,
      text: fullLog,
    });
    if (this.turnLogs.length > 15) {
      this.turnLogs.pop();
    }

    // 내 국가 탭의 자원 표시도 즉시 동기화
    this.syncKingdomTabDom(player);

    this.recomputeReachable();
    this.renderAll();

    // Firebase 저장
    await this.persistWorldState({
      resources: deepClone(player.resources),
      materials: deepClone(player.materials),
      worldTurn: player.worldTurn,
      worldUnits: deepClone(player.worldUnits),
      worldRelics: deepClone(player.worldRelics),
    });

    this.notify(`제 ${finishedTurn}턴 완료 — ${gatherSummary}`, "success");
  },

  /**
   * Firebase 저장 래퍼
   */
  async persistWorldState(patch) {
    const core = this.core || window.GameCore;
    const saveBadge = this.container?.querySelector("#wm-save-badge");
    const btnNextTurn = this.container?.querySelector("#wm-btn-next-turn");

    if (!core || typeof core.savePlayerPatch !== "function") return;

    this.saving = true;
    if (saveBadge) {
      saveBadge.textContent = "저장 중...";
      saveBadge.className = "badge badge-gold";
    }
    if (btnNextTurn) btnNextTurn.disabled = true;

    try {
      await core.savePlayerPatch(patch);
      if (saveBadge) {
        saveBadge.textContent = "Firebase 저장됨";
        saveBadge.className = "badge badge-ok";
      }
    } catch (err) {
      console.error("[world_map.js] Firebase 저장 오류:", err);
      if (saveBadge) {
        saveBadge.textContent = "저장 실패";
        saveBadge.className = "badge badge-danger";
      }
      this.notify("서버 저장 중 오류가 발생했습니다.", "error");
    } finally {
      this.saving = false;
      if (btnNextTurn) btnNextTurn.disabled = false;
    }
  },

  syncKingdomTabDom(player) {
    const foodEl = document.getElementById("res-food-t1");
    const goldEl = document.getElementById("res-gold");
    if (foodEl) foodEl.textContent = Math.floor(player.resources.food_t1).toLocaleString();
    if (goldEl) goldEl.textContent = Math.floor(player.resources.gold).toLocaleString();
  },

  notify(message, type = "info") {
    const core = this.core || window.GameCore;
    if (core && typeof core.showToast === "function") {
      core.showToast(message, type);
      return;
    }
    const toastContainer = document.getElementById("toast-container");
    if (!toastContainer) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  },

  /**
   * 전체 UI 다시 그리기
   */
  renderAll() {
    const player = this.ensurePlayerWorldData();
    const turnBadge = this.container.querySelector("#wm-turn-badge");
    const statusHint = this.container.querySelector("#wm-status-hint");

    if (!player) {
      if (turnBadge) turnBadge.textContent = "로그인 대기";
      if (statusHint) statusHint.textContent = "국가에 로그인하면 월드맵이 활성화됩니다.";
      return;
    }

    if (turnBadge) turnBadge.textContent = `제 ${player.worldTurn}턴`;

    const selectedUnit = player.worldUnits.find((u) => u.id === this.selectedUnitId);
    if (statusHint) {
      statusHint.textContent = selectedUnit
        ? `${selectedUnit.icon} ${selectedUnit.name} 선택됨 (남은 AP ${selectedUnit.ap}/${selectedUnit.maxAp}) — 파란 칸 클릭 시 이동`
        : "인원을 클릭해 이동 가능 칸을 확인하세요.";
    }

    this.renderGrid();
    this.renderResourceBoard(player);
    this.renderUnitList(player);
    this.renderTileDetail();
    this.renderLogs();
  },

  /**
   * 20x14 타일 그리드 렌더링
   */
  renderGrid() {
    const gridEl = this.container.querySelector("#wm-grid");
    const player = this.getPlayer();
    if (!gridEl || !player) return;

    const unitByKey = new Map();
    player.worldUnits.forEach((u) => unitByKey.set(tileKey(u.x, u.y), u));

    const frag = document.createDocumentFragment();

    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        const tile = this.mapGrid[y][x];
        const k = tileKey(x, y);
        const terrain = TERRAINS[tile.terrain];
        const node = tile.node ? RESOURCE_NODES[tile.node] : null;
        const unit = unitByKey.get(k);

        const cell = document.createElement("div");
        cell.className = `wm-tile terrain-${tile.terrain}`;
        cell.dataset.x = String(x);
        cell.dataset.y = String(y);

        if (this.reachableMap.has(k)) {
          cell.classList.add("is-reachable");
          cell.dataset.moveCost = `-${this.reachableMap.get(k)}`;
        }

        if (this.selectedTile && this.selectedTile.x === x && this.selectedTile.y === y) {
          cell.classList.add("is-selected");
        }

        // 자원 노드 또는 지형 아이콘
        if (node) {
          const relicState =
            node.id === "ancient_relic" ? player.worldRelics[k] : null;
          const depleted = Boolean(relicState && relicState.depleted);
          const iconSpan = document.createElement("span");
          iconSpan.className = `wm-node-icon${depleted ? " is-depleted" : ""}`;
          iconSpan.textContent = node.icon;
          cell.appendChild(iconSpan);
          cell.title = `${node.name} (${terrain.name}, 이동 ${terrain.passable ? terrain.cost + " AP" : "불가"})`;
        } else if (terrain.icon) {
          const tSpan = document.createElement("span");
          tSpan.className = "wm-node-icon";
          tSpan.textContent = terrain.icon;
          cell.appendChild(tSpan);
          cell.title = `${terrain.name} (이동 ${terrain.passable ? terrain.cost + " AP" : "불가"})`;
        } else {
          cell.title = `평지 (${x}, ${y}) · 이동 1 AP`;
        }

        // 아군 인원 토큰
        if (unit) {
          const token = document.createElement("div");
          token.className = `wm-unit-token unit-${unit.id}${
            unit.id === this.selectedUnitId ? " is-unit-selected" : ""
          }`;
          token.textContent = unit.icon;

          const apPip = document.createElement("span");
          apPip.className = "wm-unit-ap-pip";
          apPip.textContent = String(unit.ap);
          token.appendChild(apPip);

          if (unit.fatigue >= 50) {
            const radPip = document.createElement("span");
            radPip.className = "wm-unit-rad-pip";
            radPip.textContent = unit.fatigue >= 100 ? "😵" : "☢️";
            token.appendChild(radPip);
          }

          cell.appendChild(token);
        }

        frag.appendChild(cell);
      }
    }

    gridEl.innerHTML = "";
    gridEl.appendChild(frag);
  },

  /**
   * 내 자원 채집 현황판 (일반 / 특수 구분 + 턴당 예상 획득량)
   */
  renderResourceBoard(player) {
    const normalGrid = this.container.querySelector("#wm-normal-res-grid");
    const specialGrid = this.container.querySelector("#wm-special-res-grid");
    if (!normalGrid || !specialGrid) return;

    const expected = this.calculateExpectedYields(player);

    const normalItems = [
      { icon: "🌾", name: "식량", val: Math.floor(player.resources.food_t1), gain: expected.food_t1 },
      { icon: "🪙", name: "황금", val: Math.floor(player.resources.gold), gain: expected.gold },
      { icon: "🪵", name: "목재", val: Math.floor(player.materials.wood), gain: expected.wood },
    ];

    const specialItems = [
      { icon: "💎", name: "전술 결정", val: Math.floor(player.materials.tactical_crystal), gain: expected.tactical_crystal },
      { icon: "☢️", name: "방사능 코어", val: Math.floor(player.materials.rad_core), gain: expected.rad_core },
      { icon: "🏺", name: "고대 유물", val: Math.floor(player.materials.ancient_relic), gain: expected.ancient_relic },
    ];

    const renderCard = (item, isSpecial) => `
      <div class="wm-res-item${isSpecial ? " is-special" : ""}">
        <div class="wm-res-name">${item.icon} ${item.name}</div>
        <div class="wm-res-val">${item.val.toLocaleString()}</div>
        <div class="wm-res-yield${item.gain > 0 ? " has-gain" : ""}">
          ${item.gain > 0 ? `+${item.gain} / 턴` : "+0 / 턴"}
        </div>
      </div>
    `;

    normalGrid.innerHTML = normalItems.map((i) => renderCard(i, false)).join("");
    specialGrid.innerHTML = specialItems.map((i) => renderCard(i, true)).join("");
  },

  /**
   * 파견 인원 3팀 카드 목록 렌더링
   */
  renderUnitList(player) {
    const listEl = this.container.querySelector("#wm-unit-list");
    const apSummaryEl = this.container.querySelector("#wm-ap-summary");
    if (!listEl) return;

    const totalAp = player.worldUnits.reduce((acc, u) => acc + u.ap, 0);
    const totalMaxAp = player.worldUnits.reduce((acc, u) => acc + u.maxAp, 0);
    if (apSummaryEl) apSummaryEl.textContent = `AP ${totalAp}/${totalMaxAp}`;

    listEl.innerHTML = player.worldUnits
      .map((u) => {
        const tile = this.mapGrid[u.y][u.x];
        const node = tile.node ? RESOURCE_NODES[tile.node] : null;
        const hpPct = Math.round((u.hp / u.maxHp) * 100);
        const fatPct = Math.min(100, Math.round(u.fatigue));
        const activeClass = u.id === this.selectedUnitId ? " active" : "";
        const traitText =
          u.id === "gatherer"
            ? "채집 1.5x"
            : u.id === "guard"
            ? "방사능 저항 50%"
            : "고속 기동";

        return `
          <div class="wm-unit-card${activeClass}" data-unit-id="${u.id}">
            <div class="wm-unit-card-top">
              <span>${u.icon} ${u.name} <small style="color:var(--text-muted);font-weight:500;">(${traitText})</small></span>
              <span class="badge ${u.ap > 0 ? "badge-cyan" : "badge-neutral"}">AP ${u.ap}/${u.maxAp}</span>
            </div>
            <div class="wm-unit-card-meta">
              <span>위치 (${u.x}, ${u.y})</span>
              <span>${node ? `${node.icon} ${node.name}` : TERRAINS[tile.terrain].name}</span>
            </div>
            <div class="wm-bar-wrap">
              <div class="wm-mini-bar">
                <span>체력 ${u.hp}/${u.maxHp}</span>
                <div class="wm-bar-track"><div class="wm-bar-fill hp" style="width:${hpPct}%"></div></div>
              </div>
              <div class="wm-mini-bar">
                <span>피로도 ${fatPct}%${fatPct >= 100 ? " (탈진)" : ""}</span>
                <div class="wm-bar-track"><div class="wm-bar-fill fatigue${fatPct >= 75 ? " danger" : ""}" style="width:${fatPct}%"></div></div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll(".wm-unit-card").forEach((card) => {
      card.addEventListener("click", () => {
        const uid = card.dataset.unitId;
        const unit = player.worldUnits.find((u) => u.id === uid);
        if (!unit) return;
        this.selectedUnitId = unit.id;
        this.selectedTile = { x: unit.x, y: unit.y };
        this.recomputeReachable();
        this.renderAll();
        this.scrollToTile(unit.x, unit.y);
      });
    });
  },

  scrollToTile(x, y) {
    const viewport = this.container.querySelector("#wm-map-viewport");
    const tileEl = this.container.querySelector(`.wm-tile[data-x="${x}"][data-y="${y}"]`);
    if (viewport && tileEl) {
      tileEl.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    }
  },

  /**
   * 선택 타일 상세 정보 렌더링
   */
  renderTileDetail() {
    const detailEl = this.container.querySelector("#wm-tile-detail");
    const coordEl = this.container.querySelector("#wm-tile-coord");
    const player = this.getPlayer();
    if (!detailEl || !this.selectedTile) return;

    const { x, y } = this.selectedTile;
    const tile = this.mapGrid[y][x];
    const terrain = TERRAINS[tile.terrain];
    const node = tile.node ? RESOURCE_NODES[tile.node] : null;
    const unit = player ? player.worldUnits.find((u) => u.x === x && u.y === y) : null;

    if (coordEl) coordEl.textContent = `(${x}, ${y})`;

    const lines = [
      `<div><strong>지형:</strong> ${terrain.icon ? terrain.icon + " " : ""}${terrain.name} (${
        terrain.passable ? `이동 소모 ${terrain.cost} AP` : "이동 불가"
      })</div>`,
    ];

    if (node) {
      const catLabel = node.category === "special" ? "특수 자원" : "일반 자원";
      lines.push(`<div><strong>노드:</strong> ${node.icon} ${node.name} [${catLabel}]</div>`);
      lines.push(`<div>${node.desc}</div>`);

      if (node.id === "ancient_relic" && player) {
        const rs = player.worldRelics[tileKey(x, y)] || { progress: 0, depleted: false };
        lines.push(
          `<div><strong>발굴 상태:</strong> ${
            rs.depleted ? "발굴 완료 (고갈됨)" : `${rs.progress} / ${node.requiredTurns} 턴 진행`
          }</div>`
        );
      }
    } else {
      lines.push(`<div>자원 노드가 없는 일반 지형입니다.</div>`);
    }

    if (unit) {
      lines.push(
        `<div><strong>주둔 인원:</strong> ${unit.icon} ${unit.name} (AP ${unit.ap}/${unit.maxAp}, 피로도 ${unit.fatigue}%)</div>`
      );
    }

    detailEl.innerHTML = lines.join("");
  },

  /**
   * 턴 채집 로그 렌더링
   */
  renderLogs() {
    const logEl = this.container.querySelector("#wm-log-list");
    if (!logEl || this.turnLogs.length === 0) return;

    logEl.innerHTML = this.turnLogs
      .map(
        (entry) => `
        <div class="wm-log-entry">
          <strong>[제 ${entry.turn}턴]</strong> ${entry.text}
        </div>
      `
      )
      .join("");
  },
};

/**
 * GameCore.registerModule 호환 엔트리 (함수형/객체형 호출 모두 지원)
 */
function worldModuleAdapter(containerOrCtx, maybeCore) {
  WorldMapModule.mount(containerOrCtx, maybeCore);
}
worldModuleAdapter.id = "world";
worldModuleAdapter.name = "월드맵 & 자원 채집";
worldModuleAdapter.mount = (el, core) => WorldMapModule.mount(el, core);
worldModuleAdapter.init = (el, core) => WorldMapModule.mount(el, core);
worldModuleAdapter.render = () => WorldMapModule.renderAll();
worldModuleAdapter.onShow = () => WorldMapModule.onShow();
worldModuleAdapter.onTabEnter = () => WorldMapModule.onShow();
worldModuleAdapter.onPlayerUpdate = () => WorldMapModule.syncFromCore();

function registerWorldModuleWithRetry(retries = 20) {
  if (window.GameCore && typeof window.GameCore.registerModule === "function") {
    window.GameCore.registerModule("world", worldModuleAdapter);

    // 탭 클릭 시 자동 동기화 보장
    document.querySelectorAll('.nav-btn[data-target="world"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        setTimeout(() => WorldMapModule.onShow(), 30);
      });
    });

    // 로그인 완료 후 #tab-world가 활성화될 때도 즉시 반영
    const worldTab = document.getElementById("tab-world");
    if (worldTab) {
      const observer = new MutationObserver(() => {
        if (worldTab.classList.contains("active")) {
          WorldMapModule.onShow();
        }
      });
      observer.observe(worldTab, { attributes: true, attributeFilter: ["class"] });
    }
    return;
  }

  if (retries > 0) {
    setTimeout(() => registerWorldModuleWithRetry(retries - 1), 100);
  } else {
    console.warn("[world_map.js] GameCore.registerModule을 찾지 못했습니다.");
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => registerWorldModuleWithRetry());
} else {
  registerWorldModuleWithRetry();
}