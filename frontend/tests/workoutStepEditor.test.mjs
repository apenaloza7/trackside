import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "../node_modules/esbuild/lib/main.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");

/**
 * Minimal synchronous React hook/tree runtime for testing WorkoutStepEditor
 * keystroke-by-keystroke without adding external DOM/test dependencies.
 */
function createMiniReactRuntime() {
  const instances = new Map();
  let currentPath = "";
  let hookIndex = 0;
  let pendingEffects = [];
  let dirty = false;

  function getInstance(nodePath) {
    let inst = instances.get(nodePath);
    if (!inst) {
      inst = { hooks: [], mounted: false };
      instances.set(nodePath, inst);
    }
    return inst;
  }

  function depsChanged(prevDeps, nextDeps) {
    if (!prevDeps || !nextDeps) return true;
    if (prevDeps.length !== nextDeps.length) return true;
    for (let i = 0; i < nextDeps.length; i++) {
      if (!Object.is(prevDeps[i], nextDeps[i])) return true;
    }
    return false;
  }

  const hooksApi = {
    useState(initial) {
      const inst = getInstance(currentPath);
      const idx = hookIndex++;
      if (!(idx in inst.hooks)) {
        inst.hooks[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        const prev = inst.hooks[idx];
        const value = typeof next === "function" ? next(prev) : next;
        if (!Object.is(prev, value)) {
          inst.hooks[idx] = value;
          dirty = true;
        }
      };
      return [inst.hooks[idx], setState];
    },

    useRef(initial) {
      const inst = getInstance(currentPath);
      const idx = hookIndex++;
      if (!(idx in inst.hooks)) {
        inst.hooks[idx] = { current: initial };
      }
      return inst.hooks[idx];
    },

    useEffect(fn, deps) {
      const inst = getInstance(currentPath);
      const idx = hookIndex++;
      const prev = inst.hooks[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        inst.hooks[idx] = { deps, cleanup: prev?.cleanup };
        pendingEffects.push(() => {
          if (typeof inst.hooks[idx].cleanup === "function") {
            inst.hooks[idx].cleanup();
          }
          const cleanup = fn();
          inst.hooks[idx].cleanup = typeof cleanup === "function" ? cleanup : undefined;
        });
      }
    },
  };

  function createElement(type, props, key) {
    return { type, props: props ?? {}, key: key ?? null };
  }

  function renderNode(node, nodePath, activePaths) {
    if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((child, idx) => {
        const childKey = child && typeof child === "object" && child.key != null ? `k:${child.key}` : `i:${idx}`;
        return renderNode(child, `${nodePath}/${childKey}`, activePaths);
      });
    }
    if (typeof node.type === "function") {
      const fnPath = `${nodePath}/${node.type.name || "Fn"}`;
      activePaths.add(fnPath);
      const prevPath = currentPath;
      const prevIdx = hookIndex;
      currentPath = fnPath;
      hookIndex = 0;
      const rendered = node.type(node.props);
      currentPath = prevPath;
      hookIndex = prevIdx;
      return renderNode(rendered, fnPath, activePaths);
    }
    if (node.type === "FRAGMENT") {
      return renderNode(node.props.children, `${nodePath}/frag`, activePaths);
    }
    const children = renderNode(node.props.children, `${nodePath}/${String(node.type)}`, activePaths);
    return {
      type: node.type,
      props: { ...node.props, children },
      key: node.key,
    };
  }

  function mount(renderRootFn) {
    let tree = null;

    function flush() {
      for (let pass = 0; pass < 20; pass++) {
        dirty = false;
        pendingEffects = [];
        const activePaths = new Set();
        tree = renderNode(renderRootFn(), "root", activePaths);
        for (const existingPath of Array.from(instances.keys())) {
          if (!activePaths.has(existingPath)) {
            instances.delete(existingPath);
          }
        }
        const effects = pendingEffects;
        pendingEffects = [];
        for (const runEffect of effects) {
          runEffect();
        }
        if (!dirty) break;
      }
      return tree;
    }

    flush();
    return {
      getTree: () => tree,
      flush,
    };
  }

  return { hooksApi, createElement, mount };
}

function findNode(tree, predicate) {
  if (!tree || typeof tree !== "object") return null;
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const found = findNode(item, predicate);
      if (found) return found;
    }
    return null;
  }
  if (predicate(tree)) return tree;
  return findNode(tree.props?.children, predicate);
}

