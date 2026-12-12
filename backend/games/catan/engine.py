"""Catan Game Engine for BGO (Board Games Online).

Server-authoritative engine supporting Base Catan plus full expansion modes:
  - classic:     Standard 19-hex island (3-4p recommended, supports 2-4p), 10 VP
  - seafarers:   37-hex archipelago with sea channels, 3D ships, Pirate, Fog Islands, Gold Fields, Island Discovery (+2 VP), 12 VP
  - big_island:  30-hex honeycomb expansion (5-6 players / huge board), expanded deck, 9-card robber threshold, 10 VP
  - harbor_gold: 19-hex Gold Rush + Harbor Master (+2 VP) + Friendly Robber, 12 VP
"""

import copy
import math
import random
from typing import Dict, Any, Tuple, Optional, List, Set
from backend.games.base import BaseGameEngine

RESOURCE_TYPES = ("wood", "brick", "sheep", "wheat", "ore")

BUILD_COSTS = {
    "road": {"wood": 1, "brick": 1},
    "ship": {"wood": 1, "sheep": 1},
    "settlement": {"wood": 1, "brick": 1, "sheep": 1, "wheat": 1},
    "city": {"wheat": 2, "ore": 3},
    "dev_card": {"sheep": 1, "wheat": 1, "ore": 1},
}

RESOURCE_LABELS_VI = {
    "wood": "Gỗ",
    "brick": "Gạch",
    "sheep": "Cừu",
    "wheat": "Lúa mì",
    "ore": "Quặng",
}

MODE_INFO = {
    "classic": {"name": "Catan Cổ Điển", "default_vp": 10, "discard_limit": 7},
    "seafarers": {"name": "Nhà Thám Hiểm Biển (Seafarers)", "default_vp": 12, "discard_limit": 7},
    "big_island": {"name": "Đại Đảo Mở Rộng (5-6 Người)", "default_vp": 10, "discard_limit": 9},
    "harbor_gold": {"name": "Kỷ Nguyên Vàng & Hải Cảng", "default_vp": 12, "discard_limit": 7},
}

SQRT3_HALF = math.sqrt(3.0) / 2.0
HEX_DIRS = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)]


def _hex_key(q: int, r: int) -> str:
    return f"{q},{r}"


def _hex_corners_units(q: int, r: int) -> List[Tuple[int, int]]:
    """Exact integer grid coordinates (ux, uz) for all 6 vertices of pointy-top hex (q, r)."""
    ucx = 2 * q + r
    ucz = 3 * r
    return [
        (ucx + 1, ucz - 1),
        (ucx + 1, ucz + 1),
        (ucx, ucz + 2),
        (ucx - 1, ucz + 1),
        (ucx - 1, ucz - 1),
        (ucx, ucz - 2),
    ]


def _units_to_world(ux: int, uz: int) -> Tuple[float, float]:
    return round(ux * SQRT3_HALF, 5), round(uz * 0.5, 5)


