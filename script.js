/* =========================================================
   GateCraft (Lite) — Digital Logic Simulator
   Double-Buffered Tick Engine | SVG Bezier Wiring | JSON I/O
   ========================================================= */

(() => {
  "use strict";

  const GRID_SIZE = 24;
  const BOARD_WIDTH = 1248;
  const BOARD_HEIGHT = 720;
  const NODE_WIDTH = 120;
  const NODE_HEIGHT = 72;
  const STORAGE_KEY = "gatecraft_lite_circuit_v1";
  const MAX_WAVEFORM_SAMPLES = 90;

  // Component Port Definitions
  const COMPONENT_SPECS = {
    INPUT: { label: "INPUT", inputs: 0, outputs: 1 },
    CLOCK: { label: "CLOCK", inputs: 0, outputs: 1 },
    OUTPUT: { label: "LED", inputs: 1, outputs: 0 },
    AND: { label: "AND", inputs: 2, outputs: 1 },
    OR: { label: "OR", inputs: 2, outputs: 1 },
    NOT: { label: "NOT", inputs: 1, outputs: 1 },
    XOR: { label: "XOR", inputs: 2, outputs: 1 },
    NOR: { label: "NOR", inputs: 2, outputs: 1 }
  };

  // DOM References
  const dom = {
    playPauseBtn: document.getElementById("playPauseBtn"),
    stepTickBtn: document.getElementById("stepTickBtn"),
    tickSpeedSelect: document.getElementById("tickSpeedSelect"),
    tickCounter: document.getElementById("tickCounter"),

    presetSrLatchBtn: document.getElementById("presetSrLatchBtn"),
    presetHalfAdderBtn: document.getElementById("presetHalfAdderBtn"),
    presetOscillatorBtn: document.getElementById("presetOscillatorBtn"),
    exportJsonBtn: document.getElementById("exportJsonBtn"),
    importJsonBtn: document.getElementById("importJsonBtn"),
    importFileInput: document.getElementById("importFileInput"),
    clearBoardBtn: document.getElementById("clearBoardBtn"),

    componentBtns: document.querySelectorAll(".component-btn"),
    circuitBoard: document.getElementById("circuitBoard"),
    wireLayer: document.getElementById("wireLayer"),
    wiresGroup: document.getElementById("wiresGroup"),
    pendingWirePath: document.getElementById("pendingWirePath"),
    nodesLayer: document.getElementById("nodesLayer"),
    statusBanner: document.getElementById("statusBanner"),
    timingCanvas: document.getElementById("timingCanvas")
  };

  // Circuit & Simulation State
  const state = {
    gates: new Map(), // gateId -> { id, numericId, type, x, y, manualState, outputValue, inputPinIds, outputPinId }
    wires: new Map(), // wireId -> { id, numericId, fromGateId, fromPinId, toGateId, toPinId, value }
    pinValues: new Map(), // pinId -> 0 | 1 (committed buffer for current tick)
    nextIdCounter: 1,

    // Simulation Loop Controls
    isRunning: true,
    tickCount: 0,
    tickIntervalMs: 200,
    simTimerId: null,

    // Wiring & Dragging Interaction State
    pendingSourcePin: null, // { gateId, pinId }
    draggingGate: null, // { gateId, offsetX, offsetY }

    // Live Timing Diagram History: gateId -> Array<0|1>
    waveformHistory: new Map()
  };

  /* =========================================================
     1. Boolean Gate Evaluation & Double-Buffered Tick Engine
     ========================================================= */

  function evaluateGateLogic(gate, inputs, tickNumber) {
    switch (gate.type) {
      case "INPUT":
        return gate.manualState ? 1 : 0;
      case "CLOCK":
        return Math.floor(tickNumber / 3) % 2 === 0 ? 1 : 0;
      case "OUTPUT":
        return inputs[0] ? 1 : 0;
      case "AND":
        return inputs[0] && inputs[1] ? 1 : 0;
      case "OR":
        return inputs[0] || inputs[1] ? 1 : 0;
      case "NOT":
        return inputs[0] ? 0 : 1;
      case "XOR":
        return (inputs[0] ^ inputs[1]) ? 1 : 0;
      case "NOR":
        return !(inputs[0] || inputs[1]) ? 1 : 0;
      default:
        return 0;
    }
  }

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

    for (const [gateId, outputVal] of nextOutputs.entries()) {
      const gate = state.gates.get(gateId);
      if (!gate) continue;
      gate.outputValue = outputVal;

      if (gate.outputPinId) {
        nextPinValues.set(gate.outputPinId, outputVal);
      }
    }

    // Reset all input pins to 0 before propagating driven wire values
    for (const gate of state.gates.values()) {
      for (const inPinId of gate.inputPinIds) {
        nextPinValues.set(inPinId, 0);
      }
    }

    // Propagate committed output values across every wire into destination input pins
    for (const wire of state.wires.values()) {
      const drivenVal = nextOutputs.get(wire.fromGateId) ?? 0;
      wire.value = drivenVal;
      const existingInVal = nextPinValues.get(wire.toPinId) ?? 0;
      nextPinValues.set(wire.toPinId, existingInVal | drivenVal);
    }

    state.pinValues = nextPinValues;

    recordWaveformSamples();
    updateVisualStates();
    renderTimingDiagram();
  }

  function startSimulationLoop() {
    stopSimulationLoop();
    state.isRunning = true;
    dom.playPauseBtn.textContent = "Pause";
    dom.playPauseBtn.classList.remove("paused");
    dom.playPauseBtn.setAttribute("aria-pressed", "true");
    setStatus("Simulation running");

    state.simTimerId = setInterval(stepSimulation, state.tickIntervalMs);
  }

  function stopSimulationLoop() {
    if (state.simTimerId !== null) {
      clearInterval(state.simTimerId);
      state.simTimerId = null;
    }
    state.isRunning = false;
    dom.playPauseBtn.textContent = "Play";
    dom.playPauseBtn.classList.add("paused");
    dom.playPauseBtn.setAttribute("aria-pressed", "false");
    setStatus("Simulation paused");
  }

  /* =========================================================
     2. Gate & Wire Graph Management (Creation, Drag, Deletion)
     ========================================================= */

  function allocateNumericId() {
    const id = state.nextIdCounter;
    state.nextIdCounter += 1;
    return id;
  }

  function snapToGrid(value) {
    return Math.round(value / GRID_SIZE) * GRID_SIZE;
  }

  function createGate(type, x = 144, y = 120, explicitId = null, manualState = 0) {
    const spec = COMPONENT_SPECS[type];
    if (!spec) return null;

    const numericId = explicitId !== null ? explicitId : allocateNumericId();
    if (numericId >= state.nextIdCounter) {
      state.nextIdCounter = numericId + 1;
    }

    const gateId = `g_${numericId}`;
    const inputPinIds = [];
    for (let i = 0; i < spec.inputs; i++) {
      const pinId = `${gateId}_in_${i}`;
      inputPinIds.push(pinId);
      state.pinValues.set(pinId, 0);
    }

    const outputPinId = spec.outputs > 0 ? `${gateId}_out_0` : null;
    if (outputPinId) {
      state.pinValues.set(outputPinId, manualState ? 1 : 0);
    }

    const gate = {
      id: gateId,
      numericId,
      type,
      x: clamp(snapToGrid(x), 0, BOARD_WIDTH - NODE_WIDTH),
      y: clamp(snapToGrid(y), 0, BOARD_HEIGHT - NODE_HEIGHT),
      manualState: manualState ? 1 : 0,
      outputValue: manualState ? 1 : 0,
      inputPinIds,
      outputPinId
    };

    state.gates.set(gateId, gate);
    renderGateElement(gate);
    saveCircuitToLocalStorage();
    return gate;
  }

  function connectPins(fromGateId, fromPinId, toGateId, toPinId) {
    if (fromGateId === toGateId) {
      setStatus("Cannot wire a gate directly to itself without a second gate");
      return null;
    }

    // Remove any existing wire already feeding this input pin
    for (const [existingWireId, existingWire] of state.wires.entries()) {
      if (existingWire.toPinId === toPinId) {
        deleteWire(existingWireId, false);
      }
    }

    const wireNum = allocateNumericId();
    const wireId = `w_${wireNum}`;
    const initialVal = state.pinValues.get(fromPinId) ?? 0;

    const wire = {
      id: wireId,
      numericId: wireNum,
      fromGateId,
      fromPinId,
      toGateId,
      toPinId,
      value: initialVal
    };

    state.wires.set(wireId, wire);
    state.pinValues.set(toPinId, initialVal);

    renderWireElement(wire);
    updateVisualStates();
    saveCircuitToLocalStorage();
    return wire;
  }

  function deleteWire(wireId, persist = true) {
    const wire = state.wires.get(wireId);
    if (!wire) return;

    state.pinValues.set(wire.toPinId, 0);
    state.wires.delete(wireId);

    const pathEl = document.getElementById(wireId);
    if (pathEl) pathEl.remove();

    updateVisualStates();
    if (persist) {
      saveCircuitToLocalStorage();
    }
  }

  function deleteGate(gateId) {
    const gate = state.gates.get(gateId);
    if (!gate) return;

    if (state.pendingSourcePin && state.pendingSourcePin.gateId === gateId) {
      cancelPendingWire();
    }

    const attachedWireIds = [];
    for (const [wireId, wire] of state.wires.entries()) {
      if (wire.fromGateId === gateId || wire.toGateId === gateId) {
        attachedWireIds.push(wireId);
      }
    }
    for (const wireId of attachedWireIds) {
      deleteWire(wireId, false);
    }

    for (const inPinId of gate.inputPinIds) {
      state.pinValues.delete(inPinId);
    }
    if (gate.outputPinId) {
      state.pinValues.delete(gate.outputPinId);
    }
    state.waveformHistory.delete(gateId);

    state.gates.delete(gateId);
    const nodeEl = document.getElementById(gateId);
    if (nodeEl) nodeEl.remove();

    updateVisualStates();
    renderTimingDiagram();
    saveCircuitToLocalStorage();
    setStatus(`Deleted ${gate.type} (${gateId}) and ${attachedWireIds.length} attached wire(s)`);
  }

  function clearWorkspace(persist = true) {
    cancelPendingWire();
    state.gates.clear();
    state.wires.clear();
    state.pinValues.clear();
    state.waveformHistory.clear();
    state.tickCount = 0;
    state.nextIdCounter = 1;

    dom.nodesLayer.innerHTML = "";
    dom.wiresGroup.innerHTML = "";
    dom.tickCounter.textContent = "0000";
    renderTimingDiagram();

    if (persist) {
      saveCircuitToLocalStorage();
    }
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  /* =========================================================
     3. DOM Gate & SVG Bezier Wire Rendering
     ========================================================= */

  function renderGateElement(gate) {
    const spec = COMPONENT_SPECS[gate.type];
    const node = document.createElement("div");
    node.id = gate.id;
    node.className = "gate-node";
    node.style.left = `${gate.x}px`;
    node.style.top = `${gate.y}px`;

    const header = document.createElement("div");
    header.className = "gate-header";

    const titleSpan = document.createElement("span");
    titleSpan.textContent = spec.label;

    const idSpan = document.createElement("span");
    idSpan.className = "gate-id-tag";
    idSpan.textContent = `#${gate.numericId}`;

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "delete-gate-btn";
    delBtn.title = "Delete component and attached wires";
    delBtn.textContent = "×";
    delBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteGate(gate.id);
    });

    header.append(titleSpan, idSpan, delBtn);
    node.appendChild(header);

    const center = document.createElement("div");
    center.className = "gate-center";

    if (gate.type === "INPUT") {
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = `toggle-switch-btn ${gate.manualState ? "on" : ""}`;
      toggleBtn.textContent = gate.manualState ? "1 · HIGH" : "0 · LOW";
      toggleBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        gate.manualState = gate.manualState ? 0 : 1;
        gate.outputValue = gate.manualState;
        if (gate.outputPinId) {
          state.pinValues.set(gate.outputPinId, gate.manualState);
        }
        for (const wire of state.wires.values()) {
          if (wire.fromGateId === gate.id) {
            wire.value = gate.manualState;
            state.pinValues.set(wire.toPinId, gate.manualState);
          }
        }
        updateVisualStates();
        saveCircuitToLocalStorage();
      });
      center.appendChild(toggleBtn);
    } else if (gate.type === "OUTPUT") {
      const led = document.createElement("div");
      led.className = "led-lamp";
      led.textContent = "0";
      center.appendChild(led);
    } else {
      const sym = document.createElement("span");
      sym.style.fontFamily = "var(--font-mono)";
      sym.style.fontSize = "0.75rem";
      sym.style.color = "var(--ink-secondary)";
      sym.textContent = gate.type === "CLOCK" ? "CLK ~" : `${spec.inputs}-IN`;
      center.appendChild(sym);
    }

    node.appendChild(center);

    gate.inputPinIds.forEach((pinId, idx) => {
      const pin = document.createElement("div");
      pin.id = pinId;
      pin.className = "pin pin-in";
      pin.title = `Input Pin ${idx + 1} (Click after selecting an output pin)`;
      const topOffset = gate.inputPinIds.length === 1 ? 29 : idx === 0 ? 18 : 44;
      pin.style.top = `${topOffset}px`;

      pin.addEventListener("pointerdown", (e) => e.stopPropagation());
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        handleInputPinClick(gate.id, pinId);
      });

      node.appendChild(pin);
    });

    if (gate.outputPinId) {
      const outPin = document.createElement("div");
      outPin.id = gate.outputPinId;
      outPin.className = "pin pin-out";
      outPin.title = "Output Pin (Click to start wire)";
      outPin.style.top = "29px";

      outPin.addEventListener("pointerdown", (e) => e.stopPropagation());
      outPin.addEventListener("click", (e) => {
        e.stopPropagation();
        handleOutputPinClick(gate.id, gate.outputPinId);
      });

      node.appendChild(outPin);
    }

    node.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      state.draggingGate = {
        gateId: gate.id,
        offsetX: e.clientX - gate.x,
        offsetY: e.clientY - gate.y
      };
    });

    dom.nodesLayer.appendChild(node);
  }

  function getPinCoordinates(gate, pinId) {
    const isOutput = gate.outputPinId === pinId;
    if (isOutput) {
      return {
        x: gate.x + NODE_WIDTH,
        y: gate.y + 36
      };
    }

    const idx = gate.inputPinIds.indexOf(pinId);
    const topOffset = gate.inputPinIds.length === 1 ? 36 : idx === 0 ? 25 : 51;
    return {
      x: gate.x,
      y: gate.y + topOffset
    };
  }

  function buildBezierPath(x1, y1, x2, y2) {
    const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }

  function renderWireElement(wire) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.id = wire.id;
    path.setAttribute("class", `wire-path ${wire.value ? "high" : ""}`);

    path.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteWire(wire.id, true);
      setStatus("Wire deleted");
    });

    dom.wiresGroup.appendChild(path);
    updateSingleWireGeometry(wire);
  }

  function updateSingleWireGeometry(wire) {
    const fromGate = state.gates.get(wire.fromGateId);
    const toGate = state.gates.get(wire.toGateId);
    const pathEl = document.getElementById(wire.id);
    if (!fromGate || !toGate || !pathEl) return;

    const start = getPinCoordinates(fromGate, wire.fromPinId);
    const end = getPinCoordinates(toGate, wire.toPinId);
    pathEl.setAttribute("d", buildBezierPath(start.x, start.y, end.x, end.y));
  }

  function updateAllWireGeometriesForGate(gateId) {
    for (const wire of state.wires.values()) {
      if (wire.fromGateId === gateId || wire.toGateId === gateId) {
        updateSingleWireGeometry(wire);
      }
    }
  }

  function updateVisualStates() {
    dom.tickCounter.textContent = String(state.tickCount).padStart(4, "0");

    for (const gate of state.gates.values()) {
      const nodeEl = document.getElementById(gate.id);
      if (!nodeEl) continue;

      nodeEl.classList.toggle("high-state", gate.outputValue === 1);

      if (gate.type === "INPUT") {
        const btn = nodeEl.querySelector(".toggle-switch-btn");
        if (btn) {
          btn.classList.toggle("on", gate.manualState === 1);
          btn.textContent = gate.manualState ? "1 · HIGH" : "0 · LOW";
        }
      } else if (gate.type === "OUTPUT") {
        const led = nodeEl.querySelector(".led-lamp");
        if (led) {
          led.classList.toggle("lit", gate.outputValue === 1);
          led.textContent = gate.outputValue ? "1" : "0";
        }
      }

      for (const inPinId of gate.inputPinIds) {
        const pinEl = document.getElementById(inPinId);
        if (pinEl) {
          pinEl.classList.toggle("high", (state.pinValues.get(inPinId) ?? 0) === 1);
        }
      }

      if (gate.outputPinId) {
        const outEl = document.getElementById(gate.outputPinId);
        if (outEl) {
          outEl.classList.toggle("high", (state.pinValues.get(gate.outputPinId) ?? 0) === 1);
        }
      }
    }

    for (const wire of state.wires.values()) {
      const pathEl = document.getElementById(wire.id);
      if (pathEl) {
        pathEl.classList.toggle("high", wire.value === 1);
      }
    }
  }

  /* =========================================================
     4. Interactive Pin-to-Pin Wiring Handlers
     ========================================================= */

  function handleOutputPinClick(gateId, pinId) {
    if (state.pendingSourcePin && state.pendingSourcePin.pinId === pinId) {
      cancelPendingWire();
      return;
    }

    cancelPendingWire();
    state.pendingSourcePin = { gateId, pinId };

    const pinEl = document.getElementById(pinId);
    if (pinEl) pinEl.classList.add("selected-source");

    const gate = state.gates.get(gateId);
    const start = getPinCoordinates(gate, pinId);
    dom.pendingWirePath.setAttribute("d", buildBezierPath(start.x, start.y, start.x, start.y));
    dom.pendingWirePath.classList.remove("hidden");
    setStatus("Select a target Input Pin (left edge) to complete wire...");
  }

  function handleInputPinClick(toGateId, toPinId) {
    if (!state.pendingSourcePin) {
      setStatus("Click an Output Pin (right edge) first to start a wire");
      return;
    }

    const { gateId: fromGateId, pinId: fromPinId } = state.pendingSourcePin;
    cancelPendingWire();
    connectPins(fromGateId, fromPinId, toGateId, toPinId);
    setStatus("Wire connected");
  }

  function cancelPendingWire() {
    if (state.pendingSourcePin) {
      const prevEl = document.getElementById(state.pendingSourcePin.pinId);
      if (prevEl) prevEl.classList.remove("selected-source");
      state.pendingSourcePin = null;
    }
    dom.pendingWirePath.classList.add("hidden");
    dom.pendingWirePath.setAttribute("d", "");
  }

  /* =========================================================
     5. Live Square-Wave Timing Diagram (Logic Analyzer)
     ========================================================= */

  function recordWaveformSamples() {
    for (const gate of state.gates.values()) {
      if (gate.type === "INPUT" || gate.type === "CLOCK" || gate.type === "OUTPUT") {
        if (!state.waveformHistory.has(gate.id)) {
          state.waveformHistory.set(gate.id, []);
        }
        const series = state.waveformHistory.get(gate.id);
        series.push(gate.outputValue ? 1 : 0);
        if (series.length > MAX_WAVEFORM_SAMPLES) {
          series.shift();
        }
      }
    }
  }

  function renderTimingDiagram() {
    const canvas = dom.timingCanvas;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;

    ctx.clearRect(0, 0, w, h);

    const channels = [];
    for (const gate of state.gates.values()) {
      if (state.waveformHistory.has(gate.id)) {
        channels.push({
          label: `${gate.type}#${gate.numericId}`,
          samples: state.waveformHistory.get(gate.id)
        });
      }
    }

    if (channels.length === 0) {
      ctx.fillStyle = "#8b949e";
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText("Add Toggle Input, Clock Pulse, or LED Output nodes to inspect live square waves...", 14, 48);
      return;
    }

    const shownChannels = channels.slice(0, 4);
    const laneHeight = h / shownChannels.length;
    const labelWidth = 84;
    const plotWidth = w - labelWidth - 12;

    shownChannels.forEach((ch, idx) => {
      const topY = idx * laneHeight;
      const highY = topY + 6;
      const lowY = topY + laneHeight - 6;

      ctx.strokeStyle = "#1f2630";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, topY + laneHeight);
      ctx.lineTo(w, topY + laneHeight);
      ctx.stroke();

      ctx.fillStyle = "#8b949e";
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(ch.label, 8, topY + laneHeight * 0.65);

      if (ch.samples.length < 2) return;

      const stepX = plotWidth / (MAX_WAVEFORM_SAMPLES - 1);
      ctx.beginPath();
      ctx.strokeStyle = "#10b981";
      ctx.lineWidth = 1.8;

      for (let i = 0; i < ch.samples.length; i++) {
        const x = labelWidth + i * stepX;
        const y = ch.samples[i] ? highY : lowY;
        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          const prevY = ch.samples[i - 1] ? highY : lowY;
          if (prevY !== y) {
            ctx.lineTo(x, prevY);
          }
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    });
  }

  /* =========================================================
     6. JSON Serialization, Import/Export & Built-In Presets
     ========================================================= */

  function serializeCircuit() {
    return {
      version: 1,
      app: "GateCraft-Lite",
      nextIdCounter: state.nextIdCounter,
      gates: Array.from(state.gates.values()).map((g) => ({
        numericId: g.numericId,
        type: g.type,
        x: g.x,
        y: g.y,
        manualState: g.manualState
      })),
      wires: Array.from(state.wires.values()).map((w) => ({
        fromGateNumericId: state.gates.get(w.fromGateId)?.numericId,
        toGateNumericId: state.gates.get(w.toGateId)?.numericId,
        toInputIndex: Number(w.toPinId.split("_in_")[1] || 0)
      }))
    };
  }

  function loadCircuitData(payload, statusMessage = "Circuit loaded") {
    if (!payload || !Array.isArray(payload.gates) || !Array.isArray(payload.wires)) {
      setStatus("Invalid circuit JSON format");
      return;
    }

    clearWorkspace(false);

    let maxImportedId = 0;
    for (const g of payload.gates) {
      if (typeof g.numericId === "number" && g.numericId > maxImportedId) {
        maxImportedId = g.numericId;
      }
      createGate(g.type, g.x, g.y, g.numericId, g.manualState ? 1 : 0);
    }

    for (const w of payload.wires) {
      const fromGate = state.gates.get(`g_${w.fromGateNumericId}`);
      const toGate = state.gates.get(`g_${w.toGateNumericId}`);
      if (!fromGate || !toGate || !fromGate.outputPinId) continue;

      const toPinId = toGate.inputPinIds[w.toInputIndex ?? 0];
      if (!toPinId) continue;

      connectPins(fromGate.id, fromGate.outputPinId, toGate.id, toPinId);
    }

    state.nextIdCounter = Math.max(state.nextIdCounter, maxImportedId + 1);

    stepSimulation();
    saveCircuitToLocalStorage();
    setStatus(statusMessage);
  }

  function saveCircuitToLocalStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeCircuit()));
    } catch (_err) {
      // Ignore storage quota warnings
    }
  }

  function loadFromLocalStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed.gates || parsed.gates.length === 0) return false;
      loadCircuitData(parsed, "Restored circuit from localStorage");
      return true;
    } catch (_err) {
      return false;
    }
  }

  function loadSrLatchPreset() {
    loadCircuitData(
      {
        gates: [
          { numericId: 1, type: "INPUT", x: 96, y: 120, manualState: 0 },
          { numericId: 2, type: "INPUT", x: 96, y: 360, manualState: 1 },
          { numericId: 3, type: "NOR", x: 360, y: 144, manualState: 0 },
          { numericId: 4, type: "NOR", x: 360, y: 336, manualState: 0 },
          { numericId: 5, type: "OUTPUT", x: 648, y: 144, manualState: 0 },
          { numericId: 6, type: "OUTPUT", x: 648, y: 336, manualState: 0 }
        ],
        wires: [
          { fromGateNumericId: 1, toGateNumericId: 3, toInputIndex: 0 },
          { fromGateNumericId: 2, toGateNumericId: 4, toInputIndex: 1 },
          { fromGateNumericId: 4, toGateNumericId: 3, toInputIndex: 1 },
          { fromGateNumericId: 3, toGateNumericId: 4, toInputIndex: 0 },
          { fromGateNumericId: 3, toGateNumericId: 5, toInputIndex: 0 },
          { fromGateNumericId: 4, toGateNumericId: 6, toInputIndex: 0 }
        ]
      },
      "Loaded SR-Latch feedback preset — toggle S (#2) & R (#1) to latch state!"
    );
  }

  function loadHalfAdderPreset() {
    loadCircuitData(
      {
        gates: [
          { numericId: 1, type: "INPUT", x: 96, y: 144, manualState: 1 },
          { numericId: 2, type: "INPUT", x: 96, y: 336, manualState: 1 },
          { numericId: 3, type: "XOR", x: 360, y: 144, manualState: 0 },
          { numericId: 4, type: "AND", x: 360, y: 336, manualState: 0 },
          { numericId: 5, type: "OUTPUT", x: 624, y: 144, manualState: 0 },
          { numericId: 6, type: "OUTPUT", x: 624, y: 336, manualState: 0 }
        ],
        wires: [
          { fromGateNumericId: 1, toGateNumericId: 3, toInputIndex: 0 },
          { fromGateNumericId: 2, toGateNumericId: 3, toInputIndex: 1 },
          { fromGateNumericId: 1, toGateNumericId: 4, toInputIndex: 0 },
          { fromGateNumericId: 2, toGateNumericId: 4, toInputIndex: 1 },
          { fromGateNumericId: 3, toGateNumericId: 5, toInputIndex: 0 },
          { fromGateNumericId: 4, toGateNumericId: 6, toInputIndex: 0 }
        ]
      },
      "Loaded Half Adder preset (A=1, B=1 -> Sum=0, Carry=1)"
    );
  }

  function loadRingOscillatorPreset() {
    loadCircuitData(
      {
        gates: [
          { numericId: 1, type: "NOT", x: 192, y: 192, manualState: 0 },
          { numericId: 2, type: "NOT", x: 408, y: 192, manualState: 0 },
          { numericId: 3, type: "NOT", x: 624, y: 192, manualState: 0 },
          { numericId: 4, type: "OUTPUT", x: 840, y: 192, manualState: 0 }
        ],
        wires: [
          { fromGateNumericId: 1, toGateNumericId: 2, toInputIndex: 0 },
          { fromGateNumericId: 2, toGateNumericId: 3, toInputIndex: 0 },
          { fromGateNumericId: 3, toGateNumericId: 1, toInputIndex: 0 },
          { fromGateNumericId: 3, toGateNumericId: 4, toInputIndex: 0 }
        ]
      },
      "Loaded 3-NOT Ring Oscillator feedback circuit"
    );
  }

  function setStatus(msg) {
    dom.statusBanner.textContent = msg;
  }

  /* =========================================================
     7. Event Listeners & Initialization
     ========================================================= */

  function bindEvents() {
    dom.playPauseBtn.addEventListener("click", () => {
      if (state.isRunning) {
        stopSimulationLoop();
      } else {
        startSimulationLoop();
      }
    });

    dom.stepTickBtn.addEventListener("click", () => {
      if (state.isRunning) {
        stopSimulationLoop();
      }
      stepSimulation();
      setStatus(`Stepped to Tick #${state.tickCount}`);
    });

    dom.tickSpeedSelect.addEventListener("change", () => {
      state.tickIntervalMs = Number(dom.tickSpeedSelect.value);
      if (state.isRunning) {
        startSimulationLoop();
      }
    });

    dom.componentBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const type = btn.dataset.type;
        const offset = (state.gates.size % 8) * 24;
        const gate = createGate(type, 168 + offset, 120 + offset);
        if (gate) {
          stepSimulation();
          setStatus(`Placed ${type} (#${gate.numericId})`);
        }
      });
    });

    window.addEventListener("pointermove", (e) => {
      if (state.draggingGate) {
        const gate = state.gates.get(state.draggingGate.gateId);
        if (!gate) return;

        gate.x = clamp(snapToGrid(e.clientX - state.draggingGate.offsetX), 0, BOARD_WIDTH - NODE_WIDTH);
        gate.y = clamp(snapToGrid(e.clientY - state.draggingGate.offsetY), 0, BOARD_HEIGHT - NODE_HEIGHT);

        const nodeEl = document.getElementById(gate.id);
        if (nodeEl) {
          nodeEl.style.left = `${gate.x}px`;
          nodeEl.style.top = `${gate.y}px`;
        }
        updateAllWireGeometriesForGate(gate.id);
      } else if (state.pendingSourcePin) {
        const gate = state.gates.get(state.pendingSourcePin.gateId);
        if (!gate) return;
        const rect = dom.circuitBoard.getBoundingClientRect();
        const start = getPinCoordinates(gate, state.pendingSourcePin.pinId);
        const targetX = clamp(e.clientX - rect.left, 0, BOARD_WIDTH);
        const targetY = clamp(e.clientY - rect.top, 0, BOARD_HEIGHT);
        dom.pendingWirePath.setAttribute("d", buildBezierPath(start.x, start.y, targetX, targetY));
      }
    });

    window.addEventListener("pointerup", () => {
      if (state.draggingGate) {
        state.draggingGate = null;
        saveCircuitToLocalStorage();
      }
    });

    dom.circuitBoard.addEventListener("click", () => {
      if (state.pendingSourcePin) {
        cancelPendingWire();
        setStatus("Wire cancelled");
      }
    });

    dom.presetSrLatchBtn.addEventListener("click", loadSrLatchPreset);
    dom.presetHalfAdderBtn.addEventListener("click", loadHalfAdderPreset);
    dom.presetOscillatorBtn.addEventListener("click", loadRingOscillatorPreset);

    dom.exportJsonBtn.addEventListener("click", () => {
      const jsonStr = JSON.stringify(serializeCircuit(), null, 2);
      const blob = new Blob([jsonStr], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `gatecraft-circuit-${Date.now()}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setStatus("Exported circuit JSON file");
    });

    dom.importJsonBtn.addEventListener("click", () => {
      dom.importFileInput.value = "";
      dom.importFileInput.click();
    });

    dom.importFileInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          loadCircuitData(parsed, `Imported circuit from ${file.name}`);
        } catch (_err) {
          setStatus("Error: Invalid JSON file");
        }
      };
      reader.readAsText(file);
    });

    dom.clearBoardBtn.addEventListener("click", () => {
      clearWorkspace(true);
      setStatus("Workspace cleared");
    });
  }

  // Boot GateCraft (Lite)
  bindEvents();
  const restored = loadFromLocalStorage();
  if (!restored) {
    loadSrLatchPreset();
  }
  startSimulationLoop();
})();