function findByAriaLabel(tree, label) {
  const node = findNode(tree, (el) => el.props?.["aria-label"] === label);
  assert.ok(node, `Expected element with aria-label="${label}"`);
  return node;
}

function makeDtoWorkoutPayload() {
  return {
    sportType: { sportTypeId: 1, sportTypeKey: "running" },
    workoutSegments: [
      {
        segmentOrder: 1,
        sportType: { sportTypeId: 1, sportTypeKey: "running" },
        workoutSteps: [
          {
            type: "ExecutableStepDTO",
            stepOrder: 1,
            stepType: { stepTypeId: 1, stepTypeKey: "warmup" },
            endCondition: { conditionTypeId: 2, conditionTypeKey: "time" },
            endConditionValue: 600, // 10 min
            targetType: { workoutTargetTypeId: 6, workoutTargetTypeKey: "pace.zone" },
            targetValueOne: 3.353, // ~8:00 /mi
            targetValueTwo: 3.576, // ~7:30 /mi
          },
        ],
      },
    ],
  };
}

let tmpDir;
let WorkoutStepEditor;
let workoutSteps;
let runtime;

before(async () => {
  runtime = createMiniReactRuntime();
  globalThis.__MINI_REACT__ = runtime;

  tmpDir = mkdtempSync(path.join(tmpdir(), "trackside-step-editor-test-"));
  const reactShimPath = path.join(tmpDir, "react-shim.mjs");
  const jsxShimPath = path.join(tmpDir, "jsx-shim.mjs");
  const lucideShimPath = path.join(tmpDir, "lucide-shim.mjs");
  const bundleOutPath = path.join(tmpDir, "editor-bundle.mjs");

  writeFileSync(
    reactShimPath,
    `
export const useState = (...args) => globalThis.__MINI_REACT__.hooksApi.useState(...args);
export const useRef = (...args) => globalThis.__MINI_REACT__.hooksApi.useRef(...args);
export const useEffect = (...args) => globalThis.__MINI_REACT__.hooksApi.useEffect(...args);
export const Fragment = "FRAGMENT";
export default { useState, useRef, useEffect, Fragment };
`
  );

  writeFileSync(
    jsxShimPath,
    `
export const Fragment = "FRAGMENT";
export function jsx(type, props, key) {
  return globalThis.__MINI_REACT__.createElement(type, props, key);
}
export const jsxs = jsx;
export const jsxDEV = jsx;
`
  );

  writeFileSync(
    lucideShimPath,
    `
export const Minus = () => null;
export const Plus = () => null;
export const Repeat = () => null;
`
  );

  const entryPath = path.join(tmpDir, "entry.ts");
  writeFileSync(
    entryPath,
    `
export { WorkoutStepEditor } from ${JSON.stringify(path.join(frontendRoot, "src/components/WorkoutStepEditor.tsx"))};
export * as workoutSteps from ${JSON.stringify(path.join(frontendRoot, "src/utils/workoutSteps.ts"))};
`
  );

  await build({
    entryPoints: [entryPath],
    bundle: true,
    format: "esm",
    platform: "neutral",
    jsx: "automatic",
    outfile: bundleOutPath,
    alias: {
      react: reactShimPath,
      "react/jsx-runtime": jsxShimPath,
      "lucide-react": lucideShimPath,
    },
  });

  const mod = await import(pathToFileURL(bundleOutPath).href);
  WorkoutStepEditor = mod.WorkoutStepEditor;
  workoutSteps = mod.workoutSteps;
});

after(() => {
  delete globalThis.__MINI_REACT__;
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

function renderEditor(initialPayload, initialEditing = true, transformOnChange = null) {
  let payload = initialPayload;
  let editing = initialEditing;
  const freshRuntime = createMiniReactRuntime();
  globalThis.__MINI_REACT__ = freshRuntime;

  const mounted = freshRuntime.mount(() =>
    freshRuntime.createElement(WorkoutStepEditor, {
      toolName: "create_workout",
      payload,
      editing,
      onChangePayload: (next) => {
        payload = transformOnChange ? transformOnChange(next) : next;
      },
    })
  );

  return {
    getTree: () => mounted.getTree(),
    getPayload: () => payload,
    setPayload: (next) => {
      payload = next;
      mounted.flush();
    },
    setEditing: (next) => {
      editing = next;
      mounted.flush();
    },
    flush: () => mounted.flush(),
  };
}

function cloneWithReversedKeys(value) {
  if (Array.isArray(value)) return value.map(cloneWithReversedKeys);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).reverse()) {
      out[key] = cloneWithReversedKeys(value[key]);
    }
    return out;
  }
  return value;
}

