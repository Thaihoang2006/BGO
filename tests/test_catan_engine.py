import pytest
from backend.games.catan.engine import CatanEngine, RESOURCE_TYPES
from backend.database import db
from backend.services.room_service import RoomService


def make_players(n=3):
    return [{"player_index": i, "name": f"Player {i + 1}", "color": "#FF9966", "symbol": f"P{i + 1}"} for i in range(n)]


def valid_setup_vertex(eng, state, main_only=True):
    for vid, v in state["vertices"].items():
        if eng._can_place_settlement_distance(state, vid):
            if main_only and state["mode"] == "seafarers" and 0 not in v.get("island_ids", []):
                continue
            return vid
    raise AssertionError("No valid settlement vertex found")


def valid_setup_edge(state, anchor_vid):
    for eid, e in state["edges"].items():
        if e["owner"] is None and anchor_vid in (e["v1"], e["v2"]) and e["is_land"]:
            return eid
    raise AssertionError("No valid land edge found from anchor")


def complete_snake_setup(eng, state):
    total_steps = len(state["setup_order"])
    for _ in range(total_steps):
        assert state["phase"] == "setup_settlement"
        curr = state["current_player"]
        vid = valid_setup_vertex(eng, state)
        ok, err = eng.validate_action(state, curr, {"type": "place_settlement", "vertex_id": vid})
        assert ok, err
        state, _ = eng.apply_action(state, curr, {"type": "place_settlement", "vertex_id": vid})

        assert state["phase"] == "setup_road"
        eid = valid_setup_edge(state, vid)
        ok, err = eng.validate_action(state, curr, {"type": "place_road", "edge_id": eid, "kind": "road"})
        assert ok, err
        state, _ = eng.apply_action(state, curr, {"type": "place_road", "edge_id": eid, "kind": "road"})

    return state


def test_classic_board_generation_and_setup():
    eng = CatanEngine()
    st = eng.create_initial_state(make_players(4), {"mode": "classic"})
    land_hexes = [h for h in st["hexes"].values() if not h["is_water"]]
    assert len(land_hexes) == 19
    assert len(st["vertices"]) == 54
    assert len(st["edges"]) == 72
    assert len(st["ports"]) == 9

    # Verify distance rule during setup
    first_vid = valid_setup_vertex(eng, st)
    st, _ = eng.apply_action(st, 0, {"type": "place_settlement", "vertex_id": first_vid})
    # Neighboring vertex must be rejected
    neighbors = eng._get_vertex_neighbors(st, first_vid)
    assert len(neighbors) >= 2
    adj_vid = neighbors[0][0]
    ok, _ = eng.validate_action(st, 0, {"type": "place_settlement", "vertex_id": adj_vid})
    assert not ok

    # Reset and run full snake draft
    st = eng.create_initial_state(make_players(4), {"mode": "classic"})
    st = complete_snake_setup(eng, st)
    assert st["phase"] == "roll"
    assert st["current_player"] == 0
    for p in st["players"]:
        assert p["public_vp"] == 2
        assert p["settlements_left"] == 3
        assert p["roads_left"] == 13
        # Player received starting resources from 2nd settlement (1..3 cards)
        assert 1 <= sum(p["resources"].values()) <= 3


