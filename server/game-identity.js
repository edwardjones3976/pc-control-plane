// game-identity.js — resolve whether a process is actually a game.
// Pure identity evidence only; owner verdicts outrank heuristics.
export const GAME_MODE_RATIONALE = Object.freeze({
  id: "competitive-prior",
  headline: "A game is soft-real-time work: it has a per-frame deadline, and a missed frame cannot be made up.",
  points: Object.freeze([
    "Per-frame deadline (16.7 ms @60Hz, 8.3 ms @120Hz) — lateness is visible, not amortizable.",
    "Stutter comes from VARIANCE: core parking and lazy clock ramps miss the budget exactly when load spikes.",
    "Input-to-photon latency is the product being bought in a competitive title.",
    "Asymmetric loss: too much power costs a few recoverable degrees; too little costs an unrecoverable round.",
    "The downside is already bounded by the thermal hierarchy, the gaming CPU line and the learned guardrail — all of which outrank this prior."
  ]),
  // What the learner is allowed to conclude, and what it is not.
  learnerScope: "Find the exceptions (heat, lull, light titles). Do not re-derive whether gaming wants Competitive."
});

// ---------------------------------------------------------------------------
// Provenance: where games live on disk.
// ---------------------------------------------------------------------------
// Matched against the normalized (lowercased, backslash) exe path. These are
// install ROOTS, so a match means "this binary was installed by a game store",
// which no browser, editor, or agent runtime ever satisfies.
export const GAME_ROOTS = Object.freeze([
  { id: "steam", label: "Steam", parts: ["\\steamapps\\common\\"] },
  { id: "epic", label: "Epic Games", parts: ["\\epic games\\"] },
  { id: "riot", label: "Riot Games", parts: ["\\riot games\\"] },
  { id: "ea", label: "EA", parts: ["\\ea games\\", "\\electronic arts\\", "\\ea desktop\\games\\"] },
  { id: "ubisoft", label: "Ubisoft", parts: ["\\ubisoft\\ubisoft game launcher\\games\\", "\\ubisoft games\\"] },
  { id: "battlenet", label: "Battle.net", parts: ["\\battle.net\\games\\", "\\world of warcraft\\", "\\overwatch\\", "\\diablo iv\\", "\\hearthstone\\"] },
  { id: "xbox", label: "Xbox / Game Pass", parts: ["\\xboxgames\\", "\\modifiablewindowsapps\\"] },
  { id: "gog", label: "GOG", parts: ["\\gog galaxy\\games\\", "\\gog games\\"] },
  { id: "rockstar", label: "Rockstar", parts: ["\\rockstar games\\"] }
]);

// Path segments that VETO a
// store-root match. Found by live verification, not by reasoning: the owner develops an
// Unreal title, and `C:\Program Files\Epic Games\UE_5.8\...\UnrealEditor.exe` sits under
// the Epic root, so UnrealEditor and ShaderCompileWorker were both being confirmed as
// games at 0.75. Game ENGINES and their build workers are heavy creative/compute work —
// they belong in 100% Performance or Agentic, and holding Competitive through a shader
// compile would be exactly the wrong call. A store root means "a game store put this
// here"; these segments mean "and what it put here is a tool, not a game".
export const NON_GAME_PATH_PARTS = Object.freeze([
  "\\ue_", "\\unreal engine\\", "\\engine\\binaries\\", "\\engine\\build\\",
  "\\epic games\\launcher\\", "\\epic online services\\", "\\gameinputredist\\",
  "\\unity\\hub\\", "\\unity\\editor\\", "\\godot\\", "\\cryengine\\",
  "\\_commonredist\\", "\\directxredist\\", "\\steamworks shared\\", "\\steamvr\\"
]);

