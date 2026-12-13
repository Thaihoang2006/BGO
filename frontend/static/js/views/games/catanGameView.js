import { AppState } from '../../state.js';
import { Router } from '../../router.js';
import { Toast } from '../../components/toast.js';
import { Modal } from '../../components/modal.js';
import { ApiService } from '../../api.js';
import { SwitchGameModal } from '../../components/switchGameModal.js';
import { RematchModal } from '../../components/rematchModal.js';
import { LeaveRoomHelper } from '../../components/leaveRoomHelper.js';
import { CatanBoard3D } from './catanBoard3D.js';

const RES_META = {
  wood:  { name: 'Gỗ',      icon: '🪵', cls: 'res-wood' },
  brick: { name: 'Gạch',    icon: '🧱', cls: 'res-brick' },
  sheep: { name: 'Cừu',     icon: '🐑', cls: 'res-sheep' },
  wheat: { name: 'Lúa mì',  icon: '🌾', cls: 'res-wheat' },
  ore:   { name: 'Quặng',   icon: '🪨', cls: 'res-ore' },
};

const DEV_META = {
  knight:         { name: 'Hiệp Sĩ',         icon: '⚔️', desc: 'Dời tên Cướp & cướp 1 lá bài đối thủ' },
  road_building:  { name: 'Mở Đường',        icon: '🛣️', desc: 'Xây miễn phí ngay 2 Đường hoặc Thuyền' },
  year_of_plenty: { name: 'Mùa Màng Bội Thu', icon: '🌾', desc: 'Lấy miễn phí 2 tài nguyên bất kỳ từ ngân hàng' },
  monopoly:       { name: 'Độc Quyền',       icon: '💼', desc: 'Thu toàn bộ 1 loại tài nguyên từ mọi đối thủ' },
  victory_point:  { name: 'Điểm Chiến Thắng', icon: '🏆', desc: '+1 VP bí mật (tự cộng khi đủ điểm thắng)' },
};

const COSTS = {
  road:       { wood: 1, brick: 1 },
  ship:       { wood: 1, sheep: 1 },
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 },
  city:       { wheat: 2, ore: 3 },
  dev_card:   { sheep: 1, wheat: 1, ore: 1 },
};

// 3x3 Pip layout positions (indices 0..8) for values 1..6
const PIP_GRID_POS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function renderDiePipsHtml(val) {
  if (!val || val < 1 || val > 6) {
    return '<span style="grid-column:1/4;grid-row:1/4;font-weight:900;color:#64748b;font-size:1rem;">?</span>';
  }
  const active = new Set(PIP_GRID_POS[val]);
  const isRed = val === 1 || val === 4;
  let cells = '';
  for (let i = 0; i < 9; i++) {
    if (active.has(i)) {
      const cls = val === 1 ? 'catan-die-pip big-red' : (isRed ? 'catan-die-pip red' : 'catan-die-pip');
      cells += `<span class="${cls}"></span>`;
    } else {
      cells += '<span></span>';
    }
  }
  return cells;
}

export class CatanGameView {
  static currentCleanup = null;
  static board3d = null;
  static gameState = null;
  static stateVersion = 0;
  static isLocal = false;
  static roomCode = null;
  static activeTool = null; // 'build_road' | 'build_ship' | 'move_ship_from' | 'move_ship_to' | 'build_settlement' | 'build_city'
  static movingShipFromEdge = null;
  static robberPiece = 'robber'; // 'robber' | 'pirate'
  static buildMenuOpen = false;
  static devMenuOpen = false;
  static logDrawerOpen = false;
  static gameOverModalShown = false;
  static activeAutoPromptKey = null;
  static lastRolledSignature = null;

  static async render(container, params = {}) {
    const roomCode = params.roomCode || AppState.roomCode;
    if (!roomCode) {
      Router.navigate('home');
      return;
    }

    this.roomCode = roomCode;
    this.activeTool = null;
    this.movingShipFromEdge = null;
    this.robberPiece = 'robber';
    this.buildMenuOpen = false;
    this.devMenuOpen = false;
    this.logDrawerOpen = false;
    this.gameOverModalShown = false;
    this.activeAutoPromptKey = null;

    try {
      const res = await ApiService.getRoom(roomCode, AppState.participantToken);
      if (!res.room) {
        Toast.error('Không tìm thấy phòng chơi');
        Router.navigate('home');
        return;
      }
      AppState.setRoom(res.room);
      this.isLocal = res.room.is_local;
      this.gameState = res.room.game_state;
      this.stateVersion = res.room.state_version;
      // Record initial dice roll signature so page refresh does not re-play old roll
      const ld = this.gameState?.last_dice;
      this.lastRolledSignature = ld ? `${this.gameState.turn_number}:${ld.d1}:${ld.d2}` : null;
    } catch (e) {
      console.error(e);
      Toast.error('Không thể tải bàn chơi Catan 3D');
      return;
    }

    if (!this.isLocal) {
      ApiService.joinRoomSocket(roomCode, AppState.participantToken);
    }

    const modeName = this.gameState?.mode_name || 'Catan 3D';
    const targetVp = this.gameState?.settings?.target_vp || 10;

    container.innerHTML = `
      <div class="catan-container" id="catan-container">
        <!-- Slim Header -->
        <div class="glass-panel catan-slim-header">
          <div class="match-room-info">
            <span class="match-game-title">🏝️ ${modeName}</span>
            <span class="match-mode-badge">${this.isLocal ? '💻 Local' : `🌐 ${roomCode}`}</span>
            <span class="match-mode-badge">🏆 ${targetVp} VP</span>
          </div>

          <div class="match-controls">
            <button class="btn btn-secondary btn-sm" id="btn-catan-toggle-log">📜 Nhật Ký</button>
            <button class="btn btn-secondary btn-sm" id="btn-catan-rules">📖 Luật</button>
            <button class="btn btn-secondary btn-sm" id="btn-catan-switch">🎮 Đổi Trò</button>
            <button class="btn btn-sunset btn-sm" id="btn-catan-room">🏠 Phòng</button>
            <button class="btn btn-ghost btn-sm" id="btn-catan-leave">🚪 Rời</button>
          </div>
        </div>

        <!-- Horizontal Top Player Cards -->
        <div class="catan-top-players" id="catan-top-players"></div>

        <!-- Online Trade Offer Banner -->
        <div id="catan-trade-banner-host"></div>

        <!-- Giant Full-Width 3D Island Stage -->
        <div class="catan-stage-wrapper" id="catan-stage-wrapper">
          <div class="catan-3d-canvas-host" id="catan-3d-host"></div>

          <!-- Top-Left Pirate Toggle & Top-Right Compact Camera Preset Bar -->
          <div class="catan-top-overlay">
            <div class="catan-piece-toggle" id="catan-piece-toggle">
              <button class="catan-cam-btn" id="btn-pick-robber" style="border-color: var(--color-sunset-orange);">🥷 Dời Cướp</button>
              <button class="catan-cam-btn" id="btn-pick-pirate">🏴‍☠️ Dời Hải Tặc</button>
            </div>

            <div class="catan-cam-bar">
              <button class="catan-cam-btn" id="btn-cam-left" title="Xoay trái">⟲</button>
              <button class="catan-cam-btn" id="btn-cam-right" title="Xoay phải">⟳</button>
              <button class="catan-cam-btn" id="btn-cam-top" title="Nhìn từ trên xuống">📐</button>
              <button class="catan-cam-btn" id="btn-cam-reset" title="Góc nghiêng 3D mặc định">🏝️</button>
              <button class="catan-cam-btn" id="btn-cam-expand" title="Phóng to / Thu gọn">⛶</button>
            </div>
          </div>

          <!-- Toggleable Floating Log Drawer -->
          <div class="catan-log-drawer" id="catan-log-drawer">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="font-size:0.84rem; color:var(--color-cream);">📜 Nhật Ký Đảo Catan</strong>
              <button class="catan-cam-btn" id="btn-close-log-drawer">✕</button>
            </div>
            <div class="catan-log-list" id="catan-log-list"></div>
          </div>

          <!-- Floating Bottom-Left Vertical Resource Column (dautri.com layout) -->
          <div class="catan-left-resources-wrap">
            <div class="catan-dev-popover" id="catan-dev-popover"></div>
            <div class="catan-resources-bar" id="catan-resources-bar"></div>
          </div>

          <!-- Floating Bottom-Center Prompt + Click/Drag-to-Throw Dice Tray -->
          <div class="catan-dice-tray-wrap">
            <div class="catan-stage-prompt" id="catan-stage-prompt">
              <span id="catan-stage-prompt-text">Đang tải bàn 3D...</span>
              <button class="catan-prompt-action-btn" id="btn-catan-reopen-modal" style="display:none;">📦 Mở bảng chọn</button>
            </div>

            <div class="catan-dice-tray" id="catan-dice-tray" title="Chạm hoặc kéo ném xúc xắc để đổ">
              <div class="catan-pip-die" id="catan-tray-die-1"></div>
              <div class="catan-pip-die" id="catan-tray-die-2"></div>
              <span class="catan-dice-total-badge" id="catan-tray-total"></span>
            </div>
          </div>
        </div>

        <!-- Unified Bottom Dock: Actions (Xây Dựng | Đổi Bài | Hết Lượt) pinned in viewport -->
        <div class="catan-bottom-bar-wrap">
          <div class="catan-build-popover" id="catan-build-popover"></div>
          <div class="glass-panel catan-bottom-dock">
            <div class="catan-dautri-bar" id="catan-dautri-bar"></div>
          </div>
        </div>
      </div>
    `;

    // Initialize 3D WebGL Board
    const hostEl = document.getElementById('catan-3d-host');
    try {
      this.board3d = new CatanBoard3D(hostEl, (target) => this.handle3DPick(target));
    } catch (err) {
      console.error('WebGL error:', err);
      if (hostEl) {
        hostEl.innerHTML = `<div style="padding: 2rem; text-align: center; color: #fca5a5;">Trình duyệt không hỗ trợ WebGL 3D. Vui lòng bật tăng tốc phần cứng.</div>`;
      }
    }

    this.renderGame();
    this.attachEvents();
  }