def test_rolling_building_longest_road_and_victory():
    eng = CatanEngine()
    st = eng.create_initial_state(make_players(3), {"mode": "classic", "target_vp": 10})
    st = complete_snake_setup(eng, st)

    # Give P0 abundant resources and simulate rolling into main phase
    st["phase"] = "main"
    p0 = st["players"][0]
    p0["resources"] = {r: 10 for r in RESOURCE_TYPES}

    # Build 4 additional connected roads so P0 hits length >= 5 -> Longest Road (+2 VP)
    # Trace connected road chain starting from P0's edges
    built = 0
    for _ in range(10):
        # Find any legal road edge for P0
        legal_edge = next(
            (eid for eid, e in st["edges"].items() if eng._player_can_reach_edge(st, 0, e, "road")),
            None
        )
        if not legal_edge:
            break
        ok, err = eng.validate_action(st, 0, {"type": "build_road", "edge_id": legal_edge})
        assert ok, err
        st, _ = eng.apply_action(st, 0, {"type": "build_road", "edge_id": legal_edge})
        built += 1
        if st["longest_road_owner"] == 0:
            break

    assert st["players"][0]["longest_road_len"] >= 5
    assert st["longest_road_owner"] == 0
    assert st["players"][0]["has_longest_road"] is True

    # Upgrade both initial settlements to cities (+2 VP -> 6 VP total)
    city_spots = [vid for vid, v in st["vertices"].items() if v["owner"] == 0 and v["building"] == "settlement"]
    for vid in city_spots:
        ok, err = eng.validate_action(st, 0, {"type": "build_city", "vertex_id": vid})
        assert ok, err
        st, _ = eng.apply_action(st, 0, {"type": "build_city", "vertex_id": vid})
    assert st["players"][0]["public_vp"] >= 6

    # Give 4 VP cards and buy/trigger win check
    st["players"][0]["vp_cards"] = 4
    st["dev_deck"] = ["victory_point"]
    ok, err = eng.validate_action(st, 0, {"type": "buy_dev_card"})
    assert ok, err
    st, _ = eng.apply_action(st, 0, {"type": "buy_dev_card"})

    assert st["status"] == "finished"
    assert st["phase"] == "finished"
    assert st["winner"]["player_index"] == 0
    assert st["winner"]["total_vp"] >= 10


def test_robber_discard_steal_and_dev_cards():
    eng = CatanEngine()
    st = eng.create_initial_state(make_players(3), {"mode": "classic"})
    st = complete_snake_setup(eng, st)

    # Set P1 to have 8 cards so rolling 7 triggers discard
    st["players"][1]["resources"] = {"wood": 4, "brick": 4, "sheep": 0, "wheat": 0, "ore": 0}
    st["players"][0]["resources"] = {"wood": 1, "brick": 1, "sheep": 1, "wheat": 1, "ore": 1}

    # Manually trigger 7 logic via discard state
    st["pending_discards"] = {"1": 4}
    st["phase"] = "discard"
    st["current_player"] = 1

    # Invalid discard count rejected
    ok, _ = eng.validate_action(st, 1, {"type": "discard_resources", "resources": {"wood": 2, "brick": 1}})
    assert not ok

    # Valid discard 4 cards
    ok, err = eng.validate_action(st, 1, {"type": "discard_resources", "resources": {"wood": 2, "brick": 2}})
    assert ok, err
    st, _ = eng.apply_action(st, 1, {"type": "discard_resources", "resources": {"wood": 2, "brick": 2}})
    assert st["phase"] == "robber_move"
    assert st["current_player"] == 0

    # Move robber to a different land hex
    target_hk = next(hk for hk, h in st["hexes"].items() if not h["is_water"] and hk != st["robber_hex"])
    ok, err = eng.validate_action(st, 0, {"type": "move_robber", "hex_key": target_hk})
    assert ok, err
    st, _ = eng.apply_action(st, 0, {"type": "move_robber", "hex_key": target_hk})
    assert st["robber_hex"] == target_hk

    # Test Dev Cards: Monopoly & Year of Plenty & Knight
    st["phase"] = "main"
    st["players"][0]["dev_cards"] = ["year_of_plenty", "monopoly", "knight"]
    st["players"][1]["resources"]["ore"] = 3
    st["players"][2]["resources"]["ore"] = 2

    # Play Monopoly on ore
    ok, err = eng.validate_action(st, 0, {"type": "play_dev_card", "card_type": "monopoly", "resource": "ore"})
    assert ok, err
    st, _ = eng.apply_action(st, 0, {"type": "play_dev_card", "card_type": "monopoly", "resource": "ore"})
    assert st["players"][1]["resources"]["ore"] == 0
    assert st["players"][2]["resources"]["ore"] == 0
    assert st["players"][0]["resources"]["ore"] == 6  # 1 initial + 5 stolen

    # Cannot play 2nd dev card same turn
    ok, _ = eng.validate_action(st, 0, {"type": "play_dev_card", "card_type": "year_of_plenty", "resources": {"wood": 2}})
    assert not ok

    # End turn cycles cleanly
    st, _ = eng.apply_action(st, 0, {"type": "end_turn"})
    assert st["current_player"] == 1
    assert st["phase"] == "roll"


