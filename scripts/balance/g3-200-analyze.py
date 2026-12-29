import collections
import gzip
import hashlib
import json
import math
import statistics
from pathlib import Path

ROOT = Path("collected")
OUTPUT = Path("g3-200-summary.json")
HEAD = "099996a14981ab4f6a9844f6feb821c193becec3"
POLICIES = ("exposed", "shelter")
GOALS = ("first-log", "wooden-pickaxe", "stone-tools", "first-cooked-food", "first-night", "first-iron", "bed")
LIMITS = {"first-log": 600, "wooden-pickaxe": 3000, "stone-tools": 4800, "first-cooked-food": 8400, "first-night": 9600, "first-iron": 18000}
MAX_JSON = 4_000_000
MAX_OPERATION_BYTES = 64_000_000


def read_json(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_JSON:
        raise ValueError("invalid JSON file")
    value = json.loads(path.read_bytes(), parse_constant=lambda _: (_ for _ in ()).throw(ValueError("non-finite number")))
    if not isinstance(value, dict):
        raise ValueError("expected object")
    return value


def verify_operations(path, expected):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_JSON:
        raise ValueError("invalid operations file")
    with gzip.open(path, "rb") as stream:
        data = stream.read(MAX_OPERATION_BYTES + 1)
    if len(data) > MAX_OPERATION_BYTES or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("invalid operations digest or size")


def result(status, seeds):
    return {"status": status, "count": len(seeds), "seeds": sorted(seeds)}


expected_names = {"g3-200-parity"} | {f"g3-200-seeds-{start}" for start in range(0, 200, 8)}
if {entry.name for entry in ROOT.iterdir()} != expected_names:
    raise ValueError("missing or unexpected artifacts")
for path in ROOT.rglob("*"):
    if path.is_symlink():
        raise ValueError("symlink in artifact")

parity = {}
for policy in POLICIES:
    group = ROOT / "g3-200-parity"
    off, on = [read_json(group / f"probe-{mode}/seeds/{policy}/0.json") for mode in ("off", "on")]
    for key in ("outputSha256", "operationsSha256", "trial"):
        if off[key] != on[key]:
            raise ValueError("observer parity mismatch")
    for mode, record in (("off", off), ("on", on)):
        verify_operations(group / f"probe-{mode}/seeds/{policy}/0.operations.json.gz", record["operationsSha256"])
    observation = on["trial"]["observation"]
    parity[policy] = {"output": on["outputSha256"], "operations": on["operationsSha256"], "origin": observation["shelterOrigin"]}

records = {}
diagnostics = {}
versions = set()
for start in range(0, 200, 8):
    group = ROOT / f"g3-200-seeds-{start}"
    campaign = read_json(group / "trial-output/campaign.json")
    if campaign["start"] != start or campaign["end"] != start + 8 or campaign["commit"] != HEAD:
        raise ValueError("invalid campaign identity or seed range")
    dependencies = campaign["dependencies"]
    versions.add((campaign["version"], dependencies["@nerima-games/mc-worldgen"], dependencies["@nerima-games/mc-sim"], campaign["nodeVersion"], campaign["platform"], campaign["arch"]))
    for seed in range(start, start + 8):
        for policy in POLICIES:
            key = (seed, policy)
            record = read_json(group / f"trial-output/seeds/{policy}/{seed}.json")
            diag = read_json(group / f"diagnostics/{policy}-{seed}.json")
            if (record["seed"], record["policy"]) != key or (diag["seed"], diag["policy"]) != key:
                raise ValueError("seed or policy mismatch")
            if record["code"]["commit"] != HEAD or record["trial"]["seed"] != seed or record["schemaVersion"] != 1:
                raise ValueError("invalid record identity")
            if not isinstance(diag["stages"], list) or not isinstance(diag["walks"], list):
                raise ValueError("invalid diagnostics")
            verify_operations(group / f"trial-output/seeds/{policy}/{seed}.operations.json.gz", record["operationsSha256"])
            records[key], diagnostics[key] = record, diag
if len(records) != 400 or len(versions) != 1:
    raise ValueError("invalid coverage or versions")

stats = {"goal": {}, "trial_status": {}, "night": {}, "symptoms": {}, "stage_reasons": {}, "walk_events": {}, "other": {}}
per_seed = []
walk_events = collections.Counter()
stage_reasons = collections.Counter()
timeout_seed_sets = collections.defaultdict(set)
stage_seed_sets = collections.defaultdict(set)
parity_mismatches = []
origin_mismatches = []
all_durations = collections.defaultdict(list)
goals = {goal: collections.defaultdict(list) for goal in GOALS}
night = {policy: collections.defaultdict(list) for policy in POLICIES}
trial_status = {policy: collections.defaultdict(list) for policy in POLICIES}
damage_seeds = []
damage_unknown = []

for seed in range(200):
    ex, sh = [records[(seed, policy)] for policy in POLICIES]
    de, ds = [diagnostics[(seed, policy)] for policy in POLICIES]
    oe, os = [r["trial"]["observation"] for r in (ex, sh)]
    if de["stages"] != ds["stages"] or de["walks"] != ds["walks"]:
        parity_mismatches.append(seed)
    if not oe["exposedOrigin"] or oe["exposedOrigin"] != os["shelterOrigin"]:
        origin_mismatches.append(seed)
    for policy, record in zip(POLICIES, (ex, sh)):
        status = record["trial"]["status"]
        if status not in ("measured", "dead", "timeout", "failed", "partial"):
            raise ValueError("invalid trial status")
        trial_status[policy][status].append(seed)
        duration = record["durationMs"]
        if isinstance(duration, bool) or not isinstance(duration, int) or duration < 0:
            raise ValueError("invalid duration")
        all_durations[policy].append(duration)
        death = record["trial"]["observation"][policy + "Death"]
        if death["status"] == "observed" and isinstance(death.get("value"), bool):
            if status == "dead" and not death["value"]:
                night[policy]["unobserved"].append(seed)
            else:
                night[policy]["dead" if death["value"] else "alive"].append(seed)
        else:
            night[policy]["unobserved"].append(seed)
    for goal in GOALS:
        values = [o["goals"][goal] for o in (oe, os)]
        if any(v["status"] != "observed" for v in values):
            goals[goal]["unobserved"].append(seed)
            continue
        ticks = [v["value"] for v in values]
        if any(isinstance(t, bool) or not isinstance(t, int) or t < 0 for t in ticks):
            raise ValueError("invalid goal tick")
        if goal == "bed":
            end = os["nightEndTick"]
            category = "unobserved" if end["status"] != "observed" else "pass" if max(ticks) <= end["value"] else "late"
        elif goal == "first-night":
            category = "pass" if min(ticks) >= LIMITS[goal] else "late"
        else:
            category = "pass" if max(ticks) <= LIMITS[goal] else "late"
        goals[goal][category].append(seed)
    damages = [o["damageBeforeDusk"] for o in (oe, os)]
    if any(d["status"] in ("observed", "partial") and d.get("value", 0) > 0 for d in damages):
        damage_seeds.append(seed)
    elif any(d["status"] != "observed" for d in damages):
        damage_unknown.append(seed)
    for stage in de["stages"]:
        key = (stage["stage"], stage["reason"], bool(stage.get("skipped", False)), stage.get("detail", ""))
        stage_reasons[key] += 1
        stage_seed_sets[key].add(seed)
    for walk in de["walks"]:
        outcome = walk["outcome"]
        reason = walk.get("timeoutReason", walk.get("reason", ""))
        walk_events[(outcome, reason, walk["stage"])] += 1
        if outcome == "TimedOut":
            timeout_seed_sets[reason].add(seed)
    iron_stage = [s for s in de["stages"] if s["stage"] == "smelt-iron"]
    iron_walks = [w for w in de["walks"] if w["stage"] == "smelt-iron"]
    per_seed.append({"seed": seed, "goals": {g: oe["goals"][g] for g in GOALS}, "iron_stages": iron_stage, "iron_walks": dict(collections.Counter(w["outcome"] for w in iron_walks)), "timeouts": dict(collections.Counter(w.get("timeoutReason", "unknown") for w in de["walks"] if w["outcome"] == "TimedOut")), "first_timeout": next((w for w in de["walks"] if w["outcome"] == "TimedOut"), None)})

stats["goal"] = {goal: {category: result(category, seeds) for category, seeds in cats.items()} for goal, cats in goals.items()}
stats["trial_status"] = {policy: {category: result(category, seeds) for category, seeds in cats.items()} for policy, cats in trial_status.items()}
stats["night"] = {policy: {category: result(category, seeds) for category, seeds in cats.items()} for policy, cats in night.items()}
stats["symptoms"]["walk_timeout"] = {reason: result(reason, seeds) for reason, seeds in timeout_seed_sets.items()}
stats["symptoms"]["hostile_damage_before_dusk"] = result("damage observed", damage_seeds)
stats["symptoms"]["hostile_damage_unknown"] = result("unobserved", damage_unknown)
stats["stage_reasons"] = [{"stage": s, "reason": r, "skipped": skip, "detail": detail, "count": count, "seed_count": len(stage_seed_sets[(s, r, skip, detail)]), "seeds": sorted(stage_seed_sets[(s, r, skip, detail)])} for (s, r, skip, detail), count in sorted(stage_reasons.items())]
stats["walk_events"] = [{"outcome": o, "reason": r, "stage": s, "count": count} for (o, r, s), count in sorted(walk_events.items())]
stats["other"] = {"diagnostic_policy_mismatches": parity_mismatches, "dusk_origin_mismatches": origin_mismatches, "durations_ms": {p: {"min": min(v), "median": statistics.median(v), "max": max(v)} for p, v in all_durations.items()}}

report = {"head": HEAD, "identity": list(next(iter(versions))), "parity": parity, "record_count": len(records), "stats": stats, "per_seed": per_seed}
OUTPUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
print("validated", len(records), "records; parity", len(parity), "policies; output", OUTPUT)
