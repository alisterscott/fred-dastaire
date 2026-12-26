/**
 * Draws the picture at the screen's own resolution, sharper than the browser's
 * stretching. The canvas the clips are drawn on holds film pixels (in full
 * screen on a phone held upright, a slice ~220 px wide), and CSS would stretch it
 * to the screen with a soft bilinear blur. This copies it each frame into a WebGL
 * canvas laid over it, at up to twice the screen's CSS pixels, enlarging with a
 * Catmull-Rom filter (sharper than bilinear) and a gentle unsharp mask. The
 * sharpening stays within the range of the nearest film pixels, so edges get
 * crisper without bright or dark halos.
 *
 * It's used in full screen, where each film pixel is several screen pixels across.
 * Where WebGL isn't available, create() returns null and the page stretches the
 * canvas as before.
 */

const VERTEX = `
attribute vec2 corner;
varying vec2 uv;
void main() {
  uv = vec2(corner.x, -corner.y) * 0.5 + 0.5;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

const FRAGMENT = `
precision highp float;
varying vec2 uv;
uniform sampler2D picture;
uniform vec2 size;
uniform float sharpen;

vec3 texel(vec2 t) { return texture2D(picture, (t + 0.5) / size).rgb; }

// Catmull-Rom weights for the four texels around a position f (0..1) between the middle two.
vec4 weights(float f) {
  float f2 = f * f, f3 = f2 * f;
  return vec4(-0.5 * f3 + f2 - 0.5 * f, 1.5 * f3 - 2.5 * f2 + 1.0, -1.5 * f3 + 2.0 * f2 + 0.5 * f, 0.5 * f3 - 0.5 * f2);
}

void main() {
  vec2 pos = uv * size - 0.5;
  vec2 base = floor(pos);
  vec2 f = pos - base;
  vec4 wx = weights(f.x), wy = weights(f.y);
  vec3 sum = vec3(0.0), lo = vec3(1.0), hi = vec3(0.0);
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      vec3 c = texel(base + vec2(float(i) - 1.0, float(j) - 1.0));
      sum += c * wx[i] * wy[j];
      if (i >= 1 && i <= 2 && j >= 1 && j <= 2) { lo = min(lo, c); hi = max(hi, c); }
    }
  }
  vec2 px = 1.0 / size;
  vec3 blur = 0.25 * (texture2D(picture, uv + vec2(px.x, 0.0)).rgb + texture2D(picture, uv - vec2(px.x, 0.0)).rgb
    + texture2D(picture, uv + vec2(0.0, px.y)).rgb + texture2D(picture, uv - vec2(0.0, px.y)).rgb);
  gl_FragColor = vec4(clamp(sum + sharpen * (sum - blur), lo, hi), 1.0);
}`;

/** How much of the difference from a blur to add back. */
const SHARPEN = 0.6;
/** Most screen pixels per CSS pixel to draw at (phones are 3: 2 looks the same and is less than half the work). */
const MAX_DENSITY = 2;
/** Upscaling below this is left to the browser: not worth the work. */
const MIN_SCALE = 1.25;

export class Upscaler {
  private constructor(
    readonly display: HTMLCanvasElement,
    private readonly gl: WebGLRenderingContext,
    private readonly size: WebGLUniformLocation,
  ) {}

  /** An upscaler drawing into `display`, or null where WebGL can't be used. */
  static create(display: HTMLCanvasElement): Upscaler | null {
    // (preserveDrawingBuffer: the picture is drawn only when it changes, and can be read back, e.g. by the tests.)
    const gl = display.getContext('webgl', { alpha: false, antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) return null;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    };
    const vertex = compile(gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vertex || !fragment || !program) return null;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, 'corner');
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1f(gl.getUniformLocation(program, 'sharpen'), SHARPEN);
    const size = gl.getUniformLocation(program, 'size');
    return size ? new Upscaler(display, gl, size) : null;
  }

  /** Draw `source` into the display canvas, `width` × `height` screen pixels. */
  draw(source: HTMLCanvasElement, width: number, height: number): void {
    const { gl, display } = this;
    if (display.width !== width || display.height !== height) {
      display.width = width;
      display.height = height;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.uniform2f(this.size, source.width, source.height);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

/**
 * Size (screen pixels) to draw a `width` × `height` picture at, shown fitted inside a box of `boxWidth` × `boxHeight`
 * CSS pixels, or null if it isn't enlarged enough to be worth it.
 */
export function upscaledSize(width: number, height: number, boxWidth: number, boxHeight: number, pixelRatio: number): { width: number; height: number } | null {
  if (width <= 0 || height <= 0) return null;
  const shown = Math.min(boxWidth / width, boxHeight / height); // CSS pixels per picture pixel
  const scale = shown * Math.min(pixelRatio, MAX_DENSITY);
  if (scale < MIN_SCALE) return null;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}