def test_seafarers_ships_pirate_fog_and_gold():
    eng = CatanEngine()
    st = eng.create_initial_state(make_players(3), {"mode": "seafarers", "fog_islands": True})
    assert st["settings"]["seafarers"] is True
    assert st["pirate_hex"] is not None
    assert len(st["fog_pool"]) > 0

    st = complete_snake_setup(eng, st)
    st["phase"] = "main"
    p0 = st["players"][0]
    p0["resources"] = {r: 15 for r in RESOURCE_TYPES}

    # Find a coastal vertex of Main Island owned by P0 (or build roads until reaching sea edge)
    for _ in range(8):
        ship_edge = next(
            (eid for eid, e in st["edges"].items() if eng._player_can_reach_edge(st, 0, e, "ship")),
            None
        )
        if ship_edge:
            break
        road_edge = next(
            (eid for eid, e in st["edges"].items() if eng._player_can_reach_edge(st, 0, e, "road")),
            None
        )
        if road_edge:
            st, _ = eng.apply_action(st, 0, {"type": "build_road", "edge_id": road_edge})
        else:
            break

    # Even if P0 spawned inland first, give P0 a coastal settlement directly to verify full naval mechanics
    coastal_vid = next(
        vid for vid, v in st["vertices"].items()
        if v["owner"] is None and eng._can_place_settlement_distance(st, vid)
        and 0 in v.get("island_ids", [])
        and any(e["is_water"] for _, e in eng._get_vertex_neighbors(st, vid))
    )
    st["vertices"][coastal_vid]["owner"] = 0
    st["vertices"][coastal_vid]["building"] = "settlement"

    ship_edge = next(
        eid for eid, e in st["edges"].items()
        if eng._player_can_reach_edge(st, 0, e, "ship")
    )
    ok, err = eng.validate_action(st, 0, {"type": "build_ship", "edge_id": ship_edge})
    assert ok, err
    st, _ = eng.apply_action(st, 0, {"type": "build_ship", "edge_id": ship_edge})
    assert st["edges"][ship_edge]["kind"] == "ship"

    # Advance turn so ship can be moved next turn
    st, _ = eng.apply_action(st, 0, {"type": "end_turn"})
    st["phase"] = "main"
    st["current_player"] = 0
    st["turn_player"] = 0

    assert eng._is_ship_open_ended(st, 0, st["edges"][ship_edge])
    dest_edge = next(
        (eid for eid, e in st["edges"].items()
         if eid != ship_edge and e["owner"] is None and e["is_water"]
         and not (st["pirate_hex"] in e["hex_keys"])
         and (e["v1"] in (st["edges"][ship_edge]["v1"], st["edges"][ship_edge]["v2"])
              or e["v2"] in (st["edges"][ship_edge]["v1"], st["edges"][ship_edge]["v2"]))),
        None
    )
    if dest_edge:
        # Check move_ship validates against real state connectivity
        old_o, old_k = st["edges"][ship_edge]["owner"], st["edges"][ship_edge]["kind"]
        st["edges"][ship_edge]["owner"], st["edges"][ship_edge]["kind"] = None, None
        reachable = eng._player_can_reach_edge(st, 0, st["edges"][dest_edge], "ship")
        st["edges"][ship_edge]["owner"], st["edges"][ship_edge]["kind"] = old_o, old_k
        if reachable:
            st, _ = eng.apply_action(st, 0, {"type": "move_ship", "from_edge_id": ship_edge, "to_edge_id": dest_edge})
            assert st["edges"][ship_edge]["owner"] is None
            assert st["edges"][dest_edge]["owner"] == 0

    # Test Gold Pick queue
    st["pending_gold_picks"] = [{"player_index": 0, "count": 2}]
    st["phase"] = "gold_pick"
    st["after_gold_phase"] = "main"
    before_ore = st["players"][0]["resources"]["ore"]
    ok, err = eng.validate_action(st, 0, {"type": "pick_gold", "resources": {"ore": 2}})
    assert ok, err
    st, _ = eng.apply_action(st, 0, {"type": "pick_gold", "resources": {"ore": 2}})
    assert st["players"][0]["resources"]["ore"] == before_ore + 2
    assert st["phase"] == "main"


