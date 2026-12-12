import { AppState } from '../state.js';
import { Router } from '../router.js';
import { Toast } from '../components/toast.js';
import { ApiService } from '../api.js';

export class LocalSetupView {
  static playerCount = 2;
  static lastInitGame = null;
  static catanOptions = {
    mode: 'classic',
    target_vp: 10,
    friendly_robber: false,
    fog_islands: true,
  };

  static render(container, params = {}) {
    const gameId = params.game || AppState.selectedGame || 'caro';
    const isFreshGameSwitch = (this.lastInitGame !== gameId);
    this.lastInitGame = gameId;

    const canSelectPlayers = (gameId !== 'caro');
    if (gameId === 'undercover') {
      this.playerCount = Math.max(3, Math.min(20, isFreshGameSwitch ? 6 : (this.playerCount || 6)));
    } else if (gameId === 'catan') {
      if (isFreshGameSwitch) {
        this.playerCount = 3;
      } else {
        this.playerCount = Math.max(2, Math.min(6, this.playerCount || 3));
      }
    } else {
      this.playerCount = canSelectPlayers ? Math.max(2, Math.min(4, this.playerCount)) : 2;
    }

    const gameTitles = {
      'caro': 'Cờ Caro (Gomoku Freestyle) - 2 Người',
      'gem_kingdom': 'Gem Kingdom (Splendor) - 2 đến 4 Người',
      'ludo': 'Cờ Cá Ngựa (Ludo) - 2 đến 4 Người',
      'monopoly': 'Cờ Tỷ Phú (Property Tycoon) - 2 đến 4 Người',
      'undercover': 'Undercover (Ai Là Gián Điệp?) - 3 đến 20 Người',
      'catan': 'Catan 3D (Đảo Khai Phá) - 2 đến 6 Người'
    };

    const gameTitle = gameTitles[gameId] || 'Cờ Caro (2 Người)';

    let playerSelectorHtml = '';
    if (gameId === 'undercover') {
      const counts = [3, 4, 6, 8, 10, 12, 16, 20];
      playerSelectorHtml = `
        <div class="form-group">
          <label>Số lượng người chơi chính thức (3 - 20 người):</label>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 1rem;">
            ${counts.map(c => `
              <button class="btn btn-sm ${this.playerCount === c ? 'btn-primary' : 'btn-secondary'}" data-count="${c}">
                ${c} Người ${c === 6 ? '⭐' : ''}
              </button>
            `).join('')}
          </div>
        </div>
      `;
    } else if (gameId === 'catan') {
      const counts = [2, 3, 4, 5, 6];
      playerSelectorHtml = `
        <div class="form-group">
          <label>Số lượng người chơi Catan (2 - 6 người):</label>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 1rem;">
            ${counts.map(c => `
              <button class="btn btn-sm ${this.playerCount === c ? 'btn-primary' : 'btn-secondary'}" data-count="${c}">
                ${c} Người ${c === 3 || c === 4 ? '⭐' : ''}
              </button>
            `).join('')}
          </div>
        </div>

        <div class="glass-card" style="padding: 1rem; margin-bottom: 1.25rem; border: 1px solid rgba(255, 153, 102, 0.35);">
          <label style="color: var(--color-sunset-orange); font-weight: 700; display: block; margin-bottom: 0.6rem;">
            🏝️ Chế Độ & Bản Mở Rộng Catan 3D:
          </label>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.75rem;">
            <div>
              <label style="font-size: 0.78rem; color: var(--color-dusty-rose); display: block;">Chế độ chơi:</label>
              <select id="local-catan-mode" class="form-input" style="padding: 0.4rem; font-size: 0.85rem;">
                <option value="classic" ${this.catanOptions.mode === 'classic' ? 'selected' : ''}>🏝️ Cổ Điển (19 ô - 10 VP)</option>
                <option value="seafarers" ${this.catanOptions.mode === 'seafarers' ? 'selected' : ''}>⛵ Nhà Thám Hiểm Biển (Thuyền + Đảo Vàng + Sương Mù)</option>
                <option value="big_island" ${this.catanOptions.mode === 'big_island' ? 'selected' : ''}>🏔️ Đại Đảo Mở Rộng (5-6 Người / 30 ô)</option>
                <option value="harbor_gold" ${this.catanOptions.mode === 'harbor_gold' ? 'selected' : ''}>🪙 Kỷ Nguyên Vàng & Hải Cảng (+2 VP Cảng)</option>
              </select>
            </div>
            <div>
              <label style="font-size: 0.78rem; color: var(--color-dusty-rose); display: block;">Điểm chiến thắng (VP):</label>
              <select id="local-catan-vp" class="form-input" style="padding: 0.4rem; font-size: 0.85rem;">
                <option value="8" ${this.catanOptions.target_vp === 8 ? 'selected' : ''}>8 VP (Nhanh)</option>
                <option value="10" ${this.catanOptions.target_vp === 10 ? 'selected' : ''}>10 VP (Chuẩn)</option>
                <option value="12" ${this.catanOptions.target_vp === 12 ? 'selected' : ''}>12 VP (Mở rộng)</option>
                <option value="14" ${this.catanOptions.target_vp === 14 ? 'selected' : ''}>14 VP (Kịch tính)</option>
              </select>
            </div>
          </div>
          <div style="display: flex; gap: 1.25rem; flex-wrap: wrap; margin-top: 0.75rem;">
            <label style="display: flex; align-items: center; gap: 0.4rem; font-size: 0.82rem; color: var(--color-cream); cursor: pointer;">
              <input type="checkbox" id="local-catan-friendly" ${this.catanOptions.friendly_robber ? 'checked' : ''}>
              <span>🕊️ Cướp Thân Thiện (Không cướp người &le; 2 VP)</span>
            </label>
            <label style="display: flex; align-items: center; gap: 0.4rem; font-size: 0.82rem; color: var(--color-cream); cursor: pointer;">
              <input type="checkbox" id="local-catan-fog" ${this.catanOptions.fog_islands ? 'checked' : ''}>
              <span>🌫️ Đảo Sương Mù Bí Ẩn (Seafarers)</span>
            </label>
          </div>
        </div>
      `;
    } else if (canSelectPlayers) {
      playerSelectorHtml = `
        <div class="form-group">
          <label>Số lượng người chơi:</label>
          <div style="display: flex; gap: 0.75rem; margin-bottom: 1rem;">
            <button class="btn btn-sm ${this.playerCount === 2 ? 'btn-primary' : 'btn-secondary'}" data-count="2">2 Người</button>
            <button class="btn btn-sm ${this.playerCount === 3 ? 'btn-primary' : 'btn-secondary'}" data-count="3">3 Người</button>
            <button class="btn btn-sm ${this.playerCount === 4 ? 'btn-primary' : 'btn-secondary'}" data-count="4">4 Người</button>
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="lobby-container">
        <div class="lobby-header">
          <button class="btn btn-ghost btn-sm" id="btn-back-select" style="margin-bottom: 1rem;">
            ← Quay Lại Chọn Chế Độ
          </button>
          <h2>Cài Đặt Chơi Chung (Local 1 Máy)</h2>
          <p>Nhập tên người chơi để chuẩn bị bước vào ván đấu trên cùng một màn hình</p>
        </div>

        <div class="glass-panel setup-form-panel">
          <div class="form-group">
            <label>Trò chơi đã chọn:</label>
            <div style="font-weight: 700; color: var(--color-sunset-orange); font-size: 1.1rem; margin-bottom: 1rem;">
              ${gameTitle}
            </div>
          </div>

          ${playerSelectorHtml}

          <div id="players-input-list">
            ${this.renderPlayerInputs(this.playerCount, gameId)}
          </div>

          <div style="margin-top: 2rem; display: flex; gap: 1rem; justify-content: flex-end;">
            <button class="btn btn-secondary" id="btn-cancel-setup">Hủy</button>
            <button class="btn btn-primary btn-lg" id="btn-start-local-game">
              <span>🚀</span> Bắt Đầu Ván Chơi
            </button>
          </div>
        </div>
      </div>
    `;

    this.attachEvents(container, gameId, canSelectPlayers);
  }

  static renderPlayerInputs(count, gameId) {
    const defaultSymbols = {
      'caro': ['X', 'O', '▲', '■'],
      'ludo': ['🐎1', '🐎2', '🐎3', '🐎4'],
      'monopoly': ['🚗', '🚢', '🎩', '🐎'],
      'gem_kingdom': ['P1', 'P2', 'P3', 'P4'],
      'catan': ['🏠', '⛵', '⚔️', '👑', '⚒️', '🌟']
    };

    const symbols = defaultSymbols[gameId] || ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'];

    const colors = gameId === 'catan'
      ? [
          { color: '#EF4444', name: 'Đỏ' },
          { color: '#38BDF8', name: 'Xanh Dương' },
          { color: '#FACC15', name: 'Vàng' },
          { color: '#FB923C', name: 'Cam' },
          { color: '#A78BFA', name: 'Tím' },
          { color: '#4ADE80', name: 'Xanh Lá' }
        ]
      : [
          { color: '#FF9966', name: 'Sunset Orange' },
          { color: '#FFE1BA', name: 'Cream' },
          { color: '#BE807D', name: 'Dusty Rose' },
          { color: '#795463', name: 'Mauve' }
        ];

    let html = '';
    for (let i = 0; i < count; i++) {
      const c = colors[i % colors.length];
      const sym = symbols[i % symbols.length];
      html += `
        <div class="player-config-row">
          <div class="player-color-preview" style="background: ${c.color}; color: #251620;">
            ${sym}
          </div>
          <div style="flex: 1;">
            <label style="font-size: 0.8rem; color: var(--color-dusty-rose); display: block; margin-bottom: 0.25rem;">
              Người chơi ${i + 1} ${i === 0 ? '(Đi trước)' : ''}
            </label>
            <input type="text" id="p${i + 1}-name-input" class="form-input" value="Người chơi ${i + 1}" maxlength="20">
          </div>
        </div>
      `;
    }
    return html;
  }

  static attachEvents(container, gameId, canSelectPlayers) {
    document.getElementById('btn-back-select')?.addEventListener('click', () => {
      Router.navigate('game_select', { game: gameId });
    });

    document.getElementById('btn-cancel-setup')?.addEventListener('click', () => {
      Router.navigate('game_select', { game: gameId });
    });

    if (canSelectPlayers) {
      container.querySelectorAll('button[data-count]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.playerCount = parseInt(btn.dataset.count, 10);
          if (gameId === 'catan' && this.playerCount >= 5) {
            this.catanOptions.mode = 'big_island';
          }
          this.render(container, { game: gameId });
        });
      });
    }

    if (gameId === 'catan') {
      document.getElementById('local-catan-mode')?.addEventListener('change', (e) => {
        const m = e.target.value;
        this.catanOptions.mode = m;
        this.catanOptions.target_vp = (m === 'seafarers' || m === 'harbor_gold') ? 12 : 10;
        this.catanOptions.friendly_robber = (m === 'harbor_gold');
        if (m === 'big_island' && this.playerCount < 5) this.playerCount = 5;
        this.render(container, { game: gameId });
      });
      document.getElementById('local-catan-vp')?.addEventListener('change', (e) => {
        this.catanOptions.target_vp = parseInt(e.target.value, 10) || 10;
      });
      document.getElementById('local-catan-friendly')?.addEventListener('change', (e) => {
        this.catanOptions.friendly_robber = e.target.checked;
      });
      document.getElementById('local-catan-fog')?.addEventListener('change', (e) => {
        this.catanOptions.fog_islands = e.target.checked;
      });
    }

    document.getElementById('btn-start-local-game')?.addEventListener('click', async () => {
      const defaultSymbols = {
        'caro': ['X', 'O', '▲', '■'],
        'ludo': ['H1', 'H2', 'H3', 'H4'],
        'monopoly': ['🚗', '🚢', '🎩', '🐎'],
        'gem_kingdom': ['P1', 'P2', 'P3', 'P4'],
        'catan': ['🏠', '⛵', '⚔️', '👑', '⚒️', '🌟']
      };

      const symbols = defaultSymbols[gameId] || ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'];
      const colors = gameId === 'catan'
        ? ['#EF4444', '#38BDF8', '#FACC15', '#FB923C', '#A78BFA', '#4ADE80']
        : ['#FF9966', '#FFE1BA', '#BE807D', '#795463'];

      const localPlayers = [];
      for (let i = 0; i < this.playerCount; i++) {
        const inp = document.getElementById(`p${i + 1}-name-input`);
        const name = inp?.value.trim() || `Người chơi ${i + 1}`;
        localPlayers.push({
          name: name,
          color: colors[i % colors.length],
          symbol: symbols[i % symbols.length]
        });
      }

      const settings = gameId === 'catan' ? { ...this.catanOptions } : null;

      try {
        const res = await ApiService.createRoom(gameId, localPlayers[0].name, true, localPlayers, settings, this.playerCount);
        if (res.success) {
          AppState.setSession(res.room_code, res.participant_token, 0, true, true);
          AppState.setRoom(res.room);
          Toast.success(`Đã khởi tạo ván đấu thành công!`);

          const targetView = (gameId === 'gem_kingdom') ? 'gem_kingdom_play'
            : (gameId === 'ludo') ? 'ludo_play'
            : (gameId === 'monopoly') ? 'monopoly_play'
            : (gameId === 'undercover') ? 'undercover_play'
            : (gameId === 'catan') ? 'catan_play'
            : 'caro_play';

          Router.navigate(targetView, { roomCode: res.room_code });
        } else {
          Toast.error(res.error || 'Không thể tạo ván đấu');
        }
      } catch (e) {
        console.error(e);
        Toast.error('Lỗi kết nối máy chủ');
      }
    });
  }
}
