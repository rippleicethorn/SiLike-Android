// SPDX-License-Identifier: Apache-2.0
// Portions Copyright 2025 Kyant, licensed under the Apache License, Version 2.0: the rounded rectangle's distance
// and gradient, the refraction with and without dispersion and the default highlight are ported from the AGSL
// shaders of the backdrop library 1.0.6 (Kyant0/AndroidLiquidGlass, backdrop/.../Shaders.kt), with the defaults
// of its vibrancy, Highlight and Shadow. Changed: GLSL ES 3.0 for WebGL 2, one corner radius, a separable blur of
// our own, the highlight and the shadow computed in the pane's shader instead of drawn as strokes and layers.
//
// Panes of glass over a canvas, as the Android App's home screen has them (android/kotlin/app/twoyi/darwin/Home.kt,
// which uses that library): what the canvas behind a pane has drawn, more vivid, blurred a little and bent at the
// pane's rim as a lens would, with a tint, a highlight along the rim and a soft shadow. Lengths given here are CSS
// pixels.

const vertex = `#version 300 es
in vec2 corner;
uniform vec4 area;      // the quad drawn, x y w h in device pixels from the top left
uniform vec2 viewport;
void main() {
    vec2 at = area.xy + corner * area.zw;
    gl_Position = vec4(at / viewport * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}`;

// One direction of a Gaussian blur. Skia's radius to sigma, as Android's RenderEffect has it. It works in the
// textures' own rows (the first is the top of the picture), as do its scissor and its targets.
const blurShader = `#version 300 es
precision highp float;
uniform sampler2D content;
uniform vec2 viewport;
uniform vec2 direction;
uniform float sigma;
out vec4 color;
void main() {
    vec2 at = gl_FragCoord.xy;
    float reach = min(ceil(sigma * 3.0), 48.0);
    vec4 sum = texture(content, at / viewport);
    float total = 1.0;
    for (float n = 1.0; n <= 48.0; n += 1.0) {
        if (n > reach) break;
        float weight = exp(-0.5 * n * n / (sigma * sigma));
        sum += weight * (texture(content, (at + n * direction) / viewport) + texture(content, (at - n * direction) / viewport));
        total += 2.0 * weight;
    }
    color = sum / total;
}`;

