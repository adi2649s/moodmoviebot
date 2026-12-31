/* The reel uses real HTML posters in a Three.js scene, including when index.html is opened from disk. */
(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  const wrap = (n, size) => ((n % size) + size) % size;
  const distance = (n, size) => wrap(n + size / 2, size) - size / 2;
  const TAU = Math.PI * 2;

  function snowfall(startCanvas) {
    const T = window.THREE;
    const capacity = 140;
    const seeds = new Float32Array(capacity * 3);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    let canvas = startCanvas;
    let renderer, geometry, material, scene, camera, painter;
    let width = 1, height = 1, ratio = 1, count = 0;
    let running = false, lost = false, failedShader = false, disposed = false;
    let frame = 0, previous = 0, clock = 0;
    let windX = 0, windY = 0, pointerX = 0, pointerY = 0;
    let light = document.documentElement.dataset.theme === "light";

    function cancelFrame() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      previous = 0;
    }
    function releaseGPU() {
      canvas.removeEventListener("webglcontextlost", contextLost);
      canvas.removeEventListener("webglcontextrestored", contextRestored);
      geometry?.dispose();
      material?.dispose();
      renderer?.dispose();
      renderer = geometry = material = scene = camera = null;
    }
    function useCanvasSnow() {
      releaseGPU();
      const replacement = canvas.cloneNode(false);
      canvas.replaceWith(replacement);
      canvas = replacement;
      try { painter = canvas.getContext("2d"); } catch { painter = null; }
      lost = false;
      if (!painter) {
        canvas.hidden = true;
        cancelFrame();
      }
    }
    function contextLost(event) {
      event.preventDefault();
      lost = true;
      cancelFrame();
    }
    function contextRestored() {
      lost = false;
      resize();
      schedule();
    }

    if (T) {
      try {
        const options = { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" };
        const gl = canvas.getContext("webgl2", options);
        if (!gl) throw new Error("WebGL 2 is unavailable");
        renderer = new T.WebGLRenderer({ ...options, canvas, context: gl });
        renderer.setClearColor(0x000000, 0);
        renderer.debug.checkShaderErrors = true;
        renderer.debug.onShaderError = (context, program, vertex, fragment) => {
          failedShader = true;
          console.warn("Snow shader:", context.getProgramInfoLog(program), context.getShaderInfoLog(vertex), context.getShaderInfoLog(fragment));
        };
        scene = new T.Scene();
        camera = new T.PerspectiveCamera(50, 1, .1, 20);
        geometry = new T.BufferGeometry();
        geometry.setAttribute("position", new T.BufferAttribute(seeds, 3));
        material = new T.ShaderMaterial({
          transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
          uniforms: {
            uTime: { value: 0 }, uRatio: { value: 1 }, uAspect: { value: 1 },
            uHalfFov: { value: Math.tan(25 * Math.PI / 180) },
            uWind: { value: new T.Vector2() }, uColor: { value: new T.Color() }
          },
          vertexShader: [
            "uniform float uTime, uRatio, uAspect, uHalfFov;",
            "uniform vec2 uWind;",
            "varying float alpha;",
            "void main() {",
            "  float nearLayer = 1.0 - position.z;",
            "  float depth = mix(2.4, 8.5, position.z);",
            "  float phase = position.x * 57.0 + position.y * 23.0;",
            "  float speed = mix(0.022, 0.064, nearLayer) * (0.86 + position.x * 0.3);",
            "  float sway = sin(uTime * (0.31 + nearLayer * 0.28) + phase) * (0.008 + nearLayer * 0.011);",
            "  float x = fract(position.x + uTime * 0.007 + sway + uWind.x * (0.012 + nearLayer * 0.032));",
            "  float y = 1.0 - fract(position.y + uTime * speed - uWind.y * nearLayer * 0.015);",
            "  vec2 field = vec2(x - 0.5, y - 0.5) * 2.08 * depth * uHalfFov;",
            "  gl_Position = projectionMatrix * modelViewMatrix * vec4(field.x * uAspect, field.y, -depth, 1.0);",
            "  gl_PointSize = uRatio * mix(1.7, 5.8, nearLayer * nearLayer) * (0.76 + 0.34 * position.y);",
            "  alpha = mix(0.30,0.76,nearLayer);",
            "}"
          ].join("\n"),
          fragmentShader: [
            "uniform vec3 uColor;", "varying float alpha;",
            "void main() {",
            "  vec2 p = gl_PointCoord - vec2(0.5);",
            "  float radius = length(p);",
            "  float edge = 1.0 - smoothstep(0.20,0.5,radius);",
            "  if (edge < 0.012) discard;",
            "  gl_FragColor = vec4(uColor, alpha * edge);",
            "}"
          ].join("\n")
        });
        const flakes = new T.Points(geometry, material);
        flakes.frustumCulled = false;
        scene.add(flakes);
        renderer.compile(scene, camera);
        if (failedShader) throw new Error("Unable to compile the snow shader");
        canvas.addEventListener("webglcontextlost", contextLost);
        canvas.addEventListener("webglcontextrestored", contextRestored);
      } catch {
        useCanvasSnow();
      }
    } else {
      useCanvasSnow();
    }

    function drawCanvas() {
      painter.clearRect(0, 0, width, height);
      painter.fillStyle = light ? "#718c9f" : "#eff6ff";
      for (let i = 0; i < count; i++) {
        const x0 = seeds[i * 3], y0 = seeds[i * 3 + 1];
        const near = 1 - seeds[i * 3 + 2];
        const sway = Math.sin(clock * (.31 + near * .28) + x0 * 57 + y0 * 23) * (.008 + near * .011);
        const x = wrap(x0 + clock * .007 + sway + windX * (.012 + near * .032), 1) * width;
        const y = wrap(y0 + clock * (.022 + near * .042) * (.86 + x0 * .3) - windY * near * .015, 1) * height;
        painter.globalAlpha = .28 + near * .40;
        painter.beginPath();
        painter.arc(x, y, .7 + near * near * 1.65, 0, TAU);
        painter.fill();
      }
      painter.globalAlpha = 1;
    }
    function draw() {
      if (disposed || lost) return;
      if (renderer) {
        material.uniforms.uTime.value = clock;
        material.uniforms.uWind.value.set(windX, windY);
        renderer.render(scene, camera);
        if (failedShader) {
          useCanvasSnow();
          resize();
        }
      } else if (painter) drawCanvas();
    }
    function resize() {
      if (disposed || lost) return;
      width = Math.max(1, document.documentElement.clientWidth);
      height = Math.max(1, window.innerHeight);
      ratio = Math.min(window.devicePixelRatio || 1, 1.25);
      count = clamp(Math.round(width * height / 8500), 42, capacity);
      if (renderer) {
        renderer.setPixelRatio(ratio);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        geometry.setDrawRange(0, count);
        material.uniforms.uRatio.value = ratio;
        material.uniforms.uAspect.value = camera.aspect;
        material.uniforms.uColor.value.set(light ? 0x9fb9ce : 0xf3f9ff);
      } else if (painter) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        painter.setTransform(ratio, 0, 0, ratio, 0, 0);
      }
      draw();
    }
    function tick(now) {
      frame = 0;
      if (!running || lost || document.hidden || disposed) return;
      const dt = previous ? Math.min((now - previous) / 1000, .05) : 0;
      previous = now;
      clock += dt;
      const follow = 1 - Math.exp(-dt * 2.1);
      windX += (pointerX - windX) * follow;
      windY += (pointerY - windY) * follow;
      draw();
      schedule();
    }
    function schedule() {
      if (running && (renderer || painter) && !frame && !lost && !document.hidden && !disposed) frame = requestAnimationFrame(tick);
    }
    function setRunning(value) {
      running = value;
      if (running) schedule();
      else cancelFrame();
    }
    function point(event) {
      if (!running) return;
      pointerX = clamp(event.clientX / width * 2 - 1, -1, 1);
      pointerY = clamp(1 - event.clientY / height * 2, -1, 1);
    }
    function center() { pointerX = pointerY = 0; }
    const theme = new MutationObserver(() => {
      light = document.documentElement.dataset.theme === "light";
      if (material) material.uniforms.uColor.value.set(light ? 0x9fb9ce : 0xf3f9ff);
      draw();
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", point, { passive: true });
    window.addEventListener("blur", center);
    resize();
    return {
      setRunning,
      dispose() {
        disposed = true;
        cancelFrame();
        theme.disconnect();
        window.removeEventListener("resize", resize);
        window.removeEventListener("pointermove", point);
        window.removeEventListener("blur", center);
        releaseGPU();
      }
    };
  }

  function snowBank(canvas) {
    if (!canvas) {
      return { setRunning() {}, dispose() {} };
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      canvas.hidden = true;
      return { setRunning() {}, dispose() {} };
    }

    const STEP = 3;
    let width = 1, height = 1, ratio = 1, cols = 1;
    let heights = new Float32Array(1);
    let backRidge = new Float32Array(1);
    const flakes = [];
    const puffs = [];
    const MAX_PUFFS = 110;
    let running = false, disposed = false, frame = 0, previous = 0, clock = 0;
    let light = document.documentElement.dataset.theme === "light";
    let pointerActive = false, px = -999, py = -999, lastPx = -999, lastPy = -999;
    let lastScrollY = window.scrollY || 0, targetRise = 0, smoothRise = 0;

    function targetFlakeCount() {
      return clamp(Math.round(width / 55), 10, 28);
    }
    function spawnFlake(randomY) {
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -3 - Math.random() * 10,
        vy: 16 + Math.random() * 20,
        vx: (Math.random() - 0.5) * 8,
        r: 0.9 + Math.random() * 1.2,
        a: 0.24 + Math.random() * 0.28,
        phase: Math.random() * TAU
      };
    }
    function driftBaseline(u) {
      const primary =
        Math.sin(u * Math.PI * 2.7 + 0.4) * (height * 0.18) +
        Math.cos(u * Math.PI * 5.9 + 1.1) * (height * 0.12) +
        Math.sin(u * Math.PI * 11.3 + 2.3) * (height * 0.06) +
        Math.cos(u * Math.PI * 19.7 + 0.7) * (height * 0.025);
      const back =
        Math.sin(u * Math.PI * 3.3 + 2.1) * (height * 0.19) +
        Math.cos(u * Math.PI * 7.1 + 0.5) * (height * 0.11) +
        Math.sin(u * Math.PI * 13.7 + 1.6) * (height * 0.045);
      return {
        front: clamp(height * 0.34 + primary, 4, height * 0.78),
        back: clamp(height * 0.44 + back, 6, height * 0.86)
      };
    }
    function seedDrift() {
      for (let i = 0; i < cols; i++) {
        const u = i / Math.max(1, cols - 1);
        const { front, back } = driftBaseline(u);
        heights[i] = front;
        backRidge[i] = back;
      }
      flakes.length = 0;
      const n = targetFlakeCount();
      for (let i = 0; i < n; i++) flakes.push(spawnFlake(true));
    }
    function resize() {
      if (disposed) return;
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.max(1, Math.round(rect.width || document.documentElement.clientWidth));
      const nextH = Math.max(28, Math.round(rect.height || 38));
      const nextRatio = Math.min(window.devicePixelRatio || 1, 2);
      const nextCols = Math.max(60, Math.ceil(nextW / STEP) + 1);
      const oldHeights = heights;
      const oldCols = cols;
      width = nextW;
      height = nextH;
      ratio = nextRatio;
      cols = nextCols;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

      heights = new Float32Array(cols);
      backRidge = new Float32Array(cols);
      if (oldCols > 4) {
        const cap = height * 0.82;
        for (let i = 0; i < cols; i++) {
          const src = (i / Math.max(1, cols - 1)) * (oldCols - 1);
          const idx0 = Math.min(oldCols - 1, Math.floor(src));
          const idx1 = Math.min(oldCols - 1, idx0 + 1);
          const t = src - idx0;
          heights[i] = clamp(oldHeights[idx0] * (1 - t) + oldHeights[idx1] * t, 0, cap);
          const u = i / Math.max(1, cols - 1);
          backRidge[i] = driftBaseline(u).back;
        }
        const want = targetFlakeCount();
        while (flakes.length < want) flakes.push(spawnFlake(true));
        if (flakes.length > want) flakes.length = want;
      } else {
        seedDrift();
      }
      draw();
    }
    function riseOffset() {
      return smoothRise * Math.round(height * 0.18);
    }
    function carveSegment(x0, y0, x1, y1, radiusScale = 1) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.ceil(dist / 6));
      const speedBoost = clamp(dist / 16, 0, 1.4);
      const radius = (32 + speedBoost * 10) * radiusScale;
      const cRadius = Math.ceil(radius / STEP);
      const lift = riseOffset();
      let cleared = 0;

      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const sx = x0 + dx * t;
        const sy = y0 + dy * t;
        const centerCol = Math.round(sx / STEP);
        const startC = Math.max(0, centerCol - cRadius);
        const endC = Math.min(cols - 1, centerCol + cRadius);
        for (let c = startC; c <= endC; c++) {
          const distX = Math.abs(c * STEP - sx);
          if (distX >= radius) continue;
          const falloff = 1 - (distX / radius) ** 2;
          const curH = heights[c];
          if (curH <= 0.2) continue;
          const surfY = height - Math.min(height - 3, curH + lift);
          if (sy < surfY - 28 * radiusScale) continue;
          const scoop = Math.min(curH, (16 + speedBoost * 16) * falloff);
          heights[c] = Math.max(0, curH - scoop);
          cleared += scoop;
        }
      }

      if (cleared > 1.8) {
        const spawnCount = Math.min(5, Math.ceil(cleared / 22));
        for (let i = 0; i < spawnCount && puffs.length < MAX_PUFFS; i++) {
          puffs.push({
            x: x1 + (Math.random() - 0.5) * 16,
            y: clamp(y1 + (Math.random() - 0.5) * 8, 6, height - 3),
            vx: clamp(dx * 3.2, -160, 160) + (Math.random() - 0.5) * 65,
            vy: -40 - Math.random() * 70 + clamp(dy * 1.4, -45, 25),
            r: 1.0 + Math.random() * 1.9,
            life: 1
          });
        }
      }
    }
    function stepSimulation(dt) {
      const cap = height * 0.82;
      smoothRise += (targetRise - smoothRise) * (1 - Math.exp(-dt * 11));
      const lift = riseOffset();

      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.phase += dt * 1.9;
        let windPush = 0;
        if (pointerActive) {
          const pdx = f.x - px;
          const pdy = f.y - py;
          const d2 = pdx * pdx + pdy * pdy;
          if (d2 < 2400 && d2 > 1) {
            windPush = (pdx / Math.sqrt(d2)) * 45 * dt;
          }
        }
        f.x += (f.vx + Math.sin(f.phase) * 8) * dt + windPush;
        f.y += f.vy * dt;
        if (f.x < -6) f.x += width + 12;
        else if (f.x > width + 6) f.x -= width + 12;

        const col = clamp(Math.round(f.x / STEP), 0, cols - 1);
        const groundY = height - Math.min(height - 3, heights[col] + lift);
        if (f.y >= groundY) {
          // Collects organically only where each falling snowflake lands
          const deposit = 0.24 + f.r * 0.12;
          heights[col] = Math.min(cap, heights[col] + deposit);
          if (col > 0) heights[col - 1] = Math.min(cap, heights[col - 1] + deposit * 0.6);
          if (col < cols - 1) heights[col + 1] = Math.min(cap, heights[col + 1] + deposit * 0.6);
          if (col > 1) heights[col - 2] = Math.min(cap, heights[col - 2] + deposit * 0.25);
          if (col < cols - 2) heights[col + 2] = Math.min(cap, heights[col + 2] + deposit * 0.25);
          flakes[i] = spawnFlake(false);
        }
      }

      const maxDiff = 2.0;
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < cols - 1; i++) {
          const diff = heights[i] - heights[i + 1];
          if (diff > maxDiff) {
            const move = (diff - maxDiff) * 0.22;
            heights[i] -= move;
            heights[i + 1] += move;
          } else if (diff < -maxDiff) {
            const move = (-diff - maxDiff) * 0.22;
            heights[i + 1] -= move;
            heights[i] += move;
          }
        }
      }

      for (let i = puffs.length - 1; i >= 0; i--) {
        const p = puffs[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 240 * dt;
        p.vx *= Math.pow(0.28, dt);
        p.life -= dt * 1.9;
        if (p.life <= 0 || p.y > height + 8) {
          puffs.splice(i, 1);
        }
      }
    }
    function traceDriftPath(arr, extraLift) {
      const yAt = (i) => height - Math.min(height - 3, arr[i] + (arr[i] > 0.3 ? extraLift : 0));
      ctx.beginPath();
      ctx.moveTo(0, height);
      ctx.lineTo(0, yAt(0));
      for (let i = 0; i < cols - 1; i++) {
        const x1 = i * STEP;
        const y1 = yAt(i);
        const x2 = (i + 1) * STEP;
        const y2 = yAt(i + 1);
        ctx.quadraticCurveTo(x1, y1, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
      }
      ctx.lineTo(width, yAt(cols - 1));
      ctx.lineTo(width, height);
      ctx.closePath();
    }
    function draw() {
      if (disposed) return;
      ctx.clearRect(0, 0, width, height);
      const lift = riseOffset();

      // Distant background drift ridge
      traceDriftPath(backRidge, lift * 0.72);
      ctx.fillStyle = light ? "rgba(170, 193, 216, 0.36)" : "rgba(146, 177, 208, 0.16)";
      ctx.fill();

      // Falling snow settling onto the drift
      ctx.fillStyle = light ? "#6f8da4" : "#eef6ff";
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        ctx.globalAlpha = f.a;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Foreground interactive snowbank
      traceDriftPath(heights, lift);
      const bankGrad = ctx.createLinearGradient(0, Math.max(0, height - 32), 0, height);
      if (light) {
        bankGrad.addColorStop(0, "#ffffff");
        bankGrad.addColorStop(0.58, "#e6f0f9");
        bankGrad.addColorStop(1, "#c7daec");
      } else {
        bankGrad.addColorStop(0, "#f5fafe");
        bankGrad.addColorStop(0.55, "#dbe9f6");
        bankGrad.addColorStop(1, "#9eb8d0");
      }
      ctx.fillStyle = bankGrad;
      ctx.fill();

      // Specular frost crest rim
      const yAt = (i) => height - Math.min(height - 3, heights[i] + (heights[i] > 0.3 ? lift : 0));
      ctx.beginPath();
      ctx.moveTo(0, yAt(0));
      for (let i = 0; i < cols - 1; i++) {
        const x1 = i * STEP;
        const y1 = yAt(i);
        const x2 = (i + 1) * STEP;
        const y2 = yAt(i + 1);
        ctx.quadraticCurveTo(x1, y1, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
      }
      ctx.strokeStyle = light ? "rgba(255, 255, 255, 0.9)" : "rgba(255, 255, 255, 0.72)";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Cursor sweep powder bursts
      if (puffs.length) {
        ctx.fillStyle = light ? "#ffffff" : "#f4f9ff";
        for (let i = 0; i < puffs.length; i++) {
          const p = puffs[i];
          ctx.globalAlpha = Math.max(0, p.life) * 0.85;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, TAU);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      // Subtle radial cursor aura when hovering inside snowbank
      if (pointerActive) {
        const aura = ctx.createRadialGradient(px, py, 2, px, py, 28);
        aura.addColorStop(0, light ? "rgba(180, 212, 240, 0.25)" : "rgba(220, 238, 255, 0.16)");
        aura.addColorStop(1, "rgba(220, 238, 255, 0)");
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(px, py, 28, 0, TAU);
        ctx.fill();
      }
    }
    function tick(now) {
      frame = 0;
      if (!running || document.hidden || disposed) return;
      if (previous && now - previous < 30) {
        schedule();
        return;
      }
      const dt = previous ? Math.min((now - previous) / 1000, 0.05) : 0.016;
      previous = now;
      clock += dt;
      stepSimulation(dt);
      draw();
      schedule();
    }
    function schedule() {
      if (running && !frame && !document.hidden && !disposed) {
        frame = requestAnimationFrame(tick);
      }
    }
    function setRunning(value) {
      running = value;
      if (running) schedule();
      else if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
        previous = 0;
      }
    }
    let touchCarvingId = null;
    let touchDrawScheduled = false;
    function carveAt(clientX, clientY, isTouch) {
      if (document.body.classList.contains("is-subview")) {
        pointerActive = false;
        return false;
      }
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      const topMargin = isTouch ? 28 : 10;
      if (clientY < rect.top - topMargin || clientY > rect.bottom + 12) {
        pointerActive = false;
        return false;
      }
      const nextX = clamp(clientX - rect.left, 0, width);
      const nextY = clamp(clientY - rect.top, 0, height);
      if (!pointerActive) {
        lastPx = nextX;
        lastPy = nextY;
      }
      pointerActive = true;
      px = nextX;
      py = nextY;
      carveSegment(lastPx, lastPy, px, py, isTouch ? 1.35 : 1);
      lastPx = px;
      lastPy = py;
      if (!running && !touchDrawScheduled) {
        touchDrawScheduled = true;
        requestAnimationFrame(() => {
          touchDrawScheduled = false;
          draw();
        });
      }
      return true;
    }
    function updatePointer(event) {
      if (event.pointerType === "touch") return;
      if (!running && event.type === "pointermove") return;
      carveAt(event.clientX, event.clientY, false);
    }
    function onTouchStart(event) {
      if (!event.changedTouches?.length) return;
      const t = event.changedTouches[0];
      if (carveAt(t.clientX, t.clientY, true)) {
        touchCarvingId = t.identifier;
      }
    }
    function onTouchMove(event) {
      if (!event.touches?.length) return;
      let t = null;
      for (let i = 0; i < event.touches.length; i++) {
        if (touchCarvingId === null || event.touches[i].identifier === touchCarvingId) {
          t = event.touches[i];
          break;
        }
      }
      if (!t) return;
      const hit = carveAt(t.clientX, t.clientY, true);
      if (hit && touchCarvingId !== null && event.cancelable) {
        event.preventDefault();
      } else if (!hit) {
        touchCarvingId = null;
      }
    }
    function onTouchEnd() {
      touchCarvingId = null;
      pointerActive = false;
    }
    function clearPointer() {
      pointerActive = false;
    }

    function onScroll() {
      const y = window.scrollY || 0;
      const dy = y - lastScrollY;
      lastScrollY = y;
      if (dy < 0) {
        targetRise = clamp(targetRise + (-dy) * 0.009, 0, 1);
      } else if (dy > 0) {
        targetRise = clamp(targetRise - dy * 0.01, 0, 1);
      }
      if (!running) {
        smoothRise = targetRise;
        draw();
      }
    }

    const theme = new MutationObserver(() => {
      light = document.documentElement.dataset.theme === "light";
      draw();
    });
    const bankSize = window.ResizeObserver && new ResizeObserver(() => {
      resize();
    });
    if (bankSize) bankSize.observe(canvas);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("pointerdown", updatePointer, { passive: true });
    window.addEventListener("pointermove", updatePointer, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("blur", clearPointer);
    const onResize = () => resize();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    resize();

    return {
      setRunning,
      dispose() {
        disposed = true;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        theme.disconnect();
        bankSize?.disconnect();
        window.removeEventListener("pointerdown", updatePointer);
        window.removeEventListener("pointermove", updatePointer);
        window.removeEventListener("touchstart", onTouchStart);
        window.removeEventListener("touchmove", onTouchMove);
        window.removeEventListener("touchend", onTouchEnd);
        window.removeEventListener("touchcancel", onTouchEnd);
        window.removeEventListener("blur", clearPointer);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", onResize);
      }
    };
  }

  function mount({ movies, selectTitle, viewDetails }) {
    const T = window.THREE;
    const css3d = window.MovieCSS3D;
    const stage = byId("hero-exhibit");
    const reel = byId("poster-reel");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    function isReducedMotion() {
      const pref = document.documentElement.dataset.motionPref;
      if (pref === "reduced") return true;
      if (pref === "full") return false;
      return reduced.matches;
    }
    function isSnowEnabled() {
      return document.documentElement.dataset.snow !== "off" && document.documentElement.dataset.tv !== "on";
    }
    function isTvMode() {
      return document.documentElement.dataset.tv === "on";
    }
    const pickTime = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pick-time")) || 360;
    const useThree = Boolean(T && css3d);
    const camera = useThree ? new T.PerspectiveCamera(36, 1, .1, 5000) : null;
    const scene = useThree ? new T.Scene() : null;
    const renderer = useThree ? new css3d.CSS3DRenderer() : null;
    const surface = renderer ? renderer.domElement : document.createElement("div");
    surface.className = "reel-surface";
    const empty = document.createElement("p");
    empty.className = "reel-empty";
    empty.textContent = "No posters match this selection. Try another mood or change your filters.";
    empty.hidden = true;
    stage.replaceChildren(surface, empty);

    const cards = new Map(movies.map((movie) => [
      movie.id,
      { movie, button: null, img: null, object: null, index: -1, shown: false }
    ]));

    function ensureCard(rec) {
      if (rec.button) return rec;
      const movie = rec.movie;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reel-cover";
      button.dataset.reelId = movie.id;
      button.tabIndex = -1;
      button.draggable = false;
      button.setAttribute("aria-label", "Feature " + movie.title);
      const img = new Image();
      img.alt = "";
      img.draggable = false;
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      [img.width, img.height] = movie.posterSize || [500, 750];
      img.addEventListener("error", () => {
        if (img.dataset.fallbackApplied) return;
        img.dataset.fallbackApplied = "1";
        const label = encodeURIComponent(String(movie.title || "Title").slice(0, 24));
        img.src = `data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 500 750'%3E%3Crect width='500' height='750' fill='%2316181f'/%3E%3Ctext x='32' y='660' fill='%23f7f6f6' font-family='Helvetica,Arial,sans-serif' font-size='26'%3E${label}%3C/text%3E%3C/svg%3E`;
      });
      button.append(img);
      rec.button = button;
      rec.img = img;
      rec.object = useThree ? new css3d.CSS3DObject(button) : null;
      return rec;
    }

    let list = [], selected = "", position = 0, goal = 0, requestedLanding = null;
    let width = 1, height = 1, frontHeight = 1, stride = 1;
    let spinFrame = 0, dragFrame = 0, dragLean = 0, timer = 0, drag = null, suppressClickUntil = 0;
    let visible = true, hovered = false, suspended = false;
    let activeRecs = new Set();
    const stillPrefetched = new Set();
    const snow = snowfall(byId("snowfall"));
    const drift = snowBank(byId("snow-bank"));

    // Windowed O(1) render: attach and update only the ~5-7 cards inside the visible arc.
    function render(lean = 0) {
      const size = list.length;
      const nextActive = new Set();

      const tv = isTvMode();
      const maxArc = tv ? 2.2 : 2.65;
      if (size > 0) {
        const center = Math.round(position);
        const seenIdx = new Set();
        for (let offset = -5; offset <= 5; offset++) {
          const idx = wrap(center + offset, size);
          if (seenIdx.has(idx)) continue;
          seenIdx.add(idx);
          const movie = list[idx];
          const rec = movie ? cards.get(movie.id) : null;
          if (!rec) continue;
          const d = distance(idx - position, size);
          const amount = Math.abs(d);
          ensureCard(rec);
          if (!rec.img.hasAttribute("src")) rec.img.src = rec.movie.poster;
          if (Math.abs(offset) <= 3 && rec.movie.still && !stillPrefetched.has(rec.movie.still)) {
            if (stillPrefetched.size > 120) stillPrefetched.clear();
            stillPrefetched.add(rec.movie.still);
            const bg = new Image();
            bg.decoding = "async";
            bg.referrerPolicy = "no-referrer";
            bg.src = rec.movie.still;
          }
          if (amount >= maxArc) continue;

          nextActive.add(rec);
          rec._d = d;
          rec._amount = amount;
        }
      }

      for (const rec of activeRecs) {
        if (!nextActive.has(rec)) {
          rec.shown = false;
          if (rec.object) {
            rec.object.visible = false;
            if (rec.object.parent === scene) scene.remove(rec.object);
          } else if (rec.button) {
            rec.button.hidden = true;
          }
          if (rec.button) rec.button.setAttribute("aria-hidden", "true");
        }
      }

      for (const rec of nextActive) {
        const d = rec._d;
        const amount = rec._amount;
        if (rec.object) {
          if (rec.object.parent !== scene) scene.add(rec.object);
          rec.object.visible = true;
        } else {
          if (rec.button.parentNode !== surface) surface.append(rec.button);
          rec.button.hidden = false;
        }
        if (!rec.shown) {
          rec.shown = true;
          rec.button.setAttribute("aria-hidden", "false");
        }
        if (!rec.img.hasAttribute("src")) rec.img.src = rec.movie.poster;
        const reach = Math.min(amount, 1) + Math.max(0, amount - 1) * (tv ? .86 : .80);
        const x = Math.sign(d) * stride * reach;
        const y = -Math.min(amount, 2.3) * height * (tv ? .026 : .043);
        const z = -frontHeight * ((tv ? .22 : .24) * amount + .046 * amount * amount);
        const yaw = -Math.sign(d) * Math.min(amount * (tv ? .48 : .64), tv ? .82 : 1.06);
        const roll = -clamp(d, -2.3, 2.3) * (tv ? .035 : .075) + lean * Math.max(0, 1 - amount / maxArc);
        const [pw, ph] = rec.movie.posterSize || [500, 750];
        const posterRatio = pw / ph;
        const scale = frontHeight * posterRatio / 200;
        rec.button.style.opacity = String(clamp((maxArc - amount) * 1.7, 0, 1) * (1 - Math.min(tv ? .32 : .21, amount * (tv ? .14 : .09))));
        rec.button.dataset.front = String(rec.movie.id === selected);
        if (rec.object) {
          rec.object.position.set(x, y, z);
          rec.object.rotation.set(-.025 * Math.min(amount, 2), yaw, roll);
          rec.object.scale.setScalar(scale);
        } else {
          const perspectiveScale = 1 / (1 - z / (height * 1.55));
          rec.button.style.left = "50%";
          rec.button.style.top = "50%";
          rec.button.style.zIndex = String(100 - Math.round(amount * 20));
          rec.button.style.transform = "translate(-50%,-50%) translate(" + x * perspectiveScale + "px," + (-y * perspectiveScale) +
            "px) perspective(720px) rotateY(" + yaw + "rad) rotateZ(" + (-roll) + "rad) scale(" + scale * perspectiveScale + ")";
        }
      }

      activeRecs = nextActive;
      if (renderer) renderer.render(scene, camera);
    }
    function resize() {
      const tv = isTvMode();
      width = Math.max(1, stage.clientWidth);
      height = Math.max(1, stage.clientHeight);
      frontHeight = tv ? Math.min(height * .91, width * .66) : Math.min(height * .87, width * .77);
      stride = tv ? Math.min(width * .31, frontHeight * .68) : Math.min(width * .274, frontHeight * .59);
      if (renderer) {
        renderer.setSize(width, height);
        camera.aspect = width / height;
        camera.position.z = height / (2 * Math.tan(camera.fov * Math.PI / 360));
        camera.updateProjectionMatrix();
      }
      render();
    }
    function cancelSpin() {
      if (spinFrame) cancelAnimationFrame(spinFrame);
      if (dragFrame) cancelAnimationFrame(dragFrame);
      spinFrame = 0;
      dragFrame = 0;
    }
    function settle(landing, instantly) {
      cancelSpin();
      goal = landing;
      if (instantly || isReducedMotion() || suspended || document.hidden || !visible || Math.abs(landing - position) < .001) {
        position = landing;
        render();
        return;
      }
      const span = clamp(landing - position, -2.4, 2.4);
      const start = landing - span;
      const begin = performance.now();
      function tick(now) {
        const t = clamp((now - begin) / pickTime, 0, 1);
        position = start + span * (1 - Math.pow(1 - t, 3));
        render(Math.sin(t * Math.PI) * Math.sign(span) * .105);
        spinFrame = t < 1 ? requestAnimationFrame(tick) : 0;
      }
      spinFrame = requestAnimationFrame(tick);
    }
    function choose(landing, announce) {
      if (!list.length) return;
      requestedLanding = Math.round(landing);
      const item = list[wrap(requestedLanding, list.length)];
      try { selectTitle(item.id, announce); }
      finally { requestedLanding = null; }
    }
    function advance(direction, announce = true) {
      if (list.length > 1) choose(goal + direction, announce);
    }
    function mayRoll() {
      return !isTvMode() && !isReducedMotion() && !suspended && !document.hidden && visible && !hovered && !drag &&
        list.length > 1 && !reel.contains(document.activeElement) && !document.querySelector("dialog[open]");
    }
    function restartIdle() {
      clearTimeout(timer);
      if (mayRoll()) timer = window.setTimeout(() => { if (mayRoll()) advance(1, false); }, 6800);
    }
    let scrolling = false, scrollPauseTimer = 0;
    function updateMotion() {
      const reducedNow = isReducedMotion();
      const snowNow = isSnowEnabled();
      document.documentElement.dataset.motion = reducedNow ? "paused" : "running";
      const canAnimate = !reducedNow && !suspended && !document.hidden && !scrolling;
      const reelActive = canAnimate && visible && !document.querySelector("dialog[open]");
      snow.setRunning(canAnimate && snowNow);
      drift.setRunning(canAnimate && snowNow);
      if (!reelActive && !drag) settle(goal, true);
      restartIdle();
    }
    function sync(nextList, id) {
      const different = list.length !== nextList.length || list.some((movie, i) => movie.id !== nextList[i].id);
      if (different) {
        cards.forEach((rec) => { rec.index = -1; });
        nextList.forEach((movie, i) => { cards.get(movie.id).index = i; });
      }
      list = nextList;
      selected = id;
      const index = id ? cards.get(id).index : -1;
      const movie = list[index];
      const total = list.length;
      empty.hidden = Boolean(movie);
      surface.hidden = !movie;
      byId("reel-prev").disabled = total < 2;
      byId("reel-next").disabled = total < 2;
      byId("reel-details").disabled = !movie;
      byId("reel-title").textContent = movie ? movie.title : "No matching titles";
      byId("reel-meta").textContent = movie ? [movie.year, movie.type === "tv" ? "TV series" : "Movie", movie.runtime].filter(Boolean).join(" · ") : "";
      byId("reel-details").setAttribute("aria-label", movie ? "View details for " + movie.title : "No movie selected");
      const label = byId("reel-count");
      label.textContent = String(index + 1).padStart(2, "0") + " / " + String(total).padStart(2, "0");
      label.setAttribute("aria-label", movie ? "Title " + (index + 1) + " of " + total : "No titles");
      let landing = 0;
      if (movie) {
        landing = different ? index : position + distance(index - position, total);
        if (!different && requestedLanding !== null) landing = requestedLanding;
        landing = Math.round(landing);
      }
      settle(landing, different || !movie);
      restartIdle();
    }

    byId("reel-prev").addEventListener("click", () => advance(-1));
    byId("reel-next").addEventListener("click", () => advance(1));
    byId("reel-details").addEventListener("click", () => { if (selected) viewDetails(); });
    stage.addEventListener("keydown", (event) => {
      if (!list.length) return;
      switch (event.key) {
        case "ArrowLeft": advance(-1); break;
        case "ArrowRight": advance(1); break;
        case "Home": choose(0, true); break;
        case "End": choose(list.length - 1, true); break;
        case "Enter": case " ": viewDetails(); break;
        default: return;
      }
      event.preventDefault();
    });
    stage.addEventListener("click", (event) => {
      if (performance.now() < suppressClickUntil) return;
      const button = event.target.closest("[data-reel-id]");
      if (!button) return;
      stage.focus({ preventScroll: true });
      if (button.dataset.reelId === selected) viewDetails();
      else selectTitle(button.dataset.reelId, true);
    });

    stage.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "touch") return;
      if (!event.isPrimary || event.button !== 0 || list.length < 2) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: position, active: false };
      restartIdle();
    });
    stage.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch") return;
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.active) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
        if (Math.abs(dy) > Math.abs(dx)) { drag = null; restartIdle(); return; }
        cancelSpin();
        drag.start = position;
        drag.active = true;
        stage.dataset.dragging = "true";
        stage.setPointerCapture(event.pointerId);
      }
      position = drag.start - dx / Math.max(65, stride);
      dragLean = clamp(-dx / width, -.13, .13);
      if (!isReducedMotion() && !dragFrame) {
        dragFrame = requestAnimationFrame(() => {
          dragFrame = 0;
          if (drag) render(dragLean);
        });
      }
    });
    function release(event, cancelled) {
      if (event.pointerType === "touch") return;
      if (!drag || drag.id !== event.pointerId) return;
      if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = 0; }
      const gesture = drag;
      drag = null;
      delete stage.dataset.dragging;
      if (gesture.active) {
        suppressClickUntil = performance.now() + 420;
        if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
        if (cancelled) settle(goal, true);
        else {
          const dx = event.clientX - gesture.x;
          let landing = Math.round(position);
          if (landing === goal && Math.abs(dx) > 32) landing = goal - Math.sign(dx);
          stage.focus({ preventScroll: true });
          choose(landing, true);
        }
      }
      restartIdle();
    }
    window.addEventListener("pointerup", (event) => release(event, false));
    window.addEventListener("pointercancel", (event) => release(event, true));
    stage.addEventListener("lostpointercapture", (event) => release(event, true));

    let touchDrag = null;
    stage.addEventListener("touchstart", (event) => {
      if (list.length < 2 || event.touches.length !== 1) { touchDrag = null; return; }
      const t = event.touches[0];
      touchDrag = { id: t.identifier, x: t.clientX, y: t.clientY, start: position, active: false };
      restartIdle();
    }, { passive: true });
    stage.addEventListener("touchmove", (event) => {
      if (!touchDrag || !event.touches.length) return;
      let t = null;
      for (let i = 0; i < event.touches.length; i++) {
        if (event.touches[i].identifier === touchDrag.id) { t = event.touches[i]; break; }
      }
      if (!t) return;
      const dx = t.clientX - touchDrag.x;
      const dy = t.clientY - touchDrag.y;
      if (!touchDrag.active) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
        if (Math.abs(dy) > Math.abs(dx) * 1.25) { touchDrag = null; restartIdle(); return; }
        cancelSpin();
        touchDrag.start = position;
        touchDrag.active = true;
        stage.dataset.dragging = "true";
      }
      if (event.cancelable) event.preventDefault();
      position = touchDrag.start - dx / Math.max(55, stride);
      dragLean = clamp(-dx / width, -.13, .13);
      if (!isReducedMotion() && !dragFrame) {
        dragFrame = requestAnimationFrame(() => {
          dragFrame = 0;
          if (touchDrag) render(dragLean);
        });
      }
    }, { passive: false });
    function finishTouch(event, cancelled) {
      if (!touchDrag) return;
      const gesture = touchDrag;
      touchDrag = null;
      if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = 0; }
      delete stage.dataset.dragging;
      if (gesture.active) {
        suppressClickUntil = performance.now() + 420;
        let endX = gesture.x;
        const changed = event.changedTouches;
        if (changed) {
          for (let i = 0; i < changed.length; i++) {
            if (changed[i].identifier === gesture.id) { endX = changed[i].clientX; break; }
          }
        }
        if (cancelled) settle(goal, true);
        else {
          const dx = endX - gesture.x;
          let landing = Math.round(position);
          if (landing === goal && Math.abs(dx) > 22) landing = goal - Math.sign(dx);
          choose(landing, true);
        }
      }
      restartIdle();
    }
    stage.addEventListener("touchend", (event) => finishTouch(event, false), { passive: true });
    stage.addEventListener("touchcancel", (event) => finishTouch(event, true), { passive: true });
    reel.addEventListener("pointerenter", (event) => { if (event.pointerType !== "touch") { hovered = true; restartIdle(); } });
    reel.addEventListener("pointerleave", () => { hovered = false; restartIdle(); });
    reel.addEventListener("focusin", restartIdle);
    reel.addEventListener("focusout", () => queueMicrotask(restartIdle));
    document.addEventListener("pointerdown", restartIdle, { passive: true });
    document.addEventListener("visibilitychange", updateMotion);
    reduced.addEventListener("change", updateMotion);

    window.addEventListener("scroll", () => {
      if (!scrolling) {
        scrolling = true;
        snow.setRunning(false);
        drift.setRunning(false);
      }
      clearTimeout(scrollPauseTimer);
      scrollPauseTimer = window.setTimeout(() => {
        scrolling = false;
        updateMotion();
      }, 150);
    }, { passive: true });
    const dialogs = new MutationObserver(updateMotion);
    document.querySelectorAll("dialog").forEach((dialog) => dialogs.observe(dialog, { attributes: true, attributeFilter: ["open"] }));
    const prefsObserver = new MutationObserver(() => {
      updateMotion();
      resize();
    });
    prefsObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion-pref", "data-snow", "data-tv"] });
    const visibility = window.IntersectionObserver && new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= .15;
      if (!visible && !drag) settle(goal, true);
      updateMotion();
    }, { threshold: [0, .15, .4] });
    if (visibility) visibility.observe(reel);
    const size = window.ResizeObserver && new ResizeObserver(resize);
    if (size) size.observe(stage);
    else window.addEventListener("resize", resize);

    window.addEventListener("pagehide", (event) => {
      suspended = true;
      cancelSpin();
      clearTimeout(timer);
      snow.setRunning(false);
      drift.setRunning(false);
      if (!event.persisted) {
        dialogs.disconnect();
        prefsObserver.disconnect();
        visibility?.disconnect();
        size?.disconnect();
        snow.dispose();
        drift.dispose();
        if (scene) scene.clear();
      }
    });
    window.addEventListener("pageshow", () => { suspended = false; resize(); updateMotion(); });
    resize();
    updateMotion();
    return { sync };
  }
  window.WinterCinema = { mount };
})();
