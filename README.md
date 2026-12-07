# 日照地球 · Sunrise & Sunset Globe

交互式三维地球，用来查询全球任意地点的**当地时间、日出日落时刻与昼夜分界**。
地球可缩放、拖拽、旋转；晨昏线（日出线／日落线）随时间实时推算，不是贴图。

在线地址：**https://x-lsh.github.io/sun-globe/**

无构建步骤、无后端：原生 ES 模块 + 本地 vendor 的 three.js，`git clone` 后用任意静态服务器即可运行。

![界面](docs/screenshot.png)

## 快速开始

```bash
# Node 18+ 即可，无需安装依赖（three.js / tz-lookup 已 vendor 进仓库）
npm start            # 启动本地静态服务器 → http://127.0.0.1:5173/
```

端口可改：`npm start -- 8080`。也可以用其他静态服务器，例如 `python -m http.server 5173`。
**必须通过 http 访问**，直接双击 `index.html`（`file://`）会被浏览器的 ES 模块 CORS 策略拦住。

## 功能

| 能力 | 说明 |
|---|---|
| 三维地球 | 拖拽旋转（带惯性）、滚轮/双指缩放、自动旋转开关 |
| 昼夜渲染 | 片元着色器按太阳直射点实时计算；夜侧压暗、晨昏暖带 |
| 日出线／日落线 | 晨昏线一分为二：金色＝日出侧，橙红＝日落侧；与面板时刻同源同一套计算 |
| 纬线 | 赤道、南北回归线、南北极圈（回归线纬度按当年黄赤交角实时计算） |
| 中国 | 34 个省级行政区边界 + 省会 + 27 个主要城市；含台湾省、港澳、南海诸岛断续线 |
| 世界 | 240 个国家和地区边界（中国相关要素改用官方口径数据），125 国首都 + 53 个国际城市 |
| 查询 | 搜索（中文／英文／拼音）、点选地球吸附最近城市、点击空白处取任意坐标 |
| 时间 | 实时跟随、任意 UTC 时刻定格、±1 天步进、1×/180×/1200× 快进 |
| 读数 | 当地钟点、时区与 UTC 偏移、日出、日落、白昼时长、太阳正午、民用/航海晨昏、太阳高度角与方位角 |

## 数据来源与更新日期

界面右下角「数据来源与版本」逐条列出，仓库内以 `data/sources.json` 为准（构建时自动写入 URL、许可、取用日期与文件校验和）。

| 数据 | 来源 | 许可 | 取用日期 |
|---|---|---|---|
| 全球国界、海岸线 | Natural Earth 1:50m Cultural Vectors（经 world-atlas 转 TopoJSON） | Public Domain | 2026-12-07 |
| 中国省级行政区边界 | 阿里云 DataV.GeoAtlas（依据民政部行政区划标准） | DataV 数据服务条款 | 2026-12-07 |
| 城市坐标与人口 | GeoNames cities1000（经 all-the-cities 打包） | CC BY 4.0 | 2026-12-07 |
| 太阳位置／日出日落 | NOAA Global Monitoring Laboratory, Solar Calculator | 美国政府作品（公有领域） | 2026-12-07 |
| 时区边界与规则 | IANA tzdata（tz-lookup 6.1.25 + 浏览器 Intl） | Public Domain / MIT | 2026-12-07 |

细节与坐标系统说明见 [`docs/data-sources.md`](docs/data-sources.md)。

## 精度

- 日出／日落：与 NOAA 参考实现对比 18 组（含极区、赤道、跨日界线），**最大偏差 44 秒**，17 组在 ±30 秒内。
  算法按 NOAA 文档逐项实现，日出日落用「几何高度角步进 + 二分求根」，比表格里的固定点迭代更稳（极区不收敛问题）。
- 太阳直射点：夏至赤纬 23.4381°，与当年黄赤交角一致；春分官方时刻（2026-03-20 14:46 UTC）赤纬 0.0023°。
- 不含海拔高度、地形遮挡与异常折射。海拔每升高 1000 m，日落约推迟 1 分钟量级，本工具未建模。

## 测试

```bash
npm test        # 44 项单元测试：天文算法 / 几何 / TopoJSON 解码 / 数据完整性 / 时区
npm run smoke   # 真实 Chrome（CDP）冒烟：15 项断言 + 截图 + 像素统计
```