const paneShader = `#version 300 es
precision highp float;
uniform sampler2D content;
uniform vec2 viewport;
uniform vec4 rect;              // the pane at full size, x y w h in device pixels
uniform float radius;
uniform float scale;            // the pane grows from its centre when it comes
uniform float alpha;
uniform float refractionHeight; // how far in from the rim the lens bends
uniform float refractionAmount; // how far it bends at the rim
uniform float chromatic;
uniform float saturation;
uniform vec4 tint;              // drawn over the glass, straight alpha
uniform float highlight;        // the width of the rim's highlight
uniform vec4 shadow;            // radius, offset x, offset y, alpha
out vec4 color;

float sdRoundedRect(vec2 coord, vec2 halfSize, float radius) {
    vec2 cornerCoord = abs(coord) - (halfSize - vec2(radius));
    float outside = length(max(cornerCoord, 0.0)) - radius;
    float inside = min(max(cornerCoord.x, cornerCoord.y), 0.0);
    return outside + inside;
}

vec2 gradSdRoundedRect(vec2 coord, vec2 halfSize, float radius) {
    vec2 cornerCoord = abs(coord) - (halfSize - vec2(radius));
    if (cornerCoord.x >= 0.0 || cornerCoord.y >= 0.0) return sign(coord) * normalize(max(cornerCoord, 0.0) + 1e-6);
    float gradX = step(cornerCoord.y, cornerCoord.x);
    return sign(coord) * vec2(gradX, 1.0 - gradX);
}

float circleMap(float x) { return 1.0 - sqrt(1.0 - x * x); }

vec4 eval(vec2 at) {
    vec4 c = texture(content, clamp(at, vec2(0.5), viewport - 0.5) / viewport);
    float luminance = dot(c.rgb, vec3(0.213, 0.715, 0.072));
    return vec4(clamp(mix(vec3(luminance), c.rgb, saturation), 0.0, 1.0), c.a);
}

void main() {
    vec2 screen = vec2(gl_FragCoord.x, viewport.y - gl_FragCoord.y);
    vec2 halfSize = rect.zw * 0.5;
    vec2 centre = rect.xy + halfSize;
    vec2 centered = (screen - centre) / scale;
    float r = min(radius, min(halfSize.x, halfSize.y));
    float sd = sdRoundedRect(centered, halfSize, r) * scale;
    float coverage = clamp(0.5 - sd, 0.0, 1.0);

    // The shadow under the pane: a blurred copy of its shape, offset down (Kyant's default Shadow).
    float shadowSd = sdRoundedRect(centered - shadow.yz, halfSize, r) * scale;
    float shade = shadow.w * (1.0 - smoothstep(-shadow.x * 0.5, shadow.x, shadowSd));

    vec4 glass = vec4(0.0);
    if (coverage > 0.0) {
        vec2 refracted = screen;
        vec2 dispersed = vec2(0.0);
        float inner = min(sd, 0.0);
        if (-inner < refractionHeight) {
            float d = circleMap(1.0 - -inner / refractionHeight) * -refractionAmount;
            float gradRadius = min(r * 1.5, min(halfSize.x, halfSize.y));
            vec2 grad = normalize(gradSdRoundedRect(centered, halfSize, gradRadius));
            refracted = screen + d * grad;
            dispersed = d * grad * chromatic * ((centered.x * centered.y) / (halfSize.x * halfSize.y));
        }
        if (chromatic > 0.0) {
            vec4 red = eval(refracted + dispersed);
            vec4 orange = eval(refracted + dispersed * (2.0 / 3.0));
            vec4 yellow = eval(refracted + dispersed * (1.0 / 3.0));
            vec4 green = eval(refracted);
            vec4 cyan = eval(refracted - dispersed * (1.0 / 3.0));
            vec4 blue = eval(refracted - dispersed * (2.0 / 3.0));
            vec4 purple = eval(refracted - dispersed);
            glass.r = red.r / 3.5 + orange.r / 3.5 + yellow.r / 3.5 + purple.r / 7.0;
            glass.g = orange.g / 7.0 + yellow.g / 3.5 + green.g / 3.5 + cyan.g / 3.5;
            glass.b = cyan.b / 3.0 + blue.b / 3.0 + purple.b / 3.0;
            glass.a = 1.0;
        } else {
            glass = vec4(eval(refracted).rgb, 1.0);
        }
        glass.rgb = mix(glass.rgb, tint.rgb, tint.a);
        // The rim catches the light from the top left and the bottom right (Kyant's default Highlight: 50% white,
        // added, at 45 degrees).
        float gradRadius = min(r * 1.5, min(halfSize.x, halfSize.y));
        vec2 grad = gradSdRoundedRect(centered, halfSize, gradRadius);
        float facing = abs(dot(grad, vec2(0.70710678)));
        float rim = 1.0 - smoothstep(highlight * 0.5, highlight * 1.5, -sd);
        glass.rgb = min(glass.rgb + 0.5 * facing * rim, 1.0);
    }
    // Premultiplied: the glass over its own shadow.
    vec4 under = vec4(0.0, 0.0, 0.0, shade * (1.0 - coverage));
    color = (vec4(glass.rgb * coverage, coverage) + under) * alpha;
}`;

function compile(gl, source, type) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
}

function program(gl, fragment) {
    const result = gl.createProgram();
    gl.attachShader(result, compile(gl, vertex, gl.VERTEX_SHADER));
    gl.attachShader(result, compile(gl, fragment, gl.FRAGMENT_SHADER));
    gl.bindAttribLocation(result, 0, 'corner');
    gl.linkProgram(result);
    if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(result));
    const uniforms = {};
    for (let n = gl.getProgramParameter(result, gl.ACTIVE_UNIFORMS); n-- > 0;) {
        const {name} = gl.getActiveUniform(result, n);
        uniforms[name] = gl.getUniformLocation(result, name);
    }
    return {program: result, uniforms};
}

function texture(gl) {
    const result = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, result);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return result;
}

/**
 * A pane: {x, y, width, height, radius, blur, refractionHeight, refractionAmount, chromatic, tint: [r, g, b, a],
 * alpha, scale}, lengths in CSS pixels, colours 0 to 1.
 */