  // ------------------------------------------------------------------
  // Player Identity & Cost Helpers
  // ------------------------------------------------------------------

  static getMyPlayerIndex() {
    if (!this.gameState) return null;
    if (this.isLocal) return this.gameState.current_player;
    return AppState.playerIndex;
  }

  static getMyPlayer() {
    const idx = this.getMyPlayerIndex();
    if (idx === null || idx === undefined || !this.gameState) return null;
    return this.gameState.players.find(p => p.player_index === idx) || null;
  }

  static isMyTurn() {
    if (!this.gameState || this.gameState.status !== 'playing') return false;
    if (this.isLocal) return true;
    return AppState.playerIndex === this.gameState.current_player;
  }

  static canAfford(player, cost) {
    if (!player || !player.resources) return false;
    return Object.entries(cost).every(([k, v]) => (player.resources[k] || 0) >= v);
  }

  static bestRatio(player, resType) {
    const owned = player?.ports_owned || [];
    if (owned.includes(resType)) return 2;
    if (owned.includes('3:1')) return 3;
    return 4;
  }

  // ------------------------------------------------------------------
  // Client-Side Legal Placement Mirror (for 3D highlights)
  // ------------------------------------------------------------------

  static getVertexNeighbors(vid) {
    const res = [];
    for (const e of Object.values(this.gameState.edges || {})) {
      if (e.v1 === vid) res.push({ vid: e.v2, edge: e });
      else if (e.v2 === vid) res.push({ vid: e.v1, edge: e });
    }
    return res;
  }

  static canPlaceSettlementDistance(vid) {
    const v = this.gameState.vertices?.[vid];
    if (!v || !v.is_land || v.owner !== null) return false;
    return !this.getVertexNeighbors(vid).some(nb => this.gameState.vertices[nb.vid]?.owner !== null);
  }

  static getLegalSetupSettlements() {
    const isSeafarers = this.gameState.mode === 'seafarers';
    return Object.keys(this.gameState.vertices || {}).filter(vid => {
      if (!this.canPlaceSettlementDistance(vid)) return false;
      if (isSeafarers && !(this.gameState.vertices[vid].island_ids || []).includes(0)) return false;
      return true;
    });
  }

  static getLegalSetupRoads(anchorVid) {
    const isSeafarers = Boolean(this.gameState.settings?.seafarers);
    return Object.values(this.gameState.edges || {})
      .filter(e => {
        if (e.owner !== null) return false;
        if (e.v1 !== anchorVid && e.v2 !== anchorVid) return false;
        if (e.is_land) return true;
        return isSeafarers && e.is_water;
      })
      .map(e => e.id);
  }

  static canReachEdge(pIdx, e, kind) {
    if (e.owner !== null) return false;
    const pirateHex = this.gameState.pirate_hex;
    if (kind === 'ship') {
      if (!e.is_water) return false;
      if (pirateHex && (e.hex_keys || []).includes(pirateHex)) return false;
    } else {
      if (!e.is_land) return false;
    }

    for (const vid of [e.v1, e.v2]) {
      const v = this.gameState.vertices[vid];
      if (!v) continue;
      if (v.owner === pIdx) return true;
      if (v.owner !== null && v.owner !== pIdx) continue;
      const adjMatches = this.getVertexNeighbors(vid).some(nb =>
        nb.edge.id !== e.id && nb.edge.owner === pIdx && nb.edge.kind === kind
      );
      if (adjMatches) return true;
    }
    return false;
  }

  static getLegalEdgesForKind(pIdx, kind) {
    return Object.values(this.gameState.edges || {})
      .filter(e => this.canReachEdge(pIdx, e, kind))
      .map(e => e.id);
  }

  static getLegalMoveShipSources(pIdx) {
    const pirateHex = this.gameState.pirate_hex;
    const turnNum = this.gameState.turn_number;
    return Object.values(this.gameState.edges || {})
      .filter(e => {
        if (e.owner !== pIdx || e.kind !== 'ship' || e.built_turn === turnNum) return false;
        if (pirateHex && (e.hex_keys || []).includes(pirateHex)) return false;
        let openEnds = 0;
        for (const vid of [e.v1, e.v2]) {
          const v = this.gameState.vertices[vid];
          if (v?.owner === pIdx) continue;
          const hasOther = this.getVertexNeighbors(vid).some(nb =>
            nb.edge.id !== e.id && nb.edge.owner === pIdx && nb.edge.kind === 'ship'
          );
          if (!hasOther) openEnds++;
        }
        return openEnds >= 1;
      })
      .map(e => e.id);
  }

  static getLegalMoveShipDests(pIdx, fromEdgeId) {
    const fromEdge = this.gameState.edges?.[fromEdgeId];
    if (!fromEdge) return [];
    const oldOwner = fromEdge.owner;
    const oldKind = fromEdge.kind;
    fromEdge.owner = null;
    fromEdge.kind = null;
    const list = Object.values(this.gameState.edges || {})
      .filter(e => e.id !== fromEdgeId && this.canReachEdge(pIdx, e, 'ship'))
      .map(e => e.id);
    fromEdge.owner = oldOwner;
    fromEdge.kind = oldKind;
    return list;
  }

  static getLegalSettlementsMain(pIdx) {
    return Object.keys(this.gameState.vertices || {}).filter(vid => {
      if (!this.canPlaceSettlementDistance(vid)) return false;
      return this.getVertexNeighbors(vid).some(nb => nb.edge.owner === pIdx);
    });
  }

  static getLegalCities(pIdx) {
    return Object.values(this.gameState.vertices || {})
      .filter(v => v.owner === pIdx && v.building === 'settlement')
      .map(v => v.id);
  }

  static getLegalRobberHexes(pIdx, piece) {
    const hexes = this.gameState.hexes || {};
    if (piece === 'pirate') {
      return Object.values(hexes)
        .filter(h => h.is_water && h.key !== this.gameState.pirate_hex)
        .map(h => h.key);
    }

    const friendly = Boolean(this.gameState.settings?.friendly_robber);
    const vpMap = {};
    (this.gameState.players || []).forEach(p => { vpMap[p.player_index] = p.public_vp; });

    const allLand = Object.values(hexes)
      .filter(h => !h.is_water && !h.fog && h.key !== this.gameState.robber_hex)
      .map(h => h.key);

    if (!friendly) return allLand;

    const nonProtected = allLand.filter(hk => {
      const h = hexes[hk];
      return !(h.vertices || []).some(vid => {
        const owner = this.gameState.vertices?.[vid]?.owner;
        return owner !== null && owner !== undefined && owner !== pIdx && (vpMap[owner] || 0) <= 2;
      });
    });
    return nonProtected.length > 0 ? nonProtected : allLand;
  }

  // ------------------------------------------------------------------
  // Render Full UI
  // ------------------------------------------------------------------

  static renderGame() {
    const s = this.gameState;
    if (!s) return;

    const phase = s.phase;
    const myIdx = this.getMyPlayerIndex();
    const myPlayer = this.getMyPlayer();
    const isMine = this.isMyTurn();

    // Close transient menus if phase changed out of main
    if (phase !== 'main') {
      this.buildMenuOpen = false;
    }

    // Detect brand new dice roll to launch 3D Physics Dice Animation!
    const rollSig = s.last_dice ? `${s.turn_number}:${s.last_dice.d1}:${s.last_dice.d2}` : null;
    if (rollSig && rollSig !== this.lastRolledSignature) {
      this.lastRolledSignature = rollSig;
      if (this.board3d) {
        try {
          this.board3d.rollDice3D(s.last_dice.d1, s.last_dice.d2);
        } catch (err) {
          console.error('rollDice3D error:', err);
        }
      }
      if (s.last_dice.total === 7) {
        Toast.warning('🏴‍☠️ Đổ ra SỐ 7! Tên Cướp thức giấc!');
      } else {
        Toast.info(`🎲 Xúc xắc: ${s.last_dice.d1} + ${s.last_dice.d2} = ${s.last_dice.total}`);
      }
    }

    // Sync 3D Scene
    if (this.board3d) {
      try {
        this.board3d.syncState(s);
      } catch (err) {
        console.error('syncState error:', err);
      }
    }

    // Victory check
    if (s.status === 'finished' && !this.gameOverModalShown) {
      this.gameOverModalShown = true;
      this.showGameOverModal(s.winner || {});
    } else if (s.status !== 'finished') {
      this.gameOverModalShown = false;
    }

    // 1. Render Top Horizontal Players HUD (with inline Steal Buttons when phase === 'robber_steal'!)
    this.renderTopPlayers(s, myIdx, isMine);

    // 2. Render Online Trade Offer Banner
    this.renderTradeBanner();

    // 3. Render Event Log Drawer
    const logEl = document.getElementById('catan-log-list');
    if (logEl) {
      const logs = [...(s.history_log || [])].reverse();
      logEl.innerHTML = logs.map(line => `<div class="catan-log-item">${line}</div>`).join('');
    }
    const logDrawer = document.getElementById('catan-log-drawer');
    if (logDrawer) {
      logDrawer.classList.toggle('open', this.logDrawerOpen);
    }

    // 4. Render Interactive Center Dice Tray + Contextual Prompt
    this.renderCenterDiceAndPrompt(s, isMine, myIdx);

    // 5. Render Unified Bottom Dock: Actions (Xây Dựng | Đổi Bài | Hết Lượt) ABOVE Current Resources
    this.renderBottomActionBar(myPlayer, isMine);
    this.renderResourcesBar(myPlayer, isMine);

    // 7. Update 3D Hologram Targets
    this.update3DInteractionOverlay(isMine, myIdx);

    // 8. Check Auto Modals (Discard & Gold Pick only — Steal is inline!)
    this.checkAutoModals(s, myIdx);
  }

