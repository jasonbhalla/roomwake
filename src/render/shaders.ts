/**
 * GLSL ES 3.00 sources for the renderer.
 *
 * Surfels are drawn as instanced quads lying in each surfel's own plane, in three steps
 * (surface splatting): a depth-only pass finds the nearest surface per pixel; an additive
 * pass blends the attributes of all surfels within a small depth of it, weighted by a
 * Gaussian; and a full-screen pass divides by the weights and lights the result.
 */

export const MAX_LIGHTS = 8;
export const MAX_EMITTERS = 16;
/** Sample points a patch can have for its light from bulbs. */
export const PATCH_SAMPLES = 16;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
precision highp sampler2DShadow;
`;

/** Shared by every pass that draws surfels. Define PASS_ACCUM for the attribute pass. */
const SURFEL_VERTEX = `
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aPos;
layout(location = 2) in vec2 aOct;
layout(location = 3) in vec4 aColorRadius;
layout(location = 4) in vec4 aAlbedo;
layout(location = 5) in vec4 aEmission;
layout(location = 6) in uvec2 aIds;
layout(location = 7) in uvec4 aPatch;
layout(location = 8) in vec4 aRim;    // xyz: across the rim of the surface, in its plane; w: distance to the rim / radius
layout(location = 9) in vec4 aRim2;   // a second rim, for corners and narrow strips

uniform sampler2D uObjects;   // 4 texels per object: three rows of the object-to-world matrix
uniform mat4 uView;
uniform mat4 uProj;
uniform vec3 uEye;
uniform float uCullBack;      // 1: skip surfels facing away from uEye
uniform float uDepthPush;     // metres to push the surfel away from the eye, per unit radius
uniform float uRadiusScale;
uniform float uRimSlack;      // how much further out than the rim a disk is cut, in radii

out vec2 vUv;
flat out vec3 vRim;           // the rim in the disk's own coordinates: past it where dot(vUv, xy) > z
flat out vec3 vRim2;

vec3 octDecode(vec2 e) {
  vec3 v = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) v.xy = (1.0 - abs(v.yx)) * vec2(v.x >= 0.0 ? 1.0 : -1.0, v.y >= 0.0 ? 1.0 : -1.0);
  return normalize(v);
}

#ifdef PASS_ACCUM
uniform sampler2D uPatchLight;     // indirect irradiance per patch
uniform int uPatchWidth;
uniform vec3 uEmitterPower[${MAX_EMITTERS}];
uniform float uWake;               // 0: the scan as captured, 1: live light
out vec3 vAlbedo;
out vec3 vNormal;
out vec3 vLight;
out float vDepth;

vec3 patchLight(uint id) {
  int i = int(id);
  return texelFetch(uPatchLight, ivec2(i % uPatchWidth, i / uPatchWidth), 0).rgb;
}
#endif

void main() {
  int object = int(aIds.x);
  vec4 r0 = texelFetch(uObjects, ivec2(0, object), 0);
  vec4 r1 = texelFetch(uObjects, ivec2(1, object), 0);
  vec4 r2 = texelFetch(uObjects, ivec2(2, object), 0);
  vec3 n = octDecode(aOct);
  vec3 centre = vec3(dot(r0.xyz, aPos) + r0.w, dot(r1.xyz, aPos) + r1.w, dot(r2.xyz, aPos) + r2.w);
  vec3 normal = vec3(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n));

  if (uCullBack > 0.5 && dot(normal, uEye - centre) < 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec3 t = normalize(abs(normal.y) < 0.99 ? cross(vec3(0.0, 1.0, 0.0), normal) : cross(vec3(1.0, 0.0, 0.0), normal));
  vec3 b = cross(normal, t);
  float radius = aColorRadius.w * uRadiusScale;
  vec3 world = centre + (t * aCorner.x + b * aCorner.y) * radius;
  vec4 view = uView * vec4(world, 1.0);
  view.xyz *= 1.0 + uDepthPush * radius / max(-view.z, 1e-3);
  gl_Position = uProj * view;
  vUv = aCorner;
  vec3 rim = vec3(dot(r0.xyz, aRim.xyz), dot(r1.xyz, aRim.xyz), dot(r2.xyz, aRim.xyz));
  vRim = vec3(dot(rim, t), dot(rim, b), aRim.w / uRadiusScale + uRimSlack);
  rim = vec3(dot(r0.xyz, aRim2.xyz), dot(r1.xyz, aRim2.xyz), dot(r2.xyz, aRim2.xyz));
  vRim2 = vec3(dot(rim, t), dot(rim, b), aRim2.w / uRadiusScale + uRimSlack);

#ifdef PASS_ACCUM
  vec3 albedo = aAlbedo.rgb * aAlbedo.rgb;                       // stored with a square-root curve
  vec3 emission = aEmission.rgb * exp2(aEmission.a * 255.0 - 128.0); // RGBE
  int emitter = int(aAlbedo.a * 255.0 + 0.5);
  vec3 power = emitter > 0 ? uEmitterPower[emitter - 1] : vec3(0.0);

  float w0 = float(aPatch.w & 255u) / 255.0;
  float w1 = float(aPatch.w >> 8u) / 255.0;
  vec3 indirect = patchLight(aPatch.x) * w0 + patchLight(aPatch.y) * w1 + patchLight(aPatch.z) * max(0.0, 1.0 - w0 - w1);

  vec3 live = albedo * indirect * ${1 / Math.PI} + emission * power;
  vAlbedo = albedo;
  vNormal = normal;
  vLight = mix(aColorRadius.rgb, live, uWake);
  vDepth = -view.z;
#endif
}
`;

export const surfelDepthVertex = HEADER + SURFEL_VERTEX;

export const surfelDepthFragment = `${HEADER}
in vec2 vUv;
flat in vec3 vRim;
flat in vec3 vRim2;
void main() {
  if (dot(vUv, vUv) > 1.0 || dot(vUv, vRim.xy) > vRim.z || dot(vUv, vRim2.xy) > vRim2.z) discard;
}
`;

export const surfelAccumVertex = `${HEADER}#define PASS_ACCUM\n${SURFEL_VERTEX}`;