`npm test` 的天文用例读 `tests/fixtures/reference-sun.json`，是**离线夹具**：
由 `node tools/fetch-reference.mjs` 从公开 NOAA 实现抓取后固化，测试本身不联网。
其中一条用例把「日出时刻的几何高度角必须等于 −0.833°」写成断言，
保证面板里的数字与着色器画出的那条线永远是同一件事。

`npm run smoke` 需要本机装有 Chrome 或 Edge；会启动 headless 实例、连上 CDP、跑交互断言并截图到 `.tmp/shots/`。

## 目录

```
index.html            页面骨架（importmap 指向 vendor/three.module.js）
styles.css            深色观测台风格样式
src/
  core/astro.js       太阳位置、日出日落、晨昏线（纯函数，无 DOM）
  core/geo.js         球面几何、多边形判定、坐标格式化
  core/timezone.js    时区查询与本地时间格式化
  data/               国名中文对照、数据加载
  render/topojson.js  极简 TopoJSON 解码（量子化 delta + 反向共享弧）
  render/earth.js     由矢量数据生成贴图与球面线几何
  render/globe.js     three.js 场景、着色器、相机与交互
  ui/labels.js        Canvas2D 标签层（投影 + 碰撞剔除 + 分级显示）
  main.js             装配：时间状态、地点查询、面板联动
data/                 运行时数据（原始文件原样保存 + 处理产物）
vendor/               three.js r187、tz-lookup 6.1.25（含许可证）
tools/                静态服务器、数据构建、冒烟测试、调试探针
tests/                单元测试与离线夹具
```

## 部署

本机到 `github.com:443` 的 CONNECT 被代理拦截（`git push` 走不通），因此部署脚本改走 GitHub REST API
（api.github.com 可用）：逐个上传 blob → 建 tree/commit → 更新 `refs/heads/main` → 开启 Pages。

```bash
npm run deploy        # 需要 gh 已登录；幂等，重复执行只会推新增提交
npm run deploy -- --dry   # 干跑，只看会推哪些提交
```

推送完成后脚本会等 Pages 构建结束并打印线上地址；如需对线上地址做回归：

```bash
npm run smoke -- https://x-lsh.github.io/sun-globe/
```

## 数据更新

`.tmp/` 下的原始下载件不随仓库分发，需要时按下面步骤重新获取（`data/` 里的现成文件可直接使用）：

```bash
mkdir -p .tmp && cd .tmp
npm pack world-atlas@2 && tar -xzf world-atlas-2.0.2.tgz
curl -o cn.json https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json
cd .. && npm i -D all-the-cities@3.1.0
node tools/build-data.mjs      # 校验：解析不到的城市会直接报错退出
npm test                       # 数据完整性用例会重跑
```

数据构建带自检：城市名解析不到、中国城市坐标越界、省级行政区缺中心点，都会让 `build-data` 直接失败，
避免「悄悄少了一个省」这种错误进到页面里。

## 已知限制

- **坐标系**：全球数据为 WGS84；DataV 的中国省级边界为 GCJ-02。两者在中缅、中印等边界可重叠处相差约 300–700 m，
  在本工具的缩放上限（地球直径约 900 px，1 px ≈ 25 km）内不可见，但放大到街区级会偏。未做坐标纠偏。
- **中国相关边界**：`China` / `Taiwan` / `Hong Kong` / `Macao` 四个要素不从 Natural Earth 图层绘制，
  改由 DataV 数据绘制，以避免与官方口径冲突；渲染时对 Natural Earth 的国界线做「中国境内裁剪」，
  防止出现两套边界。
- **地理精度**：Natural Earth 1:50m 适合全球与洲际尺度，不适用于街区级定位。
- **新疆时区**：tzdata 将新疆划为 `Asia/Urumqi`（UTC+6），而当地官方统一使用北京时间（UTC+8）。
  面板按 tzdata 显示并附注说明，不做静默改写。
- **北极/南极**：正射投影下极区被压缩，标签可能拥挤；未提供极地专用投影。

## 许可

代码 MIT。随仓库分发的三方资源：
three.js（MIT，见 `vendor/THREE-LICENSE.txt`）、tz-lookup（MIT，见 `vendor/TZ-LOOKUP-LICENSE.txt`）、
Natural Earth（Public Domain）、GeoNames（CC BY 4.0）、阿里云 DataV.GeoAtlas（按其数据服务条款使用）。