export class Glass {
    constructor(canvas) {
        this.canvas = canvas;
        const gl = canvas.getContext('webgl2', {premultipliedAlpha: true, antialias: false, alpha: true});
        this.supported = Boolean(gl);
        if (!gl) return;
        this.gl = gl;
        try {
            this.blur = program(gl, blurShader);
            this.pane = program(gl, paneShader);
        } catch (error) {
            console.warn('Glass shaders did not compile; panes are tint alone.', error);
            this.supported = false;
            return;
        }
        this.quad = gl.createVertexArray();
        gl.bindVertexArray(this.quad);
        const corners = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, corners);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        this.source = texture(gl);
        this.blurred = [texture(gl), texture(gl)];
        this.targets = this.blurred.map(() => gl.createFramebuffer());
        this.size = [0, 0];
        canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); this.supported = false; });
    }

    resize(width, height) {
        const gl = this.gl;
        if (!gl || (this.size[0] === width && this.size[1] === height)) return;
        this.size = [width, height];
        for (const [n, target] of this.blurred.entries()) {
            gl.bindTexture(gl.TEXTURE_2D, target);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[n]);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    /** Draws the panes over `behind` (a canvas of the glass canvas's size); `ratio` is device pixels per CSS pixel. */
    draw(behind, panes, ratio) {
        const gl = this.gl;
        if (!this.supported || gl.isContextLost()) return false;
        const width = this.canvas.width, height = this.canvas.height;
        this.resize(width, height);
        gl.viewport(0, 0, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.disable(gl.SCISSOR_TEST);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        panes = panes.filter(pane => pane.alpha > 0.001);
        if (!panes.length) return true;
        gl.bindVertexArray(this.quad);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.source);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, behind);
        for (const pane of panes) {
            const px = value => value * ratio;
            const margin = px(Math.max(pane.refractionAmount, 0) + 3 * pane.blur + 2);
            const shadow = px(24);
            const x = px(pane.x), y = px(pane.y), w = px(pane.width), h = px(pane.height);
            let content = this.source;
            if (pane.blur > 0) {
                // The blurred backdrop, around this pane only.
                const left = Math.max(0, Math.floor(x - margin)), top = Math.max(0, Math.floor(y - margin));
                const right = Math.min(width, Math.ceil(x + w + margin)), bottom = Math.min(height, Math.ceil(y + h + margin));
                gl.enable(gl.SCISSOR_TEST);
                gl.scissor(left, top, right - left, bottom - top);
                gl.disable(gl.BLEND);
                gl.useProgram(this.blur.program);
                const u = this.blur.uniforms;
                gl.uniform2f(u.viewport, width, height);
                gl.uniform4f(u.area, 0, 0, width, height);
                gl.uniform1f(u.sigma, px(pane.blur) * 0.57735 + 0.5);
                gl.uniform1i(u.content, 0);
                for (const [n, direction] of [[1, 0], [0, 1]].entries()) {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[n]);
                    gl.bindTexture(gl.TEXTURE_2D, n ? this.blurred[0] : this.source);
                    gl.uniform2f(u.direction, ...direction);
                    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                }
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.disable(gl.SCISSOR_TEST);
                content = this.blurred[1];
            }
            gl.bindTexture(gl.TEXTURE_2D, content);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.useProgram(this.pane.program);
            const u = this.pane.uniforms;
            const scale = pane.scale ?? 1;
            const cx = x + w / 2, cy = y + h / 2;
            const reachX = w / 2 * scale + shadow, reachY = h / 2 * scale + shadow + px(4);
            gl.uniform2f(u.viewport, width, height);
            gl.uniform4f(u.area, cx - reachX, cy - reachY, 2 * reachX, 2 * reachY);
            gl.uniform4f(u.rect, x, y, w, h);
            gl.uniform1f(u.radius, px(pane.radius));
            gl.uniform1f(u.scale, scale);
            gl.uniform1f(u.alpha, pane.alpha ?? 1);
            gl.uniform1f(u.refractionHeight, px(pane.refractionHeight));
            gl.uniform1f(u.refractionAmount, px(pane.refractionAmount));
            gl.uniform1f(u.chromatic, pane.chromatic ? 1 : 0);
            gl.uniform1f(u.saturation, pane.saturation ?? 1.5);
            gl.uniform4f(u.tint, ...pane.tint);
            gl.uniform1f(u.highlight, px(0.5));
            gl.uniform4f(u.shadow, shadow, 0, px(4), pane.shadow ?? 0.1);
            gl.uniform1i(u.content, 0);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        return true;
    }
}