export const surfelAccumFragment = `${HEADER}
in vec2 vUv;
flat in vec3 vRim;
flat in vec3 vRim2;
in vec3 vAlbedo;
in vec3 vNormal;
in vec3 vLight;
in float vDepth;
layout(location = 0) out vec4 oAlbedo;
layout(location = 1) out vec4 oNormalDepth;
layout(location = 2) out vec4 oLight;
void main() {
  float d2 = dot(vUv, vUv);
  if (d2 > 1.0 || dot(vUv, vRim.xy) > vRim.z || dot(vUv, vRim2.xy) > vRim2.z) discard;
  float w = exp(-2.5 * d2);
  oAlbedo = vec4(vAlbedo * w, w);
  oNormalDepth = vec4(vNormal * w, vDepth * w);
  oLight = vec4(vLight * w, w);
}
`;

export const fullscreenVertex = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * Light from bulbs with soft shadows, shared by the lighting pass and the patch pass.
 *
 * Each bulb has a cube shadow map stored as six tiles in a shared depth atlas: tile column
 * is face % 3, tile row is 2 × light + face / 3. Faces are drawn with a field of view a
 * little wider than 90° so that filtering never reads across a tile edge.
 */
const SHADOW_LIB = `
uniform sampler2DShadow uShadow;
uniform sampler2D uShadowDepth;
uniform int uLightCount;
uniform vec4 uLightPos[${MAX_LIGHTS}];    // xyz, radius of the bulb
uniform vec4 uLightColor[${MAX_LIGHTS}];  // radiant intensity rgb, unused
uniform vec4 uShadowInfo;                 // near, far, tan(half field of view), tile size in pixels
uniform vec2 uAtlasSize;

const vec2 POISSON[16] = vec2[16](
  vec2(-0.94201624, -0.39906216), vec2(0.94558609, -0.76890725), vec2(-0.094184101, -0.92938870),
  vec2(0.34495938, 0.29387760), vec2(-0.91588581, 0.45771432), vec2(-0.81544232, -0.87912464),
  vec2(-0.38277543, 0.27676845), vec2(0.97484398, 0.75648379), vec2(0.44323325, -0.97511554),
  vec2(0.53742981, -0.47373420), vec2(-0.26496911, -0.41893023), vec2(0.79197514, 0.19090188),
  vec2(-0.24188840, 0.99706507), vec2(-0.81409955, 0.91437590), vec2(0.19984126, 0.78641367),
  vec2(0.14383161, -0.14100790));

float linearToDepth(float m) {
  float n = uShadowInfo.x, f = uShadowInfo.y;
  return 0.5 * ((f + n) / (f - n) - 2.0 * f * n / ((f - n) * m)) + 0.5;
}
float depthToLinear(float d) {
  float n = uShadowInfo.x, f = uShadowInfo.y;
  return 2.0 * f * n / ((f + n) - (2.0 * d - 1.0) * (f - n));
}

/**
 * Fraction of the bulb visible from point p (0 = fully shadowed). L = p - light position.
 * 'spin' rotates the sampling pattern per pixel; 'taps' is the number of filter samples.
 */
float bulbVisibility(int light, vec3 L, float radius, float bias, float spin, int taps) {
  vec3 a = abs(L);
  float m;
  vec2 uv;
  int face;
  if (a.x >= a.y && a.x >= a.z) { m = a.x; face = L.x > 0.0 ? 0 : 1; uv = L.x > 0.0 ? vec2(L.z, L.y) : vec2(-L.z, L.y); }
  else if (a.y >= a.z)          { m = a.y; face = L.y > 0.0 ? 2 : 3; uv = L.y > 0.0 ? vec2(L.x, L.z) : vec2(L.x, -L.z); }
  else                          { m = a.z; face = L.z > 0.0 ? 4 : 5; uv = L.z > 0.0 ? vec2(-L.x, L.y) : vec2(L.x, L.y); }
  float tile = uShadowInfo.w;
  uv = uv / (m * uShadowInfo.z) * 0.5 + 0.5;                    // 0..1 inside the tile
  vec2 origin = vec2(float(face % 3), float(light * 2 + face / 3)) * tile;
  vec2 lo = (origin + 1.0) / uAtlasSize;
  vec2 hi = (origin + tile - 1.0) / uAtlasSize;
  vec2 centre = (origin + uv * tile) / uAtlasSize;
  vec2 toAtlas = vec2(tile) / uAtlasSize;

  float receiver = m - bias;
  float c = cos(spin), s = sin(spin);
  mat2 rot = mat2(c, s, -s, c);

  // 1. Average depth of what stands between the point and the bulb.
  float search = clamp(radius / (m * uShadowInfo.z) * 0.5 * 1.5, 1.0 / tile, 0.06);
  float blockers = 0.0, blockerSum = 0.0;
  for (int i = 0; i < 12; i++) {
    vec2 q = clamp(centre + rot * POISSON[i] * search * toAtlas, lo, hi);
    float d = depthToLinear(texture(uShadowDepth, q).r);
    if (d < receiver) { blockers += 1.0; blockerSum += d; }
  }
  if (blockers < 0.5) return 1.0;
  float blocker = blockerSum / blockers;

  // 2. Penumbra width from similar triangles, then filter over it.
  float penumbra = (receiver - blocker) / blocker * radius;       // metres at the receiver
  float filterR = clamp(penumbra / (m * uShadowInfo.z) * 0.5, 1.2 / tile, 0.08);
  float ref = linearToDepth(receiver);
  float lit = 0.0;
  for (int i = 0; i < taps; i++) {
    vec2 q = clamp(centre + rot * POISSON[i] * filterR * toAtlas, lo, hi);
    lit += texture(uShadow, vec3(q, ref));
  }
  return lit / float(taps);
}

/** Irradiance at point p with normal n from every bulb. */
vec3 bulbLight(vec3 p, vec3 n, float spin, int taps) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec3 toLight = uLightPos[i].xyz - p;
    float d2 = dot(toLight, toLight);
    float d = sqrt(d2);
    float cosine = dot(n, toLight) / d;
    if (cosine <= 0.0) continue;
    // Texel footprint on the receiver decides how far to lift the lookup off the surface.
    float texel = 2.0 * d * uShadowInfo.z / uShadowInfo.w;
    vec3 lifted = p + n * (texel * 1.5 + 0.003);
    float bias = texel * 1.0 + 0.004;
    float visible = bulbVisibility(i, lifted - uLightPos[i].xyz, uLightPos[i].w, bias, spin, taps);
    float r = uLightPos[i].w;
    sum += uLightColor[i].rgb * (cosine / max(d2, r * r)) * visible;
  }
  return sum;
}
`;

