# GateCraft (Lite) — Digital Logic Simulator

An interactive fixed-grid digital logic simulator built using **pure Vanilla HTML5, CSS3, SVG, and ES6+ JavaScript** with zero graph or canvas libraries. GateCraft lets users place, snap, wire, and simulate `AND`, `OR`, `NOT`, `XOR`, `NOR`, `Toggle Input`, `Clock Pulse`, and `LED Output` components using a **double-buffered tick evaluation loop** that safely runs stateful feedback circuits like a 2-gate NOR SR-Latch and 3-gate Ring Oscillator without stack overflows.

- **Repository:** https://github.com/gowriharshitha9/gatecraft-lite
- **Live Demo:** [https://gatecraft-lite-six.vercel.app]

---

## Preview & Demo

- **Screen Recording:** [Watch Demo Video](https://drive.google.com/file/d/1eQL1NvZ6_L7JZXVA3zRxoZOpTjfZvf0H/view?usp=sharing)

---

## Core Capabilities

- **Fixed 24px Snap-Grid Workspace (`SVG + DOM`):** Renders draggable logic nodes over a `1248 × 720` fixed grid with smooth cubic Bézier SVG wires (`#wireLayer`) that glow emerald on `HIGH (1)` and delete cleanly on click.
- **Double-Buffered Discrete Tick Engine (`stepSimulation`):** Evaluates all gates strictly against the previous tick's committed pin buffer (`state.pinValues`) before committing `nextOutputs` simultaneously, supporting Play, Pause, Single-Step, and selectable tick speeds (`2 Hz` to `33 Hz`).
- **Live Logic Analyzer (`#timingCanvas`):** Plots real-time square-wave transitions for `INPUT`, `CLOCK`, and `OUTPUT` nodes across ticks.
- **Presets & JSON Persistence:** Includes one-click **SR-Latch**, **Half Adder**, and **Ring Oscillator** presets, automatic `localStorage` saving, and `.json` file export/import.

---

## Circuit JSON Schema

```json
{
  "version": 1,
  "app": "GateCraft-Lite",
  "nextIdCounter": 7,
  "gates": [
    { "numericId": 1, "type": "INPUT", "x": 96, "y": 120, "manualState": 0 },
    { "numericId": 3, "type": "NOR", "x": 360, "y": 144, "manualState": 0 }
  ],
  "wires": [
    { "fromGateNumericId": 1, "toGateNumericId": 3, "toInputIndex": 0 }
  ]
}
```

---

## Hackathon README Questions

### Question 01
> Open your stepSimulation function and walk me through two ticks of an SR-Latch using your actual variables. What would break in your code if you updated the wire values directly instead of using a second buffer?

#### 1. Two-Tick Walkthrough of the Cross-Coupled NOR SR-Latch (`stepSimulation`)
In `loadSrLatchPreset()`, Gate `g_1` (`R = 0`) and Gate `g_2` (`S = 1`) feed two cross-coupled `NOR` gates (`g_3` outputs `Q` and `g_4` outputs `!Q`), where `g_3`'s output wires into `g_4`'s `in_0` and `g_4`'s output wires into `g_3`'s `in_1`:

- **Before Tick 1 (`state.pinValues` committed buffer):**
  `g_3_in_0 = 0` (`R`), `g_3_in_1 = 0` (initial `!Q`), `g_4_in_0 = 0` (initial `Q`), `g_4_in_1 = 1` (`S`).
- **Tick 1 (`stepSimulation()`):**
  - **Phase 1 (Read from `state.pinValues` into `nextOutputs`):**
    - `g_3` (`NOR`) reads `[0, 0]` → `evaluateGateLogic` computes `!(0 || 0) = 1` → `nextOutputs.set("g_3", 1)`.
    - `g_4` (`NOR`) reads `[0, 1]` → `evaluateGateLogic` computes `!(0 || 1) = 0` → `nextOutputs.set("g_4", 0)`.
  - **Phase 2 (Commit `nextOutputs` into `nextPinValues` & `state.wires`):**
    - `g_3` drives `Q = 1` into `g_4_in_0`; `g_4` drives `!Q = 0` into `g_3_in_1`.
    - `state.pinValues` is replaced atomically (`state.pinValues = nextPinValues`), so `Q = 1` and `!Q = 0`.
- **Tick 2 (`stepSimulation()` — user releases `S` to `0` so `R = 0, S = 0` Hold State):**
  - **Phase 1 (Read from `state.pinValues` into `nextOutputs`):**
    - `g_3` (`NOR`) reads `g_3_in_0 = 0` (`R`) and `g_3_in_1 = 0` (`!Q` from Tick 1) → `nextOutputs.set("g_3", 1)`.
    - `g_4` (`NOR`) reads `g_4_in_0 = 1` (`Q` from Tick 1) and `g_4_in_1 = 0` (`S`) → `nextOutputs.set("g_4", 0)`.
  - **Phase 2 (Commit):** `Q` stays latched at `1` and `!Q` stays `0` stably across subsequent ticks.

#### 2. What Would Break Without the Second Buffer (`nextOutputs` / `nextPinValues`)
If `stepSimulation()` mutated `state.pinValues` and `wire.value` directly inside the first `for (const gate of state.gates.values())` loop instead of writing to `nextOutputs` first:
- **Order-Dependent Race Conditions:** Whichever gate (`g_3` or `g_4`) appeared earlier in `state.gates` would overwrite its feedback wire mid-tick, causing the second gate in the loop to evaluate against a **same-tick** value while the first gate evaluated against a **previous-tick** value.
- **Broken Synchronous Timing:** When `S` and `R` switch simultaneously, single-buffer in-place updates produce false glitches or inverted latch states depending on gate insertion order rather than simultaneous clock-step propagation.

```javascript
function stepSimulation() {
  state.tickCount += 1;
  const nextOutputs = new Map();

  // PHASE 1: Evaluate all gates purely from the previous tick's committed pin buffer
  for (const gate of state.gates.values()) {
    const inputs = gate.inputPinIds.map((pinId) => state.pinValues.get(pinId) ?? 0);
    const result = evaluateGateLogic(gate, inputs, state.tickCount);
    nextOutputs.set(gate.id, result);
  }

  // PHASE 2: Commit next buffer to gate outputs, output pins, wires, and input pins
  const nextPinValues = new Map();
  // ... commits all outputs and wires together before replacing state.pinValues
}
```

### Question 02
> When I delete a gate that has 3 wires attached, show me everything you clean up in your state and on the screen. Also, after I import a saved JSON file and place a new gate, how do you stop its ID from clashing with the imported ones?

#### 1. Full State & DOM/SVG Cleanup When Deleting a Gate (`deleteGate(gateId)`)
When `deleteGate(gateId)` runs on a gate with 3 attached wires (e.g., 2 incoming wires and 1 outgoing wire), it cleans up every state map and DOM/SVG element so no dangling references remain:
1. **Pending Wire Check:** If `state.pendingSourcePin?.gateId === gateId`, calls `cancelPendingWire()` to clear the amber preview path.
2. **All 3 Attached Wires (`state.wires`, `state.pinValues`, and `<svg>`):** Scans `state.wires` for any wire where `wire.fromGateId === gateId || wire.toGateId === gateId` and calls `deleteWire(wireId, false)` for each one—resetting downstream input pins in `state.pinValues` to `0`, deleting the wire from `state.wires`, and removing its `<path id="w_...">` element from `#wiresGroup`.
3. **Gate Pins & Timing Series (`state.pinValues` & `state.waveformHistory`):** Deletes every `inPinId` and `outputPinId` belonging to that gate from `state.pinValues` and deletes `gateId` from `state.waveformHistory`.
4. **Gate Node (`state.gates` & `#nodesLayer`):** Deletes `gateId` from `state.gates`, removes `<div id="g_...">` from `#nodesLayer`, redraws the timing diagram, and saves the updated graph to `localStorage`:

```javascript
function deleteGate(gateId) {
  const gate = state.gates.get(gateId);
  if (!gate) return;

  if (state.pendingSourcePin && state.pendingSourcePin.gateId === gateId) {
    cancelPendingWire();
  }

  // 1. Find and remove all attached wires (both incoming and outgoing)
  const attachedWireIds = [];
  for (const [wireId, wire] of state.wires.entries()) {
    if (wire.fromGateId === gateId || wire.toGateId === gateId) {
      attachedWireIds.push(wireId);
    }
  }
  for (const wireId of attachedWireIds) {
    deleteWire(wireId, false);
  }

  // 2. Clean up pin state entries and waveform history
  for (const inPinId of gate.inputPinIds) {
    state.pinValues.delete(inPinId);
  }
  if (gate.outputPinId) {
    state.pinValues.delete(gate.outputPinId);
  }
  state.waveformHistory.delete(gateId);

  // 3. Remove gate from state map and DOM
  state.gates.delete(gateId);
  const nodeEl = document.getElementById(gateId);
  if (nodeEl) nodeEl.remove();

  updateVisualStates();
  renderTimingDiagram();
  saveCircuitToLocalStorage();
}
```

#### 2. Preventing ID Collisions After JSON Import (`loadCircuitData`)
Every gate (`g_${numericId}`) and wire (`w_${numericId}`) gets its numeric ID from `state.nextIdCounter` via `allocateNumericId()`. Inside `loadCircuitData(payload)`, as each imported gate is recreated, `maxImportedId` tracks the largest `g.numericId` in the JSON file (and `createGate` also advances `state.nextIdCounter` whenever `numericId >= state.nextIdCounter`). After rebuilding all imported gates and wires, `loadCircuitData` enforces:

```javascript
state.nextIdCounter = Math.max(state.nextIdCounter, maxImportedId + 1);
```

This ensures the next component or wire placed by the user receives a strictly higher integer ID than every imported node and wire, avoiding any `g_#` or `w_#` key collision in `state.gates`, `state.wires`, or the DOM.

---

## Project Structure

```text
gatecraft-lite/
├── index.html
├── style.css
├── script.js
└── README.md
```

## Local Setup

1. Clone the repository:
   ```bash
   git clone [https://github.com/gowriharshitha9/gatecraft-lite.git](https://github.com/gowriharshitha9/gatecraft-lite.git)
   ```
2. Open `index.html` in any modern browser or serve via VS Code Live Server. No build step or external dependencies are required.
