/**
 * daynight.js — 让所有叠加图层（国界、海岸线、省界、城市点、经纬网）感知昼夜
 *
 * 做法：用 onBeforeCompile 往 three 内建材质里注入一个 vSunDot varying，
 * 片元里按「离太阳直射点多远」缩放 alpha。这样夜侧的线会自动变亮、昼侧变淡，
 * 和球体本身的昼夜明暗叠加在一起，视觉上才会读成「昼半球／夜半球」而不是一张均匀压暗的地图。
 *
 * 所有材质共享同一个 uSunDir uniform 对象（Vector3 引用），setSun 时改一次即可全量生效。
 */

/**
 * @param {import('three').Material} material
 * @param {{value: import('three').Vector3}} sunUniform
 * @param {{dayAlpha?: number, lo?: number, hi?: number, sizeBoost?: number}} opts
 *   dayAlpha 昼侧残留比例；lo/hi 为 dot 的过渡区间；sizeBoost>0 时夜侧点会放大
 */
export function patchDayNight(material, sunUniform, opts = {}) {
  const { dayAlpha = 0.55, lo = -0.06, hi = 0.24, sizeBoost = 0 } = opts;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = sunUniform;
    shader.uniforms.uDayAlpha = { value: dayAlpha };
    shader.uniforms.uDnRange = { value: [lo, hi] };
    shader.uniforms.uSizeBoost = { value: sizeBoost };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uSunDir;
varying float vSunDot;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vSunDot = dot(normalize((modelMatrix * vec4(position, 1.0)).xyz), uSunDir);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uDayAlpha;
uniform vec2 uDnRange;
uniform float uSizeBoost;
varying float vSunDot;`,
      )
      .replace(
        '#include <dithering_fragment>',
        `gl_FragColor.a *= mix(uDayAlpha, 1.0, smoothstep(uDnRange.x, uDnRange.y, vSunDot));
#include <dithering_fragment>`,
      );
  };

  // 注入代码相同，用固定 key 复用已编译的 program
  material.customProgramCacheKey = () => `dn-${dayAlpha}-${lo}-${hi}`;
  return material;
}