// Living under a game root is NOT sufficient on its own: the store's own client,
// its web helpers, and each game's crash/anti-cheat/telemetry satellites live
// there too. None of them is the thing rendering frames, and treating a launcher
// as "the game" is how a booster ends up holding Ultra on a storefront window.
export const NON_GAME_EXE_NAMES = Object.freeze([
  "steam", "steamwebhelper", "steamservice", "steamerrorreporter", "gameoverlayui",
  "epicgameslauncher", "epicwebhelper", "epiconlineservicesuserhelper", "eosoverlayrenderer",
  "riotclientservices", "riotclientux", "riotclientuxrender", "riotclientcrashhandler",
  "eadesktop", "ealauncher", "eabackgroundservice", "origin", "originwebhelperservice",
  "upc", "uplaywebcore", "ubisoftgamelauncher", "ubisoftconnect",
  "battle.net", "battle.net helper", "agent", "blizzarderror",
  "galaxyclient", "galaxyclienthelper", "gogglaxycommunication",
  "rockstarservice", "rockstarerrorhandler", "launcherpatcher",
  "unrealcefsubprocess", "cefsubprocess", "qtwebengineprocess", "msedgewebview2", "webview2",
  "crashreportclient", "crashreportclienteditor", "crashpad_handler",
  "easyanticheat", "easyanticheat_eos", "eac_launcher", "beservice", "bedaisy",
  "marvelrivals_launcher",
  // Game-development toolchains. These render 3D, live under store roots, and pin the
  // GPU exactly like a game does — and are precisely NOT one. Building a game is
  // throughput work with no frame deadline; a shader compile finishing 200ms later
  // costs nothing, so it must never take the gaming path.
  "unrealeditor", "unrealeditor-cmd", "unrealeditor-win64-debuggame", "shadercompileworker",
  "unrealbuildtool", "unrealheadertool", "unrealpak", "unrealinsights", "unrealfrontend",
  "unrealversionselector", "livecodingconsole", "epicgamesbootstrapper",
  "unity", "unityhub", "unitycrashhandler64", "unityshadercompiler", "godot", "godot_console"
]);

// Anti-cheat / online-game runtimes. Their PRESENCE says "a protected online game
// is live on this machine" even when nothing else has resolved yet. Cheap (a name
// scan) and highly specific — nothing else on a desktop runs these. Short tokens
// are matched exactly, never as substrings, so "vgc" cannot match "avgcore".
export const ANTI_CHEAT_EXACT = Object.freeze(["vgc", "vgk", "eac", "beservice", "bedaisy"]);
export const ANTI_CHEAT_PARTS = Object.freeze([
  "easyanticheat", "battleye", "vanguard", "faceitclient", "esea", "ricochet"
]);

export function normalizeName(value) {
  return String(value || "").trim().toLowerCase().replace(/\.exe$/, "");
}

