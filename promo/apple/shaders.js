'use strict';
// WebGL2 GLSL 300 es 电影级光影与液态玻璃折射着色器引擎

(function (global) {
  const VERT_QUAD = `#version 300 es
    precision highp float;
    const vec2 POS[4] = vec2[4](
      vec2(-1.0, -1.0),
      vec2( 1.0, -1.0),
      vec2(-1.0,  1.0),
      vec2( 1.0,  1.0)
    );
    out vec2 vUv;
    void main() {
      vec2 p = POS[gl_VertexID];
      vUv = p * 0.5 + 0.5;
      gl_Position = vec4(p, 0.0, 1.0);
    }
  `;

  // 片段着色器：Apple 演播室体积光幕 + 音频律动波环 + 暗黑镜面地面 + 液态玻璃折射棱镜 + 胶片防断层微颗粒
  const FRAG_STAGE = `#version 300 es
    precision highp float;
    in vec2 vUv;
    out vec4 fragColor;

    uniform float uTime;
    uniform vec2 uRes;
    uniform vec3 uColA;       // 主极光色
    uniform vec3 uColB;       // 副极光色
    uniform vec3 uColC;       // 边缘点缀色
    uniform float uLightMode; // 0 = 暗黑演播室, 1 = Apple 白底演播室 (#f5f5f7)
    uniform float uFloor;     // 底部演播室反射强度 0..1
    uniform float uAurora;    // 体积光幕强度 0..1.5
    uniform float uPrism;     // Act 1 液态玻璃棱镜显隐 0..1
    uniform float uPrismSpin; // 棱镜光线扫角
    uniform float uBass;      // 音频低频能量 0..1
    uniform float uBeat;      // 音频节拍脉冲 0..1
    uniform float uRms;       // 音频整体能量 0..1

    // 高质量无伪影伪随机哈希（用于细腻胶片微颗粒，彻底消除 H.264 暗部色彩断层）
    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float a = hash12(i);
      float b = hash12(i + vec2(1.0, 0.0));
      float c = hash12(i + vec2(0.0, 1.0));
      float d = hash12(i + vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float amp = 0.52;
      mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
      for (int i = 0; i < 4; i++) {
        v += amp * noise(p);
        p = rot * p * 2.04 + vec2(1.7, 9.2);
        amp *= 0.5;
      }
      return v;
    }

    // 超椭圆圆角矩形 SDF（Apple 标志性连续曲率圆角近似）
    float sdRoundedBox(vec2 p, vec2 b, float r) {
      vec2 q = abs(p) - b + r;
      return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
    }

    // 采样背后流光声波丝带（供液态玻璃棱镜折射）
    vec3 sampleSoundRibbons(vec2 uv, float t) {
      vec3 col = vec3(0.0);
      float aspect = uRes.x / uRes.y;
      vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        float freq = 2.4 + fi * 0.85;
        float speed = 0.9 + fi * 0.35;
        float yWave = sin(p.x * freq + t * speed + fi * 1.9) * (0.11 + 0.03 * sin(t * 0.7 + fi));
        yWave += cos(p.x * (freq * 1.7) - t * (speed * 0.8)) * 0.045;
        float d = abs(p.y - yWave);
        float core = exp(-d * (22.0 - fi * 3.0));
        float halo = exp(-d * 5.2) * 0.35;
        vec3 ribbonCol = (i == 0) ? uColA : ((i == 1) ? uColB : uColC);
        col += ribbonCol * (core * 1.15 + halo);
      }
      return col;
    }

    void main() {
      vec2 uv = vUv;
      float aspect = uRes.x / uRes.y;
      vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
      float t = uTime;

      // 1. 深邃 Apple 黑曜石演播室基底 + 克制丝绸体积光幕（确保暗部深沉高级、不发灰）
      vec3 darkBase = vec3(0.004, 0.005, 0.009);
      vec2 flowA = vec2(p.x * 1.15 - t * 0.07, p.y * 1.35 + sin(p.x * 1.6 + t * 0.18) * 0.22);
      float n1 = fbm(flowA + vec2(0.0, t * 0.04));
      float n2 = fbm(flowA * 1.65 - vec2(t * 0.09, n1 * 0.85));

      // 雕塑感局部极光团块（四周边缘沉入纯粹黑曜石，视觉绝对聚焦产品）
      float pulse = 1.0 + uBass * 0.22 + uBeat * 0.14;
      vec2 cA = vec2(-0.56 + 0.14 * sin(t * 0.22), 0.16 + 0.08 * cos(t * 0.19));
      vec2 cB = vec2( 0.56 + 0.12 * cos(t * 0.18), -0.08 + 0.10 * sin(t * 0.25));
      vec2 cC = vec2( 0.04 * sin(t * 0.31), -0.44 + 0.05 * cos(t * 0.27));

      float gA = exp(-dot(p - cA, p - cA) * (3.1 - n1 * 0.65));
      float gB = exp(-dot(p - cB, p - cB) * (3.3 - n2 * 0.65));
      float gC = exp(-dot(p - cC, p - cC) * 4.2);

      vec3 aurora = uColA * gA * (0.20 + 0.16 * n1)
                  + uColB * gB * (0.19 + 0.15 * n2)
                  + uColC * gC * 0.13;
      aurora *= uAurora * pulse;

      // 极细腻同心声学微光涟漪
      float distC = length(p);
      float ringWave = sin(distC * 18.0 - t * 3.2) * 0.5 + 0.5;
      float ringMask = exp(-abs(distC - (0.36 + 0.08 * sin(t * 0.4))) * 5.2);
      aurora += mix(uColA, uColB, 0.5) * ringWave * ringMask * (0.025 + 0.04 * uBeat) * uAurora;

      vec3 col = darkBase + aurora;

      // 2. 底部演播室镜面舞台柔和反光（位于画面极底部，不横切机身）
      if (uFloor > 0.001) {
        float horizon = 0.095;
        float floorMask = smoothstep(horizon + 0.07, 0.0, uv.y);
        float sheenLine = exp(-abs(uv.y - horizon) * 95.0) * smoothstep(0.85, 0.08, abs(p.x));
        vec3 floorGlow = mix(uColA, uColB, uv.x) * (0.12 + 0.06 * uRms);
        col += (floorGlow * floorMask * 0.45 + vec3(0.82, 0.88, 1.0) * sheenLine * 0.10) * uFloor;
      }

      // 3. Act 1 专属：实时 GLSL 液态玻璃折射棱镜（Snell 折射 + RGB 三通道色散 + Fresnel 镜面边缘）
      if (uPrism > 0.001) {
        vec3 bgRibbons = sampleSoundRibbons(uv, t) * (0.36 + 0.28 * uPrism);
        col += bgRibbons * uPrism;

        vec2 boxSize = vec2(0.225, 0.225);
        float rad = 0.062;
        float sd = sdRoundedBox(p, boxSize, rad);
        float inside = 1.0 - smoothstep(-0.003, 0.003, sd);

        if (inside > 0.001) {
          float eps = 0.004;
          vec2 grad = normalize(vec2(
            sdRoundedBox(p + vec2(eps, 0.0), boxSize, rad) - sdRoundedBox(p - vec2(eps, 0.0), boxSize, rad),
            sdRoundedBox(p + vec2(0.0, eps), boxSize, rad) - sdRoundedBox(p - vec2(0.0, eps), boxSize, rad)
          ) + 1e-5);

          float edgeFactor = smoothstep(-0.085, 0.0, sd);
          float lensCurve = edgeFactor * edgeFactor;
          vec2 dispR = -grad * lensCurve * 0.048;
          vec2 dispG = -grad * lensCurve * 0.038;
          vec2 dispB = -grad * lensCurve * 0.028;

          vec3 refr = vec3(
            sampleSoundRibbons(uv + dispR, t).r,
            sampleSoundRibbons(uv + dispG, t).g,
            sampleSoundRibbons(uv + dispB, t).b
          ) * 1.55;
          vec3 glassInterior = mix(col * 0.72, refr + vec3(0.04, 0.05, 0.08), 0.82);

          vec2 lightDir = normalize(vec2(cos(uPrismSpin), sin(uPrismSpin)));
          float rimSpec = pow(max(dot(grad, lightDir), 0.0), 3.0) * smoothstep(-0.032, 0.0, sd);
          float counterSpec = pow(max(dot(grad, -lightDir), 0.0), 4.0) * smoothstep(-0.024, 0.0, sd) * 0.45;
          float fresnel = pow(smoothstep(-0.048, 0.0, sd), 2.2) * 0.36;

          float sweepCoord = dot(p, normalize(vec2(0.72, -0.69))) - (sin(uPrismSpin * 0.65) * 0.28);
          float softbox = exp(-sweepCoord * sweepCoord * 42.0) * 0.24;

          vec3 edgeChroma = vec3(1.0, 0.56, 0.42) * rimSpec * 0.78
                          + vec3(0.38, 0.78, 1.0) * counterSpec * 0.72
                          + vec3(0.96, 0.98, 1.0) * (fresnel + softbox + rimSpec * 0.58);

          vec3 glassFinal = glassInterior + edgeChroma;
          col = mix(col, glassFinal, inside * uPrism);
        }

        float outerGlow = exp(-max(sd, 0.0) * 18.0) * (1.0 - inside);
        col += mix(uColA, uColB, uv.x) * outerGlow * 0.32 * uPrism;
      }

      // 4. 暗部暗角 + 柔和 ACES 色调映射（仅作用于暗黑演播室，保持深沉高对比）
      float vig = 1.0 - dot(p * vec2(0.56, 0.72), p * vec2(0.56, 0.72)) * 0.56;
      col *= clamp(vig, 0.42, 1.02);
      col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);

      // 5. Apple 白底演播室在色调映射之后平滑混合，保证纯正通透的 #f5f5f7 珍珠白
      if (uLightMode > 0.001) {
        vec3 lightBg = vec3(0.962, 0.965, 0.973);
        float lg1 = exp(-dot(p - vec2(-0.52, 0.24), p - vec2(-0.52, 0.24)) * 2.4);
        float lg2 = exp(-dot(p - vec2( 0.54, -0.20), p - vec2( 0.54, -0.20)) * 2.6);
        lightBg = mix(lightBg, vec3(0.92, 0.95, 1.00), lg1 * 0.42);
        lightBg = mix(lightBg, vec3(0.99, 0.94, 0.92), lg2 * 0.36);
        col = mix(col, lightBg, uLightMode);
      }

      // 6. 1.0% 胶片微颗粒彻底杜绝 H.264 暗部断层
      float grain = (hash12(gl_FragCoord.xy + fract(uTime) * 37.0) - 0.5) * (0.010 * (1.0 - uLightMode * 0.7));
      col = clamp(col + grain, 0.0, 1.0);

      fragColor = vec4(col, 1.0);
    }
  `;

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('GLSL 编译失败: ' + log);
    }
    return sh;
  }

  class StageShaderEngine {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', {
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      if (!gl) {
        this.gl = null;
        this.ctx2d = canvas.getContext('2d');
        return;
      }
      this.gl = gl;
      const vs = compile(gl, gl.VERTEX_SHADER, VERT_QUAD);
      const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_STAGE);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error('GLSL 链接失败: ' + gl.getProgramInfoLog(prog));
      }
      this.prog = prog;
      this.vao = gl.createVertexArray();
      this.u = {};
      for (const name of [
        'uTime', 'uRes', 'uColA', 'uColB', 'uColC',
        'uLightMode', 'uFloor', 'uAurora', 'uPrism', 'uPrismSpin',
        'uBass', 'uBeat', 'uRms',
      ]) {
        this.u[name] = gl.getUniformLocation(prog, name);
      }
    }

    render(p) {
      const gl = this.gl;
      if (!gl) {
        // 软件兜底（仅当 WebGL2 不可用时触发）
        const ctx = this.ctx2d;
        const g = ctx.createRadialGradient(960, 540, 80, 960, 540, 1100);
        g.addColorStop(0, p.lightMode > 0.5 ? '#f5f5f7' : '#181326');
        g.addColorStop(1, p.lightMode > 0.5 ? '#eceef4' : '#050508');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 1920, 1080);
        return;
      }
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.useProgram(this.prog);
      gl.bindVertexArray(this.vao);
      gl.uniform1f(this.u.uTime, p.time);
      gl.uniform2f(this.u.uRes, this.canvas.width, this.canvas.height);
      gl.uniform3fv(this.u.uColA, p.colA);
      gl.uniform3fv(this.u.uColB, p.colB);
      gl.uniform3fv(this.u.uColC, p.colC);
      gl.uniform1f(this.u.uLightMode, p.lightMode);
      gl.uniform1f(this.u.uFloor, p.floor);
      gl.uniform1f(this.u.uAurora, p.aurora);
      gl.uniform1f(this.u.uPrism, p.prism);
      gl.uniform1f(this.u.uPrismSpin, p.prismSpin);
      gl.uniform1f(this.u.uBass, p.bass);
      gl.uniform1f(this.u.uBeat, p.beat);
      gl.uniform1f(this.u.uRms, p.rms);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.finish();
    }
  }

  global.StageShaderEngine = StageShaderEngine;
})(window);
