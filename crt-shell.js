// CRT shell renderer (WebGL2).
// Draws the monitor's whole front surface (curved case, sloped bezel, curved glass edge,
// badge, vents, knobs, power LED) as one lit height field. The screen itself stays real
// HTML underneath (readable by search engines and screen readers); this canvas sits on top
// with pointer-events: none and is transparent over the glass except for edge shadow and
// reflections. It's static, so it only redraws on resize or when the curvature toggles.
// Without WebGL2 the page keeps its CSS-only monitor.
(function () {
  const crt = document.querySelector('.crt');
  if (!crt || !window.CRT) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'crt-shell';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return;

  const VS = `#version 300 es
  in vec2 aPos;
  void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const FS = `#version 300 es
  precision highp float;
  uniform vec2 uSize;       // canvas size, CSS px
  uniform float uDpr;
  uniform float uCaseR;
  uniform vec4 uRecess;     // x, y, w, h (CSS px, relative to the case)
  uniform float uRecessR;
  uniform vec4 uScreen;
  uniform float uScreenR;
  uniform float uWarp;      // lens strength over the whole monitor (same formula as the page)
  uniform vec4 uKnob0;      // x, y, r
  uniform vec4 uKnob1;
  uniform vec3 uLed;        // x, y, r
  uniform sampler2D uDecal; // r: albedo (128 = plain plastic), g: height (128 = flush)
  out vec4 outColor;

  float sdRR(vec2 p, vec2 c, vec2 hs, float r) {
    vec2 q = abs(p - c) - hs + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  vec2 warpOff(vec2 uv, vec2 size, float k) {
    return vec2(uv.x * k * uv.y * uv.y * size.x * 0.5, uv.y * k * uv.x * uv.x * size.y * 0.5);
  }
  // one barrel lens over the whole monitor: each pixel shows the surface at lens(p)
  vec2 lens(vec2 p) { return p + warpOff(p / uSize * 2.0 - 1.0, uSize, uWarp); }
  float sdOpening(vec2 p) { return sdRR(p, uScreen.xy + uScreen.zw * 0.5, uScreen.zw * 0.5, uScreenR); }
  float sdRecess(vec2 p) { return sdRR(p, uRecess.xy + uRecess.zw * 0.5, uRecess.zw * 0.5, uRecessR); }

  const float FILLET = 16.0;  // rounded-over case edge
  const float DEPTH  = 24.0;  // how far the bezel drops to the glass
  const float LIP    = 3.0;   // small rounded lip where the bezel starts

  // height of the front surface (px toward the viewer)
  float H(vec2 p) {
    vec2 n = p / uSize * 2.0 - 1.0;
    float h = 26.0 * (1.0 - 0.7 * n.x * n.x) * (1.0 - 0.7 * n.y * n.y);   // gently domed front
    float dc = sdRR(p, uSize * 0.5, uSize * 0.5, uCaseR);
    float e = clamp(-dc / FILLET, 0.0, 1.0);
    h -= FILLET * (1.0 - sqrt(max(1.0 - (1.0 - e) * (1.0 - e), 0.0)));   // quarter-round edge
    float dr = sdRecess(p);
    if (dr < 0.0) {
      float ds = sdOpening(p);
      float t = clamp(-dr / max(-dr + max(ds, 0.0), 1e-3), 0.0, 1.0);    // 0 at bezel edge, 1 at glass
      h -= DEPTH * (t * 0.6 + 0.4 * smoothstep(0.0, 1.0, t));
      float l = clamp(-dr / LIP, 0.0, 1.0);
      h -= LIP * (1.0 - sqrt(max(1.0 - (1.0 - l) * (1.0 - l), 0.0))) * 0.6;
      if (ds < 0.0) {                                                    // the glass bulges out
        vec2 c = uScreen.xy + uScreen.zw * 0.5;
        vec2 g = (p - c) / (uScreen.zw * 0.5);
        h += 10.0 * (1.0 - 0.8 * g.x * g.x) * (1.0 - 0.8 * g.y * g.y);
      }
    }
    h += (texture(uDecal, p / uSize).g - 0.5) * 6.0;                     // engraved badge, vents
    for (int i = 0; i < 2; i++) {                                        // knobs: little domes
      vec4 k = i == 0 ? uKnob0 : uKnob1;
      float d = length(p - k.xy);
      if (d < k.z) h += sqrt(k.z * k.z - d * d) * 0.9;
    }
    return h;
  }

  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

  void main() {
    vec2 q = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;  // CSS px, y down
    float px = 1.0 / uDpr;
    vec2 p = lens(q);   // the point of the (flat) monitor shown at this pixel

    float dSil = sdRR(p, uSize * 0.5, uSize * 0.5, uCaseR);
    float alpha = clamp(0.5 - dSil / px, 0.0, 1.0);
    if (alpha <= 0.0) { outColor = vec4(0.0); return; }

    float ds = sdOpening(p);
    vec3 L = normalize(vec3(-0.30, -0.62, 0.72));   // light from upper left, in front
    vec3 V = vec3(0.0, 0.0, 1.0);

    // ---- glass: transparent, only edge shadow + reflections over the HTML screen ----
    if (ds < -0.5 * px) {
      vec2 c = uScreen.xy + uScreen.zw * 0.5;
      vec2 g = (p - c) / (uScreen.zw * 0.5);
      float edge = 1.0 - smoothstep(0.0, 16.0, -ds);              // bezel's shadow on the tube
      float vig = smoothstep(0.75, 1.5, length(g * vec2(0.92, 1.0)));
      float shade = clamp(edge * edge * 0.7 + vig * 0.3, 0.0, 0.85);
      // soft reflection of a room light in the upper left of the bulging glass
      float spot = exp(-pow(length((g - vec2(-0.52, -0.58)) * vec2(1.0, 1.6)) / 0.38, 2.0));
      float fres = pow(clamp(length(g) / 1.4, 0.0, 1.0), 4.0) * 0.05;  // edges catch a little light
      vec3 light = vec3(0.92, 0.97, 1.0) * (spot * 0.06 + fres);
      outColor = vec4(light, shade);
      return;
    }

    // ---- plastic: case front, bezel, knobs ----
    vec2 ex = vec2(1.0, 0.0), ey = vec2(0.0, 1.0);
    vec3 n = normalize(vec3(H(lens(q - ex)) - H(lens(q + ex)), H(lens(q - ey)) - H(lens(q + ey)), 2.0));
    vec4 decal = texture(uDecal, p / uSize);
    vec3 albedo = mix(vec3(0.905, 0.885, 0.825), vec3(0.735, 0.705, 0.635), p.y / uSize.y);
    albedo *= decal.r / 0.502;
    albedo *= 0.985 + 0.03 * hash(floor(p * uDpr));                 // fine plastic grain
    float diff = max(dot(n, L), 0.0);
    float spec = pow(max(dot(reflect(-L, n), V), 0.0), 28.0);
    vec3 col = albedo * (0.40 + 0.78 * diff) + spec * 0.16;

    float dr = sdRecess(p);
    if (dr < 0.0) {                                                  // deeper into the bezel = less light
      float t = clamp(-dr / max(-dr + max(ds, 0.0), 1e-3), 0.0, 1.0);
      col *= 1.0 - 0.32 * t * t;
      col *= 0.35 + 0.65 * smoothstep(-0.5, 2.5, ds);                // crisp dark seam at the glass
    }
    // power LED
    float dl = length(p - uLed.xy);
    float led = smoothstep(uLed.z, uLed.z - 1.2, dl);
    col = mix(col, vec3(0.45, 1.0, 0.68), led);
    col += vec3(0.15, 0.9, 0.45) * exp(-pow(dl / (uLed.z * 2.6), 2.0)) * 0.35 * (1.0 - led);

    // blend the plastic into the glass over ~1px so the opening edge is antialiased
    float a = alpha * clamp(0.5 + ds / px, 0.0, 1.0);
    outColor = vec4(col * a, a);
  }`;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  let prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (err) {
    console.warn('CRT shell: falling back to CSS monitor', err);
    return;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  const U = name => gl.getUniformLocation(prog, name);
  const tex = gl.createTexture();

  const rel = el => {
    const a = el.getBoundingClientRect(), b = crt.getBoundingClientRect();
    return { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
  };

  // Badge lettering and vent slots, painted as albedo + height so the shader lights them
  function paintDecals(W, H, dpr) {
    const c = document.createElement('canvas');
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    g.fillStyle = 'rgb(128,128,0)';
    g.fillRect(0, 0, W, H);
    const badge = document.querySelector('.crt-badge');
    if (badge && badge.offsetParent) {
      const r = rel(badge), small = badge.querySelector('small');
      g.textBaseline = 'middle';
      g.fillStyle = 'rgb(84,104,0)';                     // darker + engraved
      const draw = (text, x, y, font, spacing) => {
        g.font = font;
        for (const ch of text) { g.fillText(ch, x, y); x += g.measureText(ch).width + spacing; }
        return x;
      };
      const big = parseFloat(getComputedStyle(badge).fontSize);
      let x = draw('ATM-750', r.x, r.y + r.h / 2, `700 ${big}px "Helvetica Neue", Helvetica, Arial, sans-serif`, big * 0.24);
      if (small && small.offsetParent) {
        const s = parseFloat(getComputedStyle(small).fontSize);
        draw('MONOCHROME', x + big * 0.6, r.y + r.h / 2, `400 ${s}px "Helvetica Neue", Helvetica, Arial, sans-serif`, s * 0.3);
      }
    }
    const vents = document.querySelector('.crt-vents');
    if (vents && vents.offsetParent) {
      const r = rel(vents);
      g.fillStyle = 'rgb(70,40,0)';                      // dark recessed slots
      for (let x = r.x; x < r.x + r.w - 2; x += 7) {
        g.beginPath();
        g.roundRect ? g.roundRect(x, r.y, 3, r.h, 1.5) : g.rect(x, r.y, 3, r.h);
        g.fill();
      }
    }
    return c;
  }

  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = crt.clientWidth, H = crt.clientHeight;
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);

    const recessEl = document.querySelector('.crt-recess');
    const screenEl = document.querySelector('.crt-screen');
    const rs = getComputedStyle(recessEl);
    const rr = rel(recessEl);
    // the recess's padding box is where the screen sits; its border is the bezel
    const recess = rr;
    const screen = rel(screenEl);
    const knobs = [...document.querySelectorAll('.crt-knob')].filter(k => k.offsetParent).map(rel);
    const led = document.querySelector('.crt-led');
    const ledR = led && led.offsetParent ? rel(led) : null;

    gl.uniform2f(U('uSize'), W, H);
    gl.uniform1f(U('uDpr'), dpr);
    gl.uniform1f(U('uCaseR'), parseFloat(getComputedStyle(crt).borderTopLeftRadius) || 30);
    gl.uniform4f(U('uRecess'), recess.x, recess.y, recess.w, recess.h);
    gl.uniform1f(U('uRecessR'), parseFloat(rs.borderTopLeftRadius) || 24);
    gl.uniform4f(U('uScreen'), screen.x, screen.y, screen.w, screen.h);
    gl.uniform1f(U('uScreenR'), parseFloat(getComputedStyle(screenEl).borderTopLeftRadius) || 20);
    gl.uniform1f(U('uWarp'), window.CRT.warp());
    const k = (i, loc) => { const r = knobs[i]; gl.uniform4f(U(loc), r ? r.x + r.w / 2 : -99, r ? r.y + r.h / 2 : -99, r ? r.w / 2 : 0, 0); };
    k(0, 'uKnob0'); k(1, 'uKnob1');
    gl.uniform3f(U('uLed'), ledR ? ledR.x + ledR.w / 2 : -99, ledR ? ledR.y + ledR.h / 2 : -99, ledR ? ledR.w / 2 : 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paintDecals(W, H, dpr));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(U('uDecal'), 0);

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  crt.appendChild(canvas);
  document.documentElement.classList.add('gl');
  let pending = 0;
  const redraw = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(draw); };
  window.CRT.redraw = redraw;
  window.addEventListener('resize', redraw);
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); document.documentElement.classList.remove('gl'); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(redraw);
  redraw();
})();