export function normalizePath(value) {
  return String(value || "").trim().replace(/\//g, "\\").toLowerCase();
}

// Stable identity for a title. Path-keyed when we have a path (two different
// games can share an exe name — "Launcher.exe", "Game.exe", "*-Win64-Shipping.exe"
// are all common), name-keyed only as a last resort.
export function gameKeyFor({ path = null, name = null } = {}) {
  const p = normalizePath(path);
  if (p) return `path:${p}`;
  const n = normalizeName(name);
  return n ? `name:${n}` : null;
}

// A readable title from an install path: the folder directly under the store root
// is the publisher's own name for the game far more often than the exe is.
//   ...\steamapps\common\MarvelRivals\MarvelGame\...\Marvel-Win64-Shipping.exe
//                        ^^^^^^^^^^^^ -> "MarvelRivals"
export function titleFromPath(rawPath, fallbackName = null) {
  const raw = String(rawPath || "").replace(/\//g, "\\");
  const lower = raw.toLowerCase();
  for (const root of GAME_ROOTS) {
    for (const part of root.parts) {
      const at = lower.indexOf(part);
      if (at >= 0) {
        const rest = raw.slice(at + part.length);
        const folder = rest.split("\\").filter(Boolean)[0];
        if (folder && !/\.exe$/i.test(folder)) return folder;
      }
    }
  }
  return fallbackName ? String(fallbackName) : null;
}

// Does this path sit inside an engine/toolchain/redist folder that a game store
// happens to own? If so, no store root may claim it.
export function isNonGamePath(rawPath) {
  const p = normalizePath(rawPath);
  if (!p) return false;
  return NON_GAME_PATH_PARTS.some((part) => p.includes(part));
}

// Which store root (if any) a path belongs to.
export function rootForPath(rawPath) {
  const p = normalizePath(rawPath);
  if (!p || isNonGamePath(p)) return null;
  for (const root of GAME_ROOTS) {
    if (root.parts.some((part) => p.includes(part))) return root;
  }
  return null;
}

export function isNonGameExe(name) {
  return NON_GAME_EXE_NAMES.includes(normalizeName(name));
}

export function isAntiCheatProcess(name) {
  const n = normalizeName(name);
  if (!n) return false;
  return ANTI_CHEAT_EXACT.includes(n) || ANTI_CHEAT_PARTS.some((part) => n.includes(part));
}

// Anti-cheat processes seen in a process table.
export function antiCheatPresence(processes = []) {
  const list = Array.isArray(processes) ? processes : [];
  const hits = list.filter((process) => isAntiCheatProcess(process?.name)).map((process) => normalizeName(process.name));
  return { present: hits.length > 0, names: [...new Set(hits)] };
}

// ---------------------------------------------------------------------------
// Evidence weights. A verdict is the strongest single piece of evidence plus a
// small corroboration bonus — NOT a naive sum, which would let three weak hints
// outvote one authoritative one.
// ---------------------------------------------------------------------------
export const GAME_EVIDENCE_WEIGHTS = Object.freeze({
  userConfirmed: 1,      // the owner said so. Decisive, both directions.
  libraryTitle: 0.85,    // exe is in the scanned local game library
  gameConfigStore: 0.8,  // Windows' own Game Bar classified this exe as a game
  launcherPath: 0.75,    // installed under a known store root
  antiCheat: 0.45,       // EAC/BattlEye/Vanguard live on the machine
  engine3d: 0.4,         // this PID is measurably driving the GPU 3D engine
  fullscreenGpu: 0.25    // the legacy heuristic, demoted to a nudge
});

export const GAME_CONFIRMED_AT = 0.7;  // >= this is a game we act on
export const GAME_LIKELY_AT = 0.4;     // >= this is a candidate, below is not a game

// Exact identity lookup: by key, then by normalized path.
export function matchLibraryEntry(library, { key = null, path: exePath = null } = {}) {
  const titles = library?.titles;
  if (!titles || typeof titles !== "object") return null;
  if (key && titles[key]) return titles[key];
  const p = normalizePath(exePath);
  if (p && titles[`path:${p}`]) return titles[`path:${p}`];
  return null;
}

// Prefix lookup against scanned install directories. Longest match wins so a
// nested title inside a broader root resolves to the more specific one.
export function matchInstallDir(library, exePath) {
  const p = normalizePath(exePath);
  const dirs = Array.isArray(library?.installDirs) ? library.installDirs : [];
  if (!p || dirs.length === 0) return null;
  let best = null;
  for (const entry of dirs) {
    const dir = normalizePath(entry?.dir);
    if (!dir) continue;
    const prefix = dir.endsWith("\\") ? dir : `${dir}\\`;
    if (p.startsWith(prefix) && (!best || prefix.length > best._len)) {
      best = { ...entry, dir, _len: prefix.length };
    }
  }
  return best;
}

// Windows' Game Bar mostly records a bare game FOLDER NAME rather than a full
// path. Match those as an exact path SEGMENT: a prefix test can never hit them,
// and a substring test would match far too eagerly.
export function matchGameConfigStoreDir(library, exePath) {
  const known = Array.isArray(library?.gameConfigStoreDirs) ? library.gameConfigStoreDirs : [];
  const p = normalizePath(exePath);
  if (!p || known.length === 0) return null;
  const segments = new Set(p.split("\\").filter(Boolean));
  return known.find((dir) => segments.has(String(dir || "").toLowerCase())) || null;
}

export function matchGameConfigStoreExeName(library, processName) {
  const n = normalizeName(processName);
  const known = Array.isArray(library?.gameConfigStorePaths) ? library.gameConfigStorePaths : [];
  if (!n || known.length === 0 || isNonGameExe(n)) return null;
  return known.find((exePath) => {
    const p = normalizePath(exePath);
    const exe = normalizeName(p.split("\\").filter(Boolean).pop() || "");
    return exe && exe === n;
  }) || null;
}

// The verdict. `library` is the index from game-library.js (may be null — every
// signal degrades independently, and the legacy heuristic still works alone).
export function classifyGameCandidate({
  process = null,
  foreground = null,
  processes = [],
  library = null,
  gpuUtil = 0,
  fullscreen = false,
  borderlessFullscreen = false,
  gpu3dPctByPid = null,
  computeApp = false
} = {}) {
  const name = normalizeName(process?.name);
  const capturedPath = process?.path || (foreground && Number(foreground.pid) === Number(process?.pid) ? foreground.path : null);
  const inferredPath = capturedPath ? null : matchGameConfigStoreExeName(library, name);
  const rawPath = capturedPath || inferredPath;
  const path = normalizePath(rawPath);
  const key = gameKeyFor({ path: rawPath, name });
  const evidence = [];
  const none = {
    isGame: false, likely: false, confidence: 0, key, name: name || null, path: rawPath || null,
    title: null, source: null, evidence, userVerdict: null, rationale: GAME_MODE_RATIONALE
  };
  if (!name) return none;

  // A store client, web helper, crash handler or anti-cheat shim is never "the
  // game", even though it lives in the game's own folder.
  if (isNonGameExe(name)) {
    evidence.push({ id: "non-game-exe", weight: 0, detail: `${name} is a launcher, engine, or helper process — not a game binary.` });
    return { ...none, evidence };
  }
  // An unrecognized binary inside an engine/toolchain folder is toolchain work too.
  if (isNonGamePath(path)) {
    evidence.push({ id: "non-game-path", weight: 0, detail: "Runs from a game-engine / toolchain directory, not a game install." });
    return { ...none, evidence };
  }

  const entry = matchLibraryEntry(library, { key, path });
  // A title installed OUTSIDE the standard store roots (Epic and EA both let you
  // pick any drive) has no GAME_ROOTS match, but the scanner recorded its install
  // directory — so a prefix match still identifies it.
  const installDir = matchInstallDir(library, path);

  // 1) The owner's own verdict outranks every heuristic, in BOTH directions.
  //    (Same principle as the Overdrive correction: the human is never overruled
  //    by the machine's opinion of the human.)
  if (entry?.userVerdict === "not-game") {
    evidence.push({ id: "user-verdict", weight: 0, detail: "You marked this as not a game." });
    return { ...none, evidence, userVerdict: "not-game", title: entry.title || null };
  }
  if (entry?.userVerdict === "game") {
    evidence.push({ id: "user-verdict", weight: GAME_EVIDENCE_WEIGHTS.userConfirmed, detail: "You marked this as a game." });
  }

  // The name a human would recognize, resolved once and reused in every message:
  // the store index first, then the install folder, then the bare exe. An exe name
  // like "Marvel-Win64-Shipping" is exactly what this layer exists to stop showing.
  const displayTitle = entry?.title || installDir?.title || titleFromPath(rawPath, null) || name;

  // 2) Known local title (scanned from Steam/Epic/EA/Xbox manifests).
  if (entry && entry.source && entry.source !== "user") {
    evidence.push({
      id: "library-title",
      weight: GAME_EVIDENCE_WEIGHTS.libraryTitle,
      detail: `${displayTitle} is a known installed title (${entry.sourceLabel || entry.source}).`
    });
  }

  // 3) Windows' own Game Bar classification, by exact exe path or by the game
  //    folder name Game Bar recorded (it usually stores a bare folder name rather
  //    than a full path, so that half of its list is matched as a path SEGMENT).
  const gcsFolder = matchGameConfigStoreDir(library, path);
  if (entry?.gameConfigStore || (path && library?.gameConfigStorePaths?.includes(path))) {
    evidence.push({
      id: "gameconfigstore",
      weight: GAME_EVIDENCE_WEIGHTS.gameConfigStore,
      detail: inferredPath
        ? "Windows Game Bar has a matching game executable registered; live process path was unavailable."
        : "Windows Game Bar has this exe registered as a game."
    });
  } else if (gcsFolder) {
    evidence.push({
      id: "gameconfigstore",
      weight: GAME_EVIDENCE_WEIGHTS.gameConfigStore,
      detail: `Windows Game Bar knows "${gcsFolder}" as a game folder.`
    });
  }

  // 4) Install-path provenance — the cheap, immediate, high-precision signal.
  const root = rootForPath(path);
  if (root) {
    evidence.push({
      id: "launcher-path",
      weight: GAME_EVIDENCE_WEIGHTS.launcherPath,
      detail: `Installed under ${root.label} (${root.parts.find((part) => path.includes(part))}).`
    });
  } else if (installDir) {
    evidence.push({
      id: "launcher-path",
      weight: GAME_EVIDENCE_WEIGHTS.launcherPath,
      detail: `Installed in a known game directory (${installDir.title || installDir.dir}).`
    });
  }

  // 5) Anti-cheat live on the machine. Corroboration only: it says a protected
  //    game is running, not that THIS process is it.
  const ac = antiCheatPresence(processes);
  if (ac.present) {
    evidence.push({
      id: "anti-cheat",
      weight: GAME_EVIDENCE_WEIGHTS.antiCheat,
      detail: `Anti-cheat runtime active (${ac.names.join(", ")}).`
    });
  }

  // 6) Measured 3D-engine work by THIS pid. The one signal that separates
  //    rendering from video decode; sampled on demand only (it costs ~1.1s).
  const pid = Number(process?.pid);
  const engine3d = gpu3dPctByPid && Number.isFinite(pid) ? Number(gpu3dPctByPid[pid]) : null;
  if (Number.isFinite(engine3d) && engine3d >= 10) {
    evidence.push({
      id: "engine-3d",
      weight: GAME_EVIDENCE_WEIGHTS.engine3d,
      detail: `Driving the GPU 3D engine at ${Math.round(engine3d)}% (not video decode).`
    });
  }

  // 7) The legacy heuristic, kept so an unindexed game (portable install, an
  //    emulator, a fresh store) is still noticed — but no longer decisive.
  if (!computeApp && (fullscreen || borderlessFullscreen || Number(gpuUtil) >= 25)) {
    evidence.push({
      id: "fullscreen-gpu",
      weight: GAME_EVIDENCE_WEIGHTS.fullscreenGpu,
      detail: `Fullscreen/GPU-driven foreground workload (GPU ${Math.round(Number(gpuUtil) || 0)}%).`
    });
  }

  // Strongest signal wins; corroboration adds a bounded bonus. This is why two
  // weak hints can reach "likely" but never "confirmed" on their own.
  const weights = evidence.map((item) => item.weight).filter((w) => w > 0);
  if (weights.length === 0) return { ...none, evidence, title: entry?.title || null };
  const strongest = Math.max(...weights);
  const corroboration = Math.min(0.15, 0.05 * (weights.length - 1));
  const confidence = Math.min(1, Number((strongest + corroboration).toFixed(3)));
  const strongestEvidence = evidence.find((item) => item.weight === strongest) || null;

  return {
    isGame: confidence >= GAME_CONFIRMED_AT,
    likely: confidence >= GAME_LIKELY_AT,
    confidence,
    key,
    name,
    path: rawPath || null,
    pathInferred: Boolean(inferredPath),
    title: displayTitle,
    source: strongestEvidence?.id || null,
    reason: strongestEvidence?.detail || null,
    evidence,
    userVerdict: entry?.userVerdict || null,
    antiCheat: ac.names,
    engine3dPct: Number.isFinite(engine3d) ? engine3d : null,
    // Carried so the Why engine and every learned sample keep the reasoning
    // attached to the decision rather than restating it downstream.
    rationale: GAME_MODE_RATIONALE
  };
}

// Should the 1.1s per-process 3D-engine probe run this tick? Only when it would
// actually change the answer: the cheap signals were inconclusive AND the legacy
// heuristic would have fired. That is exactly the fullscreen-video case, and it
// is the only case worth paying a second of PowerShell for.
export function shouldProbe3dEngine(verdict, { fullscreen = false, gpuUtil = 0 } = {}) {
  if (!verdict) return false;
  if (verdict.userVerdict) return false;             // the owner already decided
  if (verdict.confidence >= GAME_CONFIRMED_AT) return false; // already certain
  const heuristicWouldFire = Boolean(fullscreen) || Number(gpuUtil) >= 25;
  return heuristicWouldFire && verdict.confidence < GAME_CONFIRMED_AT;
}
// 