export const lightingFragment = `${HEADER}
in vec2 vUv;
out vec4 oColor;

uniform sampler2D uAlbedo;
uniform sampler2D uNormalDepth;
uniform sampler2D uLight;
uniform mat4 uInvView;
uniform vec4 uProjInfo;     // tan(half fov) x, y; projection centre offset x, y
uniform float uWake;
uniform float uExposure;
uniform vec3 uBackground;
uniform int uDebug;         // 0 final, 1 albedo, 2 normals, 3 direct light only, 4 indirect only
${SHADOW_LIB}

float noise(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

// Fit of the ACES filmic curve (Narkowicz 2015).
vec3 tonemap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec4 a = texture(uAlbedo, vUv);
  float w = a.a;
  if (w < 1e-4) {
    oColor = vec4(pow(uBackground, vec3(1.0 / 2.2)), 1.0);
    return;
  }
  vec3 albedo = a.rgb / w;
  vec4 nd = texture(uNormalDepth, vUv);
  vec3 normal = normalize(nd.xyz);
  float depth = nd.w / w;
  vec3 light = texture(uLight, vUv).rgb / w;

  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 viewPos = vec3((ndc + uProjInfo.zw) * uProjInfo.xy * depth, -depth);
  vec3 world = (uInvView * vec4(viewPos, 1.0)).xyz;

  vec3 direct = vec3(0.0);
  if (uWake > 0.0) direct = bulbLight(world, normal, noise(gl_FragCoord.xy) * 6.2831853, 16);

  vec3 color = light + uWake * albedo * direct * ${1 / Math.PI};
  if (uDebug == 1) color = albedo;
  else if (uDebug == 2) color = normal * 0.5 + 0.5;
  else if (uDebug == 3) color = albedo * direct * ${1 / Math.PI};
  else if (uDebug == 4) color = light;

  color = uDebug == 1 || uDebug == 2 ? color : tonemap(color * uExposure);
  color = pow(color, vec3(1.0 / 2.2));
  color += (noise(gl_FragCoord.xy + 17.0) - 0.5) / 255.0;
  oColor = vec4(color, 1.0);
}
`;