class CatanEngine(BaseGameEngine):
    """Server-authoritative Catan engine with Classic, Seafarers, Big Island, and Harbor Gold modes."""

    def create_initial_state(
        self, players: List[Dict[str, Any]], options: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        num_players = len(players)
        if num_players < 2:
            raise ValueError("Catan cần tối thiểu 2 người chơi")
        if num_players > 6:
            raise ValueError("Catan hỗ trợ tối đa 6 người chơi")

        options = options or {}
        mode = options.get("mode", "classic")
        if mode not in MODE_INFO:
            mode = "classic"

        # Auto-upgrade board capacity if > 4 players pick classic/harbor_gold unless explicitly classic
        if num_players > 4 and mode in ("classic", "harbor_gold"):
            mode = "big_island"

        mode_cfg = MODE_INFO[mode]
        target_vp = int(options.get("target_vp") or mode_cfg["default_vp"])
        target_vp = max(6, min(18, target_vp))

        default_friendly = mode == "harbor_gold"
        friendly_robber = bool(options.get("friendly_robber", default_friendly))
        fog_islands = bool(options.get("fog_islands", mode == "seafarers"))
        is_local = bool(options.get("is_local", False))

        hexes, vertices, edges, ports, fog_pool, robber_hex, pirate_hex = self._generate_board(
            mode=mode, fog_islands=fog_islands
        )

        # Build Development Card Deck
        if mode == "big_island":
            dev_deck = (
                ["knight"] * 20
                + ["victory_point"] * 5
                + ["road_building"] * 3
                + ["year_of_plenty"] * 3
                + ["monopoly"] * 3
            )
            bank_amount = 32
            road_cap, ship_cap, settle_cap, city_cap = 15, 0, 5, 4
        elif mode == "seafarers":
            dev_deck = (
                ["knight"] * 14
                + ["victory_point"] * 5
                + ["road_building"] * 2
                + ["year_of_plenty"] * 2
                + ["monopoly"] * 2
            )
            bank_amount = 24
            road_cap, ship_cap, settle_cap, city_cap = 15, 15, 5, 4
        else:
            dev_deck = (
                ["knight"] * 14
                + ["victory_point"] * 5
                + ["road_building"] * 2
                + ["year_of_plenty"] * 2
                + ["monopoly"] * 2
            )
            bank_amount = 24
            road_cap, ship_cap, settle_cap, city_cap = 15, 0, 5, 4

        random.shuffle(dev_deck)

        # Snake draft setup sequence: [0..N-1, N-1..0]
        order = [p["player_index"] for p in players]
        setup_order = order + list(reversed(order))

        catan_players = []
        for idx, p in enumerate(players):
            catan_players.append({
                "player_index": p["player_index"],
                "name": p.get("name", f"Người chơi {idx + 1}"),
                "color": p.get("color", "#FF9966"),
                "symbol": p.get("symbol", f"P{idx + 1}"),
                "resources": {r: 0 for r in RESOURCE_TYPES},
                "dev_cards": [],       # Playable cards from prior turns + victory_point
                "new_dev_cards": [],   # Bought this turn (non-VP wait until next turn)
                "knights_played": 0,
                "vp_cards": 0,
                "roads_left": road_cap,
                "ships_left": ship_cap,
                "settlements_left": settle_cap,
                "cities_left": city_cap,
                "longest_road_len": 0,
                "has_longest_road": False,
                "has_largest_army": False,
                "has_harbor_master": False,
                "harbor_points": 0,
                "settled_islands": [],
                "island_bonus_vp": 0,
                "public_vp": 0,
                "total_vp": 0,
                "ports_owned": [],
            })

        return {
            "game_type": "catan",
            "mode": mode,
            "mode_name": mode_cfg["name"],
            "settings": {
                "mode": mode,
                "target_vp": target_vp,
                "discard_limit": mode_cfg["discard_limit"],
                "friendly_robber": friendly_robber,
                "fog_islands": fog_islands,
                "harbor_master": mode == "harbor_gold",
                "seafarers": mode == "seafarers",
                "is_local": is_local,
            },
            "status": "playing",
            "phase": "setup_settlement",  # setup_settlement -> setup_road -> roll -> discard/gold_pick/robber_move/robber_steal -> main -> finished
            "turn_player": setup_order[0],
            "current_player": setup_order[0],
            "setup_order": setup_order,
            "setup_step": 0,
            "last_setup_vertex": None,
            "turn_number": 1,
            "last_dice": None,
            "robber_hex": robber_hex,
            "pirate_hex": pirate_hex,
            "pending_discards": {},       # {str(player_index): required_count}
            "pending_gold_picks": [],     # [{"player_index": int, "count": int}]
            "after_robber_phase": "main",
            "after_gold_phase": "main",
            "dev_played_this_turn": False,
            "free_roads_left": 0,
            "ship_moved_this_turn": False,
            "trade_offer": None,          # {from_player, give, want, target_player, accepted_by, declined_by}
            "longest_road_owner": None,
            "longest_road_best": 4,       # Needs >= 5
            "largest_army_owner": None,
            "largest_army_best": 2,       # Needs >= 3
            "harbor_master_owner": None,
            "harbor_master_best": 2,      # Needs >= 3
            "bank": {r: bank_amount for r in RESOURCE_TYPES},
            "dev_deck": dev_deck,
            "dev_deck_count": len(dev_deck),
            "hexes": hexes,
            "vertices": vertices,
            "edges": edges,
            "ports": ports,
            "fog_pool": fog_pool,
            "players": catan_players,
            "winner": None,
            "history_log": [
                f"Khởi tạo đảo Catan ({mode_cfg['name']}, mục tiêu {target_vp} điểm). Bắt đầu đặt Làng khởi đầu!"
            ],
        }

    # ------------------------------------------------------------------
    # Board Generation Helpers
    # ------------------------------------------------------------------

    def _generate_board(
        self, mode: str, fog_islands: bool
    ) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any], List[Dict[str, Any]], List[Dict[str, Any]], Optional[str], Optional[str]]:
        all_coords: List[Tuple[int, int]] = []
        land_coords: Set[Tuple[int, int]] = set()
        island_map: Dict[Tuple[int, int], int] = {}
        fog_coords: Set[Tuple[int, int]] = set()
        fog_pool: List[Dict[str, Any]] = []

        if mode == "big_island":
            # 3-4-5-6-5-4-3 = 30 land hexes
            row_ranges = {
                -3: (1, 3),
                -2: (0, 3),
                -1: (-1, 3),
                0: (-2, 3),
                1: (-2, 2),
                2: (-2, 1),
                3: (-2, 0),
            }
            for r_val, (q_min, q_max) in row_ranges.items():
                for q_val in range(q_min, q_max + 1):
                    land_coords.add((q_val, r_val))
                    island_map[(q_val, r_val)] = 0

            # Outer ocean ring around land hexes for ports & visual sea
            ocean_coords: Set[Tuple[int, int]] = set()
            for q, r in land_coords:
                for dq, dr in HEX_DIRS:
                    nb = (q + dq, r + dr)
                    if nb not in land_coords:
                        ocean_coords.add(nb)
            all_coords = sorted(land_coords | ocean_coords)

            terrains = (
                ["wood"] * 6
                + ["sheep"] * 6
                + ["wheat"] * 6
                + ["brick"] * 5
                + ["ore"] * 5
                + ["desert"] * 2
            )
            numbers = [
                2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5,
                6, 6, 6, 8, 8, 8, 9, 9, 9, 10, 10, 10,
                11, 11, 11, 12, 12,
            ]
            port_types = ["3:1"] * 5 + ["wood", "wood", "brick", "sheep", "wheat", "ore"]

        elif mode == "seafarers":
            # Full radius-3 grid (37 hexes): Main Island (14) + 3 Outer Islands (8) + Sea Channel (15)
            radius3 = [(q, r) for r in range(-3, 4) for q in range(-3, 4) if abs(q + r) <= 3]
            main_island = {
                (-3, 1), (-3, 2), (-3, 3),
                (-2, -1), (-2, 0), (-2, 1), (-2, 2),
                (-1, -1), (-1, 0), (-1, 1), (-1, 2),
                (0, -1), (0, 0), (0, 1),
            }
            i1 = {(2, -3), (3, -3), (3, -2)}  # NE Treasure Island
            i2 = {(3, 0), (2, 1), (1, 2)}      # SE Gold Island
            i3 = {(-1, -3), (0, -3)}           # N Isle

            for c in main_island:
                land_coords.add(c)
                island_map[c] = 0
            for c in i1:
                land_coords.add(c)
                island_map[c] = 1
            for c in i2:
                land_coords.add(c)
                island_map[c] = 2
            for c in i3:
                land_coords.add(c)
                island_map[c] = 3

            all_coords = sorted(radius3)

            # Main island gets balanced starter resources + 1 desert
            main_terrains = (
                ["wood"] * 3
                + ["sheep"] * 3
                + ["wheat"] * 3
                + ["brick"] * 2
                + ["ore"] * 2
                + ["desert"]
            )
            main_numbers = [3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 11]

            # Outer islands: Gold fields + rich minerals + fog reveals
            outer_terrains = ["gold", "gold", "ore", "wheat", "wood", "brick", "sheep", "ore"]
            outer_numbers = [4, 5, 6, 8, 9, 10, 3, 11]

            if fog_islands:
                # Hide half of the outer islands under fog for discovery thrill
                fog_candidates = sorted(list(i1 | i2 | i3))
                random.shuffle(fog_candidates)
                fog_coords = set(fog_candidates[:5])

            port_types = ["3:1", "3:1", "3:1", "wood", "brick", "sheep", "wheat", "ore"]

        else:
            # classic or harbor_gold: standard 19 land hexes + 18 outer ocean rim hexes
            land_coords = {(q, r) for r in range(-2, 3) for q in range(-2, 3) if abs(q + r) <= 2}
            for c in land_coords:
                island_map[c] = 0
            ocean_coords = {(q, r) for r in range(-3, 4) for q in range(-3, 4) if abs(q + r) <= 3} - land_coords
            all_coords = sorted(land_coords | ocean_coords)

            if mode == "harbor_gold":
                terrains = (
                    ["wood"] * 3
                    + ["brick"] * 3
                    + ["sheep"] * 3
                    + ["wheat"] * 4
                    + ["ore"] * 3
                    + ["gold"] * 2
                    + ["desert"]
                )
            else:
                terrains = (
                    ["wood"] * 4
                    + ["sheep"] * 4
                    + ["wheat"] * 4
                    + ["brick"] * 3
                    + ["ore"] * 3
                    + ["desert"]
                )
            numbers = [5, 2, 6, 3, 8, 10, 9, 12, 11, 4, 8, 10, 9, 4, 5, 6, 3, 11]
            port_types = ["3:1"] * 4 + ["wood", "brick", "sheep", "wheat", "ore"]

        # Assign terrains and numbers carefully so 6 and 8 never touch
        assigned_terrain: Dict[Tuple[int, int], str] = {}
        assigned_number: Dict[Tuple[int, int], Optional[int]] = {}

        if mode == "seafarers":
            main_list = sorted(c for c, iid in island_map.items() if iid == 0)
            outer_list = sorted(c for c, iid in island_map.items() if iid > 0)
            self._assign_terrains_and_numbers(main_list, main_terrains, main_numbers, assigned_terrain, assigned_number)
            # Assign outer islands cleanly
            outer_t = outer_terrains[:]
            outer_n = outer_numbers[:]
            random.shuffle(outer_t)
            random.shuffle(outer_n)
            for idx, c in enumerate(outer_list):
                if c in fog_coords:
                    assigned_terrain[c] = "fog"
                    assigned_number[c] = None
                    fog_pool.append({"terrain": outer_t[idx], "number": outer_n[idx]})
                else:
                    assigned_terrain[c] = outer_t[idx]
                    assigned_number[c] = outer_n[idx]
        else:
            land_list = sorted(land_coords)
            self._assign_terrains_and_numbers(land_list, terrains, numbers, assigned_terrain, assigned_number)

        # Build Hex dictionary
        hexes: Dict[str, Any] = {}
        robber_hex = None
        pirate_hex = None

        for q, r in all_coords:
            k = _hex_key(q, r)
            cx, cz = _units_to_world(2 * q + r, 3 * r)
            if (q, r) in land_coords:
                t = assigned_terrain[(q, r)]
                num = assigned_number[(q, r)]
                is_fog = (q, r) in fog_coords
                if t == "desert" and robber_hex is None:
                    robber_hex = k
                hexes[k] = {
                    "key": k,
                    "q": q,
                    "r": r,
                    "cx": cx,
                    "cz": cz,
                    "terrain": t,
                    "number": num,
                    "island_id": island_map.get((q, r), 0),
                    "fog": is_fog,
                    "is_water": False,
                }
            else:
                hexes[k] = {
                    "key": k,
                    "q": q,
                    "r": r,
                    "cx": cx,
                    "cz": cz,
                    "terrain": "water",
                    "number": None,
                    "island_id": None,
                    "fog": False,
                    "is_water": True,
                }

        if robber_hex is None:
            first_land = next((k for k, h in hexes.items() if not h["is_water"]), None)
            robber_hex = first_land

        if mode == "seafarers":
            # Place Pirate on central sea channel hex
            pirate_candidate = "1,0" if "1,0" in hexes and hexes["1,0"]["is_water"] else next(
                (k for k, h in hexes.items() if h["is_water"]), None
            )
            pirate_hex = pirate_candidate

        # Build canonical Vertices & Edges
        ux_uz_to_vid: Dict[Tuple[int, int], str] = {}
        vertices: Dict[str, Any] = {}
        edges: Dict[str, Any] = {}

        # Sort hexes consistently so IDs are clean
        for q, r in all_coords:
            hk = _hex_key(q, r)
            h_obj = hexes[hk]
            corners = _hex_corners_units(q, r)
            corner_ids: List[str] = []

            for ux, uz in corners:
                if (ux, uz) not in ux_uz_to_vid:
                    vid = f"v_{len(ux_uz_to_vid)}"
                    ux_uz_to_vid[(ux, uz)] = vid
                    wx, wz = _units_to_world(ux, uz)
                    vertices[vid] = {
                        "id": vid,
                        "ux": ux,
                        "uz": uz,
                        "x": wx,
                        "z": wz,
                        "hex_keys": [],
                        "owner": None,
                        "building": None,  # None | "settlement" | "city"
                        "port": None,
                        "is_land": False,
                        "island_ids": [],
                    }
                vid = ux_uz_to_vid[(ux, uz)]
                if hk not in vertices[vid]["hex_keys"]:
                    vertices[vid]["hex_keys"].append(hk)
                if not h_obj["is_water"]:
                    vertices[vid]["is_land"] = True
                    iid = h_obj["island_id"]
                    if iid is not None and iid not in vertices[vid]["island_ids"]:
                        vertices[vid]["island_ids"].append(iid)
                corner_ids.append(vid)

            h_obj["vertices"] = corner_ids

            for idx in range(6):
                v1 = corner_ids[idx]
                v2 = corner_ids[(idx + 1) % 6]
                # Canonical sorted edge key by integer index
                i1 = int(v1.split("_")[1])
                i2 = int(v2.split("_")[1])
                if i1 > i2:
                    v1, v2 = v2, v1
                eid = f"e_{v1.split('_')[1]}_{v2.split('_')[1]}"
                if eid not in edges:
                    edges[eid] = {
                        "id": eid,
                        "v1": v1,
                        "v2": v2,
                        "hex_keys": [],
                        "is_land": False,
                        "is_water": False,
                        "owner": None,
                        "kind": None,  # None | "road" | "ship"
                        "built_turn": -1,
                    }
                if hk not in edges[eid]["hex_keys"]:
                    edges[eid]["hex_keys"].append(hk)
                if h_obj["is_water"]:
                    edges[eid]["is_water"] = True
                else:
                    edges[eid]["is_land"] = True

        # Filter out pure deep outer rim vertices/edges that don't touch playable area
        # Keep all edges/vertices that touch at least one land hex (or in seafarers, internal playable water!)
        if mode != "seafarers":
            playable_vertices = {vid: v for vid, v in vertices.items() if v["is_land"]}
            playable_edges = {eid: e for eid, e in edges.items() if e["is_land"]}
            vertices = playable_vertices
            edges = playable_edges

        # Assign Coastal Ports neatly along Main Island / Island coastline
        ports = self._place_ports(hexes, vertices, edges, port_types, mode)

        return hexes, vertices, edges, ports, fog_pool, robber_hex, pirate_hex

    def _assign_terrains_and_numbers(
        self,
        coords_list: List[Tuple[int, int]],
        terrains_base: List[str],
        numbers_base: List[int],
        assigned_terrain: Dict[Tuple[int, int], str],
        assigned_number: Dict[Tuple[int, int], Optional[int]],
    ):
        for attempt in range(150):
            ts = terrains_base[:]
            ns = numbers_base[:]
            random.shuffle(ts)
            random.shuffle(ns)

            temp_t: Dict[Tuple[int, int], str] = {}
            temp_n: Dict[Tuple[int, int], Optional[int]] = {}
            n_idx = 0
            for c, t in zip(coords_list, ts):
                temp_t[c] = t
                if t == "desert":
                    temp_n[c] = None
                else:
                    temp_n[c] = ns[n_idx]
                    n_idx += 1

            # Verify no two high-probability (6 or 8) tiles are adjacent
            valid = True
            for c, num in temp_n.items():
                if num in (6, 8):
                    q, r = c
                    for dq, dr in HEX_DIRS:
                        nb_num = temp_n.get((q + dq, r + dr))
                        if nb_num in (6, 8):
                            valid = False
                            break
                    if not valid:
                        break
            if valid or attempt == 149:
                assigned_terrain.update(temp_t)
                assigned_number.update(temp_n)
                return

    def _place_ports(
        self,
        hexes: Dict[str, Any],
        vertices: Dict[str, Any],
        edges: Dict[str, Any],
        port_types: List[str],
        mode: str,
    ) -> List[Dict[str, Any]]:
        """Place harbors along coastal edges (land hex bordering water hex)."""
        # Find edges between Main Island (island_id == 0) and Water hex
        coastal_candidates: List[Tuple[float, str, str]] = []
        for eid, e in edges.items():
            land_hk = None
            water_hk = None
            for hk in e["hex_keys"]:
                h = hexes[hk]
                if not h["is_water"]:
                    if mode == "seafarers" and h.get("island_id") != 0:
                        land_hk = None
                        break
                    land_hk = hk
                else:
                    water_hk = hk
            if land_hk and water_hk:
                v1, v2 = vertices[e["v1"]], vertices[e["v2"]]
                mx = (v1["x"] + v2["x"]) * 0.5
                mz = (v1["z"] + v2["z"]) * 0.5
                # Sort around center so ports are evenly spaced by angle
                cx_ref = -2.0 if mode == "seafarers" else (0.866 if mode == "big_island" else 0.0)
                cz_ref = 1.5 if mode == "seafarers" else 0.0
                angle = math.atan2(mz - cz_ref, mx - cx_ref)
                coastal_candidates.append((angle, eid, water_hk))

        coastal_candidates.sort(key=lambda x: x[0])
        total = len(coastal_candidates)
        if total == 0:
            return []

        shuffled_types = port_types[:]
        random.shuffle(shuffled_types)

        ports: List[Dict[str, Any]] = []
        num_ports = min(len(shuffled_types), max(1, total // 2))
        step = total / num_ports
        used_vertices: Set[str] = set()

        for idx in range(num_ports):
            pick = int(round(idx * step)) % total
            # Nudge if vertex already used cleanly if possible
            chosen = None
            for offset in range(total):
                cand = coastal_candidates[(pick + offset) % total]
                edge = edges[cand[1]]
                if edge["v1"] not in used_vertices and edge["v2"] not in used_vertices:
                    chosen = cand
                    break
            if not chosen:
                chosen = coastal_candidates[pick]

            _, eid, water_hk = chosen
            edge = edges[eid]
            v1, v2 = edge["v1"], edge["v2"]
            used_vertices.add(v1)
            used_vertices.add(v2)
            ptype = shuffled_types[idx]

            vertices[v1]["port"] = ptype
            vertices[v2]["port"] = ptype

            wh = hexes[water_hk]
            mx = (vertices[v1]["x"] + vertices[v2]["x"]) * 0.5
            mz = (vertices[v1]["z"] + vertices[v2]["z"]) * 0.5
            # Place port dock between coastal edge midpoint and water hex center
            px = round(mx * 0.45 + wh["cx"] * 0.55, 4)
            pz = round(mz * 0.45 + wh["cz"] * 0.55, 4)

            ports.append({
                "id": f"port_{idx}",
                "type": ptype,
                "edge_id": eid,
                "water_hex": water_hk,
                "vertices": [v1, v2],
                "x": px,
                "z": pz,
                "mx": round(mx, 4),
                "mz": round(mz, 4),
            })

        return ports

    # ------------------------------------------------------------------
    # Graph & Rules Computation Helpers
    # ------------------------------------------------------------------

    def _get_vertex_neighbors(self, state: Dict[str, Any], vid: str) -> List[Tuple[str, Dict[str, Any]]]:
        """Returns list of (other_vid, edge_obj) connected to vid."""
        res = []
        for e in state["edges"].values():
            if e["v1"] == vid:
                res.append((e["v2"], e))
            elif e["v2"] == vid:
                res.append((e["v1"], e))
        return res

    def _can_place_settlement_distance(self, state: Dict[str, Any], vid: str) -> bool:
        """Distance rule: vertex empty and no immediate neighbor occupied."""
        v = state["vertices"].get(vid)
        if not v or not v["is_land"] or v["owner"] is not None:
            return False
        for nb_vid, _ in self._get_vertex_neighbors(state, vid):
            if state["vertices"][nb_vid]["owner"] is not None:
                return False
        return True

    def _player_can_reach_edge(
        self, state: Dict[str, Any], player_index: int, edge: Dict[str, Any], kind: str
    ) -> bool:
        """Checks connectivity for placing a Road ('road') or Ship ('ship')."""
        if edge["owner"] is not None:
            return False

        pirate_hk = state.get("pirate_hex")
        if kind == "ship":
            if not edge["is_water"]:
                return False
            if pirate_hk and pirate_hk in edge["hex_keys"]:
                return False
        else:
            if not edge["is_land"]:
                return False

        for vid in (edge["v1"], edge["v2"]):
            v = state["vertices"][vid]
            if v["owner"] == player_index:
                return True
            if v["owner"] is not None and v["owner"] != player_index:
                # Blocked by opponent settlement/city at this endpoint
                continue
            # Unoccupied endpoint: check player's adjacent edge of SAME kind (road->road, ship->ship)
            for _, adj_edge in self._get_vertex_neighbors(state, vid):
                if adj_edge["id"] == edge["id"]:
                    continue
                if adj_edge["owner"] == player_index and adj_edge["kind"] == kind:
                    return True
        return False

    def _is_ship_open_ended(self, state: Dict[str, Any], player_index: int, edge: Dict[str, Any]) -> bool:
        """A ship can be moved if at least one of its endpoints has NO other ship/building of the player
        (open-ended of a shipping line) and pirate is not blocking it or destination."""
        pirate_hk = state.get("pirate_hex")
        if pirate_hk and pirate_hk in edge["hex_keys"]:
            return False
        if edge["built_turn"] == state["turn_number"]:
            return False

        open_ends = 0
        for vid in (edge["v1"], edge["v2"]):
            v = state["vertices"][vid]
            if v["owner"] == player_index:
                continue
            has_other_ship = any(
                adj["id"] != edge["id"] and adj["owner"] == player_index and adj["kind"] == "ship"
                for _, adj in self._get_vertex_neighbors(state, vid)
            )
            if not has_other_ship:
                open_ends += 1
        return open_ends >= 1

    def _calc_longest_road(self, state: Dict[str, Any], player_index: int) -> int:
        """Exact DFS longest continuous route of Roads + Ships (switching kind only at own settlement)."""
        player_edges = [e for e in state["edges"].values() if e["owner"] == player_index]
        if not player_edges:
            return 0

        vert_edges: Dict[str, List[Dict[str, Any]]] = {}
        for e in player_edges:
            vert_edges.setdefault(e["v1"], []).append(e)
            vert_edges.setdefault(e["v2"], []).append(e)

        vertices = state["vertices"]
        best = 0

        def dfs(curr_v: str, last_kind: Optional[str], used: Set[str]) -> int:
            max_sub = len(used)
            v_owner = vertices[curr_v]["owner"]
            # Cannot continue through an opponent's settlement/city
            if used and v_owner is not None and v_owner != player_index:
                return max_sub

            for e in vert_edges.get(curr_v, []):
                if e["id"] in used:
                    continue
                # Transition road <-> ship requires player's own settlement at curr_v
                if last_kind is not None and e["kind"] != last_kind and v_owner != player_index:
                    continue
                next_v = e["v2"] if e["v1"] == curr_v else e["v1"]
                used.add(e["id"])
                res = dfs(next_v, e["kind"], used)
                if res > max_sub:
                    max_sub = res
                used.remove(e["id"])
            return max_sub

        for start_v in vert_edges:
            # Start DFS without prior edge constraint
            for e in vert_edges[start_v]:
                next_v = e["v2"] if e["v1"] == start_v else e["v1"]
                val = dfs(next_v, e["kind"], {e["id"]})
                if val > best:
                    best = val

        return best

    def _recalculate_awards_and_vp(self, state: Dict[str, Any]):
        """Recomputes Longest Road, Largest Army, Harbor Master, Island Bonus, and VPs."""
        # 1. Longest Road (minimum 5 to claim)
        best_holder = state.get("longest_road_owner")
        best_len = 0
        lengths: Dict[int, int] = {}
        for p in state["players"]:
            plen = self._calc_longest_road(state, p["player_index"])
            p["longest_road_len"] = plen
            lengths[p["player_index"]] = plen
            if plen > best_len:
                best_len = plen

        if best_holder is not None:
            holder_len = lengths.get(best_holder, 0)
            if holder_len < 5:
                best_holder = None
                state["longest_road_best"] = 4
            else:
                state["longest_road_best"] = holder_len

        if best_holder is None:
            qualifiers = [idx for idx, l in lengths.items() if l >= 5 and l == best_len]
            if len(qualifiers) == 1:
                best_holder = qualifiers[0]
                state["longest_road_best"] = best_len
        else:
            holder_len = lengths[best_holder]
            challengers = [idx for idx, l in lengths.items() if l > holder_len and l == best_len]
            if len(challengers) == 1:
                best_holder = challengers[0]
                state["longest_road_best"] = best_len

        state["longest_road_owner"] = best_holder

        # 2. Largest Army (minimum 3 knights to claim)
        army_holder = state.get("largest_army_owner")
        army_best = state.get("largest_army_best", 2)
        for p in state["players"]:
            k = p["knights_played"]
            if k >= 3 and k > army_best:
                army_best = k
                army_holder = p["player_index"]
        state["largest_army_owner"] = army_holder
        state["largest_army_best"] = max(2, army_best)

        # 3. Harbor Master (only in harbor_gold mode, minimum 3 harbor points)
        if state["settings"].get("harbor_master"):
            hp_map: Dict[int, int] = {p["player_index"]: 0 for p in state["players"]}
            for v in state["vertices"].values():
                if v["owner"] is not None and v["port"]:
                    pts = 2 if v["building"] == "city" else 1
                    hp_map[v["owner"]] = hp_map.get(v["owner"], 0) + pts

            for p in state["players"]:
                p["harbor_points"] = hp_map.get(p["player_index"], 0)

            hm_holder = state.get("harbor_master_owner")
            hm_best = state.get("harbor_master_best", 2)
            for idx, hp in hp_map.items():
                if hp >= 3 and hp > hm_best:
                    hm_best = hp
                    hm_holder = idx
            state["harbor_master_owner"] = hm_holder
            state["harbor_master_best"] = max(2, hm_best)

        # 4. Compute VPs and owned ports for every player
        for p in state["players"]:
            idx = p["player_index"]
            p["has_longest_road"] = (state["longest_road_owner"] == idx)
            p["has_largest_army"] = (state["largest_army_owner"] == idx)
            p["has_harbor_master"] = (state.get("harbor_master_owner") == idx)

            settle_vp = 0
            city_vp = 0
            ports_set = set()
            for v in state["vertices"].values():
                if v["owner"] == idx:
                    if v["building"] == "settlement":
                        settle_vp += 1
                    elif v["building"] == "city":
                        city_vp += 2
                    if v["port"]:
                        ports_set.add(v["port"])

            p["ports_owned"] = sorted(ports_set)
            pub = (
                settle_vp
                + city_vp
                + (2 if p["has_longest_road"] else 0)
                + (2 if p["has_largest_army"] else 0)
                + (2 if p["has_harbor_master"] else 0)
                + p.get("island_bonus_vp", 0)
            )
            p["public_vp"] = pub
            p["total_vp"] = pub + p.get("vp_cards", 0)

    def _check_victory(self, state: Dict[str, Any]) -> bool:
        """Check if active turn player has reached target VP on their turn."""
        self._recalculate_awards_and_vp(state)
        target = state["settings"]["target_vp"]
        turn_idx = state["turn_player"]
        player = self._get_player(state, turn_idx)
        if player and player["total_vp"] >= target:
            state["status"] = "finished"
            state["phase"] = "finished"
            state["winner"] = {
                "player_index": player["player_index"],
                "name": player["name"],
                "color": player["color"],
                "symbol": player["symbol"],
                "total_vp": player["total_vp"],
                "public_vp": player["public_vp"],
                "vp_cards": player["vp_cards"],
                "win_reason": f"Đạt {player['total_vp']}/{target} Điểm Chiến Thắng (VP)!",
            }
            state["history_log"].append(
                f"🏆 CHIẾN THẮNG! {player['name']} đã đạt {player['total_vp']} điểm và trở thành Chúa tể đảo Catan!"
            )
            return True
        return False

    def _get_player(self, state: Dict[str, Any], player_index: int) -> Optional[Dict[str, Any]]:
        return next((p for p in state["players"] if p["player_index"] == player_index), None)

    def _can_afford(self, player: Dict[str, Any], cost: Dict[str, int]) -> bool:
        return all(player["resources"].get(r, 0) >= amt for r, amt in cost.items())

    def _pay_cost(self, state: Dict[str, Any], player: Dict[str, Any], cost: Dict[str, int]):
        for r, amt in cost.items():
            player["resources"][r] -= amt
            state["bank"][r] += amt

    def _best_trade_ratio(self, player: Dict[str, Any], resource_type: str) -> int:
        owned = player.get("ports_owned", [])
        if resource_type in owned:
            return 2
        if "3:1" in owned:
            return 3
        return 4

    def _friendly_robber_blocked_hexes(self, state: Dict[str, Any], mover_idx: int) -> Set[str]:
        """If friendly_robber is ON, hexes touching any player with public_vp <= 2 are protected
        unless NO legal land hex is free from protection."""
        if not state["settings"].get("friendly_robber"):
            return set()
        vp_map = {p["player_index"]: p["public_vp"] for p in state["players"]}
        protected = set()
        all_candidates = set()
        for hk, h in state["hexes"].items():
            if h["is_water"] or h.get("fog") or hk == state.get("robber_hex"):
                continue
            all_candidates.add(hk)
            for vid in h["vertices"]:
                owner = state["vertices"].get(vid, {}).get("owner")
                if owner is not None and owner != mover_idx and vp_map.get(owner, 0) <= 2:
                    protected.add(hk)
                    break
        # Fallback if every candidate hex is protected
        if all_candidates and protected >= all_candidates:
            return set()
        return protected

    def _reveal_fog_if_needed(self, state: Dict[str, Any], player_index: int, vertex_ids: List[str]):
        """In Seafarers fog mode, reaching a Fog Hex flips it open and rewards the discoverer."""
        if not state.get("fog_pool"):
            return
        player = self._get_player(state, player_index)
        for vid in vertex_ids:
            v = state["vertices"].get(vid)
            if not v:
                continue
            for hk in v["hex_keys"]:
                h = state["hexes"].get(hk)
                if h and h.get("fog") and state["fog_pool"]:
                    revealed = state["fog_pool"].pop(0)
                    h["fog"] = False
                    h["terrain"] = revealed["terrain"]
                    h["number"] = revealed["number"]
                    label = RESOURCE_LABELS_VI.get(h["terrain"], "Mỏ Vàng" if h["terrain"] == "gold" else h["terrain"])
                    num_txt = f" (số {h['number']})" if h["number"] else ""
                    state["history_log"].append(
                        f"🌫️ {player['name']} khám phá vùng sương mù: lộ diện {label}{num_txt}!"
                    )
                    if h["terrain"] == "gold":
                        state["pending_gold_picks"].append({"player_index": player_index, "count": 1})
                    elif h["terrain"] in RESOURCE_TYPES and state["bank"].get(h["terrain"], 0) > 0:
                        state["bank"][h["terrain"]] -= 1
                        player["resources"][h["terrain"]] += 1

    # ------------------------------------------------------------------
    # Action Validation
    # ------------------------------------------------------------------

    def validate_action(self, state: Dict[str, Any], player_index: int, action: Dict[str, Any]) -> Tuple[bool, str]:
        if state.get("status") != "playing":
            return False, "Trận đấu đã kết thúc"

        action_type = action.get("type")
        phase = state.get("phase")
        player = self._get_player(state, player_index)
        if not player:
            return False, "Người chơi không tồn tại"

        # 1. Concurrent Discard Phase
        if phase == "discard":
            if action_type != "discard_resources":
                return False, "Đang trong pha bỏ bớt bài khi đổ ra số 7"
            req = state["pending_discards"].get(str(player_index))
            if not req:
                return False, "Bạn không cần phải bỏ bài"
            res_map = action.get("resources") or {}
            total = 0
            for r, amt in res_map.items():
                if r not in RESOURCE_TYPES or not isinstance(amt, int) or amt < 0:
                    return False, "Số lượng tài nguyên bỏ đi không hợp lệ"
                if amt > player["resources"].get(r, 0):
                    return False, f"Bạn không đủ {RESOURCE_LABELS_VI[r]} để bỏ"
                total += amt
            if total != req:
                return False, f"Bạn phải chọn bỏ đúng {req} lá bài (đang chọn {total})"
            return True, ""

        # 2. Out-of-turn Trade Response (Online Multiplayer)
        if phase == "main" and action_type == "respond_trade":
            offer = state.get("trade_offer")
            if not offer:
                return False, "Không có đề nghị giao dịch nào đang mở"
            if offer["from_player"] == player_index:
                return False, "Không thể tự phản hồi đề nghị của chính mình"
            accept = bool(action.get("accept"))
            if accept:
                want = offer.get("want", {})
                if not self._can_afford(player, want):
                    return False, "Bạn không đủ tài nguyên đối tác yêu cầu"
            return True, ""

        # All remaining actions strictly require being current_player
        if state.get("current_player") != player_index:
            return False, "Chưa đến lượt của bạn"

        # 3. Setup Phase
        if phase == "setup_settlement":
            if action_type != "place_settlement":
                return False, "Hãy đặt 1 Ngôi Làng khởi đầu trên đảo"
            vid = action.get("vertex_id")
            if not self._can_place_settlement_distance(state, vid):
                return False, "Vị trí đặt Làng không hợp lệ (trùng hoặc quá gần Làng khác)"
            if state["mode"] == "seafarers":
                v = state["vertices"][vid]
                if 0 not in v.get("island_ids", []):
                    return False, "Làng khởi đầu phải nằm trên Đảo Chính"
            return True, ""

        if phase == "setup_road":
            if action_type != "place_road":
                return False, "Hãy đặt 1 Đường (hoặc Thuyền ven biển) nối với Làng vừa đặt"
            eid = action.get("edge_id")
            kind = action.get("kind", "road")
            edge = state["edges"].get(eid)
            anchor = state.get("last_setup_vertex")
            if not edge or edge["owner"] is not None:
                return False, "Cạnh đường không hợp lệ hoặc đã có công trình"
            if anchor not in (edge["v1"], edge["v2"]):
                return False, "Đường khởi đầu phải nối trực tiếp vào Ngôi Làng vừa đặt"
            if kind == "ship":
                if not state["settings"].get("seafarers") or not edge["is_water"]:
                    return False, "Không thể đặt thuyền ở vị trí này"
            else:
                if not edge["is_land"]:
                    return False, "Đường bộ phải đặt trên đất liền hoặc bờ biển"
            return True, ""

        # 4. Gold Pick Phase
        if phase == "gold_pick":
            if action_type != "pick_gold":
                return False, "Hãy chọn tài nguyên thưởng từ Mỏ Vàng"
            picks = state.get("pending_gold_picks", [])
            if not picks or picks[0]["player_index"] != player_index:
                return False, "Không phải lượt bạn chọn vàng"
            needed = picks[0]["count"]
            res_map = action.get("resources") or {}
            total = 0
            for r, amt in res_map.items():
                if r not in RESOURCE_TYPES or not isinstance(amt, int) or amt < 0:
                    return False, "Tài nguyên chọn không hợp lệ"
                if amt > state["bank"].get(r, 0):
                    return False, f"Ngân hàng không đủ {RESOURCE_LABELS_VI[r]}"
                total += amt
            if total != needed:
                return False, f"Vui lòng chọn đúng {needed} tài nguyên"
            return True, ""

        # 5. Robber / Pirate Move & Steal
        if phase == "robber_move":
            if action_type != "move_robber":
                return False, "Hãy chọn ô để di chuyển Cướp"
            hk = action.get("hex_key")
            piece = action.get("piece", "robber")
            h = state["hexes"].get(hk)
            if not h:
                return False, "Ô bản đồ không tồn tại"
            if piece == "pirate":
                if not state["settings"].get("seafarers"):
                    return False, "Hải tặc chỉ có ở chế độ Nhà Thám Hiểm Biển"
                if not h["is_water"] or hk == state.get("pirate_hex"):
                    return False, "Hải tặc phải di chuyển tới một ô Biển khác"
            else:
                if h["is_water"] or h.get("fog") or hk == state.get("robber_hex"):
                    return False, "Cướp phải di chuyển tới một ô đất liền khác đã mở"
                if hk in self._friendly_robber_blocked_hexes(state, player_index):
                    return False, "Cướp Thân Thiện: Không được đặt lên người chơi đang <= 2 điểm!"
            return True, ""

        if phase == "robber_steal":
            if action_type != "steal_resource":
                return False, "Hãy chọn 1 người chơi để rút trộm bài"
            target_idx = action.get("target_player_index")
            if target_idx not in state.get("steal_candidates", []):
                return False, "Người chơi được chọn không hợp lệ"
            return True, ""

        # 6. Roll Phase
        if phase == "roll":
            if action_type == "roll_dice":
                return True, ""
            if action_type == "play_dev_card":
                return self._validate_dev_card_play(state, player, action)
            return False, "Hãy đổ xúc xắc (hoặc dùng Thẻ Phát Triển) trước"

        # 7. Main Phase
        if phase != "main":
            return False, "Trạng thái lượt không hợp lệ"

        # If player still has Free Roads from Road Building card:
        if state.get("free_roads_left", 0) > 0:
            if action_type == "skip_free_roads":
                return True, ""
            if action_type not in ("build_road", "build_ship"):
                return False, f"Bạn còn {state['free_roads_left']} Đường/Thuyền miễn phí cần đặt (hoặc bấm Bỏ qua)"

        if action_type == "end_turn":
            return True, ""

        if action_type == "build_road":
            if player["roads_left"] <= 0:
                return False, "Bạn đã dùng hết số lượng Đường cho phép"
            if state.get("free_roads_left", 0) == 0 and not self._can_afford(player, BUILD_COSTS["road"]):
                return False, "Cần 1 Gỗ + 1 Gạch để xây Đường"
            eid = action.get("edge_id")
            edge = state["edges"].get(eid)
            if not edge or not self._player_can_reach_edge(state, player_index, edge, "road"):
                return False, "Vị trí xây Đường không hợp lệ hoặc không nối với mạng lưới của bạn"
            return True, ""

        if action_type == "build_ship":
            if not state["settings"].get("seafarers"):
                return False, "Chế độ này không hỗ trợ xây Thuyền"
            if player["ships_left"] <= 0:
                return False, "Bạn đã dùng hết số lượng Thuyền cho phép"
            if state.get("free_roads_left", 0) == 0 and not self._can_afford(player, BUILD_COSTS["ship"]):
                return False, "Cần 1 Gỗ + 1 Cừu để đóng Thuyền"
            eid = action.get("edge_id")
            edge = state["edges"].get(eid)
            if not edge or not self._player_can_reach_edge(state, player_index, edge, "ship"):
                return False, "Vị trí đóng Thuyền không hợp lệ (phải giáp biển và nối cảng/thuyền)"
            return True, ""

        if action_type == "move_ship":
            if not state["settings"].get("seafarers"):
                return False, "Chỉ dùng trong chế độ Nhà Thám Hiểm Biển"
            if state.get("ship_moved_this_turn"):
                return False, "Mỗi lượt chỉ được di chuyển tối đa 1 chiếc Thuyền"
            from_eid = action.get("from_edge_id")
            to_eid = action.get("to_edge_id")
            from_e = state["edges"].get(from_eid)
            to_e = state["edges"].get(to_eid)
            if not from_e or from_e["owner"] != player_index or from_e["kind"] != "ship":
                return False, "Thuyền nguồn không hợp lệ"
            if not self._is_ship_open_ended(state, player_index, from_e):
                return False, "Chỉ có thể di chuyển Thuyền ở đầu mút tuyến biển (và không đóng trong lượt này)"
            if not to_e or to_e["owner"] is not None or to_eid == from_eid:
                return False, "Vị trí đích không trống"
            # Check connectivity WITHOUT from_e temporarily
            temp_owner, temp_kind = from_e["owner"], from_e["kind"]
            from_e["owner"], from_e["kind"] = None, None
            can_reach = self._player_can_reach_edge(state, player_index, to_e, "ship")
            from_e["owner"], from_e["kind"] = temp_owner, temp_kind
            if not can_reach:
                return False, "Vị trí đích không kết nối với tuyến biển của bạn"
            return True, ""

        if action_type == "build_settlement":
            if player["settlements_left"] <= 0:
                return False, "Bạn đã dùng hết 5 Làng"
            if not self._can_afford(player, BUILD_COSTS["settlement"]):
                return False, "Cần 1 Gỗ + 1 Gạch + 1 Cừu + 1 Lúa để xây Làng"
            vid = action.get("vertex_id")
            if not self._can_place_settlement_distance(state, vid):
                return False, "Vị trí không hợp lệ hoặc vi phạm luật cách 2 đoạn đường"
            connected = any(adj["owner"] == player_index for _, adj in self._get_vertex_neighbors(state, vid))
            if not connected:
                return False, "Làng mới phải nối với Đường (hoặc Thuyền) của bạn"
            return True, ""

        if action_type == "build_city":
            if player["cities_left"] <= 0:
                return False, "Bạn đã dùng hết 4 Thành Phố"
            if not self._can_afford(player, BUILD_COSTS["city"]):
                return False, "Cần 2 Lúa + 3 Quặng để nâng cấp Thành Phố"
            vid = action.get("vertex_id")
            v = state["vertices"].get(vid)
            if not v or v["owner"] != player_index or v["building"] != "settlement":
                return False, "Chỉ có thể nâng cấp từ Ngôi Làng hiện có của bạn"
            return True, ""

        if action_type == "buy_dev_card":
            if not state["dev_deck"]:
                return False, "Chồng Thẻ Phát Triển đã hết"
            if not self._can_afford(player, BUILD_COSTS["dev_card"]):
                return False, "Cần 1 Cừu + 1 Lúa + 1 Quặng để mua Thẻ Phát Triển"
            return True, ""

        if action_type == "play_dev_card":
            return self._validate_dev_card_play(state, player, action)

        if action_type == "bank_trade":
            give_t = action.get("give_type")
            get_t = action.get("get_type")
            if give_t not in RESOURCE_TYPES or get_t not in RESOURCE_TYPES or give_t == get_t:
                return False, "Loại tài nguyên giao dịch không hợp lệ"
            ratio = self._best_trade_ratio(player, give_t)
            if player["resources"].get(give_t, 0) < ratio:
                return False, f"Bạn cần tối thiểu {ratio} {RESOURCE_LABELS_VI[give_t]} để đổi"
            if state["bank"].get(get_t, 0) < 1:
                return False, f"Ngân hàng đã hết {RESOURCE_LABELS_VI[get_t]}"
            return True, ""

        if action_type == "offer_trade":
            give = action.get("give") or {}
            want = action.get("want") or {}
            g_sum = sum(v for v in give.values() if isinstance(v, int) and v > 0)
            w_sum = sum(v for v in want.values() if isinstance(v, int) and v > 0)
            if g_sum == 0 or w_sum == 0:
                return False, "Đề nghị giao dịch phải có tài nguyên cho và nhận ở cả hai phía"
            if any(k not in RESOURCE_TYPES or not isinstance(v, int) or v < 0 for k, v in give.items()):
                return False, "Tài nguyên cho không hợp lệ"
            if any(k not in RESOURCE_TYPES or not isinstance(v, int) or v < 0 for k, v in want.items()):
                return False, "Tài nguyên muốn nhận không hợp lệ"
            if not self._can_afford(player, give):
                return False, "Bạn không đủ tài nguyên để đưa ra đề nghị này"
            return True, ""

        if action_type == "cancel_trade":
            return True, ""

        if action_type == "confirm_trade":
            offer = state.get("trade_offer")
            if not offer:
                return False, "Không có giao dịch đang chờ"
            partner_idx = action.get("partner_index")
            if partner_idx not in offer.get("accepted_by", []):
                return False, "Người chơi đó chưa đồng ý giao dịch"
            partner = self._get_player(state, partner_idx)
            if not partner or not self._can_afford(partner, offer["want"]) or not self._can_afford(player, offer["give"]):
                return False, "Một trong hai bên không còn đủ tài nguyên"
            return True, ""

        if action_type == "local_trade":
            partner_idx = action.get("partner_index")
            partner = self._get_player(state, partner_idx)
            if not partner or partner_idx == player_index:
                return False, "Đối tác giao dịch không hợp lệ"
            give = action.get("give") or {}
            want = action.get("want") or {}
            if sum(give.values()) == 0 or sum(want.values()) == 0:
                return False, "Cả hai bên phải có tài nguyên trao đổi"
            if not self._can_afford(player, give):
                return False, "Bạn không đủ tài nguyên"
            if not self._can_afford(partner, want):
                return False, f"{partner['name']} không đủ tài nguyên"
            return True, ""

        return False, f"Hành động không hợp lệ: {action_type}"

    def _validate_dev_card_play(self, state: Dict[str, Any], player: Dict[str, Any], action: Dict[str, Any]) -> Tuple[bool, str]:
        if state.get("dev_played_this_turn"):
            return False, "Mỗi lượt chỉ được dùng tối đa 1 Thẻ Phát Triển"
        card_type = action.get("card_type")
        if card_type not in ("knight", "road_building", "year_of_plenty", "monopoly"):
            return False, "Loại thẻ phát triển không hợp lệ"
        if card_type not in player["dev_cards"]:
            return False, "Bạn không có thẻ này từ các lượt trước (thẻ mới mua chưa dùng ngay được)"
        if card_type == "year_of_plenty":
            picks = action.get("resources") or {}
            total = sum(v for v in picks.values() if isinstance(v, int) and v >= 0)
            if total != 2:
                return False, "Mùa Màng Bội Thu: Hãy chọn đúng 2 tài nguyên từ ngân hàng"
            for r, amt in picks.items():
                if r not in RESOURCE_TYPES or amt < 0 or amt > state["bank"].get(r, 0):
                    return False, f"Ngân hàng không đủ {RESOURCE_LABELS_VI.get(r, r)}"
        elif card_type == "monopoly":
            res_t = action.get("resource")
            if res_t not in RESOURCE_TYPES:
                return False, "Độc Quyền: Hãy chọn loại tài nguyên muốn thu hồi"
        elif card_type == "road_building":
            if player["roads_left"] <= 0 and player["ships_left"] <= 0:
                return False, "Bạn không còn quân Đường hay Thuyền nào"
        return True, ""

    # ------------------------------------------------------------------
    # Apply Action
    # ------------------------------------------------------------------

    def apply_action(self, state: Dict[str, Any], player_index: int, action: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        s = copy.deepcopy(state)
        action_type = action.get("type")
        player = self._get_player(s, player_index)
        event: Dict[str, Any] = {"type": action_type, "player_index": player_index}

        # Clear transient offer if player performs build/end actions
        if action_type in ("end_turn", "build_road", "build_ship", "build_settlement", "build_city", "buy_dev_card"):
            s["trade_offer"] = None

        if action_type == "place_settlement":
            vid = action["vertex_id"]
            v = s["vertices"][vid]
            v["owner"] = player_index
            v["building"] = "settlement"
            player["settlements_left"] -= 1

            for iid in v.get("island_ids", []):
                if iid not in player["settled_islands"]:
                    player["settled_islands"].append(iid)

            s["last_setup_vertex"] = vid
            s["phase"] = "setup_road"

            # Grant starting resources on 2nd setup settlement!
            if s["setup_step"] >= len(s["players"]):
                gained = []
                gold_count = 0
                for hk in v["hex_keys"]:
                    h = s["hexes"][hk]
                    t = h["terrain"]
                    if t in RESOURCE_TYPES and s["bank"][t] > 0:
                        s["bank"][t] -= 1
                        player["resources"][t] += 1
                        gained.append(RESOURCE_LABELS_VI[t])
                    elif t == "gold":
                        gold_count += 1
                if gained:
                    s["history_log"].append(
                        f"🏠 {player['name']} đặt Làng thứ 2 và nhận khởi đầu: {', '.join(gained)}."
                    )
                if gold_count > 0:
                    s["pending_gold_picks"].append({"player_index": player_index, "count": gold_count})
            else:
                s["history_log"].append(f"🏠 {player['name']} đặt Làng khởi đầu 1.")

            self._recalculate_awards_and_vp(s)

        elif action_type == "place_road":
            eid = action["edge_id"]
            kind = action.get("kind", "road")
            e = s["edges"][eid]
            e["owner"] = player_index
            e["kind"] = kind
            e["built_turn"] = 0
            if kind == "ship":
                player["ships_left"] -= 1
            else:
                player["roads_left"] -= 1

            s["setup_step"] += 1
            if s["setup_step"] >= len(s["setup_order"]):
                # Setup complete! Check if any gold picks queued from 2nd settlement
                first_turn = s["setup_order"][0]
                s["turn_player"] = first_turn
                if s["pending_gold_picks"]:
                    s["after_gold_phase"] = "roll"
                    s["phase"] = "gold_pick"
                    s["current_player"] = s["pending_gold_picks"][0]["player_index"]
                else:
                    s["phase"] = "roll"
                    s["current_player"] = first_turn
                s["history_log"].append("🎲 Hoàn tất dựng Làng khởi đầu! Bắt đầu Lượt 1!")
            else:
                next_p = s["setup_order"][s["setup_step"]]
                s["turn_player"] = next_p
                s["current_player"] = next_p
                s["phase"] = "setup_settlement"

            self._recalculate_awards_and_vp(s)

        elif action_type == "roll_dice":
            d1 = random.randint(1, 6)
            d2 = random.randint(1, 6)
            total = d1 + d2
            s["last_dice"] = {"d1": d1, "d2": d2, "total": total}
            event["dice"] = s["last_dice"]
            s["history_log"].append(f"🎲 {player['name']} tung xúc xắc ra {d1} + {d2} = {total}!")

            if total == 7:
                limit = s["settings"]["discard_limit"]
                discards = {}
                for p in s["players"]:
                    cnt = sum(p["resources"].values())
                    if cnt > limit:
                        discards[str(p["player_index"])] = cnt // 2

                if discards:
                    s["pending_discards"] = discards
                    first_d = int(sorted(discards.keys())[0])
                    s["phase"] = "discard"
                    s["current_player"] = first_d
                    s["after_robber_phase"] = "main"
                    s["history_log"].append(f"🏴‍☠️ Số 7! Người chơi cầm hơn {limit} lá phải bỏ bớt một nửa!")
                else:
                    s["phase"] = "robber_move"
                    s["after_robber_phase"] = "main"
                    s["history_log"].append(f"🏴‍☠️ Số 7! {player['name']} di chuyển tên Cướp!")
            else:
                # Harvest resources
                yield_summary: List[str] = []
                gold_queue: Dict[int, int] = {}
                for hk, h in s["hexes"].items():
                    if h["is_water"] or h.get("fog") or h["number"] != total:
                        continue
                    if hk == s.get("robber_hex"):
                        s["history_log"].append("🚫 Ô có Cướp đứng bị phong tỏa không sinh tài nguyên.")
                        continue
                    terrain = h["terrain"]
                    for vid in h["vertices"]:
                        v = s["vertices"].get(vid)
                        if not v or v["owner"] is None:
                            continue
                        qty = 2 if v["building"] == "city" else 1
                        owner_p = self._get_player(s, v["owner"])
                        if terrain == "gold":
                            gold_queue[v["owner"]] = gold_queue.get(v["owner"], 0) + qty
                        elif terrain in RESOURCE_TYPES:
                            actual = min(qty, s["bank"][terrain])
                            if actual > 0:
                                s["bank"][terrain] -= actual
                                owner_p["resources"][terrain] += actual
                                yield_summary.append(f"{owner_p['name']} +{actual} {RESOURCE_LABELS_VI[terrain]}")

                if yield_summary:
                    s["history_log"].append("🌾 Thu hoạch: " + "; ".join(yield_summary))

                if gold_queue:
                    s["pending_gold_picks"] = [
                        {"player_index": idx, "count": cnt}
                        for idx, cnt in sorted(gold_queue.items())
                    ]
                    s["after_gold_phase"] = "main"
                    s["phase"] = "gold_pick"
                    s["current_player"] = s["pending_gold_picks"][0]["player_index"]
                else:
                    s["phase"] = "main"

        elif action_type == "discard_resources":
            res_map = action["resources"]
            for r, amt in res_map.items():
                if amt > 0:
                    player["resources"][r] -= amt
                    s["bank"][r] += amt
            s["pending_discards"].pop(str(player_index), None)
            s["history_log"].append(f"🃏 {player['name']} đã bỏ bài dư thừa.")

            if s["pending_discards"]:
                s["current_player"] = int(sorted(s["pending_discards"].keys())[0])
            else:
                s["current_player"] = s["turn_player"]
                s["phase"] = "robber_move"

        elif action_type == "pick_gold":
            res_map = action["resources"]
            gained_txt = []
            for r, amt in res_map.items():
                if amt > 0:
                    player["resources"][r] += amt
                    s["bank"][r] -= amt
                    gained_txt.append(f"{amt} {RESOURCE_LABELS_VI[r]}")
            s["pending_gold_picks"].pop(0)
            s["history_log"].append(f"🪙 {player['name']} đãi vàng nhận: {', '.join(gained_txt)}!")

            if s["pending_gold_picks"]:
                s["current_player"] = s["pending_gold_picks"][0]["player_index"]
            else:
                s["current_player"] = s["turn_player"]
                s["phase"] = s.get("after_gold_phase", "main")

        elif action_type == "move_robber":
            hk = action["hex_key"]
            piece = action.get("piece", "robber")
            candidates: Set[int] = set()

            if piece == "pirate":
                s["pirate_hex"] = hk
                for e in s["edges"].values():
                    if hk in e["hex_keys"] and e["owner"] is not None and e["owner"] != player_index and e["kind"] == "ship":
                        vp = self._get_player(s, e["owner"])
                        if vp and sum(vp["resources"].values()) > 0:
                            candidates.add(e["owner"])
                s["history_log"].append(f"🏴‍☠️ {player['name']} điều Tàu Hải Tặc ra vùng biển mới!")
            else:
                s["robber_hex"] = hk
                h = s["hexes"][hk]
                for vid in h["vertices"]:
                    owner = s["vertices"].get(vid, {}).get("owner")
                    if owner is not None and owner != player_index:
                        vp = self._get_player(s, owner)
                        if vp and sum(vp["resources"].values()) > 0:
                            candidates.add(owner)
                s["history_log"].append(f"🥷 {player['name']} dời Tên Cướp tới ô mới!")

            cand_list = sorted(candidates)
            if len(cand_list) == 1:
                self._execute_steal(s, player, cand_list[0])
                s["phase"] = s.get("after_robber_phase", "main")
            elif len(cand_list) >= 2:
                s["steal_candidates"] = cand_list
                s["phase"] = "robber_steal"
            else:
                s["phase"] = s.get("after_robber_phase", "main")

        elif action_type == "steal_resource":
            target_idx = action["target_player_index"]
            self._execute_steal(s, player, target_idx)
            s.pop("steal_candidates", None)
            s["phase"] = s.get("after_robber_phase", "main")

        elif action_type == "build_road":
            if s.get("free_roads_left", 0) > 0:
                s["free_roads_left"] -= 1
            else:
                self._pay_cost(s, player, BUILD_COSTS["road"])
            e = s["edges"][action["edge_id"]]
            e["owner"] = player_index
            e["kind"] = "road"
            e["built_turn"] = s["turn_number"]
            player["roads_left"] -= 1
            s["history_log"].append(f"🛣️ {player['name']} đã xây 1 Con Đường.")
            self._reveal_fog_if_needed(s, player_index, [e["v1"], e["v2"]])
            if s["pending_gold_picks"]:
                s["after_gold_phase"] = "main"
                s["phase"] = "gold_pick"
                s["current_player"] = s["pending_gold_picks"][0]["player_index"]
            self._check_victory(s)

        elif action_type == "build_ship":
            if s.get("free_roads_left", 0) > 0:
                s["free_roads_left"] -= 1
            else:
                self._pay_cost(s, player, BUILD_COSTS["ship"])
            e = s["edges"][action["edge_id"]]
            e["owner"] = player_index
            e["kind"] = "ship"
            e["built_turn"] = s["turn_number"]
            player["ships_left"] -= 1
            s["history_log"].append(f"⛵ {player['name']} hạ thủy 1 Thuyền Buồm!")
            self._reveal_fog_if_needed(s, player_index, [e["v1"], e["v2"]])
            if s["pending_gold_picks"]:
                s["after_gold_phase"] = "main"
                s["phase"] = "gold_pick"
                s["current_player"] = s["pending_gold_picks"][0]["player_index"]
            self._check_victory(s)

        elif action_type == "move_ship":
            from_e = s["edges"][action["from_edge_id"]]
            to_e = s["edges"][action["to_edge_id"]]
            from_e["owner"] = None
            from_e["kind"] = None
            from_e["built_turn"] = -1
            to_e["owner"] = player_index
            to_e["kind"] = "ship"
            to_e["built_turn"] = s["turn_number"]
            s["ship_moved_this_turn"] = True
            s["history_log"].append(f"🧭 {player['name']} giương buồm dời Thuyền tới vùng biển mới.")
            self._reveal_fog_if_needed(s, player_index, [to_e["v1"], to_e["v2"]])
            if s["pending_gold_picks"]:
                s["after_gold_phase"] = "main"
                s["phase"] = "gold_pick"
                s["current_player"] = s["pending_gold_picks"][0]["player_index"]
            self._check_victory(s)

        elif action_type == "skip_free_roads":
            s["free_roads_left"] = 0

        elif action_type == "build_settlement":
            self._pay_cost(s, player, BUILD_COSTS["settlement"])
            v = s["vertices"][action["vertex_id"]]
            v["owner"] = player_index
            v["building"] = "settlement"
            player["settlements_left"] -= 1

            # Seafarers Foreign Island Discovery (+2 VP first time settling non-main island!)
            island_bonus = False
            if s["settings"].get("seafarers"):
                for iid in v.get("island_ids", []):
                    if iid != 0 and iid not in player["settled_islands"]:
                        player["settled_islands"].append(iid)
                        player["island_bonus_vp"] += 2
                        island_bonus = True

            msg = f"🏘️ {player['name']} đã xây Ngôi Làng mới (+1 VP)!"
            if island_bonus:
                msg += " 🏝️ Khai phá Đảo Mới thưởng thêm +2 VP!"
            s["history_log"].append(msg)
            self._check_victory(s)

        elif action_type == "build_city":
            self._pay_cost(s, player, BUILD_COSTS["city"])
            v = s["vertices"][action["vertex_id"]]
            v["building"] = "city"
            player["settlements_left"] += 1
            player["cities_left"] -= 1
            s["history_log"].append(f"🏰 {player['name']} nâng cấp lên Thành Phố (+2 VP)!")
            self._check_victory(s)

        elif action_type == "buy_dev_card":
            self._pay_cost(s, player, BUILD_COSTS["dev_card"])
            card = s["dev_deck"].pop(0)
            s["dev_deck_count"] = len(s["dev_deck"])
            if card == "victory_point":
                player["vp_cards"] += 1
                player["new_dev_cards"].append(card)
            else:
                player["new_dev_cards"].append(card)
            s["history_log"].append(f"📜 {player['name']} mua 1 Thẻ Phát Triển bí mật.")
            self._check_victory(s)

        elif action_type == "play_dev_card":
            card_type = action["card_type"]
            player["dev_cards"].remove(card_type)
            s["dev_played_this_turn"] = True
            prev_phase = s["phase"]

            if card_type == "knight":
                player["knights_played"] += 1
                s["after_robber_phase"] = prev_phase
                s["phase"] = "robber_move"
                s["history_log"].append(f"⚔️ {player['name']} tung Thẻ Hiệp Sĩ (tổng {player['knights_played']} Hiệp sĩ)!")
                self._check_victory(s)
            elif card_type == "road_building":
                can_build_cnt = min(2, player["roads_left"] + player["ships_left"])
                s["free_roads_left"] = can_build_cnt
                s["history_log"].append(f"🛤️ {player['name']} dùng Thẻ Mở Đường: được xây miễn phí {can_build_cnt} Đường/Thuyền!")
            elif card_type == "year_of_plenty":
                picks = action["resources"]
                gained = []
                for r, amt in picks.items():
                    if amt > 0:
                        player["resources"][r] += amt
                        s["bank"][r] -= amt
                        gained.append(f"{amt} {RESOURCE_LABELS_VI[r]}")
                s["history_log"].append(f"🌾 {player['name']} dùng Mùa Màng Bội Thu nhận {', '.join(gained)}!")
            elif card_type == "monopoly":
                res_t = action["resource"]
                stolen_total = 0
                for op in s["players"]:
                    if op["player_index"] != player_index:
                        amt = op["resources"].get(res_t, 0)
                        if amt > 0:
                            op["resources"][res_t] = 0
                            player["resources"][res_t] += amt
                            stolen_total += amt
                s["history_log"].append(
                    f"💼 {player['name']} dùng Thẻ Độc Quyền {RESOURCE_LABELS_VI[res_t]}: thu về {stolen_total} lá từ đối thủ!"
                )

        elif action_type == "bank_trade":
            give_t = action["give_type"]
            get_t = action["get_type"]
            ratio = self._best_trade_ratio(player, give_t)
            player["resources"][give_t] -= ratio
            s["bank"][give_t] += ratio
            player["resources"][get_t] += 1
            s["bank"][get_t] -= 1
            s["history_log"].append(
                f"⚓ {player['name']} đổi {ratio} {RESOURCE_LABELS_VI[give_t]} lấy 1 {RESOURCE_LABELS_VI[get_t]} tại Ngân hàng/Cảng."
            )

        elif action_type == "offer_trade":
            s["trade_offer"] = {
                "from_player": player_index,
                "give": {r: int(action["give"].get(r, 0)) for r in RESOURCE_TYPES},
                "want": {r: int(action["want"].get(r, 0)) for r in RESOURCE_TYPES},
                "accepted_by": [],
                "declined_by": [],
            }
            s["history_log"].append(f"🤝 {player['name']} gửi đề nghị trao đổi tài nguyên.")

        elif action_type == "respond_trade":
            offer = s["trade_offer"]
            if action.get("accept"):
                if player_index not in offer["accepted_by"]:
                    offer["accepted_by"].append(player_index)
                offer["declined_by"] = [x for x in offer["declined_by"] if x != player_index]
            else:
                if player_index not in offer["declined_by"]:
                    offer["declined_by"].append(player_index)
                offer["accepted_by"] = [x for x in offer["accepted_by"] if x != player_index]

        elif action_type == "cancel_trade":
            s["trade_offer"] = None

        elif action_type == "confirm_trade":
            offer = s["trade_offer"]
            partner = self._get_player(s, action["partner_index"])
            self._swap_resources(player, partner, offer["give"], offer["want"])
            s["trade_offer"] = None
            s["history_log"].append(f"✅ {player['name']} và {partner['name']} đã giao dịch thành công!")

        elif action_type == "local_trade":
            partner = self._get_player(s, action["partner_index"])
            give = {r: int(action["give"].get(r, 0)) for r in RESOURCE_TYPES}
            want = {r: int(action["want"].get(r, 0)) for r in RESOURCE_TYPES}
            self._swap_resources(player, partner, give, want)
            s["trade_offer"] = None
            s["history_log"].append(f"✅ {player['name']} và {partner['name']} đã trao đổi tài nguyên!")

        elif action_type == "end_turn":
            # Move newly bought dev cards into playable pool
            if player["new_dev_cards"]:
                for c in player["new_dev_cards"]:
                    if c != "victory_point":
                        player["dev_cards"].append(c)
                player["new_dev_cards"] = []

            # Advance turn circularly
            turn_indices = [p["player_index"] for p in s["players"]]
            curr_pos = turn_indices.index(s["turn_player"])
            next_idx = turn_indices[(curr_pos + 1) % len(turn_indices)]

            s["turn_player"] = next_idx
            s["current_player"] = next_idx
            s["phase"] = "roll"
            s["turn_number"] += 1
            s["last_dice"] = None
            s["dev_played_this_turn"] = False
            s["free_roads_left"] = 0
            s["ship_moved_this_turn"] = False
            s["trade_offer"] = None
            next_p = self._get_player(s, next_idx)
            s["history_log"].append(f"➡️ Kết thúc lượt. Chuyển sang lượt của {next_p['name']}!")

        # Trim history log to keep payload fast
        if len(s["history_log"]) > 40:
            s["history_log"] = s["history_log"][-40:]

        return s, event

    def _execute_steal(self, state: Dict[str, Any], thief: Dict[str, Any], victim_idx: int):
        victim = self._get_player(state, victim_idx)
        if not victim:
            return
        pool = []
        for r in RESOURCE_TYPES:
            pool.extend([r] * victim["resources"].get(r, 0))
        if pool:
            stolen = random.choice(pool)
            victim["resources"][stolen] -= 1
            thief["resources"][stolen] += 1
            state["history_log"].append(f"🕵️ {thief['name']} đã rút trộm 1 lá tài nguyên từ {victim['name']}!")

    def _swap_resources(
        self, p1: Dict[str, Any], p2: Dict[str, Any], p1_gives: Dict[str, int], p2_gives: Dict[str, int]
    ):
        for r, amt in p1_gives.items():
            if amt > 0:
                p1["resources"][r] -= amt
                p2["resources"][r] += amt
        for r, amt in p2_gives.items():
            if amt > 0:
                p2["resources"][r] -= amt
                p1["resources"][r] += amt

    # ------------------------------------------------------------------
    # Public View Masking
    # ------------------------------------------------------------------

    def get_public_state(self, state: Dict[str, Any], viewer_player_index: Optional[int] = None) -> Dict[str, Any]:
        """Mask hidden dev_cards / fog_pool / dev_deck / VP cards for opponents/spectators.
        In Local Hotseat mode (is_local=True), the active current_player is treated as the viewer
        so each turn player sees their own cards on the shared screen.
        """
        masked = copy.deepcopy(state)
        masked.pop("dev_deck", None)
        masked.pop("fog_pool", None)

        phase = masked.get("phase")
        is_local = bool(masked.get("settings", {}).get("is_local", False))
        effective_viewer = masked.get("current_player") if is_local else viewer_player_index

        for p in masked.get("players", []):
            total_res = sum(p.get("resources", {}).values())
            p["resource_count"] = total_res
            p["dev_count"] = len(p.get("dev_cards", [])) + len(p.get("new_dev_cards", [])) + p.get("vp_cards", 0)
            is_viewer = effective_viewer is not None and p["player_index"] == effective_viewer
            if phase != "finished" and not is_viewer:
                p["dev_cards"] = []
                p["new_dev_cards"] = []
                p["vp_cards"] = 0
                p["total_vp"] = p["public_vp"]
                if not is_local:
                    # Online anti-cheat: hide opponents' exact resource breakdown
                    p["resources"] = {}

        return masked