describe("parsePaceStr", () => {
  it("rejects trailing colon and handles strict vs blur modes", () => {
    assert.equal(workoutSteps.parsePaceStr("6:"), null);
    assert.equal(workoutSteps.parsePaceStr(":30"), null);
    assert.equal(workoutSteps.parsePaceStr("6"), 360);
    assert.equal(workoutSteps.parsePaceStr("6:5"), 365);
    assert.equal(workoutSteps.parsePaceStr("6:50"), 410);

    const liveOpts = { allowBareMinutes: false, requireTwoDigitSeconds: true };
    assert.equal(workoutSteps.parsePaceStr("6", liveOpts), null);
    assert.equal(workoutSteps.parsePaceStr("6:", liveOpts), null);
    assert.equal(workoutSteps.parsePaceStr("6:5", liveOpts), null);
    assert.equal(workoutSteps.parsePaceStr("6:50", liveOpts), 410);
    assert.equal(workoutSteps.parsePaceStr("6:05", liveOpts), 365);
  });
});

describe("WorkoutStepEditor typing flows", () => {
  it("typing '12' in a min duration field does not flip to '602 sec'", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true);

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "10");

    // Clear and type "1"
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "" } });
    editor.flush();
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "1" } });
    editor.flush();

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "1");
    assert.equal(editor.getPayload().workoutSegments[0].workoutSteps[0].endConditionValue, 60);

    // Continue typing "2" -> "12"
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "12" } });
    editor.flush();

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "12");
    assert.equal(editor.getPayload().workoutSegments[0].workoutSteps[0].endConditionValue, 720);
  });

  it("typing decimal distance '1.25 km' preserves km unit and input text", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true);

    findByAriaLabel(editor.getTree(), "Warmup unit").props.onChange({ target: { value: "km" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "km");

    for (const typed of ["1", "1.", "1.2", "1.25"]) {
      findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({
        target: { value: typed },
      });
      editor.flush();
      assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "km");
      assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, typed);
    }

    findByAriaLabel(editor.getTree(), "Warmup duration").props.onBlur();
    editor.flush();

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "km");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "1.25");
    assert.equal(editor.getPayload().workoutSegments[0].workoutSteps[0].endConditionValue, 1250);
  });

  it("typing decimal distance '0.5 mi' preserves mi unit and input text", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true);

    findByAriaLabel(editor.getTree(), "Warmup unit").props.onChange({ target: { value: "mi" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "mi");

    for (const typed of ["0", "0.", "0.5"]) {
      findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({
        target: { value: typed },
      });
      editor.flush();
      assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "mi");
      assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, typed);
    }

    assert.equal(editor.getPayload().workoutSegments[0].workoutSteps[0].endConditionValue, 805);
  });

  it("typing '6:50' in pace field does not rewrite '6' to '6:00' mid-typing", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true);

    assert.equal(findByAriaLabel(editor.getTree(), "Fast pace min/mi").props.value, "7:30");

    for (const typed of ["", "6", "6:", "6:5", "6:50"]) {
      findByAriaLabel(editor.getTree(), "Fast pace min/mi").props.onChange({
        target: { value: typed },
      });
      editor.flush();
      assert.equal(findByAriaLabel(editor.getTree(), "Fast pace min/mi").props.value, typed);
    }

    const parsed = workoutSteps.parseWorkoutPayload("create_workout", editor.getPayload());
    assert.equal(parsed.blocks[0].target.min, 410);
    assert.equal(parsed.blocks[0].target.max, 480);
  });

  it("normalizes bare integer pace '6' to '6:00' only on blur", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true);

    findByAriaLabel(editor.getTree(), "Fast pace min/mi").props.onChange({
      target: { value: "6" },
    });
    editor.flush();

    // Still "6" while typing; target not prematurely overwritten
    assert.equal(findByAriaLabel(editor.getTree(), "Fast pace min/mi").props.value, "6");
    let parsed = workoutSteps.parseWorkoutPayload("create_workout", editor.getPayload());
    assert.equal(parsed.blocks[0].target.min, 450);

    // On blur, normalizes to "6:00" and commits 360 sec/mi
    findByAriaLabel(editor.getTree(), "Fast pace min/mi").props.onBlur();
    editor.flush();

    assert.equal(findByAriaLabel(editor.getTree(), "Fast pace min/mi").props.value, "6:00");
    parsed = workoutSteps.parseWorkoutPayload("create_workout", editor.getPayload());
    assert.equal(parsed.blocks[0].target.min, 360);
    assert.equal(parsed.blocks[0].target.max, 480);
  });

  it("re-syncs local buffers on cancel (editing toggle) and external payload reset", () => {
    const original = makeDtoWorkoutPayload();
    const editor = renderEditor(original, true);

    // Edit duration to 1.25 km
    findByAriaLabel(editor.getTree(), "Warmup unit").props.onChange({ target: { value: "km" } });
    editor.flush();
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({
      target: { value: "1.25" },
    });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "km");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "1.25");

    // Simulate Cancel: revert payload and exit editing, then re-enter editing
    editor.setPayload(original);
    editor.setEditing(false);
    editor.setEditing(true);

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "10");

    // Simulate external payload replacement while staying in editing mode
    const external = makeDtoWorkoutPayload();
    external.workoutSegments[0].workoutSteps[0].endConditionValue = 900; // 15 min
    editor.setPayload(external);

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "15");
  });

  it("preserves manually chosen units (e.g. 120 sec, 1000 m, open -> min)", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true);

    // Switch min -> sec and type 120 (pickTimeUnit(120) === "min", must stay "sec")
    findByAriaLabel(editor.getTree(), "Warmup unit").props.onChange({ target: { value: "sec" } });
    editor.flush();
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "120" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "sec");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "120");
    assert.equal(editor.getPayload().workoutSegments[0].workoutSteps[0].endConditionValue, 120);

    // Switch sec -> m and type 1000 (pickDistanceUnit(1000) === "km", must stay "m")
    findByAriaLabel(editor.getTree(), "Warmup unit").props.onChange({ target: { value: "m" } });
    editor.flush();
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "1000" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "m");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "1000");

    // Switch m -> open -> min
    findByAriaLabel(editor.getTree(), "Warmup unit").props.onChange({ target: { value: "open" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "open");
    findByAriaLabel(editor.getTree(), "Warmup unit").props.onChange({ target: { value: "min" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "5");
  });

  it("handles slow pace typing ('8:15') and bare integer blur ('9' -> '9:00')", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true);

    for (const typed of ["", "8", "8:", "8:1", "8:15"]) {
      findByAriaLabel(editor.getTree(), "Slow pace min/mi").props.onChange({
        target: { value: typed },
      });
      editor.flush();
      assert.equal(findByAriaLabel(editor.getTree(), "Slow pace min/mi").props.value, typed);
    }

    let parsed = workoutSteps.parseWorkoutPayload("create_workout", editor.getPayload());
    assert.equal(parsed.blocks[0].target.max, 495);

    findByAriaLabel(editor.getTree(), "Slow pace min/mi").props.onChange({
      target: { value: "9" },
    });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Slow pace min/mi").props.value, "9");

    findByAriaLabel(editor.getTree(), "Slow pace min/mi").props.onBlur();
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Slow pace min/mi").props.value, "9:00");
    parsed = workoutSteps.parseWorkoutPayload("create_workout", editor.getPayload());
    assert.equal(parsed.blocks[0].target.max, 540);
  });

  it("survives parent cloning with reordered keys on every onChangePayload", () => {
    const editor = renderEditor(makeDtoWorkoutPayload(), true, cloneWithReversedKeys);

    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "1" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "1");

    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "12" } });
    editor.flush();
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "12");
  });

  it("protects actively focused field even if parent injects extra metadata on onChangePayload", () => {
    let rev = 0;
    const editor = renderEditor(makeDtoWorkoutPayload(), true, (next) => ({
      ...cloneWithReversedKeys(next),
      _revision: ++rev,
    }));

    findByAriaLabel(editor.getTree(), "Warmup duration").props.onFocus();
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "1" } });
    editor.flush();

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "1");

    findByAriaLabel(editor.getTree(), "Warmup duration").props.onChange({ target: { value: "12" } });
    editor.flush();
    findByAriaLabel(editor.getTree(), "Warmup duration").props.onBlur();
    editor.flush();

    assert.equal(findByAriaLabel(editor.getTree(), "Warmup unit").props.value, "min");
    assert.equal(findByAriaLabel(editor.getTree(), "Warmup duration").props.value, "12");
  });
});