def test_big_island_6p_and_harbor_gold():
    eng = CatanEngine()
    # 1. Big Island 6 Players
    st6 = eng.create_initial_state(make_players(6), {"mode": "big_island"})
    land6 = [h for h in st6["hexes"].values() if not h["is_water"]]
    assert len(land6) == 30
    assert st6["settings"]["discard_limit"] == 9
    assert st6["dev_deck_count"] == 34
    assert len(st6["ports"]) == 11

    # 2. Harbor & Gold Rush Mode
    sth = eng.create_initial_state(make_players(3), {"mode": "harbor_gold"})
    gold_tiles = [h for h in sth["hexes"].values() if h["terrain"] == "gold"]
    assert len(gold_tiles) == 2
    assert sth["settings"]["harbor_master"] is True
    assert sth["settings"]["friendly_robber"] is True

    # Place P0 City + Settlement on two different ports -> 3 harbor points -> Harbor Master (+2 VP)
    port_verts = [v for v in sth["vertices"].values() if v.get("port")]
    sth["vertices"][port_verts[0]["id"]]["owner"] = 0
    sth["vertices"][port_verts[0]["id"]]["building"] = "city"
    sth["vertices"][port_verts[2]["id"]]["owner"] = 0
    sth["vertices"][port_verts[2]["id"]]["building"] = "settlement"
    eng._recalculate_awards_and_vp(sth)
    assert sth["players"][0]["harbor_points"] >= 3
    assert sth["harbor_master_owner"] == 0
    assert sth["players"][0]["has_harbor_master"] is True


def test_online_and_local_masking():
    eng = CatanEngine()
    # Online mode masks opponent resources & dev cards
    st_on = eng.create_initial_state(make_players(2), {"mode": "classic", "is_local": False})
    st_on["players"][1]["resources"]["wood"] = 3
    st_on["players"][1]["dev_cards"] = ["victory_point"]
    st_on["players"][1]["vp_cards"] = 1
    pub_for_p0 = eng.get_public_state(st_on, viewer_player_index=0)
    assert pub_for_p0["players"][1]["resource_count"] == 3
    assert pub_for_p0["players"][1]["resources"] == {}
    assert pub_for_p0["players"][1]["dev_cards"] == []
    assert pub_for_p0["players"][1]["vp_cards"] == 0
    assert "dev_deck" not in pub_for_p0

    # Local mode treats active current_player as viewer
    st_loc = eng.create_initial_state(make_players(2), {"mode": "classic", "is_local": True})
    st_loc["current_player"] = 1
    st_loc["players"][1]["dev_cards"] = ["knight"]
    pub_loc = eng.get_public_state(st_loc, viewer_player_index=0)
    assert pub_loc["players"][1]["dev_cards"] == ["knight"]


def test_room_service_catan_local_integration():
    test_db = "bgo_test.db"
    db.db_url = f"sqlite:///{test_db}"
    db.is_mysql = False
    db.create_tables()
    db.execute("DELETE FROM match_events")
    db.execute("DELETE FROM room_players")
    db.execute("DELETE FROM rooms")

    local_players = [
        {"name": "An", "color": "#EF4444"},
        {"name": "Bình", "color": "#38BDF8"},
        {"name": "Châu", "color": "#FACC15"},
    ]
    room, host, token = RoomService.create_room(
        "catan",
        "An",
        is_local=True,
        local_players=local_players,
        settings={"mode": "seafarers", "target_vp": 12},
    )
    assert room.game_type == "catan"
    assert room.game_state["mode"] == "seafarers"
    assert room.game_state["settings"]["target_vp"] == 12

    eng = CatanEngine()
    vid = valid_setup_vertex(eng, room.game_state)
    room, _ = RoomService.process_action(room.code, token, {"type": "place_settlement", "vertex_id": vid})
    assert room.game_state["phase"] == "setup_road"

    restarted = RoomService.restart_game(room.code, token)
    assert restarted.status == "playing"
    assert restarted.game_state["phase"] == "setup_settlement"