/**
 * Light transport between patches, one texel per patch.
 *
 * Pass 1 (patchDirect): irradiance from the bulbs at each patch, using the shadow maps.
 * Pass 2 (patchBounce): gathers radiosity from every other patch through the form-factor
 * matrix and updates the patch's own radiosity. Run every frame, the light converges over a
 * few frames and follows whatever moves.
 */
export const patchDirectFragment = `${HEADER}
out vec4 oDirect;
uniform sampler2D uPatchPos;     // xyz object-local, w object index
uniform sampler2D uSamplePos;    // ${PATCH_SAMPLES} texels per patch: xyz object-local, w 1 where there is a sample
uniform sampler2D uSampleNormal;
uniform sampler2D uObjects;
${SHADOW_LIB}

void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  int object = int(texelFetch(uPatchPos, at, 0).w + 0.5);
  vec4 r0 = texelFetch(uObjects, ivec2(0, object), 0);
  vec4 r1 = texelFetch(uObjects, ivec2(1, object), 0);
  vec4 r2 = texelFetch(uObjects, ivec2(2, object), 0);
  // The mean over points of the patch's own surface. The pattern of the shadow lookups is
  // fixed per point, so the result holds still from frame to frame.
  vec3 sum = vec3(0.0);
  float count = 0.0;
  for (int k = 0; k < ${PATCH_SAMPLES}; k++) {
    ivec2 q = ivec2(at.x * ${PATCH_SAMPLES} + k, at.y);
    vec4 sp = texelFetch(uSamplePos, q, 0);
    if (sp.w < 0.5) break;
    vec3 sn = texelFetch(uSampleNormal, q, 0).xyz;
    vec3 p = vec3(dot(r0.xyz, sp.xyz) + r0.w, dot(r1.xyz, sp.xyz) + r1.w, dot(r2.xyz, sp.xyz) + r2.w);
    vec3 n = vec3(dot(r0.xyz, sn), dot(r1.xyz, sn), dot(r2.xyz, sn));
    sum += bulbLight(p, n, float(k) * 1.7, 8);
    count += 1.0;
  }
  oDirect = vec4(count > 0.0 ? sum / count : vec3(0.0), 1.0);
}
`;

export const patchBounceFragment = `${HEADER}
layout(location = 0) out vec4 oIndirect;   // irradiance from other surfaces
layout(location = 1) out vec4 oRadiosity;  // what this patch sends out
uniform sampler2D uFormFactors;  // row = receiving patch, column = sending patch
uniform sampler2D uRadiosity;    // previous radiosity
uniform sampler2D uDirect;       // irradiance from bulbs
uniform sampler2D uPatchAlbedo;  // rgb albedo, a emitter index + 1
uniform sampler2D uPatchEmission;
uniform sampler2D uPatchGain;    // rgb: what the patch gathers is multiplied by this
uniform vec3 uEmitterPower[${MAX_EMITTERS}];
uniform int uPatchCount;
uniform int uPatchWidth;

void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  int self = at.y * uPatchWidth + at.x;
  if (self >= uPatchCount) { oIndirect = vec4(0.0); oRadiosity = vec4(0.0); return; }
  vec3 gathered = vec3(0.0);
  for (int j = 0; j < uPatchCount; j++) {
    float f = texelFetch(uFormFactors, ivec2(j, self), 0).r;
    if (f > 0.0) gathered += f * texelFetch(uRadiosity, ivec2(j % uPatchWidth, j / uPatchWidth), 0).rgb;
  }
  gathered *= texelFetch(uPatchGain, at, 0).rgb;
  vec4 albedo = texelFetch(uPatchAlbedo, at, 0);
  int emitter = int(albedo.a + 0.5);
  vec3 power = emitter > 0 ? uEmitterPower[emitter - 1] : vec3(0.0);
  vec3 emitted = texelFetch(uPatchEmission, at, 0).rgb * power * ${Math.PI};
  vec3 direct = texelFetch(uDirect, at, 0).rgb;
  oIndirect = vec4(gathered, 1.0);
  oRadiosity = vec4(emitted + albedo.rgb * (direct + gathered), 1.0);
}
`;