  static renderTopPlayers(s, myIdx, isMine) {
    const el = document.getElementById('catan-top-players');
    if (!el) return;
    const stealCands = (s.phase === 'robber_steal' && isMine) ? (s.steal_candidates || []) : [];

    el.innerHTML = (s.players || []).map(p => {
      const isCurrent = p.player_index === s.current_player && s.status === 'playing';
      const showTotalVp = (this.isLocal && p.player_index === myIdx) || (!this.isLocal && p.player_index === AppState.playerIndex) || s.status === 'finished';
      const vpDisplay = showTotalVp ? `${p.total_vp} VP` : `${p.public_vp} VP`;
      const canStealFromThis = stealCands.includes(p.player_index);

      return `
        <div class="catan-player-card ${isCurrent ? 'active-turn' : ''}">
          <div class="catan-player-row-top">
            <div class="catan-player-ident">
              <span class="catan-color-dot" style="background:${p.color};"></span>
              <span class="catan-player-name-ellipsis">${p.name}</span>
              ${!this.isLocal && p.player_index === AppState.playerIndex ? '<span style="font-size:0.68rem;color:var(--color-sunset-orange);">(Bạn)</span>' : ''}
            </div>
            <span class="catan-vp-badge">${vpDisplay}</span>
          </div>
          <div class="catan-player-stats">
            <span title="Tài nguyên trên tay">🃏 ${p.resource_count || 0}</span>
            <span title="Thẻ Phát Triển">📜 ${p.dev_count || 0}</span>
            <span title="Hiệp Sĩ đã dùng">⚔️ ${p.knights_played || 0}</span>
            <span title="Độ dài Con Đường">🛣️ ${p.longest_road_len || 0}</span>
          </div>
          ${(p.has_longest_road || p.has_largest_army || p.has_harbor_master || (p.island_bonus_vp || 0) > 0) ? `
            <div style="display:flex; gap:0.25rem; flex-wrap:wrap;">
              ${p.has_longest_road ? '<span class="catan-award-tag">🛣️ +2</span>' : ''}
              ${p.has_largest_army ? '<span class="catan-award-tag">⚔️ +2</span>' : ''}
              ${p.has_harbor_master ? '<span class="catan-award-tag">⚓ +2</span>' : ''}
              ${(p.island_bonus_vp || 0) > 0 ? `<span class="catan-award-tag">🏝️ +${p.island_bonus_vp}</span>` : ''}
            </div>
          ` : ''}
          ${canStealFromThis ? `
            <button class="catan-steal-drop-btn" data-steal-target="${p.player_index}">
              🏴‍☠️ Cướp 1 lá
            </button>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  static renderResourcesBar(myPlayer, isMine) {
    const resBar = document.getElementById('catan-resources-bar');
    const devPop = document.getElementById('catan-dev-popover');
    if (!resBar || !devPop) return;

    const s = this.gameState;
    const resSource = myPlayer || s.players[0];

    let html = Object.entries(RES_META).map(([key, meta]) => `
      <div class="catan-v-res-pill ${meta.cls}" data-quick-res="${key}" title="${meta.name} (Bấm để đổi Cảng/Ngân hàng)">
        <span>${meta.icon} <span class="catan-v-res-label">${meta.name}</span></span>
        <strong>${myPlayer ? (resSource.resources?.[key] || 0) : '?'}</strong>
      </div>
    `).join('');

    const devCount = myPlayer ? (myPlayer.dev_count || 0) : 0;
    html += `
      <button class="catan-dev-trigger-btn" id="btn-catan-toggle-dev" title="Xem và sử dụng Thẻ Phát Triển">
        <span>🃏 <span class="catan-v-res-label">Thẻ PT</span></span>
        <strong>${devCount}</strong>
      </button>
    `;
    resBar.innerHTML = html;

    // Render Floating Dev Card Popover
    devPop.classList.toggle('open', Boolean(this.devMenuOpen && myPlayer));
    if (this.devMenuOpen && myPlayer) {
      const playable = myPlayer.dev_cards || [];
      const newlyBought = myPlayer.new_dev_cards || [];
      const canPlayDev = isMine && (s.phase === 'roll' || s.phase === 'main') && !s.dev_played_this_turn && s.free_roads_left === 0;

      const pCounts = {};
      playable.forEach(c => { pCounts[c] = (pCounts[c] || 0) + 1; });
      const nCounts = {};
      newlyBought.forEach(c => { nCounts[c] = (nCounts[c] || 0) + 1; });

      let body = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong style="font-size:0.84rem; color:#ede9fe;">🃏 Thẻ Phát Triển (${myPlayer.name})</strong>
          <button class="catan-cam-btn" id="btn-close-dev-popover">✕</button>
        </div>
      `;

      if (Object.keys(pCounts).length === 0 && Object.keys(nCounts).length === 0) {
        body += `<div style="font-size:0.78rem; color:#94a3b8; padding:0.4rem 0;">Chưa có thẻ phát triển nào. Mua bằng 1🐑 + 1🌾 + 1🪨 trong Xây Dựng.</div>`;
      } else {
        for (const [cType, cnt] of Object.entries(pCounts)) {
          const meta = DEV_META[cType] || { name: cType, icon: '📜', desc: '' };
          body += `
            <div class="catan-dev-item-row">
              <div>
                <div style="font-weight:800; font-size:0.8rem; color:#f5f3ff;">${meta.icon} ${meta.name} (x${cnt})</div>
                <div style="font-size:0.7rem; color:#cbd5e1;">${meta.desc}</div>
              </div>
              ${cType === 'victory_point'
                ? '<span style="font-size:0.7rem; color:#fde047; font-weight:700;">Bí mật</span>'
                : `<button class="btn btn-primary btn-sm btn-play-dev" data-dev="${cType}" ${!canPlayDev ? 'disabled' : ''}>Dùng</button>`
              }
            </div>
          `;
        }
        for (const [cType, cnt] of Object.entries(nCounts)) {
          const meta = DEV_META[cType] || { name: cType, icon: '📜', desc: '' };
          body += `
            <div class="catan-dev-item-row" style="opacity:0.65;">
              <div>
                <div style="font-weight:800; font-size:0.8rem; color:#f5f3ff;">${meta.icon} ${meta.name} (x${cnt})</div>
                <div style="font-size:0.7rem; color:#cbd5e1;">${cType === 'victory_point' ? meta.desc : 'Mua lượt này — dùng từ lượt sau'}</div>
              </div>
              <span style="font-size:0.68rem; color:#fde047;">Mới</span>
            </div>
          `;
        }
      }
      devPop.innerHTML = body;
    }
  }

  static renderCenterDiceAndPrompt(s, isMine, myIdx) {
    const tray = document.getElementById('catan-dice-tray');
    const die1El = document.getElementById('catan-tray-die-1');
    const die2El = document.getElementById('catan-tray-die-2');
    const totEl = document.getElementById('catan-tray-total');
    const promptEl = document.getElementById('catan-stage-prompt');
    const promptTxtEl = document.getElementById('catan-stage-prompt-text');
    const reopenBtn = document.getElementById('btn-catan-reopen-modal');

    if (!tray || !die1El || !die2El || !totEl || !promptTxtEl) return;

    const phase = s.phase;
    const isRollReady = isMine && phase === 'roll' && s.status === 'playing';
    tray.classList.remove('rolling');
    tray.classList.toggle('ready-to-roll', isRollReady);

    if (s.last_dice) {
      die1El.innerHTML = renderDiePipsHtml(s.last_dice.d1);
      die2El.innerHTML = renderDiePipsHtml(s.last_dice.d2);
      totEl.textContent = `= ${s.last_dice.total}`;
      totEl.classList.toggle('is-seven', s.last_dice.total === 7);
    } else {
      die1El.innerHTML = renderDiePipsHtml(null);
      die2El.innerHTML = renderDiePipsHtml(null);
      totEl.textContent = isRollReady ? '🎲 ĐỔ!' : '';
      totEl.classList.remove('is-seven');
    }

    const needDiscardSelf = phase === 'discard' && myIdx !== null && myIdx !== undefined && Boolean(s.pending_discards?.[String(myIdx)]);
    const needGoldSelf = phase === 'gold_pick' && s.pending_gold_picks?.[0]?.player_index === myIdx;
    if (reopenBtn) {
      reopenBtn.style.display = (needDiscardSelf || needGoldSelf) ? 'inline-flex' : 'none';
    }
    if (promptEl) {
      promptEl.classList.toggle('urgent', Boolean((isMine && (phase === 'robber_move' || phase === 'robber_steal')) || needDiscardSelf || needGoldSelf));
    }

    const currP = s.players.find(p => p.player_index === s.current_player) || {};
    let msg = '';
    if (s.status === 'finished') {
      msg = `🏆 ${s.winner?.name || 'Người chơi'} đã chiến thắng!`;
    } else if (!isMine) {
      const waitMap = {
        setup_settlement: 'đang chọn chỗ đặt Làng khởi đầu...',
        setup_road: 'đang đặt Đường khởi đầu...',
        roll: 'đang chuẩn bị đổ xúc xắc...',
        discard: 'đang bỏ bớt bài (số 7)...',
        gold_pick: 'đang chọn tài nguyên từ Mỏ Vàng...',
        robber_move: 'đang di chuyển Tên Cướp...',
        robber_steal: 'đang chọn người để cướp bài...',
        main: 'đang Xây dựng & Giao dịch...',
      };
      msg = `⏳ Đợi ${currP.name} ${waitMap[phase] || 'thao tác...'}`;
    } else if (phase === 'setup_settlement') {
      msg = `🏠 (${currP.name}) Chạm 1 điểm sáng trên đảo để đặt Làng`;
    } else if (phase === 'setup_road') {
      msg = `🛣️ (${currP.name}) Chạm cạnh sáng nối với Làng vừa đặt`;
    } else if (phase === 'roll') {
      msg = `🎲 (${currP.name}) Kéo ném hoặc chạm xúc xắc bên dưới để đổ!`;
    } else if (phase === 'robber_move') {
      msg = this.robberPiece === 'pirate'
        ? `🏴‍☠️ Chạm một ô Biển phát sáng để dời Tàu Hải Tặc`
        : `🥷 Chạm một ô Đất phát sáng để dời Tên Cướp`;
    } else if (phase === 'robber_steal') {
      msg = `🏴‍☠️ Bấm nút "Cướp 1 lá" trên thẻ người chơi bên trên!`;
    } else if (phase === 'main' && s.free_roads_left > 0) {
      msg = `🛣️ Chạm cạnh sáng để đặt Đường/Thuyền miễn phí (còn ${s.free_roads_left})`;
    } else if (this.activeTool) {
      const toolMsg = {
        build_road: 'Chạm cạnh đất sáng để đặt Đường (bấm Hủy để thôi)',
        build_ship: 'Chạm cạnh biển sáng để hạ thủy Thuyền (bấm Hủy để thôi)',
        move_ship_from: 'Chạm Thuyền vàng đầu mút bạn muốn dời',
        move_ship_to: 'Chạm cạnh biển xanh để dời Thuyền tới',
        build_settlement: 'Chạm điểm sáng để đặt Ngôi Làng (bấm Hủy để thôi)',
        build_city: 'Chạm Ngôi Làng của bạn để nâng Thành Phố',
      };
      msg = `🔨 ${toolMsg[this.activeTool] || 'Chọn vị trí trên bản đồ 3D'}`;
    } else {
      msg = this.isLocal
        ? `✨ Lượt ${currP.name} (Vòng ${s.turn_number}) — Xây dựng, Đổi bài hoặc Hết lượt`
        : `✨ Lượt của BẠN (Vòng ${s.turn_number}) — Xây dựng, Đổi bài hoặc Hết lượt`;
    }

    promptTxtEl.textContent = msg;
  }

  static renderBottomActionBar(myPlayer, isMine) {
    const bar = document.getElementById('catan-dautri-bar');
    const buildPop = document.getElementById('catan-build-popover');
    if (!bar || !buildPop) return;

    const s = this.gameState;
    const isMain = s.status === 'playing' && s.phase === 'main' && isMine && Boolean(myPlayer);
    const isPlacingFree = isMain && s.free_roads_left > 0;
    const isPlacingTool = isMain && Boolean(this.activeTool);
    const isSeafarers = Boolean(s.settings?.seafarers);

    // 1. Unified 3-Button Bar matching dautri.com: [Xây Dựng / Hủy] | [Đổi Bài] | [Hết Lượt]
    let buildBtnHtml = '';
    if (isPlacingFree) {
      buildBtnHtml = `
        ${isSeafarers ? `
          <button class="catan-primary-dock-btn ${this.activeTool !== 'build_ship' ? 'is-end' : ''}" id="tool-free-road">🛣️ Đường MP</button>
          <button class="catan-primary-dock-btn ${this.activeTool === 'build_ship' ? 'is-end' : ''}" id="tool-free-ship">⛵ Thuyền MP</button>
        ` : ''}
        <button class="catan-primary-dock-btn is-cancel" id="btn-skip-free-roads">⏭️ Bỏ Qua Còn Lại</button>
      `;
    } else if (isPlacingTool) {
      buildBtnHtml = `
        <button class="catan-primary-dock-btn is-cancel" id="btn-catan-cancel-tool">✕ Hủy Xây</button>
      `;
    } else {
      buildBtnHtml = `
        <button class="catan-primary-dock-btn" id="btn-catan-toggle-build" ${!isMain ? 'disabled' : ''}>
          🔨 Xây Dựng
        </button>
      `;
    }

    bar.innerHTML = `
      ${buildBtnHtml}
      <button class="catan-primary-dock-btn" id="btn-catan-open-trade" ${!isMain || isPlacingFree ? 'disabled' : ''}>
        🔄 Đổi Bài
      </button>
      <button class="catan-primary-dock-btn ${isMain && !isPlacingFree ? 'is-end' : ''}" id="btn-catan-end-turn" ${!isMain || isPlacingFree ? 'disabled' : ''}>
        ⏭️ Hết Lượt
      </button>
    `;

    // 2. Floating Build Menu Popover above "Xây Dựng"
    buildPop.classList.toggle('open', Boolean(this.buildMenuOpen && isMain && !isPlacingTool && !isPlacingFree));
    if (this.buildMenuOpen && isMain) {
      const canRoad = this.canAfford(myPlayer, COSTS.road) && myPlayer.roads_left > 0;
      const canShip = isSeafarers && this.canAfford(myPlayer, COSTS.ship) && myPlayer.ships_left > 0;
      const canMoveShip = isSeafarers && !s.ship_moved_this_turn && this.getLegalMoveShipSources(myPlayer.player_index).length > 0;
      const canSettle = this.canAfford(myPlayer, COSTS.settlement) && myPlayer.settlements_left > 0;
      const canCity = this.canAfford(myPlayer, COSTS.city) && myPlayer.cities_left > 0 && this.getLegalCities(myPlayer.player_index).length > 0;
      const canDev = this.canAfford(myPlayer, COSTS.dev_card) && (s.dev_deck_count || 0) > 0;

      buildPop.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong style="font-size:0.88rem; color:var(--color-cream);">🔨 Chọn Công Trình Muốn Xây</strong>
          <button class="catan-cam-btn" id="btn-close-build-popover">✕</button>
        </div>
        <div class="catan-build-grid">
          <button class="catan-build-option" data-tool="build_road" ${!canRoad ? 'disabled' : ''}>
            <div class="catan-build-opt-title"><span>🛣️ Con Đường</span><span>(${myPlayer.roads_left})</span></div>
            <div class="catan-build-opt-cost">1 🪵 Gỗ + 1 🧱 Gạch</div>
          </button>
          ${isSeafarers ? `
            <button class="catan-build-option" data-tool="build_ship" ${!canShip ? 'disabled' : ''}>
              <div class="catan-build-opt-title"><span>⛵ Thuyền Buồm</span><span>(${myPlayer.ships_left})</span></div>
              <div class="catan-build-opt-cost">1 🪵 Gỗ + 1 🐑 Cừu</div>
            </button>
            <button class="catan-build-option" data-tool="move_ship_from" ${!canMoveShip ? 'disabled' : ''}>
              <div class="catan-build-opt-title"><span>🧭 Dời Thuyền</span><span>1/lượt</span></div>
              <div class="catan-build-opt-cost">Miễn phí (thuyền đầu mút)</div>
            </button>
          ` : ''}
          <button class="catan-build-option" data-tool="build_settlement" ${!canSettle ? 'disabled' : ''}>
            <div class="catan-build-opt-title"><span>🏠 Ngôi Làng (+1 VP)</span><span>(${myPlayer.settlements_left})</span></div>
            <div class="catan-build-opt-cost">1🪵 1🧱 1🐑 1🌾</div>
          </button>
          <button class="catan-build-option" data-tool="build_city" ${!canCity ? 'disabled' : ''}>
            <div class="catan-build-opt-title"><span>🏰 Thành Phố (+2 VP)</span><span>(${myPlayer.cities_left})</span></div>
            <div class="catan-build-opt-cost">2 🌾 Lúa + 3 🪨 Quặng</div>
          </button>
          <button class="catan-build-option" id="btn-catan-buy-dev" ${!canDev ? 'disabled' : ''}>
            <div class="catan-build-opt-title"><span>📜 Mua Thẻ PT</span><span>(${s.dev_deck_count || 0})</span></div>
            <div class="catan-build-opt-cost">1 🐑 + 1 🌾 + 1 🪨</div>
          </button>
        </div>
      `;
    }
  }

  static renderTradeBanner() {
    const host = document.getElementById('catan-trade-banner-host');
    if (!host) return;
    const offer = this.gameState?.trade_offer;
    if (!offer || this.isLocal || this.gameState?.status !== 'playing') {
      host.innerHTML = '';
      return;
    }

    const fromP = this.gameState.players.find(p => p.player_index === offer.from_player);
    const giveStr = Object.entries(offer.give || {}).filter(([, v]) => v > 0).map(([k, v]) => `${v}${RES_META[k].icon}`).join(' ');
    const wantStr = Object.entries(offer.want || {}).filter(([, v]) => v > 0).map(([k, v]) => `${v}${RES_META[k].icon}`).join(' ');
    const myIdx = AppState.playerIndex;
    const isOfferer = myIdx === offer.from_player;
    const isSpectator = myIdx === null || myIdx === undefined;

    if (isOfferer) {
      const acceptedPlayers = (offer.accepted_by || []).map(idx => this.gameState.players.find(p => p.player_index === idx)).filter(Boolean);
      host.innerHTML = `
        <div class="catan-trade-banner">
          <div>
            <strong>🤝 Đề nghị của bạn:</strong> Đưa <strong>${giveStr}</strong> ⇄ Nhận <strong>${wantStr}</strong>
            ${acceptedPlayers.length === 0 ? '<span style="color:#94a3b8;margin-left:0.5rem;">(Đang đợi phản hồi...)</span>' : ''}
          </div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
            ${acceptedPlayers.map(p => `<button class="btn btn-primary btn-sm btn-confirm-trade" data-partner="${p.player_index}">✅ Chốt với ${p.name}</button>`).join('')}
            <button class="btn btn-ghost btn-sm" id="btn-cancel-trade-offer">Hủy</button>
          </div>
        </div>
      `;
    } else if (!isSpectator) {
      const hasAccepted = (offer.accepted_by || []).includes(myIdx);
      const hasDeclined = (offer.declined_by || []).includes(myIdx);
      const myP = this.getMyPlayer();
      const canMeet = this.canAfford(myP, offer.want || {});
      host.innerHTML = `
        <div class="catan-trade-banner">
          <div>
            <strong>🤝 ${fromP?.name || 'Đối thủ'} muốn đổi:</strong>
            Bạn nhận <strong style="color:#4ade80;">${giveStr}</strong> ⇄ Bạn đưa <strong style="color:#fca5a5;">${wantStr}</strong>
          </div>
          <div style="display:flex; gap:0.5rem;">
            ${hasAccepted ? '<span class="catan-award-tag">Đã đồng ý — chờ chốt</span>'
              : hasDeclined ? '<span style="color:#94a3b8;font-size:0.82rem;">Đã từ chối</span>'
              : `
                <button class="btn btn-primary btn-sm" id="btn-accept-trade-offer" ${!canMeet ? 'disabled title="Không đủ tài nguyên"' : ''}>✅ Đồng Ý</button>
                <button class="btn btn-secondary btn-sm" id="btn-decline-trade-offer">✕ Từ Chối</button>
              `
            }
          </div>
        </div>
      `;
    } else {
      host.innerHTML = '';
    }
  }

  static update3DInteractionOverlay(isMine, myIdx) {
    if (!this.board3d) return;
    const s = this.gameState;
    const toggleEl = document.getElementById('catan-piece-toggle');

    if (toggleEl) {
      toggleEl.classList.toggle('visible', Boolean(isMine && s.phase === 'robber_move' && s.settings?.seafarers));
    }

    if (!isMine || s.status !== 'playing') {
      this.board3d.setInteractiveTargets(null, [], s);
      return;
    }

    const phase = s.phase;
    if (phase === 'setup_settlement') {
      this.board3d.setInteractiveTargets('vertex', this.getLegalSetupSettlements(), s);
    } else if (phase === 'setup_road') {
      this.board3d.setInteractiveTargets('edge', this.getLegalSetupRoads(s.last_setup_vertex), s);
    } else if (phase === 'robber_move') {
      this.board3d.setInteractiveTargets('hex', this.getLegalRobberHexes(myIdx, this.robberPiece), s);
    } else if (phase === 'main' && s.free_roads_left > 0) {
      const kind = (this.activeTool === 'build_ship' && s.settings?.seafarers) ? 'build_ship' : 'build_road';
      this.activeTool = kind;
      this.board3d.setInteractiveTargets('edge', this.getLegalEdgesForKind(myIdx, kind === 'build_ship' ? 'ship' : 'road'), s);
    } else if (phase === 'main' && this.activeTool) {
      if (this.activeTool === 'build_road') {
        this.board3d.setInteractiveTargets('edge', this.getLegalEdgesForKind(myIdx, 'road'), s);
      } else if (this.activeTool === 'build_ship') {
        this.board3d.setInteractiveTargets('edge', this.getLegalEdgesForKind(myIdx, 'ship'), s);
      } else if (this.activeTool === 'move_ship_from') {
        this.board3d.setInteractiveTargets('ship_source', this.getLegalMoveShipSources(myIdx), s);
      } else if (this.activeTool === 'move_ship_to') {
        this.board3d.setInteractiveTargets('ship_dest', this.getLegalMoveShipDests(myIdx, this.movingShipFromEdge), s);
      } else if (this.activeTool === 'build_settlement') {
        this.board3d.setInteractiveTargets('vertex', this.getLegalSettlementsMain(myIdx), s);
      } else if (this.activeTool === 'build_city') {
        this.board3d.setInteractiveTargets('vertex', this.getLegalCities(myIdx), s);
      }
    } else {
      this.board3d.setInteractiveTargets(null, [], s);
    }
  }

  // ------------------------------------------------------------------
  // 3D Board Pick Handler
  // ------------------------------------------------------------------

  static async handle3DPick(target) {
    if (!target || !this.isMyTurn()) return;
    const s = this.gameState;
    const phase = s.phase;

    if (phase === 'setup_settlement' && target.type === 'vertex') {
      await this.sendAction({ type: 'place_settlement', vertex_id: target.id });
    } else if (phase === 'setup_road' && target.type === 'edge') {
      let kind = 'road';
      if (s.settings?.seafarers && target.is_water && !target.is_land) {
        kind = 'ship';
      } else if (s.settings?.seafarers && target.is_water && target.is_land) {
        this.openCoastalKindChoice(target.id);
        return;
      }
      await this.sendAction({ type: 'place_road', edge_id: target.id, kind });
    } else if (phase === 'robber_move' && target.type === 'hex') {
      await this.sendAction({ type: 'move_robber', hex_key: target.id, piece: this.robberPiece });
    } else if (phase === 'main') {
      if (this.activeTool === 'build_road' && target.type === 'edge') {
        this.activeTool = null;
        await this.sendAction({ type: 'build_road', edge_id: target.id });
      } else if (this.activeTool === 'build_ship' && target.type === 'edge') {
        this.activeTool = null;
        await this.sendAction({ type: 'build_ship', edge_id: target.id });
      } else if (this.activeTool === 'move_ship_from' && target.type === 'ship_source') {
        this.movingShipFromEdge = target.id;
        this.activeTool = 'move_ship_to';
        this.renderGame();
      } else if (this.activeTool === 'move_ship_to' && target.type === 'ship_dest') {
        const fromId = this.movingShipFromEdge;
        this.movingShipFromEdge = null;
        this.activeTool = null;
        await this.sendAction({ type: 'move_ship', from_edge_id: fromId, to_edge_id: target.id });
      } else if (this.activeTool === 'build_settlement' && target.type === 'vertex') {
        this.activeTool = null;
        await this.sendAction({ type: 'build_settlement', vertex_id: target.id });
      } else if (this.activeTool === 'build_city' && target.type === 'vertex') {
        this.activeTool = null;
        await this.sendAction({ type: 'build_city', vertex_id: target.id });
      }
    }
  }

  static openCoastalKindChoice(edgeId) {
    const html = `
      <div style="text-align:center; padding: 0.5rem;">
        <p style="color: var(--color-cream-soft); margin-bottom: 1rem;">Cạnh ven biển này có thể đặt Đường Bộ hoặc hạ thủy Thuyền Buồm:</p>
        <div style="display:flex; gap:0.75rem; justify-content:center;">
          <button class="btn btn-sunset" id="btn-choice-road">🛣️ Đặt Đường Bộ</button>
          <button class="btn btn-primary" id="btn-choice-ship">⛵ Hạ Thủy Thuyền</button>
        </div>
      </div>
    `;
    Modal.open('Chọn Công Trình Khởi Đầu', html);
    document.getElementById('btn-choice-road')?.addEventListener('click', () => {
      Modal.close();
      this.sendAction({ type: 'place_road', edge_id: edgeId, kind: 'road' });
    });
    document.getElementById('btn-choice-ship')?.addEventListener('click', () => {
      Modal.close();
      this.sendAction({ type: 'place_road', edge_id: edgeId, kind: 'ship' });
    });
  }

  // ------------------------------------------------------------------
  // Auto Modals (Discard & Gold Pick — Steal is inline on Player HUD!)
  // ------------------------------------------------------------------

  static checkAutoModals(s, myIdx) {
    if (s.status !== 'playing') return;

    if (s.phase === 'discard' && myIdx !== null && myIdx !== undefined) {
      const req = s.pending_discards?.[String(myIdx)];
      if (req && this.activeAutoPromptKey !== `discard_${s.turn_number}_${myIdx}_${req}`) {
        this.activeAutoPromptKey = `discard_${s.turn_number}_${myIdx}_${req}`;
        this.openResourcePickerModal({
          title: `🏴‍☠️ Đổ ra số 7 — Chọn ${req} lá để bỏ`,
          desc: `Bạn đang cầm hơn giới hạn bài, cần bỏ đúng ${req} lá trả về ngân hàng.`,
          requiredCount: req,
          maxPerRes: this.getMyPlayer()?.resources || {},
          onSubmit: (picks) => this.sendAction({ type: 'discard_resources', resources: picks }),
        });
      }
      return;
    }

    if (s.phase === 'gold_pick' && s.pending_gold_picks?.length) {
      const top = s.pending_gold_picks[0];
      if (top.player_index === myIdx) {
        const key = `gold_${s.turn_number}_${myIdx}_${s.pending_gold_picks.length}`;
        if (this.activeAutoPromptKey !== key) {
          this.activeAutoPromptKey = key;
          this.openResourcePickerModal({
            title: `🪙 Mỏ Vàng — Chọn ${top.count} tài nguyên tùy ý`,
            desc: `Chọn bất kỳ ${top.count} tài nguyên nào từ kho Ngân hàng.`,
            requiredCount: top.count,
            maxPerRes: s.bank || {},
            onSubmit: (picks) => this.sendAction({ type: 'pick_gold', resources: picks }),
          });
        }
        return;
      }
    }

    this.activeAutoPromptKey = null;
  }

  static openResourcePickerModal({ title, desc, requiredCount, maxPerRes, onSubmit }) {
    const counts = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };

    const renderBody = () => {
      const sum = Object.values(counts).reduce((a, b) => a + b, 0);
      const html = `
        <div>
          <p style="color: var(--color-cream-soft); font-size:0.9rem;">${desc}</p>
          <div style="margin-top:0.5rem; font-weight:800; color:${sum === requiredCount ? '#4ade80' : '#fde047'};">
            Đã chọn: ${sum} / ${requiredCount}
          </div>
          <div class="catan-stepper-grid">
            ${Object.entries(RES_META).map(([k, meta]) => {
              const limit = maxPerRes[k] || 0;
              return `
                <div class="catan-stepper-box">
                  <div style="font-size:1.3rem;">${meta.icon}</div>
                  <div style="font-size:0.8rem; font-weight:700; color:var(--color-cream);">${meta.name}</div>
                  <div style="font-size:0.7rem; color:#94a3b8;">(Tối đa: ${limit})</div>
                  <div class="catan-stepper-ctrls">
                    <button class="btn btn-secondary btn-sm btn-step-minus" data-res="${k}" ${counts[k] <= 0 ? 'disabled' : ''}>-</button>
                    <strong style="min-width:18px;">${counts[k]}</strong>
                    <button class="btn btn-secondary btn-sm btn-step-plus" data-res="${k}" ${counts[k] >= limit || sum >= requiredCount ? 'disabled' : ''}>+</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
          <div style="text-align:right; margin-top:1rem;">
            <button class="btn btn-primary" id="btn-confirm-res-pick" ${sum !== requiredCount ? 'disabled' : ''}>Xác Nhận</button>
          </div>
        </div>
      `;
      Modal.open(title, html);

      document.querySelectorAll('.btn-step-minus').forEach(b => {
        b.addEventListener('click', () => { counts[b.dataset.res]--; renderBody(); });
      });
      document.querySelectorAll('.btn-step-plus').forEach(b => {
        b.addEventListener('click', () => { counts[b.dataset.res]++; renderBody(); });
      });
      document.getElementById('btn-confirm-res-pick')?.addEventListener('click', () => {
        Modal.close();
        onSubmit(counts);
      });
    };

    renderBody();
  }

  // Unified Trade Modal (Bank/Ports + Player-to-Player tabs like dautri.com's "Đổi bài")
  static openUnifiedTradeModal(defaultTab = 'bank', preselectGive = null) {
    const p = this.getMyPlayer();
    if (!p) return;
    let activeTab = defaultTab;
    let giveType = preselectGive || Object.keys(RES_META).find(r => (p.resources[r] || 0) >= this.bestRatio(p, r)) || 'wood';
    let getType = Object.keys(RES_META).find(r => r !== giveType) || 'brick';

    const others = (this.gameState.players || []).filter(x => x.player_index !== p.player_index);
    const p2pGive = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    const p2pWant = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    let partnerIdx = others[0]?.player_index;

    const draw = () => {
      const tabBar = `
        <div style="display:flex; gap:0.5rem; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.12); padding-bottom:0.65rem;">
          <button class="btn btn-sm ${activeTab === 'bank' ? 'btn-primary' : 'btn-secondary'}" id="tab-trade-bank">⚓ Ngân Hàng & Cảng</button>
          <button class="btn btn-sm ${activeTab === 'p2p' ? 'btn-primary' : 'btn-secondary'}" id="tab-trade-p2p">🤝 Giao Dịch Người Chơi</button>
        </div>
      `;

      let inner = '';
      if (activeTab === 'bank') {
        const ratio = this.bestRatio(p, giveType);
        const canTrade = giveType !== getType && (p.resources[giveType] || 0) >= ratio && (this.gameState.bank?.[getType] || 0) >= 1;
        inner = `
          <p style="color:var(--color-cream-soft); font-size:0.85rem; margin-bottom:0.75rem;">
            Tỷ lệ mặc định <strong>4:1</strong>, tự động giảm xuống <strong>3:1</strong> hoặc <strong>2:1</strong> nếu bạn có nhà ở Hải Cảng!
          </p>
          <div style="margin-bottom:0.85rem;">
            <label style="font-size:0.78rem; color:var(--color-dusty-rose); display:block; margin-bottom:0.35rem;">1. Tài nguyên BẠN ĐƯA:</label>
            <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
              ${Object.entries(RES_META).map(([k, m]) => {
                const rVal = this.bestRatio(p, k);
                const have = p.resources[k] || 0;
                return `<button class="btn btn-sm ${giveType === k ? 'btn-primary' : 'btn-secondary'} btn-bank-give" data-res="${k}">${m.icon} ${m.name} (${have}/${rVal})</button>`;
              }).join('')}
            </div>
          </div>
          <div style="margin-bottom:1rem;">
            <label style="font-size:0.78rem; color:var(--color-dusty-rose); display:block; margin-bottom:0.35rem;">2. Tài nguyên MUỐN NHẬN (1 lá):</label>
            <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
              ${Object.entries(RES_META).map(([k, m]) => `
                <button class="btn btn-sm ${getType === k ? 'btn-sunset' : 'btn-secondary'} btn-bank-get" data-res="${k}" ${giveType === k ? 'disabled' : ''}>${m.icon} ${m.name}</button>
              `).join('')}
            </div>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; border-top:1px solid rgba(255,255,255,0.1); padding-top:0.75rem;">
            <span style="font-weight:700; color:var(--color-cream);">
              Đổi ${ratio} ${RES_META[giveType].icon} ➔ 1 ${RES_META[getType].icon}
            </span>
            <button class="btn btn-primary" id="btn-confirm-bank-trade" ${!canTrade ? 'disabled' : ''}>Đổi Ngay</button>
          </div>
        `;
      } else {
        const gSum = Object.values(p2pGive).reduce((a, b) => a + b, 0);
        const wSum = Object.values(p2pWant).reduce((a, b) => a + b, 0);
        inner = `
          <div style="font-weight:700; color:#4ade80; font-size:0.84rem;">Tài nguyên BẠN ĐƯA:</div>
          <div class="catan-stepper-grid">
            ${Object.entries(RES_META).map(([k, m]) => `
              <div class="catan-stepper-box">
                <div>${m.icon} ${m.name} (${p.resources[k] || 0})</div>
                <div class="catan-stepper-ctrls">
                  <button class="btn btn-secondary btn-sm btn-g-m" data-res="${k}" ${p2pGive[k] <= 0 ? 'disabled' : ''}>-</button>
                  <strong>${p2pGive[k]}</strong>
                  <button class="btn btn-secondary btn-sm btn-g-p" data-res="${k}" ${p2pGive[k] >= (p.resources[k] || 0) ? 'disabled' : ''}>+</button>
                </div>
              </div>
            `).join('')}
          </div>
          <div style="font-weight:700; color:#38bdf8; font-size:0.84rem; margin-top:0.4rem;">Tài nguyên MUỐN NHẬN:</div>
          <div class="catan-stepper-grid">
            ${Object.entries(RES_META).map(([k, m]) => `
              <div class="catan-stepper-box">
                <div>${m.icon} ${m.name}</div>
                <div class="catan-stepper-ctrls">
                  <button class="btn btn-secondary btn-sm btn-w-m" data-res="${k}" ${p2pWant[k] <= 0 ? 'disabled' : ''}>-</button>
                  <strong>${p2pWant[k]}</strong>
                  <button class="btn btn-secondary btn-sm btn-w-p" data-res="${k}" ${p2pWant[k] >= 10 ? 'disabled' : ''}>+</button>
                </div>
              </div>
            `).join('')}
          </div>
          ${this.isLocal ? `
            <div style="margin-top:0.75rem; display:flex; justify-content:space-between; align-items:center; gap:0.5rem; flex-wrap:wrap;">
              <div>
                <span style="font-size:0.82rem; color:var(--color-dusty-rose);">Đổi trực tiếp với:</span>
                <select id="sel-local-trade-partner" class="form-input" style="display:inline-block; width:auto; padding:0.3rem 0.6rem;">
                  ${others.map(o => `<option value="${o.player_index}" ${o.player_index === partnerIdx ? 'selected' : ''}>${o.name}</option>`).join('')}
                </select>
              </div>
              <button class="btn btn-primary" id="btn-submit-p2p" ${gSum === 0 || wSum === 0 ? 'disabled' : ''}>🤝 Chốt Đổi Ngay</button>
            </div>
          ` : `
            <div style="margin-top:0.75rem; text-align:right;">
              <button class="btn btn-primary" id="btn-submit-p2p" ${gSum === 0 || wSum === 0 ? 'disabled' : ''}>📢 Gửi Đề Nghị Tới Cả Bàn</button>
            </div>
          `}
        `;
      }

      Modal.open('🔄 Đổi Bài & Giao Dịch', tabBar + inner);

      document.getElementById('tab-trade-bank')?.addEventListener('click', () => { activeTab = 'bank'; draw(); });
      document.getElementById('tab-trade-p2p')?.addEventListener('click', () => { activeTab = 'p2p'; draw(); });

      if (activeTab === 'bank') {
        document.querySelectorAll('.btn-bank-give').forEach(b => b.addEventListener('click', () => {
          giveType = b.dataset.res;
          if (getType === giveType) getType = Object.keys(RES_META).find(x => x !== giveType);
          draw();
        }));
        document.querySelectorAll('.btn-bank-get').forEach(b => b.addEventListener('click', () => {
          getType = b.dataset.res;
          draw();
        }));
        document.getElementById('btn-confirm-bank-trade')?.addEventListener('click', () => {
          Modal.close();
          this.sendAction({ type: 'bank_trade', give_type: giveType, get_type: getType });
        });
      } else {
        document.querySelectorAll('.btn-g-m').forEach(b => b.addEventListener('click', () => { p2pGive[b.dataset.res]--; draw(); }));
        document.querySelectorAll('.btn-g-p').forEach(b => b.addEventListener('click', () => { p2pGive[b.dataset.res]++; draw(); }));
        document.querySelectorAll('.btn-w-m').forEach(b => b.addEventListener('click', () => { p2pWant[b.dataset.res]--; draw(); }));
        document.querySelectorAll('.btn-w-p').forEach(b => b.addEventListener('click', () => { p2pWant[b.dataset.res]++; draw(); }));
        document.getElementById('sel-local-trade-partner')?.addEventListener('change', (e) => {
          partnerIdx = parseInt(e.target.value, 10);
        });
        document.getElementById('btn-submit-p2p')?.addEventListener('click', () => {
          Modal.close();
          if (this.isLocal) {
            this.sendAction({ type: 'local_trade', partner_index: partnerIdx, give: p2pGive, want: p2pWant });
          } else {
            this.sendAction({ type: 'offer_trade', give: p2pGive, want: p2pWant });
          }
        });
      }
    };
    draw();
  }

  static handlePlayDevCard(cardType) {
    this.devMenuOpen = false;
    if (cardType === 'knight' || cardType === 'road_building') {
      this.sendAction({ type: 'play_dev_card', card_type: cardType });
    } else if (cardType === 'year_of_plenty') {
      this.openResourcePickerModal({
        title: '🌾 Thẻ Mùa Màng Bội Thu',
        desc: 'Chọn miễn phí bất kỳ 2 tài nguyên từ Ngân hàng.',
        requiredCount: 2,
        maxPerRes: this.gameState.bank || {},
        onSubmit: (picks) => this.sendAction({ type: 'play_dev_card', card_type: 'year_of_plenty', resources: picks }),
      });
    } else if (cardType === 'monopoly') {
      const html = `
        <div>
          <p style="color:var(--color-cream-soft); margin-bottom:1rem;">Chọn 1 loại tài nguyên để thu toàn bộ số lá loại đó từ tay TẤT CẢ đối thủ:</p>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; justify-content:center;">
            ${Object.entries(RES_META).map(([k, m]) => `
              <button class="btn btn-sunset btn-pick-monopoly" data-res="${k}">${m.icon} ${m.name}</button>
            `).join('')}
          </div>
        </div>
      `;
      Modal.open('💼 Thẻ Độc Quyền', html);
      document.querySelectorAll('.btn-pick-monopoly').forEach(b => {
        b.addEventListener('click', () => {
          Modal.close();
          this.sendAction({ type: 'play_dev_card', card_type: 'monopoly', resource: b.dataset.res });
        });
      });
    }
  }

  // ------------------------------------------------------------------
  // Action Sending & Replay
  // ------------------------------------------------------------------

  static triggerDiceRollFromTray() {
    if (!this.isMyTurn() || this.gameState?.phase !== 'roll') return;
    const tray = document.getElementById('catan-dice-tray');
    tray?.classList.remove('ready-to-roll', 'dragging');
    tray?.classList.add('rolling');
    this.sendAction({ type: 'roll_dice' });
  }

  static async sendAction(action) {
    if (!this.isLocal && ApiService.socket && ApiService.socket.connected) {
      ApiService.sendActionSocket(this.roomCode, AppState.participantToken, action, this.stateVersion);
    } else {
      try {
        const res = await ApiService.sendActionRest(this.roomCode, AppState.participantToken, action, this.stateVersion);
        if (res.success) {
          if (res.room) {
            AppState.setRoom(res.room);
          }
          this.gameState = res.room.game_state;
          this.stateVersion = res.room.state_version;
          this.renderGame();
        } else {
          document.getElementById('catan-dice-tray')?.classList.remove('rolling');
          Toast.error(res.error || 'Nước đi không hợp lệ');
        }
      } catch (err) {
        console.error(err);
        document.getElementById('catan-dice-tray')?.classList.remove('rolling');
        Toast.error('Lỗi khi gửi hành động');
      }
    }
  }

  static async triggerRestart() {
    if (this.isLocal) {
      try {
        const res = await ApiService.restartGameRest(this.roomCode, AppState.participantToken);
        if (res.success) {
          Toast.success('Đã khởi tạo đảo Catan mới!');
          if (res.room) AppState.setRoom(res.room);
          this.gameOverModalShown = false;
          this.activeTool = null;
          this.buildMenuOpen = false;
          this.devMenuOpen = false;
          this.lastRolledSignature = null;
          this.gameState = res.room.game_state;
          this.stateVersion = res.room.state_version;
          this.renderGame();
        } else {
          Toast.error(res.error || 'Không thể chơi lại');
        }
      } catch (e) {
        Toast.error('Không thể chơi lại');
      }
    } else {
      if (ApiService.socket && ApiService.socket.connected) {
        ApiService.requestRematchSocket(this.roomCode, AppState.participantToken);
      } else {
        await ApiService.requestRematchRest(this.roomCode, AppState.participantToken);
      }
      Toast.info('Đã gửi yêu cầu tái đấu. Chờ người chơi khác đồng ý...');
    }
  }

  static showGameOverModal(winner) {
    const scores = AppState.currentRoom?.session_scores || this.gameState?.session_scores || {};
    const scoreSummary = (this.gameState?.players || [])
      .map(p => `${p.name}: ${scores[String(p.player_index)] || 0}`)
      .join(' | ');

    const contentHtml = `
      <div class="victory-modal-content">
        <div class="victory-icon">🏝️🏆</div>
        <div class="victory-title">Chúa Tể Đảo Catan!</div>
        <div class="victory-detail">
          Chúc mừng <strong style="color:${winner?.color || '#fff'};">${winner?.name || 'Người chơi'}</strong> đạt <strong>${winner?.total_vp || 10} điểm VP</strong> và giành chiến thắng tuyệt đối!
          ${winner?.vp_cards ? `<br><span style="font-size:0.85rem;color:#fde047;">(Bao gồm ${winner.vp_cards} Thẻ Điểm Bí Mật)</span>` : ''}
          <br>
          <span style="font-weight: 800; color: var(--color-cream); font-size: 1rem; display: inline-block; margin-top: 0.6rem;">
            Tỉ số phiên: ${scoreSummary}
          </span>
        </div>
        <div class="victory-actions">
          <button class="btn btn-primary" id="modal-btn-rematch">
            <span>🔄</span> ${this.isLocal ? 'Chơi Lại Đảo Mới' : 'Yêu Cầu Tái Đấu'}
          </button>
          <button class="btn btn-sunset" id="modal-btn-room">
            <span>🏠</span> Về Phòng
          </button>
          <button class="btn btn-secondary" id="modal-btn-leave">
            <span>🚪</span> Về Trang Chủ
          </button>
        </div>
      </div>
    `;
    Modal.open('Kết Quả Trận Đấu Catan', contentHtml);

    document.getElementById('modal-btn-rematch')?.addEventListener('click', () => {
      Modal.close();
      this.triggerRestart();
    });
    document.getElementById('modal-btn-room')?.addEventListener('click', () => {
      Modal.close();
      this.returnToRoom();
    });
    document.getElementById('modal-btn-leave')?.addEventListener('click', () => {
      Modal.close();
      this.leaveMatch();
    });
  }

  static async returnToRoom() {
    if (this.isLocal) {
      Router.navigate('local_setup', { game: 'catan' });
    } else {
      try {
        if (ApiService.socket && ApiService.socket.connected) {
          ApiService.returnToLobbySocket(this.roomCode, AppState.participantToken);
        } else {
          const res = await ApiService.returnToLobbyRest(this.roomCode, AppState.participantToken);
          if (res.success) {
            AppState.setRoom(res.room);
            Router.navigate('online_lobby', { roomCode: this.roomCode, mode: 'lobby' });
          }
        }
      } catch (e) {
        Toast.error('Lỗi khi trở về phòng');
      }
    }
  }

  static leaveMatch() {
    LeaveRoomHelper.promptLeave(this.roomCode, AppState.participantToken, AppState.isHost, this.isLocal);
  }

  // ------------------------------------------------------------------
  // Events & Drag-to-Throw Dice + Socket Lifecycle
  // ------------------------------------------------------------------

  static attachEvents() {
    this.cleanupEventsOnly();

    // Header buttons
    document.getElementById('btn-catan-rules')?.addEventListener('click', () => Router.navigate('rules', { game: 'catan' }));
    document.getElementById('btn-catan-switch')?.addEventListener('click', () => SwitchGameModal.open(this.roomCode, AppState.participantToken));
    document.getElementById('btn-catan-room')?.addEventListener('click', () => this.returnToRoom());
    document.getElementById('btn-catan-leave')?.addEventListener('click', () => this.leaveMatch());
    document.getElementById('btn-catan-toggle-log')?.addEventListener('click', () => {
      this.logDrawerOpen = !this.logDrawerOpen;
      this.renderGame();
    });
    document.getElementById('btn-close-log-drawer')?.addEventListener('click', () => {
      this.logDrawerOpen = false;
      this.renderGame();
    });

    // Camera controls
    document.getElementById('btn-cam-left')?.addEventListener('click', () => this.board3d?.setCameraPreset('rotate_left'));
    document.getElementById('btn-cam-right')?.addEventListener('click', () => this.board3d?.setCameraPreset('rotate_right'));
    document.getElementById('btn-cam-top')?.addEventListener('click', () => this.board3d?.setCameraPreset('top'));
    document.getElementById('btn-cam-reset')?.addEventListener('click', () => this.board3d?.setCameraPreset('reset'));
    document.getElementById('btn-cam-expand')?.addEventListener('click', (e) => {
      const wrap = document.getElementById('catan-container');
      wrap?.classList.toggle('expanded');
      const isExp = wrap?.classList.contains('expanded');
      e.target.textContent = isExp ? '🗗' : '⛶';
      e.target.title = isExp ? 'Thu gọn' : 'Phóng to';
      window.dispatchEvent(new Event('resize'));
    });

    document.getElementById('btn-catan-reopen-modal')?.addEventListener('click', () => {
      this.activeAutoPromptKey = null;
      this.checkAutoModals(this.gameState, this.getMyPlayerIndex());
    });

    // Robber vs Pirate switch
    document.getElementById('btn-pick-robber')?.addEventListener('click', () => {
      this.robberPiece = 'robber';
      document.getElementById('btn-pick-robber').style.borderColor = 'var(--color-sunset-orange)';
      document.getElementById('btn-pick-pirate').style.borderColor = 'rgba(255,255,255,0.2)';
      this.renderGame();
    });
    document.getElementById('btn-pick-pirate')?.addEventListener('click', () => {
      this.robberPiece = 'pirate';
      document.getElementById('btn-pick-pirate').style.borderColor = '#ef4444';
      document.getElementById('btn-pick-robber').style.borderColor = 'rgba(255,255,255,0.2)';
      this.renderGame();
    });

    // Interactive Click OR Drag-to-Throw on Bottom-Center Dice Tray!
    const diceTray = document.getElementById('catan-dice-tray');
    let dragStart = null;
    const onDicePointerDown = (e) => {
      if (!this.isMyTurn() || this.gameState?.phase !== 'roll') return;
      dragStart = { x: e.clientX, y: e.clientY };
      diceTray.classList.add('dragging');
      try { diceTray.setPointerCapture(e.pointerId); } catch (_) {}
    };
    const onDicePointerMove = (e) => {
      if (!dragStart) return;
      const dx = Math.max(-60, Math.min(60, e.clientX - dragStart.x));
      const dy = Math.max(-75, Math.min(25, e.clientY - dragStart.y));
      diceTray.style.transform = `translate(${dx * 0.6}px, ${dy * 0.6}px) rotate(${dx * 0.25}deg) scale(1.1)`;
    };
    const onDicePointerUp = (e) => {
      if (!dragStart) return;
      dragStart = null;
      diceTray.style.transform = '';
      diceTray.classList.remove('dragging');
      try { diceTray.releasePointerCapture(e.pointerId); } catch (_) {}
      this.triggerDiceRollFromTray();
    };
    diceTray?.addEventListener('pointerdown', onDicePointerDown);
    diceTray?.addEventListener('pointermove', onDicePointerMove);
    diceTray?.addEventListener('pointerup', onDicePointerUp);
    diceTray?.addEventListener('pointercancel', () => {
      dragStart = null;
      diceTray.style.transform = '';
      diceTray.classList.remove('dragging');
    });

    // Delegated Top Player Card Steal Buttons
    const topPlayersEl = document.getElementById('catan-top-players');
    const onTopPlayersClick = (e) => {
      const btn = e.target.closest('.catan-steal-drop-btn');
      if (!btn) return;
      const targetIdx = parseInt(btn.dataset.stealTarget, 10);
      this.sendAction({ type: 'steal_resource', target_player_index: targetIdx });
    };
    topPlayersEl?.addEventListener('click', onTopPlayersClick);

    // Delegated Resources Bar (Resources -> Quick Bank Trade, Dev Trigger -> Open Dev Popover)
    const resourcesBar = document.getElementById('catan-resources-bar');
    const onHandClick = (e) => {
      if (e.target.closest('#btn-catan-toggle-dev')) {
        this.devMenuOpen = !this.devMenuOpen;
        this.buildMenuOpen = false;
        this.renderGame();
        return;
      }
      const resPill = e.target.closest('.catan-v-res-pill');
      if (resPill && this.isMyTurn() && this.gameState?.phase === 'main') {
        this.openUnifiedTradeModal('bank', resPill.dataset.quickRes);
      }
    };
    resourcesBar?.addEventListener('click', onHandClick);

    // Delegated Dev Popover click
    const devPop = document.getElementById('catan-dev-popover');
    const onDevPopClick = (e) => {
      if (e.target.closest('#btn-close-dev-popover')) {
        this.devMenuOpen = false;
        this.renderGame();
        return;
      }
      const btn = e.target.closest('.btn-play-dev');
      if (btn && !btn.disabled) {
        this.handlePlayDevCard(btn.dataset.dev);
      }
    };
    devPop?.addEventListener('click', onDevPopClick);

    // Delegated Bottom Bar ("Xây Dựng" / "Hủy", "Đổi Bài", "Hết Lượt") + Build Popover
    const bottomWrap = document.querySelector('.catan-bottom-bar-wrap');
    const onBottomWrapClick = (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;

      if (btn.id === 'btn-catan-toggle-build') {
        this.buildMenuOpen = !this.buildMenuOpen;
        this.devMenuOpen = false;
        this.renderGame();
      } else if (btn.id === 'btn-close-build-popover') {
        this.buildMenuOpen = false;
        this.renderGame();
      } else if (btn.id === 'btn-catan-cancel-tool') {
        this.activeTool = null;
        this.movingShipFromEdge = null;
        this.renderGame();
      } else if (btn.id === 'btn-catan-open-trade') {
        this.buildMenuOpen = false;
        this.devMenuOpen = false;
        this.openUnifiedTradeModal('bank');
      } else if (btn.id === 'btn-catan-end-turn') {
        this.activeTool = null;
        this.buildMenuOpen = false;
        this.devMenuOpen = false;
        this.sendAction({ type: 'end_turn' });
      } else if (btn.id === 'btn-catan-buy-dev') {
        this.buildMenuOpen = false;
        this.activeTool = null;
        this.sendAction({ type: 'buy_dev_card' });
      } else if (btn.id === 'btn-skip-free-roads') {
        this.activeTool = null;
        this.sendAction({ type: 'skip_free_roads' });
      } else if (btn.id === 'tool-free-road') {
        this.activeTool = 'build_road';
        this.renderGame();
      } else if (btn.id === 'tool-free-ship') {
        this.activeTool = 'build_ship';
        this.renderGame();
      } else if (btn.dataset.tool) {
        this.activeTool = btn.dataset.tool;
        this.movingShipFromEdge = null;
        this.buildMenuOpen = false;
        this.renderGame();
      }
    };
    bottomWrap?.addEventListener('click', onBottomWrapClick);

    // Delegated Online Trade Banner click handlers
    const tradeHost = document.getElementById('catan-trade-banner-host');
    const onTradeClick = (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      if (btn.id === 'btn-accept-trade-offer') this.sendAction({ type: 'respond_trade', accept: true });
      else if (btn.id === 'btn-decline-trade-offer') this.sendAction({ type: 'respond_trade', accept: false });
      else if (btn.id === 'btn-cancel-trade-offer') this.sendAction({ type: 'cancel_trade' });
      else if (btn.classList.contains('btn-confirm-trade')) {
        this.sendAction({ type: 'confirm_trade', partner_index: parseInt(btn.dataset.partner, 10) });
      }
    };
    tradeHost?.addEventListener('click', onTradeClick);

    // Real-time Socket Listeners
    const onGameUpdate = (data) => {
      if (data.room_code === this.roomCode) {
        if (data.room) AppState.setRoom(data.room);
        else if (data.session_scores && AppState.currentRoom) AppState.currentRoom.session_scores = data.session_scores;
        this.gameState = data.game_state;
        this.stateVersion = data.state_version;
        this.renderGame();
      }
    };

    const onGameRestarted = (data) => {
      if (data.room_code === this.roomCode) {
        Toast.success('Đã khởi tạo đảo Catan mới!');
        if (data.room) AppState.setRoom(data.room);
        else if (data.session_scores && AppState.currentRoom) AppState.currentRoom.session_scores = data.session_scores;
        this.gameOverModalShown = false;
        this.activeTool = null;
        this.movingShipFromEdge = null;
        this.buildMenuOpen = false;
        this.devMenuOpen = false;
        this.lastRolledSignature = null;
        this.gameState = data.game_state;
        this.stateVersion = data.state_version;
        this.renderGame();
      }
    };

    const onRematchRequested = (data) => {
      if (data.room_code === this.roomCode && data.player_index !== AppState.playerIndex) {
        RematchModal.showInvitation(this.roomCode, AppState.participantToken, data.requested_by);
      }
    };

    const onRematchDeclined = (data) => {
      if (data.room_code === this.roomCode) Toast.info(data.message || 'Yêu cầu tái đấu bị từ chối.');
    };

    const onRoomGameChanged = (data) => {
      Modal.close();
      Toast.info(`Chủ phòng đã đổi sang trò: ${data.new_game_type}`);
      AppState.setRoom(data.room);
      Router.navigate('online_lobby', { roomCode: data.room.room_code, mode: 'lobby' });
    };

    const onRoomReturnedToLobby = (data) => {
      Modal.close();
      Toast.info(`${data.requested_by || 'Chủ phòng'} đã đưa cả phòng về sảnh.`);
      AppState.setRoom(data.room);
      Router.navigate('online_lobby', { roomCode: data.room.room_code, mode: 'lobby' });
    };

    const onActionError = (data) => {
      document.getElementById('catan-dice-tray')?.classList.remove('rolling');
      if (data?.message) Toast.error(data.message);
    };

    const onPlayerDisconnected = (data) => Toast.error(`${data.name} bị mất kết nối!`);
    const onPlayerConnected = (data) => Toast.info(`${data.name} đã kết nối lại.`);

    ApiService.on('game_update', onGameUpdate);
    ApiService.on('game_restarted', onGameRestarted);
    ApiService.on('rematch_requested', onRematchRequested);
    ApiService.on('rematch_declined', onRematchDeclined);
    ApiService.on('room_game_changed', onRoomGameChanged);
    ApiService.on('room_returned_to_lobby', onRoomReturnedToLobby);
    ApiService.on('action_error', onActionError);
    ApiService.on('player_disconnected', onPlayerDisconnected);
    ApiService.on('player_connected', onPlayerConnected);

    this.currentCleanup = () => {
      diceTray?.removeEventListener('pointerdown', onDicePointerDown);
      diceTray?.removeEventListener('pointermove', onDicePointerMove);
      diceTray?.removeEventListener('pointerup', onDicePointerUp);
      topPlayersEl?.removeEventListener('click', onTopPlayersClick);
      resourcesBar?.removeEventListener('click', onHandClick);
      devPop?.removeEventListener('click', onDevPopClick);
      bottomWrap?.removeEventListener('click', onBottomWrapClick);
      tradeHost?.removeEventListener('click', onTradeClick);
      ApiService.off('game_update', onGameUpdate);
      ApiService.off('game_restarted', onGameRestarted);
      ApiService.off('rematch_requested', onRematchRequested);
      ApiService.off('rematch_declined', onRematchDeclined);
      ApiService.off('room_game_changed', onRoomGameChanged);
      ApiService.off('room_returned_to_lobby', onRoomReturnedToLobby);
      ApiService.off('action_error', onActionError);
      ApiService.off('player_disconnected', onPlayerDisconnected);
      ApiService.off('player_connected', onPlayerConnected);
      if (this.board3d) {
        this.board3d.dispose();
        this.board3d = null;
      }
    };
  }

  static cleanupEventsOnly() {
    if (this.currentCleanup) {
      const savedBoard = this.board3d;
      this.board3d = null;
      this.currentCleanup();
      this.board3d = savedBoard;
      this.currentCleanup = null;
    }
  }

  static cleanup() {
    if (this.currentCleanup) {
      this.currentCleanup();
      this.currentCleanup = null;
    }
  }
}
